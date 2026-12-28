import {
  SYNTHETIC_PREVIEW_ACTOR,
  createSyntheticFamilyQuestEnvironment,
  parseIsoDateTime,
  type FamilyQuestRepository,
  type FamilyQuestRequest,
} from '@peterjokumsen/family-quest/domain';
import {
  SYNTHETIC_QUESTS,
  SYNTHETIC_REQUEST_STORAGE_KEY,
  SyntheticQuestRepository,
  resolveQuestDescription,
  toQuestSummary,
  toRequestSummary,
  type RequestStorage,
} from './quest-repository';

function createMemoryStorage(
  initial: readonly FamilyQuestRequest[] = [],
): RequestStorage {
  let saved: readonly FamilyQuestRequest[] = [...initial];
  return {
    load: () => saved,
    save: (requests) => {
      saved = [...requests];
    },
  };
}

describe('SyntheticQuestRepository', () => {
  it('returns deterministic synthetic quests, profiles and revisions', async () => {
    const repository = new SyntheticQuestRepository();
    const quests = await repository.listQuests();
    expect(quests).toEqual(SYNTHETIC_QUESTS);
    expect(quests.map((quest) => quest.id)).toEqual([
      'quest-lantern-hollow',
      'quest-picnic-meadow',
      'quest-library-map',
    ]);
    expect(quests[2]).toMatchObject({
      status: 'completed',
      completedByMemberId: 'member-sage',
      completedDate: '2026-01-03',
      updatedAt: '2026-01-03',
    });

    const profiles = await repository.listGuildProfiles();
    expect(profiles.map((profile) => profile.member.displayName)).toEqual([
      'Robin',
      'Sage',
      'Rowan',
      'Casey',
    ]);
    expect(profiles[0]).toEqual({
      member: expect.objectContaining({ id: 'member-robin' }),
      title: 'Lantern Keeper',
      character: expect.objectContaining({ id: 'character-luna' }),
    });

    const revisions = await repository.listQuestRevisions('quest-library-map');
    expect(revisions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'revision-quest-library-map-1',
          revertible: true,
        }),
        expect.objectContaining({
          id: 'revision-quest-library-map-legacy',
          revertible: false,
        }),
      ]),
    );
    await expect(repository.listRequests()).resolves.toEqual([]);
  });

  it('submits requests through the shared synthetic queue and persists pending rows for reload', async () => {
    const storage = createMemoryStorage();
    const first = new SyntheticQuestRepository(undefined, storage);
    const before = await first.listQuests();
    const submitted = await first.submitRequest({
      idempotencyKey: 'synthetic-profile-1',
      type: 'profile.edit',
      targetEntityId: 'member-robin',
      payload: { displayName: 'Robin Updated', title: 'Story Guide' },
    });
    expect(submitted).toMatchObject({
      status: 'pending',
      type: 'profile.edit',
      targetEntityId: 'member-robin',
    });
    await expect(first.listQuests()).resolves.toEqual(before);
    await expect(first.listRequests()).resolves.toEqual([submitted]);

    const reloaded = new SyntheticQuestRepository(undefined, storage);
    await expect(reloaded.listRequests()).resolves.toEqual([submitted]);
    await expect(
      reloaded.submitRequest({
        idempotencyKey: 'synthetic-profile-1',
        type: 'profile.edit',
        targetEntityId: 'member-robin',
        payload: { displayName: 'Robin Updated', title: 'Story Guide' },
      }),
    ).resolves.toEqual(submitted);
    expect(storage.load()).toHaveLength(1);
  });

  it('delegates to an injected repository and ignores storage failures', async () => {
    const listQuests = jest.fn().mockResolvedValue([
      {
        id: 'quest-injected',
        title: 'Injected Quest',
        description: 'Synthetic contract sample.',
        status: 'disputed',
        revision: 2,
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
        revision: 2,
      },
    ]);
    expect(listQuests).toHaveBeenCalledWith(SYNTHETIC_PREVIEW_ACTOR);

    const environment = createSyntheticFamilyQuestEnvironment();
    const brokenStorage: RequestStorage = {
      load: () => [],
      save: () => {
        throw new Error('storage full');
      },
    };
    const persistent = new SyntheticQuestRepository(undefined, brokenStorage);
    const request = await persistent.submitRequest({
      idempotencyKey: 'storage-failure-1',
      type: 'quest.start',
      targetEntityId: 'quest-lantern-hollow',
      payload: {},
    });
    expect(request.status).toBe('pending');
    expect(environment.repository).toBeDefined();

    const fallback = new SyntheticQuestRepository(environment.repository);
    await expect(
      fallback.submitRequest({
        idempotencyKey: ' ',
        type: 'quest.start',
        targetEntityId: 'quest-lantern-hollow',
        payload: {},
      }),
    ).resolves.toMatchObject({ status: 'pending' });
  });

  it('loads and saves synthetic pending requests safely through browser storage', async () => {
    window.localStorage.clear();
    window.localStorage.setItem(SYNTHETIC_REQUEST_STORAGE_KEY, '{bad json');
    const malformed = new SyntheticQuestRepository();
    await expect(malformed.listRequests()).resolves.toEqual([]);
    window.localStorage.setItem(
      SYNTHETIC_REQUEST_STORAGE_KEY,
      JSON.stringify({ not: 'array' }),
    );
    await expect(
      new SyntheticQuestRepository().listRequests(),
    ).resolves.toEqual([]);
    const pending: FamilyQuestRequest = {
      id: 'request-pending123456' as FamilyQuestRequest['id'],
      type: 'quest.start',
      payload: {},
      requesterId: 'member-robin' as FamilyQuestRequest['requesterId'],
      requestedAt: parseIsoDateTime('2026-01-01T00:00:00.000Z'),
      status: 'pending',
      resultReferences: null,
      idempotencyKey: 'key-1',
    };
    window.localStorage.setItem(
      SYNTHETIC_REQUEST_STORAGE_KEY,
      JSON.stringify([
        pending,
        { ...pending, id: 'request-completed', status: 'completed' },
        { invalid: true },
      ]),
    );
    const loaded = new SyntheticQuestRepository();
    const requests = await loaded.listRequests();
    expect(requests).toEqual([
      expect.objectContaining({ id: 'request-pending123456' }),
    ]);
    await loaded.submitRequest({
      idempotencyKey: 'key-2',
      type: 'quest.start',
      targetEntityId: 'quest-lantern-hollow',
      payload: {},
    });
    expect(
      JSON.parse(
        window.localStorage.getItem(SYNTHETIC_REQUEST_STORAGE_KEY) ?? '[]',
      ),
    ).toHaveLength(2);
    window.localStorage.removeItem(SYNTHETIC_REQUEST_STORAGE_KEY);
    await expect(
      new SyntheticQuestRepository().listRequests(),
    ).resolves.toEqual([]);
    expect(
      toQuestSummary({
        ...SYNTHETIC_QUESTS[0],
        id: SYNTHETIC_QUESTS[0].id as never,
        updatedAt: '2026-01-01T00:00:00.000Z',
      } as never),
    ).toMatchObject({ updatedAt: '2026-01-01T00:00:00.000Z' });
    expect(
      toRequestSummary({
        ...pending,
        targetEntityId: 'quest-lantern-hollow',
        targetVersion: 1,
        errorSummary: 'none',
        updatedAt: pending.requestedAt,
        processedAt: pending.requestedAt,
        processorId: 'processor',
      }),
    ).toMatchObject({ targetVersion: 1, processorId: 'processor' });
  });

  it('uses the objective as a display fallback when a historical quest has no description', () => {
    const summary = toQuestSummary({
      id: 'historic-quest' as QuestSummary['id'],
      title: 'Historic Quest',
      objective: 'Preserved objective.',
      status: 'open',
      revision: 1,
      updatedAt: '2025-11-03' as QuestSummary['updatedAt'],
    });
    expect(summary).not.toHaveProperty('description');
    expect(summary.objective).toBe('Preserved objective.');
    expect(resolveQuestDescription(summary)).toBe('Preserved objective.');
    expect(
      resolveQuestDescription({
        description: 'Current description.',
        objective: 'Objective fallback.',
      }),
    ).toBe('Current description.');
    expect(resolveQuestDescription({})).toBe('');
  });
});
