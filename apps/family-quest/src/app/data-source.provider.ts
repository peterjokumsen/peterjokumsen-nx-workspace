import type { Provider } from '@angular/core';
import {
  FAMILY_QUEST_REPOSITORY,
  HttpQuestRepository,
  SyntheticQuestRepository,
} from '@peterjokumsen/family-quest/data-access';

export function createFamilyQuestDataSourceProvider(
  mode: 'synthetic' | 'http',
): Provider {
  return mode === 'http'
    ? {
        provide: FAMILY_QUEST_REPOSITORY,
        useFactory: () => new HttpQuestRepository(),
      }
    : {
        provide: FAMILY_QUEST_REPOSITORY,
        useFactory: () => new SyntheticQuestRepository(),
      };
}
