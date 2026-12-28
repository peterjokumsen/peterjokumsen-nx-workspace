import {
  AuthorizationError,
  parseIsoDateTime,
  type Character,
  type Member,
  type Quest,
} from '@peterjokumsen/family-quest/domain';
import { HttpQuestRepository } from './http-quest-repository';

const createdAt = parseIsoDateTime('2026-01-10T00:00:00.000Z');
const robin: Member = {
  id: 'member-robin' as Member['id'],
  displayName: 'Robin',
  role: 'admin',
  status: 'active',
  createdAt,
  identityProvider: 'github',
  identitySubject: 'synthetic-robin',
};
const sage: Member = {
  id: 'member-sage' as Member['id'],
  displayName: 'Sage',
  role: 'member',
  status: 'active',
  createdAt,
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
  revision: 1,
  createdAt,
  updatedAt: createdAt,
  createdByMemberId: robin.id,
  completion: null,
  completionHistory: [],
  dispute: null,
  disputeResolution: null,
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
  it('loads same-origin quests with no-store cache and no credential headers', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValue(jsonResponse({ quests: [quest] }));
    const repository = new HttpQuestRepository(fetchImpl);

    await expect(repository.listQuests()).resolves.toEqual([
      {
        id: 'quest-lantern-hollow',
        title: 'The Lantern of Ember Hollow',
        description: 'Synthetic contract sample.',
        status: 'open',
      },
    ]);
    expect(fetchImpl).toHaveBeenCalledWith(
      '/api/quests',
      expect.objectContaining({
        method: 'GET',
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
        cache: 'no-store',
      }),
    );
    const init = fetchImpl.mock.calls[0][1] as RequestInit;
    expect(JSON.stringify(init)).not.toMatch(
      /authorization|GOOGLE|SERVICE_ACCOUNT|private_key|client_email/i,
    );
  });

  it('maps guild members and linked characters without mutating data', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValue(
        jsonResponse({ members: [robin, sage], characters: [character] }),
      );
    const repository = new HttpQuestRepository(
      fetchImpl,
      'http://127.0.0.1:4200',
    );

    const profiles = await repository.listGuildProfiles();
    expect(fetchImpl).toHaveBeenCalledWith(
      'http://127.0.0.1:4200/api/guild',
      expect.objectContaining({
        cache: 'no-store',
        credentials: 'same-origin',
      }),
    );
    expect(profiles).toEqual([
      {
        member: robin,
        title: 'Lantern Keeper',
        revision: 1,
        character,
      },
      {
        member: sage,
        title: 'Guild Member',
        revision: 1,
        character: null,
      },
    ]);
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

    const malformed = new HttpQuestRepository(
      jest.fn().mockResolvedValue(jsonResponse({ quests: 'not-an-array' })),
    );
    await expect(malformed.listQuests()).rejects.toThrow(/invalid quest list/);

    const invalidGuild = new HttpQuestRepository(
      jest.fn().mockResolvedValue(jsonResponse({ members: [] })),
    );
    await expect(invalidGuild.listGuildProfiles()).rejects.toThrow(
      /invalid guild roster/,
    );
  });

  it('keeps staging profile updates read-only without network requests', async () => {
    const fetchImpl = jest.fn();
    const repository = new HttpQuestRepository(fetchImpl);

    await expect(
      repository.updateProfile({
        displayName: 'Changed',
        title: 'Changed Title',
        expectedRevision: 1,
        idempotencyKey: 'profile-update-1',
      }),
    ).rejects.toThrow(AuthorizationError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
