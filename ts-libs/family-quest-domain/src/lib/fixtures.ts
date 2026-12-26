import type { AuthenticatedActor } from './authorization';
import type { VerifiedIdentity } from './identity';
import {
  parseAssetId,
  parseCharacterId,
  parseInvitationId,
  parseMemberId,
  parseProgressEventId,
  parseQuestId,
  parseRevisionId,
  type MemberId,
} from './ids';
import {
  FAMILY_QUEST_SCHEMA_VERSION,
  type AssetMetadata,
  type Character,
  type IdentityProvider,
  type Invitation,
  type Member,
  type ProgressEvent,
  type Quest,
  type QuestRevision,
} from './models';
import { parseIsoDateTime } from './validation';

const T0 = parseIsoDateTime('2026-01-01T00:00:00.000Z', 'fixture');
const T1 = parseIsoDateTime('2026-01-02T00:00:00.000Z', 'fixture');
const T2 = parseIsoDateTime('2026-01-03T00:00:00.000Z', 'fixture');
const T3 = parseIsoDateTime('2026-01-08T00:00:00.000Z', 'fixture');

const memberRobinId = parseMemberId('member-robin');
const memberSageId = parseMemberId('member-sage');
const memberRowanId = parseMemberId('member-rowan');
const memberCaseyId = parseMemberId('member-casey');

export const SYNTHETIC_MEMBERS: readonly Member[] = [
  {
    id: memberRobinId,
    displayName: 'Robin',
    role: 'admin',
    status: 'active',
    createdAt: T0,
  },
  {
    id: memberSageId,
    displayName: 'Sage',
    role: 'admin',
    status: 'active',
    createdAt: T0,
  },
  {
    id: memberRowanId,
    displayName: 'Rowan',
    role: 'member',
    status: 'active',
    createdAt: T0,
  },
  {
    id: memberCaseyId,
    displayName: 'Casey',
    role: 'member',
    status: 'revoked',
    createdAt: T0,
  },
];

export const SYNTHETIC_CHARACTERS: readonly Character[] = [
  {
    id: parseCharacterId('character-luna'),
    memberId: memberRobinId,
    name: 'Luna',
    title: 'Lantern Keeper',
  },
  {
    id: parseCharacterId('character-bramble'),
    memberId: memberSageId,
    name: 'Bramble',
    title: 'Pathfinder',
  },
  {
    id: parseCharacterId('character-clover'),
    memberId: memberRowanId,
    name: 'Clover',
    title: 'Storyteller',
  },
];

const syntheticCompletion = {
  completedByMemberId: memberSageId,
  completedAt: T2,
  note: 'Completed with synthetic evidence.',
} as const;

export const SYNTHETIC_FAMILY_QUESTS: readonly Quest[] = [
  {
    id: parseQuestId('quest-lantern-hollow'),
    title: 'The Lantern of Ember Hollow',
    description: 'Gather stories and light the path to the old orchard.',
    status: 'open',
    revision: 1,
    createdAt: T0,
    updatedAt: T0,
    createdByMemberId: memberRobinId,
    completion: null,
    completionHistory: [],
    dispute: null,
    disputeResolution: null,
  },
  {
    id: parseQuestId('quest-picnic-meadow'),
    title: 'Picnic in Clover Meadow',
    description: 'Pack a basket and share three favorite family memories.',
    status: 'in-progress',
    revision: 1,
    createdAt: T0,
    updatedAt: T1,
    createdByMemberId: memberSageId,
    completion: null,
    completionHistory: [],
    dispute: null,
    disputeResolution: null,
  },
  {
    id: parseQuestId('quest-library-map'),
    title: 'Map the Reading Nook',
    description: 'Sort the bookshelf and choose the next bedtime adventure.',
    status: 'completed',
    revision: 1,
    createdAt: T0,
    updatedAt: T2,
    createdByMemberId: memberRowanId,
    completion: syntheticCompletion,
    completionHistory: [syntheticCompletion],
    dispute: null,
    disputeResolution: null,
  },
];

export const SYNTHETIC_QUEST_REVISIONS: readonly QuestRevision[] = [
  {
    id: parseRevisionId('revision-quest-lantern-hollow-1'),
    schemaVersion: FAMILY_QUEST_SCHEMA_VERSION,
    questId: parseQuestId('quest-lantern-hollow'),
    revision: 1,
    action: 'initial',
    actorMemberId: memberRobinId,
    recordedAt: T0,
    snapshot: SYNTHETIC_FAMILY_QUESTS[0],
  },
  {
    id: parseRevisionId('revision-quest-picnic-meadow-1'),
    schemaVersion: FAMILY_QUEST_SCHEMA_VERSION,
    questId: parseQuestId('quest-picnic-meadow'),
    revision: 1,
    action: 'initial',
    actorMemberId: memberSageId,
    recordedAt: T1,
    snapshot: SYNTHETIC_FAMILY_QUESTS[1],
  },
  {
    id: parseRevisionId('revision-quest-library-map-1'),
    schemaVersion: FAMILY_QUEST_SCHEMA_VERSION,
    questId: parseQuestId('quest-library-map'),
    revision: 1,
    action: 'initial',
    actorMemberId: memberRowanId,
    recordedAt: T2,
    snapshot: SYNTHETIC_FAMILY_QUESTS[2],
  },
];

export const SYNTHETIC_PROGRESS_EVENTS: readonly ProgressEvent[] = [
  {
    id: parseProgressEventId('progress-quest-picnic-meadow-1'),
    questId: parseQuestId('quest-picnic-meadow'),
    revision: 1,
    type: 'started',
    actorMemberId: memberSageId,
    occurredAt: T1,
  },
  {
    id: parseProgressEventId('progress-quest-library-map-1'),
    questId: parseQuestId('quest-library-map'),
    revision: 1,
    type: 'completed',
    actorMemberId: memberSageId,
    occurredAt: T2,
    note: 'Completed with synthetic evidence.',
  },
];

export const SYNTHETIC_INVITATIONS: readonly Invitation[] = [
  {
    id: parseInvitationId('invitation-synthetic-1'),
    recipientLabel: 'new-synthetic-member',
    recipientIdentityProvider: 'github',
    recipientIdentitySubject: 'synthetic-new-member',
    role: 'member',
    tokenHash: 'a'.repeat(64),
    issuedByMemberId: memberRobinId,
    issuedAt: T0,
    expiresAt: T3,
    status: 'pending',
  },
];

export const SYNTHETIC_IDENTITIES: readonly {
  readonly memberId: MemberId;
  readonly provider: IdentityProvider;
  readonly subject: string;
}[] = [
  {
    memberId: memberRobinId,
    provider: 'github',
    subject: 'synthetic-robin',
  },
  {
    memberId: memberSageId,
    provider: 'microsoft-entra',
    subject: 'synthetic-sage',
  },
  {
    memberId: memberRowanId,
    provider: 'github',
    subject: 'synthetic-rowan',
  },
  {
    memberId: memberCaseyId,
    provider: 'github',
    subject: 'synthetic-casey',
  },
];

export const SYNTHETIC_IDENTITIES_BY_MEMBER: Readonly<
  Record<MemberId, VerifiedIdentity>
> = {
  [memberRobinId]: { provider: 'github', subject: 'synthetic-robin' },
  [memberSageId]: {
    provider: 'microsoft-entra',
    subject: 'synthetic-sage',
  },
  [memberRowanId]: { provider: 'github', subject: 'synthetic-rowan' },
  [memberCaseyId]: { provider: 'github', subject: 'synthetic-casey' },
};

export const SYNTHETIC_ASSETS: readonly AssetMetadata[] = [
  {
    id: parseAssetId('asset-synthetic-map'),
    questId: parseQuestId('quest-library-map'),
    ownerMemberId: memberRowanId,
    kind: 'image',
    mediaType: 'image/png',
    byteSize: 1024,
    checksumSha256: 'b'.repeat(64),
    storageProvider: 'synthetic',
    storageKey: 'synthetic://assets/asset-synthetic-map',
    visibility: 'private',
    createdAt: T2,
  },
];

export const SYNTHETIC_PREVIEW_ACTOR: AuthenticatedActor = {
  memberId: memberRobinId,
};

export const SYNTHETIC_MEMBER_ACTOR: AuthenticatedActor = {
  memberId: memberRowanId,
};

export const SYNTHETIC_REVOKED_ACTOR: AuthenticatedActor = {
  memberId: memberCaseyId,
};
