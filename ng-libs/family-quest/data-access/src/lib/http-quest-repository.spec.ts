import type {
  Character,
  Member,
  Quest,
} from '@peterjokumsen/family-quest/domain';
import { HttpQuestRepository } from './http-quest-repository';

const createdAt = '2026-01-10T00:00:00.000Z';
const robin: Member = {
  id: 'member-robin' as Member['id'],
  displayName: 'Robin',
  role: 'admin',
  status: 'active',
  createdAt: createdAt as Member['createdAt'],
  identityProvider: 'github',
  identitySubject: 'synthetic-robin',
};
const sage: Member = {
  id: 'member-sage' as Member['id'],
  displayName: 'Sage',
  role: 'member',
  status: 'active',
  createdAt: createdAt as Member['createdAt'],
};
const character: Character = {
  id: 'character-luna' as Character['id'],
  memberId: robin.id,
  name: 'Luna',
  title: 'Lantern Keeper',
};
const quest: Quest = {
  id: 'quest-lantern-hollow' as Quest['id'],
  title: 'The Lantern of Ember Hollow',
  description: 'Synthetic contract sample.',
  status: 'open',
  revision: 3,
  updatedAt: createdAt as Quest['updatedAt'],
};
const requestSummary = {
  id: 'request-1234567890abcdef',
  type: 'quest.start',
  payload: {},
  requesterId: 'member-robin',
  requestedAt: createdAt,
  targetEntityId: 'quest-lantern-hollow',
  status: 'pending',
  resultReferences: null,
};

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Map([['content-type', 'application/json']]),
    json: async () => body,
  } as unknown as Response;
}

describe('HttpQuestRepository', () => {
  it('loads quests, revisions, requests and guild profiles without credential headers', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse({ quests: [quest] }))
      .mockResolvedValueOnce(
        jsonResponse({
          revisions: [
            {
              id: 'revision-1',
              revision: 1,
              operation: 'created',
              revertible: true,
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ members: [robin, sage], characters: [character] }),
      )
      .mockResolvedValueOnce(jsonResponse({ requests: [requestSummary] }));
    const repository = new HttpQuestRepository(fetchImpl);

    await expect(repository.listQuests()).resolves.toEqual([
      {
        id: 'quest-lantern-hollow',
        title: 'The Lantern of Ember Hollow',
        description: 'Synthetic contract sample.',
        status: 'open',
        revision: 3,
        updatedAt: createdAt,
      },
    ]);
    expect(fetchImpl).toHaveBeenNthCalledWith(
      1,
      '/api/quests',
      expect.objectContaining({
        method: 'GET',
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
        cache: 'no-store',
      }),
    );
    await expect(
      repository.listQuestRevisions('quest-lantern-hollow'),
    ).resolves.toEqual([
      {
        id: 'revision-1',
        revision: 1,
        operation: 'created',
        revertible: true,
      },
    ]);
    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      '/api/quests/quest-lantern-hollow/revisions',
      expect.objectContaining({ method: 'GET' }),
    );
    await expect(repository.listGuildProfiles()).resolves.toEqual([
      {
        member: robin,
        title: 'Lantern Keeper',
        character,
      },
      {
        member: sage,
        title: 'Guild Member',
        character: null,
      },
    ]);
    await expect(repository.listRequests()).resolves.toEqual([requestSummary]);
    const init = fetchImpl.mock.calls[0][1] as RequestInit;
    expect(JSON.stringify(init)).not.toMatch(
      /authorization|GOOGLE|SERVICE_ACCOUNT|private_key|client_email/i,
    );
  });

  it('submits request bodies with same-origin no-store JSON requests', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValue(jsonResponse({ request: requestSummary }, 201));
    const repository = new HttpQuestRepository(
      fetchImpl,
      'http://127.0.0.1:4200',
    );
    await expect(
      repository.submitRequest({
        idempotencyKey: 'http-key-1',
        type: 'quest.start',
        targetEntityId: 'quest-lantern-hollow',
        payload: {},
      }),
    ).resolves.toEqual(requestSummary);
    expect(fetchImpl).toHaveBeenCalledWith(
      'http://127.0.0.1:4200/api/requests',
      expect.objectContaining({
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        credentials: 'same-origin',
        cache: 'no-store',
        body: JSON.stringify({
          idempotencyKey: 'http-key-1',
          type: 'quest.start',
          targetEntityId: 'quest-lantern-hollow',
          payload: {},
        }),
      }),
    );
  });

  it('fails closed on non-OK and malformed API responses', async () => {
    const unauthorized = new HttpQuestRepository(
      jest
        .fn()
        .mockResolvedValue(
          jsonResponse({ error: { code: 'unauthenticated' } }, 401),
        ),
    );
    await expect(unauthorized.listQuests()).rejects.toThrow(/status 401/);
    await expect(
      new HttpQuestRepository(
        jest.fn().mockResolvedValue(jsonResponse({ quests: 'not-an-array' })),
      ).listQuests(),
    ).rejects.toThrow(/invalid quest list/);
    await expect(
      new HttpQuestRepository(
        jest.fn().mockResolvedValue(jsonResponse({ quests: [{}] })),
      ).listQuests(),
    ).rejects.toThrow(/invalid quest list/);
    await expect(
      new HttpQuestRepository(
        jest.fn().mockResolvedValue(jsonResponse({ members: [] })),
      ).listGuildProfiles(),
    ).rejects.toThrow(/invalid guild roster/);
    await expect(
      new HttpQuestRepository(
        jest.fn().mockResolvedValue(jsonResponse({ requests: [{}] })),
      ).listRequests(),
    ).rejects.toThrow(/invalid request list/);
    await expect(
      new HttpQuestRepository(
        jest.fn().mockResolvedValue(jsonResponse({ revisions: [{}] })),
      ).listQuestRevisions('quest-one'),
    ).rejects.toThrow(/invalid revision list/);
    await expect(
      new HttpQuestRepository(
        jest.fn().mockResolvedValue(jsonResponse({ request: {} }, 201)),
      ).submitRequest({
        idempotencyKey: 'key-1',
        type: 'quest.start',
        payload: {},
      }),
    ).rejects.toThrow(/invalid request/);
  });

  it('preserves historical date-only timestamps and unprefixed content IDs in API responses', async () => {
    const productionQuest: Quest = {
      id: 'lantern-hollow' as Quest['id'],
      title: 'The Lantern of Ember Hollow',
      description: 'Synthetic production-shaped quest.',
      status: 'open',
      revision: 2,
      updatedAt: '2025-11-03' as Quest['updatedAt'],
    };
    const historicalQuest: Quest = {
      id: 'picnic-2' as Quest['id'],
      title: 'Picnic in Clover Meadow',
      objective: 'Pack a basket and share memories.',
      status: 'in-progress',
      revision: 1,
      updatedAt: '2025-11-04' as Quest['updatedAt'],
    };
    const fetchImpl = jest.fn().mockResolvedValue(
      jsonResponse({
        quests: [productionQuest, historicalQuest],
        members: [robin],
        characters: [
          {
            ...character,
            id: 'luna',
            updatedAt: '2025-11-02',
          },
        ],
        revisions: [
          {
            id: 'revision-lantern-hollow-1',
            entityType: 'quest',
            entityId: 'lantern-hollow',
            revision: 2,
            operation: 'imported',
            revertible: true,
          },
        ],
      }),
    );
    const repository = new HttpQuestRepository(fetchImpl);
    await expect(repository.listQuests()).resolves.toEqual([
      expect.objectContaining({
        id: 'lantern-hollow',
        updatedAt: '2025-11-03',
      }),
      expect.objectContaining({
        id: 'picnic-2',
        objective: 'Pack a basket and share memories.',
        updatedAt: '2025-11-04',
      }),
    ]);
    const guild = await repository.listGuildProfiles();
    expect(guild[0]?.character).toMatchObject({
      id: 'luna',
      updatedAt: '2025-11-02',
    });
  });
});
