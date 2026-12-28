import {
  SYNTHETIC_MEMBERS,
  SyntheticFamilyQuestRepository,
  createDeterministicClock,
  createSyntheticFamilyQuestEnvironment,
  parseCharacterId,
  parseIsoDate,
  parseIsoDateTime,
  parseProgressEventId,
  parseQuestId,
  parseRevisionId,
  type FamilyQuestRepository,
  type Member,
  type MemberRole,
} from '@peterjokumsen/family-quest/domain';
import { createFamilyQuestApi, type FamilyQuestApiOptions } from './api';
import type { ApiRequest, ApiResponse } from './api-types';
import {
  SWA_CLIENT_PRINCIPAL_HEADER,
  encodeSwaClientPrincipal,
} from './identity';

const FAR_FUTURE = '2030-01-01T00:00:00.000Z';

type PrincipalSpec = {
  readonly provider: string;
  readonly subject: string;
  readonly details?: string;
  readonly roles?: readonly string[];
};

type RequestBody = {
  readonly idempotencyKey: string;
  readonly type: string;
  readonly payload: Record<string, unknown>;
  readonly targetEntityId?: string;
  readonly targetVersion?: number;
};

function principalHeader(principal: PrincipalSpec): string {
  return encodeSwaClientPrincipal({
    identityProvider: principal.provider,
    userId: principal.subject,
    userDetails: principal.details ?? 'Synthetic User',
    userRoles: principal.roles ?? ['authenticated'],
  });
}

function request(
  method: string,
  path: string,
  principal?: PrincipalSpec,
  body?: unknown,
  headerName = SWA_CLIENT_PRINCIPAL_HEADER,
): ApiRequest {
  return {
    method,
    path,
    ...(principal === undefined
      ? {}
      : { headers: { [headerName]: principalHeader(principal) } }),
    ...(body === undefined ? {} : { body }),
  };
}

function setup(
  options: Partial<FamilyQuestApiOptions> = {},
  repository: FamilyQuestRepository = new SyntheticFamilyQuestRepository(),
) {
  let sequence = 0;
  const tokenGenerator =
    options.invitationTokenGenerator ??
    (() => `synthetic-token-${String(++sequence).padStart(4, '0')}`);
  const api = createFamilyQuestApi({
    repository,
    trustedIngress: true,
    allowSyntheticIdentities: true,
    ...options,
    invitationTokenGenerator: tokenGenerator,
  });
  return { api, repository };
}

function createInvitationBody(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    idempotencyKey: 'invite-key-1',
    recipientLabel: 'Synthetic New Member',
    recipientIdentityProvider: 'github',
    recipientIdentitySubject: 'synthetic-new-member',
    expiresAt: FAR_FUTURE,
    ...overrides,
  };
}

const robin: PrincipalSpec = {
  provider: 'github',
  subject: 'synthetic-robin',
};
const sage: PrincipalSpec = {
  provider: 'microsoft-entra',
  subject: 'synthetic-sage',
};
const rowan: PrincipalSpec = {
  provider: 'github',
  subject: 'synthetic-rowan',
};
const revokedCasey: PrincipalSpec = {
  provider: 'github',
  subject: 'synthetic-casey',
};

function errorCode(response: ApiResponse): string | undefined {
  return (response.body as { error?: { code?: string } }).error?.code;
}

describe('Family Quest API composition root', () => {
  it('denies anonymous, malformed and unknown identities without trusting headers', async () => {
    const { api } = setup();

    for (const scenario of [
      {
        request: request('GET', '/api/me'),
        status: 401,
        code: 'unauthenticated',
      },
      {
        request: {
          method: 'GET',
          path: '/api/me',
          headers: { 'x-unrelated': 'synthetic' },
        },
        status: 401,
        code: 'unauthenticated',
      },
      {
        request: {
          method: 'GET',
          path: '/api/me',
          headers: { [SWA_CLIENT_PRINCIPAL_HEADER]: 'tampered-header' },
        },
        status: 401,
        code: 'unauthenticated',
      },
      {
        request: request('GET', '/api/me', {
          provider: 'github',
          subject: 'synthetic-unknown',
        }),
        status: 401,
        code: 'unauthenticated',
      },
      {
        request: request('GET', '/api/me', revokedCasey),
        status: 403,
        code: 'forbidden',
      },
    ] as const) {
      const response = await api.handle(scenario.request);
      expect(response.status).toBe(scenario.status);
      expect(errorCode(response)).toBe(scenario.code);
      expect(JSON.stringify(response.body)).not.toContain('tokenHash');
    }

    const caseInsensitiveHeader = await api.handle(
      request('GET', '/api/me', robin, undefined, 'X-MS-Client-Principal'),
    );
    expect(caseInsensitiveHeader.status).toBe(200);
  });

  it('denies forged known-admin claims without trusted ingress', async () => {
    const repository = new SyntheticFamilyQuestRepository();
    const untrusted = createFamilyQuestApi({
      repository,
      trustedIngress: false,
      allowSyntheticIdentities: true,
    });
    const forgedRobin = request('GET', '/api/invitations', {
      provider: 'github',
      subject: 'synthetic-robin',
    });
    const response = await untrusted.handle(forgedRobin);
    expect(response.status).toBe(401);
    expect(errorCode(response)).toBe('unauthenticated');
  });

  it('rejects synthetic identities when trusted ingress does not allow them', async () => {
    const repository = new SyntheticFamilyQuestRepository();
    const productionLike = createFamilyQuestApi({
      repository,
      trustedIngress: true,
    });
    const response = await productionLike.handle(
      request('GET', '/api/me', {
        provider: 'github',
        subject: 'synthetic-robin',
      }),
    );
    expect(response.status).toBe(401);
    expect(errorCode(response)).toBe('unauthenticated');
  });

  it('defaults both ingress flags to false when they are omitted', async () => {
    const repository = new SyntheticFamilyQuestRepository();
    const api = createFamilyQuestApi({ repository });
    const response = await api.handle(
      request('GET', '/api/me', {
        provider: 'github',
        subject: 'synthetic-robin',
      }),
    );
    expect(response.status).toBe(401);
    expect(errorCode(response)).toBe('unauthenticated');
  });

  it('serves guild, quest and member reads to active members with safe views', async () => {
    const { api } = setup();

    const me = await api.handle(request('GET', '/api/me', robin));
    expect(me.status).toBe(200);
    expect((me.body as { member: Member }).member).toMatchObject({
      id: 'member-robin',
      role: 'admin',
      status: 'active',
    });

    const guild = await api.handle(request('GET', '/api/guild', rowan));
    expect(guild.status).toBe(200);
    const guildBody = guild.body as {
      members: readonly Member[];
      characters: readonly unknown[];
    };
    expect(guildBody.members).toHaveLength(SYNTHETIC_MEMBERS.length);
    expect(guildBody.characters.length).toBeGreaterThan(0);

    const quests = await api.handle(
      request('GET', '/api/quests?view=active', rowan),
    );
    expect(quests.status).toBe(200);
    expect(
      (quests.body as { quests: readonly { id: string }[] }).quests.map(
        (quest) => quest.id,
      ),
    ).toEqual([
      'quest-lantern-hollow',
      'quest-picnic-meadow',
      'quest-library-map',
    ]);
  });

  it('enforces equal admin rights and ignores client-supplied admin roles', async () => {
    const { api } = setup();

    const forgedRoles = await api.handle(
      request('GET', '/api/invitations', {
        ...rowan,
        roles: ['admin', 'authenticated'],
      }),
    );
    expect(forgedRoles.status).toBe(403);
    expect(errorCode(forgedRoles)).toBe('forbidden');

    const createdBySage = await api.handle(
      request('POST', '/api/invitations', sage, createInvitationBody()),
    );
    expect(createdBySage.status).toBe(201);
    const created = createdBySage.body as {
      invitation: { id: string; status: string; role: MemberRole };
      token: string;
    };
    expect(created.invitation).toMatchObject({
      status: 'pending',
      role: 'member',
    });
    expect(created.token).toMatch(/^synthetic-token-\d{4}$/);
    expect(
      (created.invitation as unknown as Record<string, unknown>)['tokenHash'],
    ).toBeUndefined();

    const listedByRobin = await api.handle(
      request('GET', '/api/invitations', robin),
    );
    expect(listedByRobin.status).toBe(200);
    expect(
      (listedByRobin.body as { invitations: readonly { id: string }[] })
        .invitations,
    ).toContainEqual(expect.objectContaining({ id: created.invitation.id }));

    const revokedByRobin = await api.handle(
      request(
        'POST',
        `/api/invitations/${created.invitation.id}/revoke`,
        robin,
        {
          idempotencyKey: 'revoke-key-1',
        },
      ),
    );
    expect(revokedByRobin.status).toBe(200);
    expect(revokedByRobin.body).toMatchObject({
      invitation: { status: 'revoked' },
    });

    const listedBySage = await api.handle(
      request('GET', '/api/invitations', sage),
    );
    expect(JSON.stringify(listedBySage.body)).toContain('"status":"revoked"');
    expect(JSON.stringify(listedBySage.body)).not.toContain('tokenHash');
  });

  it('validates invitation creation, restricts roles by configuration and hashes tokens only', async () => {
    const { api, repository } = setup();
    const invalidBodies: readonly unknown[] = [
      undefined,
      createInvitationBody({ idempotencyKey: 'x' }),
      createInvitationBody({ idempotencyKey: 'bad-2', recipientLabel: ' ' }),
      createInvitationBody({
        idempotencyKey: 'bad-3',
        recipientIdentityProvider: 'google',
      }),
      createInvitationBody({
        idempotencyKey: 'bad-4',
        recipientIdentitySubject: '',
      }),
      createInvitationBody({
        idempotencyKey: 'bad-5',
        expiresAt: 'not-a-timestamp',
      }),
      createInvitationBody({ idempotencyKey: 'bad-6', role: 'owner' }),
    ];
    for (const body of invalidBodies) {
      const response = await api.handle(
        request('POST', '/api/invitations', robin, body),
      );
      expect(response.status).toBe(400);
      expect(errorCode(response)).toBe('validation-error');
    }

    const adminRoleDisabled = await api.handle(
      request(
        'POST',
        '/api/invitations',
        robin,
        createInvitationBody({ role: 'admin' }),
      ),
    );
    expect(adminRoleDisabled.status).toBe(403);

    const created = await api.handle(
      request('POST', '/api/invitations', robin, createInvitationBody()),
    );
    expect(created.status).toBe(201);
    const token = (created.body as { token: string }).token;
    const stored = await repository.listInvitations({
      memberId: 'member-robin' as Member['id'],
    });
    const storedInvitation = stored[stored.length - 1];
    expect(storedInvitation?.tokenHash).not.toBe(token);
    expect(storedInvitation?.tokenHash).toMatch(/^[a-f0-9]{64}$/);
    expect(storedInvitation?.recipientIdentityProvider).toBe('github');
    expect(storedInvitation?.recipientIdentitySubject).toBe(
      'synthetic-new-member',
    );

    const shortTokenApi = createFamilyQuestApi({
      repository,
      trustedIngress: true,
      allowSyntheticIdentities: true,
      invitationTokenGenerator: () => 'short',
    });
    const shortToken = await shortTokenApi.handle(
      request(
        'POST',
        '/api/invitations',
        robin,
        createInvitationBody({ idempotencyKey: 'invite-short-token' }),
      ),
    );
    expect(shortToken.status).toBe(400);
  });

  it('supports explicitly configured invitation roles, logout URL and default token generation', async () => {
    const repository = new SyntheticFamilyQuestRepository();
    const custom = createFamilyQuestApi({
      repository,
      trustedIngress: true,
      allowSyntheticIdentities: true,
      allowedInvitationRoles: ['member', 'admin'],
      logoutUrl: '/custom-auth/logout',
    });
    const defaultTokens = createFamilyQuestApi({
      repository,
      trustedIngress: true,
      allowSyntheticIdentities: true,
    });

    const adminInvitation = await custom.handle(
      request(
        'POST',
        '/api/invitations',
        sage,
        createInvitationBody({
          idempotencyKey: 'invite-admin-1',
          recipientIdentitySubject: 'synthetic-admin',
          role: 'admin',
        }),
      ),
    );
    expect(adminInvitation.status).toBe(201);
    expect(
      (adminInvitation.body as { invitation: { role: string } }).invitation
        .role,
    ).toBe('admin');
    const logout = await custom.handle(
      request('POST', '/api/auth/logout', sage),
    );
    expect(logout).toEqual({
      status: 200,
      body: { logoutUrl: '/custom-auth/logout' },
    });

    const defaultInvitation = await defaultTokens.handle(
      request(
        'POST',
        '/api/invitations',
        robin,
        createInvitationBody({
          idempotencyKey: 'invite-default-token',
          recipientIdentitySubject: 'synthetic-default-token',
        }),
      ),
    );
    expect(defaultInvitation.status).toBe(201);
    expect((defaultInvitation.body as { token: string }).token).toMatch(
      /^[A-Za-z0-9_-]{43}$/,
    );
    expect(
      await defaultTokens.handle(request('POST', '/api/auth/logout', robin)),
    ).toEqual({
      status: 200,
      body: { logoutUrl: '/.auth/logout' },
    });

    const claimAdmin = await custom.handle(
      request(
        'POST',
        '/api/invitations/claim',
        { provider: 'github', subject: 'synthetic-admin' },
        {
          invitationId: (adminInvitation.body as { invitation: { id: string } })
            .invitation.id,
          idempotencyKey: 'claim-admin-1',
          token: (adminInvitation.body as { token: string }).token,
          memberId: 'member-synthetic-admin',
          displayName: 'Synthetic Admin',
        },
      ),
    );
    expect(claimAdmin.status).toBe(201);
    expect((claimAdmin.body as { member: Member }).member).toMatchObject({
      id: 'member-synthetic-admin',
      role: 'admin',
      status: 'active',
    });
    const newAdminList = await custom.handle(
      request('GET', '/api/invitations', {
        provider: 'github',
        subject: 'synthetic-admin',
      }),
    );
    expect(newAdminList.status).toBe(200);
  });

  it('claims invitations only for the bound verified identity and supports safe retries', async () => {
    const { api, repository } = setup();
    const createdResponse = await api.handle(
      request('POST', '/api/invitations', robin, createInvitationBody()),
    );
    const created = createdResponse.body as {
      invitation: { id: string };
      token: string;
    };
    const claimBody = {
      invitationId: created.invitation.id,
      idempotencyKey: 'claim-key-1',
      token: created.token,
      memberId: 'member-new-synthetic',
      displayName: 'Synthetic New Member',
    };

    const wrongRecipient = await api.handle(
      request(
        'POST',
        '/api/invitations/claim',
        { provider: 'github', subject: 'synthetic-other' },
        claimBody,
      ),
    );
    expect(wrongRecipient.status).toBe(403);

    const wrongToken = await api.handle(
      request(
        'POST',
        '/api/invitations/claim',
        { provider: 'github', subject: 'synthetic-new-member' },
        { ...claimBody, token: 'synthetic-wrong-token-value' },
      ),
    );
    expect(wrongToken.status).toBe(401);

    const invalidMember = await api.handle(
      request(
        'POST',
        '/api/invitations/claim',
        { provider: 'github', subject: 'synthetic-new-member' },
        { ...claimBody, memberId: 'Bad Member' },
      ),
    );
    expect(invalidMember.status).toBe(400);

    const claimed = await api.handle(
      request(
        'POST',
        '/api/invitations/claim',
        { provider: 'github', subject: 'synthetic-new-member' },
        claimBody,
      ),
    );
    expect(claimed.status).toBe(201);
    expect(JSON.stringify(claimed.body)).not.toContain('tokenHash');
    expect((claimed.body as { member: Member }).member).toMatchObject({
      id: 'member-new-synthetic',
      role: 'member',
      status: 'active',
    });
    expect(
      (
        claimed.body as {
          invitation: { status: string; acceptedByMemberId: string };
        }
      ).invitation,
    ).toMatchObject({
      status: 'accepted',
      acceptedByMemberId: 'member-new-synthetic',
    });

    const retry = await api.handle(
      request(
        'POST',
        '/api/invitations/claim',
        { provider: 'github', subject: 'synthetic-new-member' },
        claimBody,
      ),
    );
    expect(retry.status).toBe(201);
    expect(retry.body).toEqual(claimed.body);

    const reuse = await api.handle(
      request(
        'POST',
        '/api/invitations/claim',
        { provider: 'github', subject: 'synthetic-new-member' },
        {
          ...claimBody,
          idempotencyKey: 'claim-key-2',
          memberId: 'member-new-synthetic-2',
        },
      ),
    );
    expect(reuse.status).toBe(403);

    const meAfterClaim = await api.handle(
      request('GET', '/api/me', {
        provider: 'github',
        subject: 'synthetic-new-member',
      }),
    );
    expect(meAfterClaim.status).toBe(200);
    expect(
      (
        await repository.listMembers({
          memberId: 'member-robin' as Member['id'],
        })
      ).map((member) => member.id),
    ).toContain('member-new-synthetic');

    const boundInvitation = await api.handle(
      request(
        'POST',
        '/api/invitations',
        robin,
        createInvitationBody({
          idempotencyKey: 'invite-bound-rowan',
          recipientIdentitySubject: 'synthetic-rowan',
        }),
      ),
    );
    const boundCreated = boundInvitation.body as {
      invitation: { id: string };
      token: string;
    };
    const duplicateBinding = await api.handle(
      request('POST', '/api/invitations/claim', rowan, {
        invitationId: boundCreated.invitation.id,
        idempotencyKey: 'claim-bound-rowan',
        token: boundCreated.token,
        memberId: 'member-rowan-2',
        displayName: 'Rowan Duplicate',
      }),
    );
    expect(duplicateBinding.status).toBe(403);
  });

  it('reconciles lost invitation responses without minting a second invitation', async () => {
    const { api, repository } = setup();
    const createdResponse = await api.handle(
      request('POST', '/api/invitations', robin, createInvitationBody()),
    );
    expect(createdResponse.status).toBe(201);
    const created = createdResponse.body as {
      invitation: { id: string; tokenHash?: string };
      token: string;
    };
    const retryResponse = await api.handle(
      request('POST', '/api/invitations', robin, createInvitationBody()),
    );
    expect(retryResponse.status).toBe(200);
    expect(retryResponse.body).toMatchObject({
      invitation: { id: created.invitation.id },
      token: null,
      alreadyIssued: true,
    });
    const invitations = await repository.listInvitations({
      memberId: 'member-robin' as Member['id'],
    });
    expect(invitations).toHaveLength(2);
    expect(
      invitations.filter(
        (invitation) => invitation.id === created.invitation.id,
      ),
    ).toHaveLength(1);

    const conflicting = await api.handle(
      request(
        'POST',
        '/api/invitations',
        robin,
        createInvitationBody({
          recipientLabel: 'Different Recipient',
          idempotencyKey: 'invite-key-1',
        }),
      ),
    );
    expect(conflicting.status).toBe(409);
    expect(errorCode(conflicting)).toBe('idempotency-conflict');
  });

  it('rejects expired invitation claims through the API', async () => {
    const repository = new SyntheticFamilyQuestRepository({
      clock: createDeterministicClock('2026-01-10T00:00:00.000Z', 120000),
    });
    const { api } = setup({}, repository);
    const first = await api.handle(
      request(
        'POST',
        '/api/invitations',
        robin,
        createInvitationBody({
          idempotencyKey: 'invite-expiring',
          recipientIdentitySubject: 'synthetic-expiring',
          expiresAt: '2026-01-10T00:01:00.000Z',
        }),
      ),
    );
    const firstCreated = first.body as {
      invitation: { id: string };
      token: string;
    };
    await api.handle(
      request(
        'POST',
        '/api/invitations',
        robin,
        createInvitationBody({
          idempotencyKey: 'invite-advance-clock',
          recipientIdentitySubject: 'synthetic-advance',
        }),
      ),
    );
    const expired = await api.handle(
      request(
        'POST',
        '/api/invitations/claim',
        { provider: 'github', subject: 'synthetic-expiring' },
        {
          invitationId: firstCreated.invitation.id,
          idempotencyKey: 'claim-expired',
          token: firstCreated.token,
          memberId: 'member-expired',
          displayName: 'Expired Member',
        },
      ),
    );
    expect(expired.status).toBe(401);
  });

  it('revokes invitations with admin authorization, idempotency and validation', async () => {
    const { api } = setup();
    const created = await api.handle(
      request(
        'POST',
        '/api/invitations',
        robin,
        createInvitationBody({
          idempotencyKey: 'invite-to-revoke',
          recipientIdentitySubject: 'synthetic-revoke',
        }),
      ),
    );
    const invitationId = (created.body as { invitation: { id: string } })
      .invitation.id;

    const nonAdmin = await api.handle(
      request('POST', `/api/invitations/${invitationId}/revoke`, rowan, {
        idempotencyKey: 'revoke-denied',
      }),
    );
    expect(nonAdmin.status).toBe(403);
    const missingBody = await api.handle(
      request('POST', `/api/invitations/${invitationId}/revoke`, robin),
    );
    expect(missingBody.status).toBe(400);
    const missingInvitation = await api.handle(
      request('POST', '/api/invitations/invitation-missing/revoke', robin, {
        idempotencyKey: 'revoke-missing',
      }),
    );
    expect(missingInvitation.status).toBe(404);
    const invalidId = await api.handle(
      request('POST', '/api/invitations/Bad/revoke', robin, {
        idempotencyKey: 'revoke-invalid',
      }),
    );
    expect(invalidId.status).toBe(400);

    const revoked = await api.handle(
      request('POST', `/api/invitations/${invitationId}/revoke`, robin, {
        idempotencyKey: 'revoke-ok',
      }),
    );
    expect(revoked.status).toBe(200);
    expect(
      (revoked.body as { invitation: { status: string; revokedAt: string } })
        .invitation,
    ).toMatchObject({
      status: 'revoked',
    });
    expect(
      (revoked.body as { invitation: { revokedAt: string } }).invitation
        .revokedAt,
    ).toMatch(/Z$/);

    const retried = await api.handle(
      request('POST', `/api/invitations/${invitationId}/revoke`, robin, {
        idempotencyKey: 'revoke-ok',
      }),
    );
    expect(retried.status).toBe(200);
    expect(retried.body).toEqual(revoked.body);

    const newKey = await api.handle(
      request('POST', `/api/invitations/${invitationId}/revoke`, robin, {
        idempotencyKey: 'revoke-again',
      }),
    );
    expect(newKey.status).toBe(200);
    expect(newKey.body).toEqual(revoked.body);

    const list = await api.handle(request('GET', '/api/invitations', sage));
    const listed = (
      list.body as { invitations: readonly Record<string, unknown>[] }
    ).invitations;
    const pending = listed.find(
      (invitation) => invitation['status'] === 'pending',
    );
    const revokedView = listed.find(
      (invitation) => invitation['status'] === 'revoked',
    );
    expect(pending).toBeDefined();
    expect(pending?.['revokedAt']).toBeUndefined();
    expect(pending?.['acceptedByMemberId']).toBeUndefined();
    expect(revokedView?.['revokedAt']).toMatch(/Z$/);
    expect(revokedView?.['acceptedByMemberId']).toBeUndefined();
  });

  it('returns typed errors for unknown routes and unexpected repository failures', async () => {
    const repository = new SyntheticFamilyQuestRepository();
    const { api } = setup({}, repository);

    const unknown = await api.handle(request('GET', '/api/unknown?x=1', robin));
    expect(unknown.status).toBe(404);
    expect(errorCode(unknown)).toBe('not-found');
    const unknownPost = await api.handle(
      request('POST', '/api/unknown', robin, { synthetic: true }),
    );
    expect(unknownPost.status).toBe(404);
    expect(errorCode(unknownPost)).toBe('not-found');

    const logoutAnonymous = await api.handle(
      request('POST', '/api/auth/logout'),
    );
    expect(logoutAnonymous.status).toBe(401);

    jest
      .spyOn(repository, 'listQuests')
      .mockRejectedValueOnce(new Error('sensitive synthetic diagnostic'));
    const failed = await api.handle(request('GET', '/api/quests', robin));
    expect(failed.status).toBe(500);
    expect(errorCode(failed)).toBe('internal-error');
    expect(JSON.stringify(failed.body)).not.toContain('sensitive');
  });

  it('submits every supported request through POST /api/requests without direct content writes', async () => {
    const environment = createSyntheticFamilyQuestEnvironment();
    const { api } = setup({}, environment.repository);
    const before = await api.handle(request('GET', '/api/quests', rowan));
    const body = (
      idempotencyKey: string,
      type: string,
      payload: Record<string, unknown>,
      targetEntityId?: string,
      targetVersion?: number,
    ): RequestBody => ({
      idempotencyKey,
      type,
      payload,
      ...(targetEntityId === undefined ? {} : { targetEntityId }),
      ...(targetVersion === undefined ? {} : { targetVersion }),
    });
    const bodies = [
      body('api-create-1', 'quest.create', {
        title: 'API Quest',
        description: 'Created via API.',
      }),
      body(
        'api-edit-1',
        'content.edit',
        {
          entityType: 'quest',
          changes: { title: 'API Updated Lantern' },
        },
        'quest-lantern-hollow',
        1,
      ),
      body('api-start-1', 'quest.start', {}, 'quest-lantern-hollow'),
      body(
        'api-complete-1',
        'quest.complete',
        { note: 'API done' },
        'quest-picnic-meadow',
      ),
      body(
        'api-dispute-1',
        'quest.dispute',
        { reason: 'API dispute' },
        'quest-library-map',
      ),
      body(
        'api-resolve-1',
        'quest.resolve-dispute',
        { reason: 'API resolve', outcome: 'reopened' },
        'quest-library-map',
      ),
      body(
        'api-revert-1',
        'content.revert',
        {
          entityType: 'quest',
          revisionId: 'revision-quest-library-map-1',
        },
        'quest-library-map',
      ),
      body(
        'api-profile-1',
        'profile.edit',
        { displayName: 'API Robin', title: 'API Guide' },
        'member-robin',
      ),
    ];
    const createdIds: string[] = [];
    for (const body of bodies) {
      const principal = body.type === 'quest.dispute' ? sage : robin;
      const response = await api.handle(
        request('POST', '/api/requests', principal, body),
      );
      expect(response.status).toBe(201);
      const created = (
        response.body as {
          request: { id: string; status: string; requesterId: string };
        }
      ).request;
      expect(created).toMatchObject({
        status: 'pending',
        requesterId: principal === robin ? 'member-robin' : 'member-sage',
      });
      createdIds.push(created.id);

      const duplicate = await api.handle(
        request('POST', '/api/requests', principal, body),
      );
      expect(duplicate.status).toBe(201);
      expect((duplicate.body as { request: { id: string } }).request.id).toBe(
        created.id,
      );
    }
    expect(new Set(createdIds).size).toBe(bodies.length);
    expect(
      (await api.handle(request('GET', '/api/quests', rowan))).body,
    ).toEqual(before.body);
    const listed = await api.handle(request('GET', '/api/requests', rowan));
    expect(listed.status).toBe(200);
    expect(
      (listed.body as { requests: readonly { id: string; status: string }[] })
        .requests,
    ).toEqual(
      expect.arrayContaining(
        createdIds.map((id) =>
          expect.objectContaining({ id, status: 'pending' }),
        ),
      ),
    );
    expect(JSON.stringify(listed.body)).not.toContain('tokenHash');

    const conflict = await api.handle(
      request('POST', '/api/requests', robin, {
        ...bodies[0],
        payload: { ...bodies[0].payload, title: 'Different' },
      }),
    );
    expect(conflict.status).toBe(409);
    expect(errorCode(conflict)).toBe('idempotency-conflict');

    const rejected = await Promise.all([
      api.handle(request('POST', '/api/requests')),
      api.handle(request('POST', '/api/requests', rowan, {})),
      api.handle(
        request('POST', '/api/requests', rowan, {
          idempotencyKey: 'api-invalid',
          type: 'unsupported.type',
          payload: {},
        }),
      ),
      api.handle(
        request('POST', '/api/requests', rowan, {
          idempotencyKey: 'api-invalid-profile',
          type: 'profile.edit',
          targetEntityId: 'member-robin',
          payload: { displayName: 'Nope' },
        }),
      ),
      api.handle(
        request('POST', '/api/requests', revokedCasey, {
          idempotencyKey: 'api-revoked',
          type: 'quest.start',
          targetEntityId: 'quest-lantern-hollow',
          payload: {},
        }),
      ),
      api.handle(
        request('POST', '/api/requests', rowan, {
          idempotencyKey: 'api-legacy-revert',
          type: 'content.revert',
          targetEntityId: 'quest-library-map',
          payload: {
            entityType: 'quest',
            revisionId: 'revision-quest-library-map-legacy',
          },
        }),
      ),
    ]);
    expect(rejected.map((response) => response.status)).toEqual([
      401, 400, 400, 400, 403, 400,
    ]);

    const anonymous = await api.handle(request('GET', '/api/requests'));
    expect(anonymous.status).toBe(401);

    for (const direct of [
      ['POST', '/api/quests'],
      ['PATCH', '/api/quests/quest-lantern-hollow'],
      ['POST', '/api/quests/quest-lantern-hollow/start'],
      ['PUT', '/api/quests/quest-lantern-hollow'],
      ['DELETE', '/api/quests/quest-lantern-hollow'],
    ] as const) {
      const response = await api.handle(
        request(direct[0], direct[1], robin, { synthetic: true }),
      );
      expect(response.status).toBe(404);
    }
  });

  it('processes queued requests once, exposes safe status and refreshes canonical reads', async () => {
    const environment = createSyntheticFamilyQuestEnvironment({
      clock: createDeterministicClock('2026-02-01T00:00:00.000Z', 60_000),
    });
    const { api } = setup({}, environment.repository);
    const submit = async (body: unknown) => {
      const response = await api.handle(
        request('POST', '/api/requests', robin, body),
      );
      expect(response.status).toBe(201);
      return (response.body as { request: { id: string } }).request.id;
    };
    const process = (requestId: string) =>
      environment.processor.processRequest(requestId, 'chatgpt-manual');
    const refresh = async () => ({
      quests: (await api.handle(request('GET', '/api/quests', robin))).body,
      requests: (await api.handle(request('GET', '/api/requests', robin))).body,
      guild: (await api.handle(request('GET', '/api/guild', robin))).body,
    });

    const createId = await submit({
      idempotencyKey: 'process-create',
      type: 'quest.create',
      payload: { title: 'Processed Quest', description: 'Queue processed.' },
    });
    const startId = await submit({
      idempotencyKey: 'process-start',
      type: 'quest.start',
      targetEntityId: 'quest-lantern-hollow',
      targetVersion: 1,
      payload: {},
    });
    const completeId = await submit({
      idempotencyKey: 'process-complete',
      type: 'quest.complete',
      targetEntityId: 'quest-picnic-meadow',
      targetVersion: 1,
      payload: { note: 'Done' },
    });
    const editId = await submit({
      idempotencyKey: 'process-edit',
      type: 'content.edit',
      targetEntityId: 'quest-lantern-hollow',
      targetVersion: 2,
      payload: {
        entityType: 'quest',
        changes: { title: 'Processed Lantern' },
      },
    });
    const revertId = await submit({
      idempotencyKey: 'process-revert',
      type: 'content.revert',
      targetEntityId: 'quest-lantern-hollow',
      targetVersion: 3,
      payload: {
        entityType: 'quest',
        revisionId: 'revision-quest-lantern-hollow-1',
      },
    });
    const profileId = await submit({
      idempotencyKey: 'process-profile',
      type: 'profile.edit',
      targetEntityId: 'member-robin',
      payload: { displayName: 'Processed Robin', title: 'Guide' },
    });
    const staleId = await submit({
      idempotencyKey: 'process-stale',
      type: 'content.edit',
      targetEntityId: 'quest-picnic-meadow',
      targetVersion: 1,
      payload: { entityType: 'quest', changes: { title: 'Stale' } },
    });
    const invalidId = await submit({
      idempotencyKey: 'process-invalid',
      type: 'quest.start',
      targetEntityId: 'quest-library-map',
      payload: {},
    });

    expect(
      environment.processor.processRequest(invalidId, 'chatgpt-manual'),
    ).toMatchObject({
      status: 'failed',
      errorSummary: expect.stringContaining("Cannot apply 'start'"),
    });
    expect(
      environment.processor.processRequest(createId, 'chatgpt-manual').status,
    ).toBe('completed');
    expect(
      environment.processor.processRequest(startId, 'chatgpt-manual').status,
    ).toBe('completed');
    expect(
      environment.processor.processRequest(editId, 'chatgpt-manual').status,
    ).toBe('completed');
    expect(
      environment.processor.processRequest(completeId, 'chatgpt-manual').status,
    ).toBe('completed');
    expect(
      environment.processor.processRequest(staleId, 'chatgpt-manual').status,
    ).toBe('failed');
    expect(
      environment.processor.processRequest(revertId, 'chatgpt-manual').status,
    ).toBe('completed');
    expect(
      environment.processor.processRequest(profileId, 'chatgpt-manual').status,
    ).toBe('completed');
    const processedCreate = environment.processor.processRequest(
      createId,
      'chatgpt-manual',
    );
    expect(processedCreate.status).toBe('completed');

    const refreshed = await refresh();
    const quests = (
      refreshed.quests as { quests: readonly Record<string, unknown>[] }
    ).quests;
    expect(quests).toContainEqual(
      expect.objectContaining({
        title: 'Processed Quest',
        status: 'open',
      }),
    );
    expect(quests).toContainEqual(
      expect.objectContaining({
        id: 'quest-lantern-hollow',
        title: 'The Lantern of Ember Hollow',
        status: 'open',
        revision: 4,
      }),
    );
    expect(quests).toContainEqual(
      expect.objectContaining({
        id: 'quest-picnic-meadow',
        status: 'completed',
        completedByMemberId: 'member-robin',
      }),
    );
    const requests = (
      refreshed.requests as {
        requests: readonly {
          id: string;
          status: string;
          errorSummary?: string;
          processedAt?: string;
        }[];
      }
    ).requests;
    expect(requests).toHaveLength(8);
    expect(requests.find((entry) => entry.id === createId)).toMatchObject({
      status: 'completed',
      processedAt: expect.stringMatching(/Z$/),
    });
    expect(requests.find((entry) => entry.id === staleId)).toMatchObject({
      status: 'failed',
      errorSummary: expect.stringContaining('Stale target revision'),
    });
    expect(requests.find((entry) => entry.id === invalidId)?.status).toBe(
      'failed',
    );
    expect(refreshed.guild).toMatchObject({
      members: expect.arrayContaining([
        expect.objectContaining({
          id: 'member-robin',
          displayName: 'Processed Robin',
        }),
      ]),
    });
    const revisions = await api.handle(
      request('GET', '/api/quests/quest-library-map/revisions', robin),
    );
    expect(revisions.status).toBe(200);
    const revisionViews = (
      revisions.body as {
        revisions: readonly {
          id: string;
          revertible: boolean;
          revision: number;
        }[];
      }
    ).revisions;
    expect(revisionViews).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'revision-quest-library-map-1',
          revertible: true,
          revision: 1,
        }),
        expect.objectContaining({
          id: 'revision-quest-library-map-legacy',
          revertible: false,
        }),
      ]),
    );
  });

  it('serves and targets production-shaped unprefixed content IDs with date-only history', async () => {
    const repository = new SyntheticFamilyQuestRepository({
      members: SYNTHETIC_MEMBERS,
      quests: [
        {
          id: parseQuestId('lantern-hollow'),
          title: 'The Lantern of Ember Hollow',
          description: 'Gather stories.',
          status: 'open',
          revision: 2,
          updatedAt: parseIsoDate('2025-11-03'),
        },
        {
          id: parseQuestId('picnic-2'),
          title: 'Picnic in Clover Meadow',
          objective: 'Pack a basket and share memories.',
          status: 'in-progress',
          revision: 1,
          updatedAt: parseIsoDate('2025-11-04'),
        },
      ],
      characters: [
        {
          id: parseCharacterId('luna'),
          memberId: SYNTHETIC_MEMBERS[0].id,
          name: 'Luna',
          title: 'Lantern Keeper',
          revision: 2,
          updatedAt: parseIsoDate('2025-11-02'),
        },
      ],
      revisions: [
        {
          id: parseRevisionId('revision-lantern-hollow-1'),
          entityType: 'quest',
          entityId: 'lantern-hollow',
          actorId: SYNTHETIC_MEMBERS[0].id,
          occurredAt: parseIsoDateTime('2025-11-03T00:00:00.000Z'),
          operation: 'imported',
          newVersion: 2,
          snapshot: { id: 'lantern-hollow' },
        },
      ],
      progressEvents: [
        {
          id: parseProgressEventId('lantern-event-1'),
          questId: parseQuestId('lantern-hollow'),
          type: 'imported-completion',
          occurredAt: parseIsoDate('2025-11-01'),
        },
      ],
    });
    const { api } = setup({}, repository);

    const quests = await api.handle(request('GET', '/api/quests', rowan));
    expect(quests.status).toBe(200);
    expect(quests.body).toMatchObject({
      quests: expect.arrayContaining([
        expect.objectContaining({
          id: 'lantern-hollow',
          updatedAt: '2025-11-03',
        }),
        expect.objectContaining({
          id: 'picnic-2',
          objective: 'Pack a basket and share memories.',
          updatedAt: '2025-11-04',
        }),
      ]),
    });
    const historicalQuest = (
      quests.body as {
        quests: readonly Record<string, unknown>[];
      }
    ).quests.find((quest) => quest['id'] === 'picnic-2');
    expect(historicalQuest).not.toHaveProperty('description');
    const guild = await api.handle(request('GET', '/api/guild', rowan));
    expect(guild.body).toMatchObject({
      characters: [
        {
          id: 'luna',
          updatedAt: parseIsoDate('2025-11-02'),
        },
      ],
    });
    const revisions = await api.handle(
      request('GET', '/api/quests/lantern-hollow/revisions', rowan),
    );
    expect(revisions.status).toBe(200);
    expect(revisions.body).toMatchObject({
      revisions: [
        {
          id: 'revision-lantern-hollow-1',
          entityId: 'lantern-hollow',
          revertible: true,
        },
      ],
    });

    const start = await api.handle(
      request('POST', '/api/requests', robin, {
        idempotencyKey: 'production-api-start',
        type: 'quest.start',
        targetEntityId: 'lantern-hollow',
        targetVersion: 2,
        payload: {},
      }),
    );
    expect(start.status).toBe(201);
    expect(start.body).toMatchObject({
      request: { targetEntityId: 'lantern-hollow', status: 'pending' },
    });
    const edit = await api.handle(
      request('POST', '/api/requests', robin, {
        idempotencyKey: 'production-api-edit',
        type: 'content.edit',
        targetEntityId: 'luna',
        payload: {
          entityType: 'character',
          changes: { title: 'Story Keeper' },
        },
      }),
    );
    expect(edit.status).toBe(201);
    expect(edit.body).toMatchObject({
      request: { targetEntityId: 'luna', status: 'pending' },
    });

    for (const invalidTarget of ['missing-quest', 'Bad ID']) {
      const response = await api.handle(
        request('POST', '/api/requests', robin, {
          idempotencyKey: `production-invalid-${invalidTarget}`,
          type: 'quest.start',
          targetEntityId: invalidTarget,
          payload: {},
        }),
      );
      expect(response.status).toBe(400);
    }
  });
});
