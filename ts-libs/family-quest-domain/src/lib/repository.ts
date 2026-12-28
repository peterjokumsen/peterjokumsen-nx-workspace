import type { AuthenticatedActor } from './authorization';
import type { VerifiedIdentity } from './identity';
import type { InvitationId, MemberId, QuestId } from './ids';
import type {
  AssetMetadata,
  Character,
  FamilyQuestRequest,
  IdentityProvider,
  Invitation,
  Member,
  MemberRole,
  ProgressEvent,
  Quest,
  QuestRevision,
} from './models';

export interface CreateInvitationInput {
  readonly idempotencyKey: string;
  readonly recipientLabel: string;
  readonly recipientIdentityProvider: IdentityProvider;
  readonly recipientIdentitySubject: string;
  readonly role: MemberRole;
  readonly tokenHash: string;
  readonly expiresAt: string;
}

export interface RevokeInvitationInput {
  readonly invitationId: InvitationId;
  readonly idempotencyKey: string;
}

export interface ClaimInvitationInput {
  readonly invitationId: InvitationId;
  readonly idempotencyKey: string;
  readonly tokenHash: string;
  readonly memberId: MemberId;
  readonly displayName: string;
}

export interface ClaimInvitationResult {
  readonly invitation: Invitation;
  readonly member: Member;
}

export interface FamilyQuestContentRepository {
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
  listAssets(actor: AuthenticatedActor): Promise<readonly AssetMetadata[]>;
  resolveMemberByIdentity(identity: VerifiedIdentity): Promise<Member | null>;
}

export interface FamilyQuestRequestRepository {
  submitRequest(
    actor: AuthenticatedActor,
    input: unknown,
  ): Promise<FamilyQuestRequest>;
  listRequests(
    actor: AuthenticatedActor,
  ): Promise<readonly FamilyQuestRequest[]>;
}

export interface FamilyQuestIdentityRepository {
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
}

export interface FamilyQuestRepository
  extends FamilyQuestContentRepository,
    FamilyQuestRequestRepository,
    FamilyQuestIdentityRepository {}
