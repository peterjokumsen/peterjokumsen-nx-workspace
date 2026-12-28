import type {
  AssetId,
  CharacterId,
  InvitationId,
  MemberId,
  ProgressEventId,
  QuestId,
  RevisionId,
} from './ids';

declare const isoDateTimeBrand: unique symbol;

export type IsoDateTime = string & {
  readonly [isoDateTimeBrand]: 'IsoDateTime';
};

declare const isoDateBrand: unique symbol;

export type IsoDate = string & {
  readonly [isoDateBrand]: 'IsoDate';
};

export const FAMILY_QUEST_SCHEMA_VERSION = 2 as const;
export const FAMILY_QUEST_SCHEMA_VERSIONS = [1, 2] as const;
export type FamilyQuestSchemaVersion =
  (typeof FAMILY_QUEST_SCHEMA_VERSIONS)[number];

export const QUEST_STATUSES = [
  'open',
  'in-progress',
  'completed',
  'disputed',
] as const;
export type QuestStatus = (typeof QUEST_STATUSES)[number];

export const MEMBER_ROLES = ['member', 'admin'] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

export const MEMBER_STATUSES = ['active', 'revoked'] as const;
export type MemberStatus = (typeof MEMBER_STATUSES)[number];

export const IDENTITY_PROVIDERS = ['github', 'microsoft-entra'] as const;
export type IdentityProvider = (typeof IDENTITY_PROVIDERS)[number];

export const INVITATION_STATUSES = ['pending', 'accepted', 'revoked'] as const;
export type InvitationStatus = (typeof INVITATION_STATUSES)[number];

export const ASSET_STORAGE_PROVIDERS = ['google-drive', 'synthetic'] as const;
export type AssetStorageProvider = (typeof ASSET_STORAGE_PROVIDERS)[number];

export const PROGRESS_EVENT_TYPES = [
  'started',
  'completed',
  'disputed',
  'dispute-resolved',
  'reopened',
] as const;
export type ProgressEventType = (typeof PROGRESS_EVENT_TYPES)[number];

export const DISPUTE_RESOLUTION_OUTCOMES = [
  'upheld-completion',
  'reopened',
] as const;
export type DisputeResolutionOutcome =
  (typeof DISPUTE_RESOLUTION_OUTCOMES)[number];

export interface Member {
  readonly id: MemberId;
  readonly displayName: string;
  readonly role: MemberRole;
  readonly status: MemberStatus;
  readonly createdAt: IsoDateTime;
  readonly updatedAt?: IsoDateTime;
  readonly identityProvider?: IdentityProvider;
  readonly identitySubject?: string;
}

export interface Character {
  readonly id: CharacterId;
  readonly memberId: MemberId | null;
  readonly name: string;
  readonly title: string;
  readonly characterClass?: string;
  readonly summary?: string;
  readonly signatureAbility?: string;
  readonly equipment?: string;
  readonly comicWeakness?: string;
  readonly visualContinuity?: string;
  readonly personalQuest?: string;
  readonly canonStatus?: string;
  readonly revision?: number;
  readonly updatedAt?: IsoDateTime;
  readonly sourceBlockId?: string;
}

export interface QuestCompletion {
  readonly completedByMemberId: MemberId;
  readonly completedAt: IsoDateTime;
  readonly note?: string;
}

export interface QuestDispute {
  readonly disputedByMemberId: MemberId;
  readonly disputedAt: IsoDateTime;
  readonly reason: string;
  readonly originalCompletion: QuestCompletion;
}

export interface QuestDisputeResolution {
  readonly resolvedByMemberId: MemberId;
  readonly resolvedAt: IsoDateTime;
  readonly reason: string;
  readonly outcome: DisputeResolutionOutcome;
}

export interface Quest {
  readonly id: QuestId;
  readonly title: string;
  readonly objective?: string;
  readonly description: string;
  readonly status: QuestStatus;
  readonly reward?: string;
  readonly dueDate?: IsoDate;
  readonly completedDate?: IsoDate;
  readonly completedByMemberId?: MemberId;
  readonly revision: number;
  readonly createdAt: IsoDateTime;
  readonly updatedAt: IsoDateTime;
  readonly createdByMemberId: MemberId;
  readonly sourceBlockId?: string;
  readonly sourceNote?: string;
  readonly completion: QuestCompletion | null;
  readonly completionHistory: readonly QuestCompletion[];
  readonly dispute: QuestDispute | null;
  readonly disputeResolution: QuestDisputeResolution | null;
}

export interface ProgressEvent {
  readonly id: ProgressEventId;
  readonly questId: QuestId;
  readonly revision: number;
  readonly type: ProgressEventType;
  readonly actorMemberId: MemberId;
  readonly occurredAt: IsoDateTime;
  readonly note?: string;
  readonly previousStatus?: QuestStatus;
  readonly newStatus?: QuestStatus;
  readonly reason?: string;
  readonly relatedEventId?: ProgressEventId;
  readonly sourceBlockId?: string;
}

export interface Invitation {
  readonly id: InvitationId;
  readonly recipientLabel?: string;
  readonly recipientIdentityProvider: IdentityProvider;
  readonly recipientIdentitySubject: string;
  readonly role: MemberRole;
  readonly tokenHash: string;
  readonly issuedByMemberId: MemberId;
  readonly issuedAt: IsoDateTime;
  readonly expiresAt: IsoDateTime;
  readonly status: InvitationStatus;
  readonly acceptedByMemberId?: MemberId;
  readonly claimedAt?: IsoDateTime;
  readonly revokedAt?: IsoDateTime;
}

export const EDITORIAL_REQUEST_STATUSES = [
  'pending',
  'processing',
  'completed',
  'failed',
  'cancelled',
] as const;
export type EditorialRequestStatus =
  (typeof EDITORIAL_REQUEST_STATUSES)[number];

export interface EditorialRequest {
  readonly id: string;
  readonly type: string;
  readonly payload: Record<string, unknown>;
  readonly requesterId: MemberId;
  readonly requestedAt: IsoDateTime;
  readonly targetEntityId?: string;
  readonly targetVersion?: number;
  readonly status: EditorialRequestStatus;
  readonly attemptId?: string;
  readonly attemptCount: number;
  readonly claimedAt?: IsoDateTime;
  readonly leaseUntil?: IsoDateTime;
  readonly resultReferences: readonly Record<string, unknown>[] | null;
  readonly errorSummary?: string;
  readonly updatedAt: IsoDateTime;
  readonly revision: number;
  readonly idempotencyKey: string;
  readonly processorId?: string;
}

export interface AssetMetadata {
  readonly id: AssetId;
  readonly questId: QuestId | null;
  readonly ownerMemberId: MemberId;
  readonly kind: 'image';
  readonly mediaType: string;
  readonly byteSize: number;
  readonly checksumSha256: string;
  readonly storageProvider: AssetStorageProvider;
  readonly storageKey: string;
  readonly visibility: 'private';
  readonly createdAt: IsoDateTime;
}

export const QUEST_REVISION_ACTIONS = [
  'initial',
  ...PROGRESS_EVENT_TYPES,
] as const;
export type QuestRevisionAction = (typeof QUEST_REVISION_ACTIONS)[number];

export interface QuestRevision {
  readonly id: RevisionId;
  readonly schemaVersion: FamilyQuestSchemaVersion;
  readonly questId: QuestId;
  readonly revision: number;
  readonly action: QuestRevisionAction;
  readonly actorMemberId: MemberId;
  readonly recordedAt: IsoDateTime;
  readonly snapshot: Quest;
  readonly reason?: string;
  readonly previousSnapshot?: Quest | null;
  readonly idempotencyKey?: string;
}

export const QUEST_ACTION_TYPES = [
  'start',
  'complete',
  'dispute',
  'resolve-dispute',
] as const;
export type QuestActionType = (typeof QUEST_ACTION_TYPES)[number];

export type QuestTransitionRequest =
  | { readonly type: 'start' }
  | { readonly type: 'complete'; readonly note?: string }
  | {
      readonly type: 'dispute';
      readonly reason: string;
    }
  | {
      readonly type: 'resolve-dispute';
      readonly reason: string;
      readonly outcome: DisputeResolutionOutcome;
    };

export type QuestAction =
  | {
      readonly type: 'start';
      readonly actorMemberId: MemberId;
      readonly occurredAt: IsoDateTime;
    }
  | {
      readonly type: 'complete';
      readonly actorMemberId: MemberId;
      readonly occurredAt: IsoDateTime;
      readonly note?: string;
    }
  | {
      readonly type: 'dispute';
      readonly actorMemberId: MemberId;
      readonly occurredAt: IsoDateTime;
      readonly reason: string;
    }
  | {
      readonly type: 'resolve-dispute';
      readonly actorMemberId: MemberId;
      readonly occurredAt: IsoDateTime;
      readonly reason: string;
      readonly outcome: DisputeResolutionOutcome;
    };

export interface Ability {
  readonly id: string;
  readonly characterId: CharacterId;
  readonly name: string;
  readonly description: string;
  readonly isUltimate: boolean;
  readonly isSignature: boolean;
  readonly sortOrder: number;
  readonly revision: number;
}

export interface QuestMilestone {
  readonly id: string;
  readonly questId: QuestId;
  readonly title: string;
  readonly description?: string;
  readonly dueDate?: IsoDate;
  readonly isCompleted: boolean;
  readonly sortOrder: number;
  readonly sourceBlockId?: string;
}

export interface Adventure {
  readonly id: string;
  readonly episode?: number;
  readonly title: string;
  readonly questId?: QuestId;
  readonly locationId?: string;
  readonly occurredDate?: IsoDate;
  readonly description?: string;
  readonly newCanon?: string;
  readonly xp?: number;
  readonly status: string;
  readonly revision: number;
  readonly updatedAt?: IsoDateTime;
  readonly sourceBlockId?: string;
}

export interface InventoryItem {
  readonly id: string;
  readonly name: string;
  readonly rarity?: string;
  readonly effect?: string;
  readonly characterId?: CharacterId;
  readonly revision: number;
  readonly sourceBlockId?: string;
}

export interface Location {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly status?: string;
  readonly questId?: QuestId;
  readonly revision: number;
  readonly sourceBlockId?: string;
}

export interface Villain {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly revision: number;
  readonly sourceBlockId?: string;
}

export const PROMPT_STYLES = ['rpg', 'cartoon', 'pixel'] as const;
export type PromptStyle = (typeof PROMPT_STYLES)[number];

export interface Prompt {
  readonly id: string;
  readonly name: string;
  readonly style: PromptStyle;
  readonly prompt: string;
  readonly sourceBlockId?: string;
}

export interface Campaign {
  readonly id: string;
  readonly title: string;
  readonly content: string;
  readonly revision: number;
  readonly sourceBlockId?: string;
}

export interface GuideBlock {
  readonly blockId: string;
  readonly sortOrder: number;
  readonly markdown: string;
  readonly sourcePage: string;
  readonly sourceSequence: number;
}

export interface MutationJournalEntry {
  readonly id: string;
  readonly operation: string;
  readonly actorId?: string;
  readonly occurredAt: IsoDateTime;
  readonly idempotencyKey?: string;
  readonly status?: string;
}
