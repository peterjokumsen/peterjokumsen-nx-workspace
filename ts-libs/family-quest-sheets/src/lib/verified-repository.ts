import type {
  AssetMetadata,
  AuthenticatedActor,
  Character,
  ClaimInvitationInput,
  ClaimInvitationResult,
  CreateInvitationInput,
  FamilyQuestRepository,
  Invitation,
  Member,
  ProgressEvent,
  Quest,
  QuestId,
  QuestMutationResult,
  QuestRevision,
  RevokeInvitationInput,
  TransitionQuestInput,
  VerifiedIdentity,
} from '@peterjokumsen/family-quest/domain';
import {
  FamilyQuestRuntimeConfigurationError,
  type FamilyQuestRuntimeIdentity,
  type FamilyQuestRuntimeVerifier,
} from './runtime-verification';

export interface RuntimeBoundFamilyQuestRepository
  extends FamilyQuestRepository {
  readonly runtimeIdentity: FamilyQuestRuntimeIdentity;
}

function repositoryIdentity(
  repository: FamilyQuestRepository,
): FamilyQuestRuntimeIdentity | undefined {
  const candidate = repository as FamilyQuestRepository & {
    readonly runtimeIdentity?: FamilyQuestRuntimeIdentity;
    readonly environment?: unknown;
    readonly spreadsheetId?: unknown;
  };
  if (candidate.runtimeIdentity !== undefined) {
    return candidate.runtimeIdentity;
  }
  if (
    (candidate.environment === 'staging' ||
      candidate.environment === 'production') &&
    typeof candidate.spreadsheetId === 'string'
  ) {
    return {
      environment: candidate.environment,
      spreadsheetId: candidate.spreadsheetId,
    };
  }
  return undefined;
}

function assertRuntimeBinding(
  repository: FamilyQuestRepository,
  verifier: FamilyQuestRuntimeVerifier,
): void {
  const verifierIdentity = verifier.identity;
  if (
    verifierIdentity === undefined ||
    (verifierIdentity.environment !== 'staging' &&
      verifierIdentity.environment !== 'production') ||
    typeof verifierIdentity.spreadsheetId !== 'string' ||
    verifierIdentity.spreadsheetId === ''
  ) {
    throw new FamilyQuestRuntimeConfigurationError();
  }
  const boundIdentity = repositoryIdentity(repository);
  if (boundIdentity === undefined) {
    throw new FamilyQuestRuntimeConfigurationError();
  }
  if (
    boundIdentity.environment !== verifierIdentity.environment ||
    boundIdentity.spreadsheetId !== verifierIdentity.spreadsheetId
  ) {
    throw new FamilyQuestRuntimeConfigurationError();
  }
}

export class VerifiedFamilyQuestRepository implements FamilyQuestRepository {
  constructor(
    private readonly repository: FamilyQuestRepository,
    private readonly verifier: FamilyQuestRuntimeVerifier,
  ) {
    assertRuntimeBinding(repository, verifier);
  }

  private async read<T>(operation: () => Promise<T>): Promise<T> {
    await this.verifier.verify();
    return operation();
  }

  private async write<T>(operation: () => Promise<T>): Promise<T> {
    await this.verifier.verify();
    this.verifier.invalidate();
    try {
      const result = await operation();
      await this.verifier.verifyAfterWrite();
      return result;
    } catch (error) {
      this.verifier.invalidate();
      throw error;
    }
  }

  listQuests(actor: AuthenticatedActor): Promise<readonly Quest[]> {
    return this.read(() => this.repository.listQuests(actor));
  }

  getQuest(actor: AuthenticatedActor, questId: QuestId): Promise<Quest> {
    return this.read(() => this.repository.getQuest(actor, questId));
  }

  listQuestRevisions(
    actor: AuthenticatedActor,
    questId: QuestId,
  ): Promise<readonly QuestRevision[]> {
    return this.read(() => this.repository.listQuestRevisions(actor, questId));
  }

  listProgressEvents(
    actor: AuthenticatedActor,
    questId: QuestId,
  ): Promise<readonly ProgressEvent[]> {
    return this.read(() => this.repository.listProgressEvents(actor, questId));
  }

  listMembers(actor: AuthenticatedActor): Promise<readonly Member[]> {
    return this.read(() => this.repository.listMembers(actor));
  }

  listCharacters(actor: AuthenticatedActor): Promise<readonly Character[]> {
    return this.read(() => this.repository.listCharacters(actor));
  }

  listInvitations(actor: AuthenticatedActor): Promise<readonly Invitation[]> {
    return this.read(() => this.repository.listInvitations(actor));
  }

  createInvitation(
    actor: AuthenticatedActor,
    input: CreateInvitationInput,
  ): Promise<Invitation> {
    return this.write(() => this.repository.createInvitation(actor, input));
  }

  revokeInvitation(
    actor: AuthenticatedActor,
    input: RevokeInvitationInput,
  ): Promise<Invitation> {
    return this.write(() => this.repository.revokeInvitation(actor, input));
  }

  claimInvitation(
    identity: VerifiedIdentity,
    input: ClaimInvitationInput,
  ): Promise<ClaimInvitationResult> {
    return this.write(() => this.repository.claimInvitation(identity, input));
  }

  resolveMemberByIdentity(identity: VerifiedIdentity): Promise<Member | null> {
    return this.read(() => this.repository.resolveMemberByIdentity(identity));
  }

  listAssets(actor: AuthenticatedActor): Promise<readonly AssetMetadata[]> {
    return this.read(() => this.repository.listAssets(actor));
  }

  transitionQuest(
    actor: AuthenticatedActor,
    input: TransitionQuestInput,
  ): Promise<QuestMutationResult> {
    return this.write(() => this.repository.transitionQuest(actor, input));
  }
}

export function createVerifiedFamilyQuestRepository(
  repository: FamilyQuestRepository,
  verifier: FamilyQuestRuntimeVerifier,
): FamilyQuestRepository {
  return new VerifiedFamilyQuestRepository(repository, verifier);
}
