import { SYNTHETIC_QUESTS, SyntheticQuestRepository } from './quest-repository';

describe('SyntheticQuestRepository', () => {
  it('returns deterministic synthetic quests', async () => {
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
  });
});
