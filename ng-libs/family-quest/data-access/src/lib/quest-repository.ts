import { InjectionToken } from '@angular/core';
import {
  SYNTHETIC_FAMILY_QUESTS,
  SYNTHETIC_PREVIEW_ACTOR,
  SyntheticFamilyQuestRepository,
  SyntheticFamilyQuestState,
  assertValidFamilyQuestRequest,
  parseQuestId,
  type Character,
  type Quest as DomainQuest,
  type FamilyQuestRepository,
  type FamilyQuestRequest,
  type Member,
  type QuestStatus,
  type RequestStatus,
  type RevisionRecord,
} from '@peterjokumsen/family-quest/domain';

export interface QuestSummary {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly status: QuestStatus;
  readonly revision?: number;
  readonly objective?: string;
  readonly dueDate?: string;
  readonly reward?: string;
  readonly completedDate?: string;
  readonly completedByMemberId?: string;
  readonly updatedAt?: string;
}

export interface RequestSummary {
  readonly id: string;
  readonly type: string;
  readonly payload: Record<string, unknown>;
  readonly requesterId: string;
  readonly requestedAt: string;
  readonly targetEntityId?: string;
  readonly targetVersion?: number;
  readonly status: RequestStatus;
  readonly resultReferences: readonly Record<string, unknown>[] | null;
  readonly errorSummary?: string;
  readonly updatedAt?: string;
  readonly processedAt?: string;
  readonly processorId?: string;
}

export interface RevisionSummary {
  readonly id: string;
  readonly revision: number;
  readonly previousRevision?: number;
  readonly operation: string;
  readonly actorMemberId?: string;
  readonly recordedAt?: string;
  readonly reason?: string;
  readonly revertible: boolean;
}

export interface GuildProfile {
  readonly member: Member;
  readonly title: string;
  readonly character: Character | null;
}

export interface SubmitRequestInput {
  readonly idempotencyKey: string;
  readonly type: string;
  readonly targetEntityId?: string;
  readonly targetVersion?: number;
  readonly payload: Record<string, unknown>;
}

export interface QuestRepository {
  listQuests(): Promise<readonly QuestSummary[]>;
  listQuestRevisions(questId: string): Promise<readonly RevisionSummary[]>;
  listGuildProfiles(): Promise<readonly GuildProfile[]>;
  listRequests(): Promise<readonly RequestSummary[]>;
  submitRequest(input: SubmitRequestInput): Promise<RequestSummary>;
}

export interface RequestStorage {
  load(): readonly FamilyQuestRequest[];
  save(requests: readonly FamilyQuestRequest[]): void;
}

export const FAMILY_QUEST_REPOSITORY = new InjectionToken<QuestRepository>(
  'FAMILY_QUEST_REPOSITORY',
);

export const SYNTHETIC_REQUEST_STORAGE_KEY = 'family-quest.synthetic.requests';

export function toQuestSummary(quest: DomainQuest): QuestSummary {
  return {
    id: quest.id,
    title: quest.title,
    description: quest.description,
    status: quest.status,
    ...(quest.revision === undefined ? {} : { revision: quest.revision }),
    ...(quest.objective === undefined ? {} : { objective: quest.objective }),
    ...(quest.dueDate === undefined ? {} : { dueDate: quest.dueDate }),
    ...(quest.reward === undefined ? {} : { reward: quest.reward }),
    ...(quest.completedDate === undefined
      ? {}
      : { completedDate: quest.completedDate }),
    ...(quest.completedByMemberId === undefined
      ? {}
      : { completedByMemberId: quest.completedByMemberId }),
    ...(quest.updatedAt === undefined ? {} : { updatedAt: quest.updatedAt }),
  };
}

export function toRequestSummary(request: FamilyQuestRequest): RequestSummary {
  return {
    id: request.id,
    type: request.type,
    payload: request.payload,
    requesterId: request.requesterId,
    requestedAt: request.requestedAt,
    status: request.status,
    resultReferences: request.resultReferences,
    ...(request.targetEntityId === undefined
      ? {}
      : { targetEntityId: request.targetEntityId }),
    ...(request.targetVersion === undefined
      ? {}
      : { targetVersion: request.targetVersion }),
    ...(request.errorSummary === undefined
      ? {}
      : { errorSummary: request.errorSummary }),
    ...(request.updatedAt === undefined
      ? {}
      : { updatedAt: request.updatedAt }),
    ...(request.processedAt === undefined
      ? {}
      : { processedAt: request.processedAt }),
    ...(request.processorId === undefined
      ? {}
      : { processorId: request.processorId }),
  };
}

export function toRevisionSummary(revision: RevisionRecord): RevisionSummary {
  return {
    id: revision.id,
    revision: revision.newVersion,
    operation: revision.operation,
    revertible: revision.snapshot !== null,
    ...(revision.previousVersion === undefined
      ? {}
      : { previousRevision: revision.previousVersion }),
    ...(revision.actorId === undefined
      ? {}
      : { actorMemberId: revision.actorId }),
    ...(revision.occurredAt === undefined
      ? {}
      : { recordedAt: revision.occurredAt }),
    ...(revision.reason === undefined ? {} : { reason: revision.reason }),
  };
}

export function mapGuildProfiles(
  members: readonly Member[],
  characters: readonly Character[],
): readonly GuildProfile[] {
  return members.map((member) => {
    const character =
      characters.find((candidate) => candidate.memberId === member.id) ?? null;
    return {
      member,
      title: character?.title ?? 'Guild Member',
      character,
    };
  });
}

function createBrowserRequestStorage(): RequestStorage | undefined {
  try {
    if (typeof window === 'undefined' || window.localStorage === undefined) {
      return undefined;
    }
    return {
      load() {
        try {
          const raw = window.localStorage.getItem(
            SYNTHETIC_REQUEST_STORAGE_KEY,
          );
          if (raw === null) {
            return [];
          }
          const parsed = JSON.parse(raw) as unknown;
          if (!Array.isArray(parsed)) {
            return [];
          }
          const requests: FamilyQuestRequest[] = [];
          for (const entry of parsed) {
            try {
              const request = assertValidFamilyQuestRequest(entry);
              if (request.status !== 'completed') {
                requests.push(request);
              }
            } catch {
              // Ignore malformed synthetic storage entries.
            }
          }
          return requests;
        } catch {
          return [];
        }
      },
      save(requests) {
        const persisted = requests.filter(
          (request) => request.status !== 'completed',
        );
        window.localStorage.setItem(
          SYNTHETIC_REQUEST_STORAGE_KEY,
          JSON.stringify(persisted),
        );
      },
    };
  } catch {
    return undefined;
  }
}

export const SYNTHETIC_QUESTS: readonly QuestSummary[] =
  SYNTHETIC_FAMILY_QUESTS.map(toQuestSummary);

/**
 * Angular adapter preserving the injection-token seam while delegating to the
 * shared deterministic synthetic repository. Credential-free synthetic mode
 * keeps queued requests in localStorage so pending indicators survive reloads;
 * no private family data is persisted client-side.
 */
export class SyntheticQuestRepository implements QuestRepository {
  private readonly repository: FamilyQuestRepository;
  private readonly storage: RequestStorage | undefined;
  private requestSequence = 0;

  constructor(repository?: FamilyQuestRepository, storage?: RequestStorage) {
    if (repository !== undefined) {
      this.repository = repository;
      this.storage = undefined;
      return;
    }
    this.storage = storage ?? createBrowserRequestStorage();
    const loaded = this.storage?.load() ?? [];
    const state = new SyntheticFamilyQuestState({ requests: loaded });
    this.repository = new SyntheticFamilyQuestRepository(state);
  }

  async listQuests(): Promise<readonly QuestSummary[]> {
    const quests = await this.repository.listQuests(SYNTHETIC_PREVIEW_ACTOR);
    return quests.map(toQuestSummary);
  }

  async listQuestRevisions(
    questId: string,
  ): Promise<readonly RevisionSummary[]> {
    const revisions = await this.repository.listQuestRevisions(
      SYNTHETIC_PREVIEW_ACTOR,
      parseQuestId(questId),
    );
    return revisions.map(toRevisionSummary);
  }

  async listGuildProfiles(): Promise<readonly GuildProfile[]> {
    const [members, characters] = await Promise.all([
      this.repository.listMembers(SYNTHETIC_PREVIEW_ACTOR),
      this.repository.listCharacters(SYNTHETIC_PREVIEW_ACTOR),
    ]);
    return mapGuildProfiles(members, characters);
  }

  async listRequests(): Promise<readonly RequestSummary[]> {
    const requests = await this.repository.listRequests(
      SYNTHETIC_PREVIEW_ACTOR,
    );
    return requests.map(toRequestSummary);
  }

  async submitRequest(input: SubmitRequestInput): Promise<RequestSummary> {
    this.requestSequence += 1;
    const request = await this.repository.submitRequest(
      SYNTHETIC_PREVIEW_ACTOR,
      {
        ...input,
        idempotencyKey:
          input.idempotencyKey.trim() === ''
            ? `synthetic-request-${this.requestSequence}`
            : input.idempotencyKey,
      },
    );
    if (this.storage !== undefined) {
      try {
        this.storage.save(
          await this.repository.listRequests(SYNTHETIC_PREVIEW_ACTOR),
        );
      } catch {
        // Persistence failure must not hide the submitted request.
      }
    }
    return toRequestSummary(request);
  }
}
