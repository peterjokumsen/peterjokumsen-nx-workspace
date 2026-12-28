import type {
  Character,
  Quest as DomainQuest,
  Member,
  RequestStatus,
} from '@peterjokumsen/family-quest/domain';
import {
  mapGuildProfiles,
  toQuestSummary,
  type GuildProfile,
  type QuestRepository,
  type QuestSummary,
  type RequestSummary,
  type RevisionSummary,
  type SubmitRequestInput,
} from './quest-repository';

export type FamilyQuestFetch = typeof fetch;

interface QuestsResponse {
  readonly quests: readonly DomainQuest[];
}

interface GuildResponse {
  readonly members: readonly Member[];
  readonly characters: readonly Character[];
}

interface RequestsResponse {
  readonly requests: readonly RequestSummary[];
}

interface RequestResponse {
  readonly request: RequestSummary;
}

interface RevisionsResponse {
  readonly revisions: readonly RevisionSummary[];
}

function validateArray<T>(value: unknown, label: string): readonly T[] {
  if (!Array.isArray(value)) {
    throw new TypeError(`Family Quest API returned an invalid ${label}.`);
  }
  return value as readonly T[];
}

function validateQuestSummaries(body: unknown): readonly QuestSummary[] {
  const response = body as Partial<QuestsResponse> | null;
  return validateArray<DomainQuest>(response?.quests, 'quest list').map(
    (quest) => {
      if (typeof quest.id !== 'string' || typeof quest.title !== 'string') {
        throw new TypeError('Family Quest API returned an invalid quest list.');
      }
      return toQuestSummary(quest);
    },
  );
}

function validateGuild(body: unknown): {
  readonly members: readonly Member[];
  readonly characters: readonly Character[];
} {
  const response = body as Partial<GuildResponse> | null;
  if (
    !Array.isArray(response?.members) ||
    !Array.isArray(response?.characters)
  ) {
    throw new TypeError('Family Quest API returned an invalid guild roster.');
  }
  return {
    members: response.members,
    characters: response.characters,
  };
}

function validateRequests(body: unknown): readonly RequestSummary[] {
  const response = body as Partial<RequestsResponse> | null;
  const requests = validateArray<RequestSummary>(
    response?.requests,
    'request list',
  );
  for (const request of requests) {
    if (
      typeof request?.id !== 'string' ||
      typeof request?.type !== 'string' ||
      typeof request?.status !== 'string'
    ) {
      throw new TypeError('Family Quest API returned an invalid request list.');
    }
  }
  return requests;
}

function validateRequest(body: unknown): RequestSummary {
  const response = body as Partial<RequestResponse> | null;
  const request = response?.request;
  if (
    typeof request?.id !== 'string' ||
    typeof request?.type !== 'string' ||
    typeof request?.status !== 'string'
  ) {
    throw new TypeError('Family Quest API returned an invalid request.');
  }
  return {
    ...request,
    status: request.status as RequestStatus,
  };
}

function validateRevisions(body: unknown): readonly RevisionSummary[] {
  const response = body as Partial<RevisionsResponse> | null;
  return validateArray<RevisionSummary>(
    response?.revisions,
    'revision list',
  ).map((revision) => {
    if (typeof revision?.id !== 'string') {
      throw new TypeError(
        'Family Quest API returned an invalid revision list.',
      );
    }
    return revision;
  });
}

/**
 * Same-origin HTTP adapter for live/staging modes. The browser never sends
 * provider credentials; the backend only accepts request submissions and never
 * mutates canonical content directly.
 */
export class HttpQuestRepository implements QuestRepository {
  private readonly fetchImpl: FamilyQuestFetch;
  private readonly basePath: string;

  constructor(fetchImpl?: FamilyQuestFetch, basePath = '') {
    this.fetchImpl = fetchImpl ?? ((input, init) => fetch(input, init));
    this.basePath = basePath;
  }

  private async requestJson(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<unknown> {
    const response = await this.fetchImpl(`${this.basePath}${path}`, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      credentials: 'same-origin',
      cache: 'no-store',
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      throw new Error(
        `Family Quest API request failed with status ${response.status}.`,
      );
    }
    return (await response.json()) as unknown;
  }

  async listQuests(): Promise<readonly QuestSummary[]> {
    return validateQuestSummaries(await this.requestJson('GET', '/api/quests'));
  }

  async listQuestRevisions(
    questId: string,
  ): Promise<readonly RevisionSummary[]> {
    return validateRevisions(
      await this.requestJson(
        'GET',
        `/api/quests/${encodeURIComponent(questId)}/revisions`,
      ),
    );
  }

  async listGuildProfiles(): Promise<readonly GuildProfile[]> {
    const guild = validateGuild(await this.requestJson('GET', '/api/guild'));
    return mapGuildProfiles(guild.members, guild.characters);
  }

  async listRequests(): Promise<readonly RequestSummary[]> {
    return validateRequests(await this.requestJson('GET', '/api/requests'));
  }

  async submitRequest(input: SubmitRequestInput): Promise<RequestSummary> {
    return validateRequest(
      await this.requestJson('POST', '/api/requests', input),
    );
  }
}
