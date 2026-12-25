import {
  SYNTHETIC_PREVIEW_ACTOR,
  SyntheticFamilyQuestRepository,
  type FamilyQuestRepository,
} from '@peterjokumsen/family-quest/domain';
import { SYNTHETIC_QUESTS, SyntheticQuestRepository } from './quest-repository';

describe('SyntheticQuestRepository', () => {
  it('returns deterministic synthetic quests through the Angular adapter', async () => {
    const repository = new SyntheticQuestRepository();

    const first = await repository.listQuests();
    const second = await repository.listQuests();

    expect(first).toEqual(SYNTHETIC_QUESTS);
    expect(second).toBe(first);
    expect(first.map((quest) => quest.id)).toEqual([
      'quest-lantern-hollow',
      'quest-picnic-meadow',
      'quest-library-map',
    ]);
    expect(first.map((quest) => quest.status)).toEqual([
      'open',
      'in-progress',
      'completed',
    ]);
  });

  it('delegates to an injected framework-independent repository', async () => {
    const listQuests = jest.fn().mockResolvedValue([
      {
        id: 'quest-injected',
        title: 'Injected Quest',
        description: 'Synthetic contract sample.',
        status: 'disputed',
      },
    ]);
    const domainRepository = {
      listQuests,
    } as unknown as FamilyQuestRepository;
    const repository = new SyntheticQuestRepository(domainRepository);

    await expect(repository.listQuests()).resolves.toEqual([
      {
        id: 'quest-injected',
        title: 'Injected Quest',
        description: 'Synthetic contract sample.',
        status: 'disputed',
      },
    ]);
    expect(listQuests).toHaveBeenCalledWith(SYNTHETIC_PREVIEW_ACTOR);
    expect(listQuests).toHaveBeenCalledTimes(1);
  });

  it('uses the real deterministic repository by default', async () => {
    const repository = new SyntheticQuestRepository();
    const expected = await new SyntheticFamilyQuestRepository().listQuests(
      SYNTHETIC_PREVIEW_ACTOR,
    );
    await expect(repository.listQuests()).resolves.toEqual(
      expected.map((quest) => ({
        id: quest.id,
        title: quest.title,
        description: quest.description,
        status: quest.status,
      })),
    );
  });
});
