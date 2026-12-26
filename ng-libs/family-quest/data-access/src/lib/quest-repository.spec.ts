import {
  SYNTHETIC_PREVIEW_ACTOR,
  SyntheticFamilyQuestRepository,
  type FamilyQuestRepository,
} from '@peterjokumsen/family-quest/domain';
import type {
  GuildProfile,
  GuildProfileRepository,
} from './guild-profile-repository';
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

  it('delegates guild profiles and parsed profile updates through the adapter', async () => {
    const repository = new SyntheticQuestRepository();

    const profiles = await repository.listGuildProfiles();
    expect(profiles.map((profile) => profile.member.displayName)).toEqual([
      'Robin',
      'Sage',
      'Rowan',
      'Casey',
    ]);
    const updated = await repository.updateProfile({
      displayName: 'Robin Updated',
      title: 'Guild Storyteller',
      expectedRevision: 1,
      idempotencyKey: 'adapter-profile-1',
    });
    expect(updated).toMatchObject({
      member: { id: 'member-robin', displayName: 'Robin Updated' },
      title: 'Guild Storyteller',
      revision: 2,
    });
    expect(await repository.listGuildProfiles()).toContainEqual(
      expect.objectContaining({
        member: expect.objectContaining({ displayName: 'Robin Updated' }),
        revision: 2,
      }),
    );
    await expect(
      repository.updateProfile({
        displayName: 'Invalid key',
        title: 'Guild Storyteller',
        expectedRevision: 2,
        idempotencyKey: 'x',
      }),
    ).rejects.toThrow(/idempotencyKey/);
  });

  it('delegates to an explicitly injected guild profile repository', async () => {
    const profile: GuildProfile = {
      member: {
        id: 'member-robin' as GuildProfile['member']['id'],
        displayName: 'Injected',
        role: 'admin',
        status: 'active',
        createdAt:
          '2026-01-01T00:00:00.000Z' as GuildProfile['member']['createdAt'],
      },
      title: 'Injected Title',
      revision: 4,
      character: null,
    };
    const guildRepository: GuildProfileRepository = {
      listProfiles: jest.fn().mockResolvedValue([profile]),
      updateProfile: jest.fn().mockResolvedValue(profile),
    };
    const repository = new SyntheticQuestRepository(
      new SyntheticFamilyQuestRepository(),
      guildRepository,
    );
    await expect(repository.listGuildProfiles()).resolves.toEqual([profile]);
    await expect(
      repository.updateProfile({
        displayName: 'Injected',
        title: 'Injected Title',
        expectedRevision: 4,
        idempotencyKey: 'adapter-profile-2',
      }),
    ).resolves.toEqual(profile);
    expect(guildRepository.listProfiles).toHaveBeenCalledWith(
      SYNTHETIC_PREVIEW_ACTOR,
    );
    expect(guildRepository.updateProfile).toHaveBeenCalledWith(
      SYNTHETIC_PREVIEW_ACTOR,
      expect.objectContaining({
        displayName: 'Injected',
        title: 'Injected Title',
        expectedRevision: 4,
        idempotencyKey: 'adapter-profile-2',
      }),
    );
  });
});
