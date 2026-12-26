import {
  AuthorizationError,
  IdempotencyConflictError,
  NotFoundError,
  RevisionConflictError,
  SyntheticFamilyQuestRepository,
  assertPositiveInteger,
  assertText,
  parseIdempotencyKey,
  parseMemberId,
  type AuthenticatedActor,
  type Character,
  type FamilyQuestRepository,
  type IdempotencyKey,
  type Member,
  type MemberId,
} from '@peterjokumsen/family-quest/domain';

export interface GuildProfile {
  readonly member: Member;
  readonly title: string;
  readonly revision: number;
  readonly character: Character | null;
}

export interface UpdateGuildProfileInput {
  readonly memberId: MemberId;
  readonly expectedRevision: number;
  readonly idempotencyKey: IdempotencyKey;
  readonly displayName: string;
  readonly title: string;
}

export interface GuildProfileRepository {
  listProfiles(actor: AuthenticatedActor): Promise<readonly GuildProfile[]>;
  updateProfile(
    actor: AuthenticatedActor,
    input: UpdateGuildProfileInput,
  ): Promise<GuildProfile>;
}

interface ProfileOverride {
  readonly displayName: string;
  readonly title: string;
  readonly revision: number;
}

interface IdempotencyEntry {
  readonly fingerprint: string;
  readonly result: GuildProfile;
}

export class SyntheticGuildProfileRepository implements GuildProfileRepository {
  private readonly overrides = new Map<MemberId, ProfileOverride>();
  private readonly idempotency = new Map<string, IdempotencyEntry>();

  constructor(
    private readonly repository: FamilyQuestRepository = new SyntheticFamilyQuestRepository(),
  ) {}

  async listProfiles(
    actor: AuthenticatedActor,
  ): Promise<readonly GuildProfile[]> {
    const members = await this.repository.listMembers(actor);
    const characters = await this.repository.listCharacters(actor);
    return members.map((member) => this.buildProfile(member, characters));
  }

  async updateProfile(
    actor: AuthenticatedActor,
    input: UpdateGuildProfileInput,
  ): Promise<GuildProfile> {
    const memberId = parseMemberId(input.memberId);
    const expectedRevision = assertPositiveInteger(
      input.expectedRevision,
      'expectedRevision',
    );
    const idempotencyKey = parseIdempotencyKey(input.idempotencyKey);
    const displayName = assertText(
      input.displayName,
      'profile.displayName',
      1,
      80,
    ).trim();
    const title = assertText(input.title, 'profile.title', 1, 60).trim();
    const actorId = parseMemberId(actor.memberId);
    if (memberId !== actorId) {
      throw new AuthorizationError(
        'Members can only update their own guild profile.',
      );
    }
    const fingerprint = JSON.stringify({
      actorMemberId: actorId,
      memberId,
      expectedRevision,
      displayName,
      title,
    });
    const requestKey = `${actorId}:${idempotencyKey}`;
    const existing = this.idempotency.get(requestKey);
    if (existing !== undefined) {
      if (existing.fingerprint !== fingerprint) {
        throw new IdempotencyConflictError();
      }
      return existing.result;
    }

    const members = await this.repository.listMembers(actor);
    const characters = await this.repository.listCharacters(actor);
    const member = members.find((candidate) => candidate.id === memberId);
    if (member === undefined) {
      throw new NotFoundError('member', memberId);
    }
    const current = this.buildProfile(member, characters);
    if (current.revision !== expectedRevision) {
      throw new RevisionConflictError(
        memberId,
        expectedRevision,
        current.revision,
      );
    }
    const override: ProfileOverride = {
      displayName,
      title,
      revision: current.revision + 1,
    };
    this.overrides.set(memberId, override);
    const result = this.buildProfile(member, characters);
    this.idempotency.set(requestKey, { fingerprint, result });
    return result;
  }

  private buildProfile(
    member: Member,
    characters: readonly Character[],
  ): GuildProfile {
    const override = this.overrides.get(member.id);
    const character =
      characters.find((candidate) => candidate.memberId === member.id) ?? null;
    const displayName = override?.displayName ?? member.displayName;
    const title = override?.title ?? character?.title ?? 'Guild Member';
    const revision = override?.revision ?? 1;
    return {
      member: { ...member, displayName },
      title,
      revision,
      character,
    };
  }
}
