import { InjectionToken } from '@angular/core';
import {
  SYNTHETIC_FAMILY_QUESTS,
  SYNTHETIC_PREVIEW_ACTOR,
  SyntheticFamilyQuestRepository,
  type Quest as DomainQuest,
  type FamilyQuestRepository,
  type QuestStatus,
} from '@peterjokumsen/family-quest/domain';

export interface QuestSummary {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly status: QuestStatus;
}

export interface QuestRepository {
  listQuests(): Promise<readonly QuestSummary[]>;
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

  constructor(
    private readonly repository: FamilyQuestRepository = new SyntheticFamilyQuestRepository(),
  ) {}

  listQuests(): Promise<readonly QuestSummary[]> {
    this.questsPromise ??= this.repository
      .listQuests(SYNTHETIC_PREVIEW_ACTOR)
      .then((quests) => quests.map(toQuestSummary));
    return this.questsPromise;
  }
}
