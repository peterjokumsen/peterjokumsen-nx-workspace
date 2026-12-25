import { InjectionToken } from '@angular/core';
import {
  SYNTHETIC_FAMILY_QUESTS,
  SYNTHETIC_PREVIEW_ACTOR,
  SyntheticFamilyQuestRepository,
  parseIdempotencyKey,
  parseMemberId,
  type Quest as DomainQuest,
  type FamilyQuestRepository,
  type QuestStatus,
} from '@peterjokumsen/family-quest/domain';
import {
  SyntheticGuildProfileRepository,
  type GuildProfile,
  type GuildProfileRepository,
} from './guild-profile-repository';

export interface QuestSummary {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly status: QuestStatus;
}

export interface UpdateProfileRequest {
  readonly displayName: string;
  readonly title: string;
  readonly expectedRevision: number;
  readonly idempotencyKey: string;
}

export interface QuestRepository {
  listQuests(): Promise<readonly QuestSummary[]>;
  listGuildProfiles(): Promise<readonly GuildProfile[]>;
  updateProfile(request: UpdateProfileRequest): Promise<GuildProfile>;
}

export const FAMILY_QUEST_REPOSITORY = new InjectionToken<QuestRepository>(
  'FAMILY_QUEST_REPOSITORY',
);

function toQuestSummary(quest: DomainQuest): QuestSummary {
  return {
    id: quest.id,
    title: quest.title,
    description: quest.description,
    status: quest.status,
  };
}

export const SYNTHETIC_QUESTS: readonly QuestSummary[] =
  SYNTHETIC_FAMILY_QUESTS.map(toQuestSummary);

/**
 * Angular adapter preserving the existing injection-token seam while delegating
 * to the framework-independent deterministic synthetic repository.
 */
export class SyntheticQuestRepository implements QuestRepository {
  private questsPromise?: Promise<readonly QuestSummary[]>;
  private readonly repository: FamilyQuestRepository;
  private readonly guildRepository: GuildProfileRepository;

  constructor(
    repository: FamilyQuestRepository = new SyntheticFamilyQuestRepository(),
    guildRepository?: GuildProfileRepository,
  ) {
    this.repository = repository;
    this.guildRepository =
      guildRepository ?? new SyntheticGuildProfileRepository(repository);
  }

  listQuests(): Promise<readonly QuestSummary[]> {
    this.questsPromise ??= this.repository
      .listQuests(SYNTHETIC_PREVIEW_ACTOR)
      .then((quests) => quests.map(toQuestSummary));
    return this.questsPromise;
  }

  listGuildProfiles(): Promise<readonly GuildProfile[]> {
    return this.guildRepository.listProfiles(SYNTHETIC_PREVIEW_ACTOR);
  }

  async updateProfile(request: UpdateProfileRequest): Promise<GuildProfile> {
    return this.guildRepository.updateProfile(SYNTHETIC_PREVIEW_ACTOR, {
      memberId: parseMemberId(SYNTHETIC_PREVIEW_ACTOR.memberId),
      expectedRevision: request.expectedRevision,
      idempotencyKey: parseIdempotencyKey(request.idempotencyKey),
      displayName: request.displayName,
      title: request.title,
    });
  }
}
