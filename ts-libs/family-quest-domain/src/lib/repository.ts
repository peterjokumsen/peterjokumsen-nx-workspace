import type { AuthenticatedActor } from './authorization';
import type { VerifiedIdentity } from './identity';
import type { IdempotencyKey, InvitationId, MemberId, QuestId } from './ids';
import type {
  AssetMetadata,
  Character,
  IdentityProvider,
  Invitation,
  IsoDateTime,
  Member,
  MemberRole,
  ProgressEvent,
  Quest,
  QuestRevision,
  QuestTransitionRequest,
} from './models';

export interface TransitionQuestInput {
  readonly questId: QuestId;
  readonly expectedRevision: number;
  readonly idempotencyKey: IdempotencyKey;
  readonly transition: QuestTransitionRequest;
}

export interface QuestMutationResult {
  readonly quest: Quest;
  readonly revision: QuestRevision;
  readonly progressEvent: ProgressEvent;
}

export interface CreateInvitationInput {
  readonly idempotencyKey: IdempotencyKey;
  readonly recipientLabel: string;
  readonly recipientIdentityProvider: IdentityProvider;
  readonly recipientIdentitySubject: string;
  readonly role: MemberRole;
  readonly tokenHash: string;
  readonly expiresAt: IsoDateTime;
}

export interface RevokeInvitationInput {
  readonly invitationId: InvitationId;
  readonly idempotencyKey: IdempotencyKey;
}

export interface ClaimInvitationInput {
  readonly invitationId: InvitationId;
  readonly idempotencyKey: IdempotencyKey;
  readonly tokenHash: string;
  readonly memberId: MemberId;
  readonly displayName: string;
}

export interface ClaimInvitationResult {
  readonly invitation: Invitation;
  readonly member: Member;
}

export interface FamilyQuestRepository {
  listQuests(actor: AuthenticatedActor): Promise<readonly Quest[]>;
  getQuest(actor: AuthenticatedActor, questId: QuestId): Promise<Quest>;
  listQuestRevisions(
    actor: AuthenticatedActor,
    questId: QuestId,
  ): Promise<readonly QuestRevision[]>;
  listProgressEvents(
    actor: AuthenticatedActor,
    questId: QuestId,
  ): Promise<readonly ProgressEvent[]>;
  listMembers(actor: AuthenticatedActor): Promise<readonly Member[]>;
  listCharacters(actor: AuthenticatedActor): Promise<readonly Character[]>;
  listInvitations(actor: AuthenticatedActor): Promise<readonly Invitation[]>;
  createInvitation(
    actor: AuthenticatedActor,
    input: CreateInvitationInput,
  ): Promise<Invitation>;
  revokeInvitation(
    actor: AuthenticatedActor,
    input: RevokeInvitationInput,
  ): Promise<Invitation>;
  claimInvitation(
    identity: VerifiedIdentity,
    input: ClaimInvitationInput,
  ): Promise<ClaimInvitationResult>;
  resolveMemberByIdentity(identity: VerifiedIdentity): Promise<Member | null>;
  listAssets(actor: AuthenticatedActor): Promise<readonly AssetMetadata[]>;
  transitionQuest(
    actor: AuthenticatedActor,
    input: TransitionQuestInput,
  ): Promise<QuestMutationResult>;
}
