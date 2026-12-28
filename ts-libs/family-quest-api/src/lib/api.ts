import {
  AuthenticationError,
  AuthorizationError,
  IDENTITY_PROVIDERS,
  MEMBER_ROLES,
  NotFoundError,
  assertActiveMember,
  assertAdmin,
  assertEnum,
  assertRecord,
  assertText,
  parseIdempotencyKey,
  parseInvitationId,
  parseIsoDateTime,
  parseMemberId,
  parseQuestId,
  toApiError,
  type AuthenticatedActor,
  type FamilyQuestRepository,
  type FamilyQuestRequest,
  type Invitation,
  type Member,
  type MemberRole,
  type RevisionRecord,
} from '@peterjokumsen/family-quest/domain';
import type { ApiRequest, ApiResponse, FamilyQuestApi } from './api-types';
import {
  SWA_CLIENT_PRINCIPAL_HEADER,
  parseSwaClientPrincipal,
  type VerifiedPrincipal,
} from './identity';
import {
  defaultInvitationTokenGenerator,
  hashInvitationToken,
  type InvitationTokenGenerator,
} from './tokens';

const REVOKE_INVITATION_PATH = /^\/api\/invitations\/([^/]+)\/revoke$/;
const QUEST_REVISIONS_PATH = /^\/api\/quests\/([^/]+)\/revisions$/;

export interface FamilyQuestApiOptions {
  readonly repository: FamilyQuestRepository;
  readonly trustedIngress?: boolean;
  readonly allowSyntheticIdentities?: boolean;
  readonly allowedInvitationRoles?: readonly MemberRole[];
  readonly invitationTokenGenerator?: InvitationTokenGenerator;
  readonly logoutUrl?: string;
}

export interface InvitationView {
  readonly id: string;
  readonly recipientLabel: string;
  readonly recipientIdentityProvider: string;
  readonly recipientIdentitySubject: string;
  readonly role: MemberRole;
  readonly issuedByMemberId: string;
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly status: Invitation['status'];
  readonly acceptedByMemberId?: string;
  readonly revokedAt?: string;
}

export interface RequestView {
  readonly id: string;
  readonly type: string;
  readonly payload: Record<string, unknown>;
  readonly requesterId: string;
  readonly requestedAt: string;
  readonly targetEntityId?: string;
  readonly targetVersion?: number;
  readonly status: FamilyQuestRequest['status'];
  readonly resultReferences: readonly Record<string, unknown>[] | null;
  readonly errorSummary?: string;
  readonly updatedAt?: string;
  readonly processedAt?: string;
  readonly processorId?: string;
}

export interface RevisionView {
  readonly id: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly revision: number;
  readonly previousRevision?: number;
  readonly operation: string;
  readonly actorMemberId?: string;
  readonly recordedAt?: string;
  readonly reason?: string;
  readonly revertible: boolean;
}

function toRequestView(request: FamilyQuestRequest): RequestView {
  return {
    id: request.id,
    type: request.type,
    payload: request.payload,
    requesterId: request.requesterId,
    requestedAt: request.requestedAt,
    status: request.status,
    resultReferences: request.resultReferences,
    ...(request.targetEntityId === undefined
      ? {}
      : { targetEntityId: request.targetEntityId }),
    ...(request.targetVersion === undefined
      ? {}
      : { targetVersion: request.targetVersion }),
    ...(request.errorSummary === undefined
      ? {}
      : { errorSummary: request.errorSummary }),
    ...(request.updatedAt === undefined
      ? {}
      : { updatedAt: request.updatedAt }),
    ...(request.processedAt === undefined
      ? {}
      : { processedAt: request.processedAt }),
    ...(request.processorId === undefined
      ? {}
      : { processorId: request.processorId }),
  };
}

function toRevisionView(revision: RevisionRecord): RevisionView {
  return {
    id: revision.id,
    entityType: revision.entityType,
    entityId: revision.entityId,
    revision: revision.newVersion,
    operation: revision.operation,
    revertible: revision.snapshot !== null,
    ...(revision.previousVersion === undefined
      ? {}
      : { previousRevision: revision.previousVersion }),
    ...(revision.actorId === undefined
      ? {}
      : { actorMemberId: revision.actorId }),
    ...(revision.occurredAt === undefined
      ? {}
      : { recordedAt: revision.occurredAt }),
    ...(revision.reason === undefined ? {} : { reason: revision.reason }),
  };
}

function getHeader(
  headers: Readonly<Record<string, string | undefined>> | undefined,
  name: string,
): string | undefined {
  if (headers === undefined) {
    return undefined;
  }
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) {
      return value;
    }
  }
  return undefined;
}

function requireBody(value: unknown): Record<string, unknown> {
  return assertRecord(value, 'request.body');
}

function toInvitationView(invitation: Invitation): InvitationView {
  const base = {
    id: invitation.id,
    recipientLabel: invitation.recipientLabel ?? '',
    recipientIdentityProvider: invitation.recipientIdentityProvider ?? '',
    recipientIdentitySubject: invitation.recipientIdentitySubject ?? '',
    role: invitation.role,
    issuedByMemberId: invitation.issuedByMemberId ?? '',
    issuedAt: invitation.issuedAt ?? '',
    expiresAt: invitation.expiresAt,
    status: invitation.status,
  };
  return {
    ...base,
    ...(invitation.acceptedByMemberId === undefined
      ? {}
      : { acceptedByMemberId: invitation.acceptedByMemberId }),
    ...(invitation.revokedAt === undefined
      ? {}
      : { revokedAt: invitation.revokedAt }),
  };
}

export function createFamilyQuestApi(
  options: FamilyQuestApiOptions,
): FamilyQuestApi {
  const repository = options.repository;
  const trustedIngress = options.trustedIngress ?? false;
  const allowSyntheticIdentities = options.allowSyntheticIdentities ?? false;
  const allowedInvitationRoles = options.allowedInvitationRoles ?? ['member'];
  const tokenGenerator =
    options.invitationTokenGenerator ?? defaultInvitationTokenGenerator;
  const logoutUrl = options.logoutUrl ?? '/.auth/logout';

  async function resolveActor(principal: VerifiedPrincipal): Promise<Member> {
    const member = await repository.resolveMemberByIdentity(principal);
    if (member === null) {
      throw new AuthenticationError(
        'The verified identity is not a provisioned member.',
      );
    }
    return assertActiveMember([member], {
      memberId: member.id,
    } as AuthenticatedActor);
  }

  async function listInvitations(
    actor: Member,
  ): Promise<readonly Invitation[]> {
    assertAdmin(actor);
    return repository.listInvitations({ memberId: actor.id });
  }

  async function createInvitation(
    actor: Member,
    body: unknown,
  ): Promise<ApiResponse> {
    assertAdmin(actor);
    const input = requireBody(body);
    const idempotencyKey = parseIdempotencyKey(input['idempotencyKey']);
    const recipientLabel = assertText(
      input['recipientLabel'],
      'invitation.recipientLabel',
      1,
      80,
    );
    const recipientIdentityProvider = assertEnum(
      input['recipientIdentityProvider'],
      IDENTITY_PROVIDERS,
      'invitation.recipientIdentityProvider',
    );
    const recipientIdentitySubject = assertText(
      input['recipientIdentitySubject'],
      'invitation.recipientIdentitySubject',
      1,
      160,
    );
    const role =
      input['role'] === undefined
        ? 'member'
        : assertEnum(input['role'], MEMBER_ROLES, 'invitation.role');
    if (!allowedInvitationRoles.includes(role)) {
      throw new AuthorizationError(
        'Invitation role is not enabled for this deployment.',
      );
    }
    const expiresAt = parseIsoDateTime(
      input['expiresAt'],
      'invitation.expiresAt',
    );
    const token = assertText(tokenGenerator(), 'invitation.token', 16, 256);
    const tokenHash = hashInvitationToken(token);
    const invitation = await repository.createInvitation(
      { memberId: actor.id },
      {
        idempotencyKey,
        recipientLabel,
        recipientIdentityProvider,
        recipientIdentitySubject,
        role,
        tokenHash,
        expiresAt,
      },
    );
    if (invitation.tokenHash === tokenHash) {
      return {
        status: 201,
        body: { invitation: toInvitationView(invitation), token },
      };
    }
    return {
      status: 200,
      body: {
        invitation: toInvitationView(invitation),
        token: null,
        alreadyIssued: true,
      },
    };
  }

  async function claimInvitation(
    principal: VerifiedPrincipal,
    body: unknown,
  ): Promise<ApiResponse> {
    const input = requireBody(body);
    const invitationId = parseInvitationId(input['invitationId']);
    const idempotencyKey = parseIdempotencyKey(input['idempotencyKey']);
    const token = assertText(input['token'], 'invitation.token', 16, 256);
    const memberId = parseMemberId(input['memberId']);
    const displayName = assertText(
      input['displayName'],
      'member.displayName',
      1,
      80,
    );
    const result = await repository.claimInvitation(
      { provider: principal.provider, subject: principal.subject },
      {
        invitationId,
        idempotencyKey,
        tokenHash: hashInvitationToken(token),
        memberId,
        displayName,
      },
    );
    return {
      status: 201,
      body: {
        member: result.member,
        invitation: toInvitationView(result.invitation),
      },
    };
  }

  async function revokeInvitation(
    actor: Member,
    invitationId: string,
    body: unknown,
  ): Promise<ApiResponse> {
    assertAdmin(actor);
    const input = requireBody(body);
    const invitation = await repository.revokeInvitation(
      { memberId: actor.id },
      {
        invitationId: parseInvitationId(invitationId),
        idempotencyKey: parseIdempotencyKey(input['idempotencyKey']),
      },
    );
    return {
      status: 200,
      body: { invitation: toInvitationView(invitation) },
    };
  }

  async function submitRequest(
    actor: Member,
    body: unknown,
  ): Promise<ApiResponse> {
    const request = await repository.submitRequest(
      { memberId: actor.id },
      requireBody(body),
    );
    return { status: 201, body: { request: toRequestView(request) } };
  }

  async function dispatchMemberRoute(
    actor: Member,
    method: string,
    path: string,
    body: unknown,
  ): Promise<ApiResponse> {
    const actorContext = { memberId: actor.id };
    if (method === 'GET') {
      switch (path) {
        case '/api/me':
          return { status: 200, body: { member: actor } };
        case '/api/guild': {
          const members = await repository.listMembers(actorContext);
          const characters = await repository.listCharacters(actorContext);
          return { status: 200, body: { members, characters } };
        }
        case '/api/quests': {
          const quests = await repository.listQuests(actorContext);
          return { status: 200, body: { quests } };
        }
        case '/api/requests': {
          const requests = await repository.listRequests(actorContext);
          return {
            status: 200,
            body: { requests: requests.map(toRequestView) },
          };
        }
        case '/api/invitations': {
          const invitations = await listInvitations(actor);
          return {
            status: 200,
            body: { invitations: invitations.map(toInvitationView) },
          };
        }
      }
      const revisionsMatch = QUEST_REVISIONS_PATH.exec(path);
      if (revisionsMatch !== null) {
        const revisions = await repository.listQuestRevisions(
          actorContext,
          parseQuestId(revisionsMatch[1] as string),
        );
        return {
          status: 200,
          body: { revisions: revisions.map(toRevisionView) },
        };
      }
    }
    if (method === 'POST') {
      if (path === '/api/requests') {
        return submitRequest(actor, body);
      }
      if (path === '/api/invitations') {
        return createInvitation(actor, body);
      }
      if (path === '/api/auth/logout') {
        return { status: 200, body: { logoutUrl } };
      }
      const revokeMatch = REVOKE_INVITATION_PATH.exec(path);
      if (revokeMatch !== null) {
        return revokeInvitation(actor, revokeMatch[1] as string, body);
      }
    }
    throw new NotFoundError('route', `${method} ${path}`);
  }

  async function dispatch(
    request: ApiRequest,
    principal: VerifiedPrincipal,
  ): Promise<ApiResponse> {
    const method = request.method.toUpperCase();
    const path = request.path.split('?')[0] as string;

    if (method === 'POST' && path === '/api/invitations/claim') {
      return claimInvitation(principal, request.body);
    }

    const actor = await resolveActor(principal);
    return dispatchMemberRoute(actor, method, path, request.body);
  }

  return {
    async handle(request: ApiRequest): Promise<ApiResponse> {
      try {
        if (!trustedIngress) {
          throw new AuthenticationError(
            'Trusted platform ingress is required for Family Quest APIs.',
          );
        }
        const principal = parseSwaClientPrincipal(
          getHeader(request.headers, SWA_CLIENT_PRINCIPAL_HEADER),
        );
        if (
          !allowSyntheticIdentities &&
          principal.subject.startsWith('synthetic-')
        ) {
          throw new AuthenticationError(
            'Synthetic test identities are not enabled for this deployment.',
          );
        }
        return await dispatch(request, principal);
      } catch (error) {
        const apiError = toApiError(error);
        return { status: apiError.status, body: { error: apiError } };
      }
    },
  };
}
