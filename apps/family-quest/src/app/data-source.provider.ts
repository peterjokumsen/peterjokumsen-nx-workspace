import type { Provider } from '@angular/core';
import {
  FAMILY_QUEST_DATA_MODE,
  FAMILY_QUEST_REPOSITORY,
  HttpQuestRepository,
  SyntheticQuestRepository,
  type FamilyQuestDataMode,
} from '@peterjokumsen/family-quest/data-access';

export function createFamilyQuestDataSourceProvider(
  mode: FamilyQuestDataMode,
): Provider[] {
  return [
    {
      provide: FAMILY_QUEST_DATA_MODE,
      useValue: mode,
    },
    mode === 'http'
      ? {
          provide: FAMILY_QUEST_REPOSITORY,
          useFactory: () => new HttpQuestRepository(),
        }
      : {
          provide: FAMILY_QUEST_REPOSITORY,
          useFactory: () => new SyntheticQuestRepository(),
        },
  ];
}
