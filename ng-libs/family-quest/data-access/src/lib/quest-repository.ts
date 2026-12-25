import { InjectionToken } from '@angular/core';

export type QuestStatus = 'available' | 'in-progress' | 'complete';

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

export const SYNTHETIC_QUESTS: readonly QuestSummary[] = [
  {
    id: 'quest-lantern-hollow',
    title: 'The Lantern of Ember Hollow',
    description: 'Gather stories and light the path to the old orchard.',
    status: 'available',
  },
  {
    id: 'quest-picnic-meadow',
    title: 'Picnic in Clover Meadow',
    description: 'Pack a basket and share three favorite family memories.',
    status: 'in-progress',
  },
  {
    id: 'quest-library-map',
    title: 'Map the Reading Nook',
    description: 'Sort the bookshelf and choose the next bedtime adventure.',
    status: 'complete',
  },
];

export class SyntheticQuestRepository implements QuestRepository {
  listQuests(): Promise<readonly QuestSummary[]> {
    return Promise.resolve(SYNTHETIC_QUESTS);
  }
}
