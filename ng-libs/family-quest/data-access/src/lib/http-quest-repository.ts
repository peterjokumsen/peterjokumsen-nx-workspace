import {
  AuthorizationError,
  type Character,
  type Quest as DomainQuest,
  type Member,
} from '@peterjokumsen/family-quest/domain';
import type { GuildProfile } from './guild-profile-repository';
import type {
  QuestRepository,
  QuestSummary,
  UpdateProfileRequest,
} from './quest-repository';

export type FamilyQuestFetch = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

interface QuestsResponse {
  readonly quests: readonly DomainQuest[];
}

interface GuildResponse {
  readonly members: readonly Member[];
  readonly characters: readonly Character[];
}

function toQuestSummary(quest: DomainQuest): QuestSummary {
  return {
    id: quest.id,
    title: quest.title,
    description: quest.description,
    status: quest.status,
  };
}

/**
 * Same-origin HTTP adapter for the explicit staging local development mode.
 * The browser never sends provider credentials; the loopback backend supplies
 * only authorized API responses.
 */
export class HttpQuestRepository implements QuestRepository {
  private readonly fetchImpl: FamilyQuestFetch;
  private readonly basePath: string;

  constructor(fetchImpl?: FamilyQuestFetch, basePath = '') {
    this.fetchImpl = fetchImpl ?? ((input, init) => fetch(input, init));
    this.basePath = basePath;
  }

  private async getJson<T>(path: string): Promise<T> {
    const response = await this.fetchImpl(`${this.basePath}${path}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
      cache: 'no-store',
    });
    if (!response.ok) {
      throw new Error(
        `Family Quest API request failed with status ${response.status}.`,
      );
    }
    return (await response.json()) as T;
  }

  async listQuests(): Promise<readonly QuestSummary[]> {
    const body = await this.getJson<QuestsResponse>('/api/quests');
    if (!Array.isArray(body.quests)) {
      throw new Error('Family Quest API returned an invalid quest list.');
    }
    return body.quests.map(toQuestSummary);
  }

  async listGuildProfiles(): Promise<readonly GuildProfile[]> {
    const body = await this.getJson<GuildResponse>('/api/guild');
    if (!Array.isArray(body.members) || !Array.isArray(body.characters)) {
      throw new Error('Family Quest API returned an invalid guild roster.');
    }
    return body.members.map((member) => {
      const character =
        body.characters.find((candidate) => candidate.memberId === member.id) ??
        null;
      return {
        member,
        title: character?.title ?? 'Guild Member',
        revision: 1,
        character,
      };
    });
  }

  updateProfile(request: UpdateProfileRequest): Promise<GuildProfile> {
    void request;
    return Promise.reject(
      new AuthorizationError(
        'Staging development is read-only; profile updates are disabled.',
      ),
    );
  }
}
