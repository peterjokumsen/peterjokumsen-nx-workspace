import type {
  AssetId,
  CharacterId,
  InvitationId,
  MemberId,
  ProgressEventId,
  QuestId,
  RequestId,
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

export type RecordedTimestamp = IsoDateTime | IsoDate;

export const FAMILY_QUEST_SCHEMA_VERSION = 3 as const;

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

export const PROGRESS_EVENT_TYPES = [
  'started',
  'completed',
  'disputed',
  'dispute-resolved',
  'reopened',
  'imported-completion',
] as const;
export type ProgressEventType = (typeof PROGRESS_EVENT_TYPES)[number];

export const DISPUTE_RESOLUTION_OUTCOMES = [
  'upheld-completion',
  'reopened',
] as const;
export type DisputeResolutionOutcome =
  (typeof DISPUTE_RESOLUTION_OUTCOMES)[number];

export const REQUEST_STATUSES = [
  'pending',
  'processing',
  'completed',
  'failed',
  'cancelled',
] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

export const REQUEST_TYPES = [
  'quest.create',
  'content.edit',
  'content.revert',
  'quest.start',
  'quest.complete',
  'quest.dispute',
  'quest.resolve-dispute',
  'profile.edit',
] as const;
export type RequestType = (typeof REQUEST_TYPES)[number];

export const REQUEST_ENTITY_TYPES = ['quest', 'character'] as const;
export type RequestEntityType = (typeof REQUEST_ENTITY_TYPES)[number];

export const ASSET_PURPOSES = [
  'avatar',
  'cover',
  'comic',
  'background',
  'crest',
  'map',
  'card',
] as const;
export type AssetPurpose = (typeof ASSET_PURPOSES)[number];

export const ASSET_STYLES = [
  'rpg',
  'cartoon',
  'pixel',
  'pixel-art',
  'any',
] as const;
export type AssetStyle = (typeof ASSET_STYLES)[number];

export type AssetPresentationStyle = 'rpg' | 'cartoon' | 'pixel';

export const ASSET_THEMES = ['light', 'dark', 'any'] as const;
export type AssetTheme = (typeof ASSET_THEMES)[number];

export const PROMPT_STYLES = ['rpg', 'cartoon', 'pixel', 'pixel-art'] as const;
export type PromptStyle = (typeof PROMPT_STYLES)[number];

export interface Member {
  readonly id: MemberId;
  readonly displayName: string;
  readonly role: MemberRole;
  readonly status: MemberStatus;
  readonly createdAt?: IsoDateTime;
  readonly updatedAt?: IsoDateTime;
  readonly identityProviderSubject?: string;
  readonly identityProvider?: IdentityProvider;
  readonly identitySubject?: string;
}

export interface Character {
  readonly id: CharacterId;
  readonly memberId: MemberId | null;
  readonly name: string;
  readonly title?: string;
  readonly characterClass?: string;
  readonly summary?: string;
  readonly signatureAbility?: string;
  readonly equipment?: string;
  readonly comicWeakness?: string;
  readonly visualContinuity?: string;
  readonly personalQuest?: string;
  readonly canonStatus?: string;
  readonly revision?: number;
  readonly updatedAt?: RecordedTimestamp;
  readonly sourceBlockId?: string;
}

export interface Quest {
  readonly id: QuestId;
  readonly title: string;
  readonly objective?: string;
  readonly description?: string;
  readonly dueDate?: IsoDate;
  readonly status: QuestStatus;
  readonly reward?: string;
  readonly completedDate?: IsoDate;
  readonly completedByMemberId?: MemberId;
  readonly revision: number;
  readonly updatedAt: RecordedTimestamp;
  readonly sourceBlockId?: string;
  readonly sourceNote?: string;
}

export interface ProgressEvent {
  readonly id: ProgressEventId;
  readonly questId: QuestId;
  readonly revision?: number;
  readonly type: ProgressEventType;
  readonly actorMemberId?: MemberId;
  readonly occurredAt?: RecordedTimestamp;
  readonly previousStatus?: QuestStatus;
  readonly newStatus?: QuestStatus;
  readonly reason?: string;
  readonly relatedEventId?: ProgressEventId;
  readonly sourceBlockId?: string;
  readonly note?: string;
}

export interface Invitation {
  readonly id: InvitationId;
  readonly recipientLabel?: string;
  readonly recipientIdentityProvider?: IdentityProvider;
  readonly recipientIdentitySubject?: string;
  readonly role: MemberRole;
  readonly tokenHash: string;
  readonly issuedByMemberId?: MemberId;
  readonly issuedAt?: IsoDateTime;
  readonly expiresAt: IsoDateTime;
  readonly status: InvitationStatus;
  readonly acceptedByMemberId?: MemberId;
  readonly claimedAt?: IsoDateTime;
  readonly revokedAt?: IsoDateTime;
}

export interface RevisionRecord {
  readonly id: RevisionId;
  readonly entityType: string;
  readonly entityId: string;
  readonly actorId?: MemberId;
  readonly occurredAt?: IsoDateTime;
  readonly operation: string;
  readonly previousVersion?: number;
  readonly newVersion: number;
  readonly reason?: string;
  readonly idempotencyKey?: string;
  readonly schemaVersion?: number;
  readonly snapshot: Record<string, unknown> | null;
}

export type QuestRevision = RevisionRecord;

export interface AssetMetadata {
  readonly id: AssetId;
  readonly entityType?: string;
  readonly entityId?: string;
  readonly screen?: string;
  readonly purpose: AssetPurpose;
  readonly style: AssetStyle;
  readonly theme: AssetTheme;
  readonly driveFileId?: string;
  readonly version: number;
  readonly altText?: string;
  readonly sortOrder: number;
  readonly enabled: boolean;
  readonly fileName?: string;
  readonly folder?: string;
  readonly sourceBlockId?: string;
  readonly sourceReference?: string;
  readonly checksumSha256?: string;
}

export interface FamilyQuestRequest {
  readonly id: RequestId;
  readonly type: string;
  readonly payload: Record<string, unknown>;
  readonly requesterId: MemberId;
  readonly requestedAt: IsoDateTime;
  readonly targetEntityId?: string;
  readonly targetVersion?: number;
  readonly status: RequestStatus;
  readonly attemptId?: string;
  readonly attemptCount?: number;
  readonly claimedAt?: IsoDateTime;
  readonly leaseUntil?: IsoDateTime;
  readonly resultReferences: readonly Record<string, unknown>[] | null;
  readonly errorSummary?: string;
  readonly updatedAt?: IsoDateTime;
  readonly revision?: number;
  readonly idempotencyKey: string;
  readonly processorId?: string;
  readonly processedAt?: IsoDateTime;
}
