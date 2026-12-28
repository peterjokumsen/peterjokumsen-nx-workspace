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
  type FamilyQuestRequest,
  type IdentityProvider,
  type Invitation,
  type Member,
  type ProgressEvent,
  type Quest,
  type RevisionRecord,
} from './models';
import { parseIsoDate, parseIsoDateTime } from './validation';

const T0 = parseIsoDateTime('2026-01-01T00:00:00.000Z', 'fixture');
const T1 = parseIsoDateTime('2026-01-02T00:00:00.000Z', 'fixture');
const T2 = parseIsoDateTime('2026-01-03T00:00:00.000Z', 'fixture');
const T3 = parseIsoDateTime('2026-01-08T00:00:00.000Z', 'fixture');
const D3 = parseIsoDate('2026-01-03', 'fixture');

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
    identityProvider: 'github',
    identitySubject: 'synthetic-robin',
  },
  {
    id: memberSageId,
    displayName: 'Sage',
    role: 'admin',
    status: 'active',
    createdAt: T0,
    identityProvider: 'microsoft-entra',
    identitySubject: 'synthetic-sage',
  },
  {
    id: memberRowanId,
    displayName: 'Rowan',
    role: 'member',
    status: 'active',
    createdAt: T0,
    identityProvider: 'github',
    identitySubject: 'synthetic-rowan',
  },
  {
    id: memberCaseyId,
    displayName: 'Casey',
    role: 'member',
    status: 'revoked',
    createdAt: T0,
    identityProvider: 'github',
    identitySubject: 'synthetic-casey',
  },
];

export const SYNTHETIC_CHARACTERS: readonly Character[] = [
  {
    id: parseCharacterId('character-luna'),
    memberId: memberRobinId,
    name: 'Luna',
    title: 'Lantern Keeper',
    revision: 1,
    updatedAt: T0,
  },
  {
    id: parseCharacterId('character-bramble'),
    memberId: memberSageId,
    name: 'Bramble',
    title: 'Pathfinder',
    revision: 1,
    updatedAt: T0,
  },
  {
    id: parseCharacterId('character-clover'),
    memberId: memberRowanId,
    name: 'Clover',
    title: 'Storyteller',
    revision: 1,
    updatedAt: T0,
  },
];

export const SYNTHETIC_FAMILY_QUESTS: readonly Quest[] = [
  {
    id: parseQuestId('quest-lantern-hollow'),
    title: 'The Lantern of Ember Hollow',
    description: 'Gather stories and light the path to the old orchard.',
    status: 'open',
    revision: 1,
    updatedAt: T0,
  },
  {
    id: parseQuestId('quest-picnic-meadow'),
    title: 'Picnic in Clover Meadow',
    description: 'Pack a basket and share three favorite family memories.',
    status: 'in-progress',
    revision: 1,
    updatedAt: T1,
  },
  {
    id: parseQuestId('quest-library-map'),
    title: 'Map the Reading Nook',
    description: 'Sort the bookshelf and choose the next bedtime adventure.',
    status: 'completed',
    revision: 1,
    updatedAt: D3,
    completedDate: '2026-01-03' as Quest['completedDate'],
    completedByMemberId: memberSageId,
  },
];

function questSnapshot(quest: Quest): Record<string, unknown> {
  return { ...quest };
}

export const SYNTHETIC_QUEST_REVISIONS: readonly RevisionRecord[] = [
  {
    id: parseRevisionId('revision-quest-lantern-hollow-1'),
    entityType: 'quest',
    entityId: 'quest-lantern-hollow',
    actorId: memberRobinId,
    occurredAt: T0,
    operation: 'created',
    newVersion: 1,
    schemaVersion: FAMILY_QUEST_SCHEMA_VERSION,
    snapshot: questSnapshot(SYNTHETIC_FAMILY_QUESTS[0]),
  },
  {
    id: parseRevisionId('revision-quest-picnic-meadow-1'),
    entityType: 'quest',
    entityId: 'quest-picnic-meadow',
    actorId: memberSageId,
    occurredAt: T1,
    operation: 'started',
    newVersion: 1,
    schemaVersion: FAMILY_QUEST_SCHEMA_VERSION,
    snapshot: questSnapshot(SYNTHETIC_FAMILY_QUESTS[1]),
  },
  {
    id: parseRevisionId('revision-quest-library-map-1'),
    entityType: 'quest',
    entityId: 'quest-library-map',
    actorId: memberSageId,
    occurredAt: T2,
    operation: 'completed',
    newVersion: 1,
    schemaVersion: FAMILY_QUEST_SCHEMA_VERSION,
    snapshot: questSnapshot(SYNTHETIC_FAMILY_QUESTS[2]),
  },
  {
    id: parseRevisionId('revision-quest-library-map-legacy'),
    entityType: 'quest',
    entityId: 'quest-library-map',
    occurredAt: T1,
    operation: 'legacy-import',
    newVersion: 1,
    snapshot: null,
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
    previousStatus: 'open',
    newStatus: 'in-progress',
  },
  {
    id: parseProgressEventId('progress-quest-library-map-1'),
    questId: parseQuestId('quest-library-map'),
    revision: 1,
    type: 'completed',
    actorMemberId: memberSageId,
    occurredAt: T2,
    previousStatus: 'in-progress',
    newStatus: 'completed',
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
}[] = SYNTHETIC_MEMBERS.map((member) => ({
  memberId: member.id,
  provider: member.identityProvider as IdentityProvider,
  subject: member.identitySubject as string,
}));

export const SYNTHETIC_IDENTITIES_BY_MEMBER: Readonly<
  Record<MemberId, VerifiedIdentity>
> = Object.fromEntries(
  SYNTHETIC_IDENTITIES.map((entry) => [
    entry.memberId,
    { provider: entry.provider, subject: entry.subject },
  ]),
) as Record<MemberId, VerifiedIdentity>;

export const SYNTHETIC_ASSETS: readonly AssetMetadata[] = [
  {
    id: parseAssetId('asset-synthetic-map'),
    entityType: 'quest',
    entityId: 'quest-library-map',
    purpose: 'cover',
    style: 'rpg',
    theme: 'any',
    driveFileId: 'synthetic-drive-file-map',
    version: 1,
    altText: 'Synthetic map placeholder',
    sortOrder: 0,
    enabled: false,
    fileName: 'synthetic-map.png',
    folder: 'synthetic-assets',
    checksumSha256: 'b'.repeat(64),
  },
];

export const SYNTHETIC_REQUESTS: readonly FamilyQuestRequest[] = [];

export const SYNTHETIC_PREVIEW_ACTOR: AuthenticatedActor = {
  memberId: memberRobinId,
};

export const SYNTHETIC_MEMBER_ACTOR: AuthenticatedActor = {
  memberId: memberRowanId,
};

export const SYNTHETIC_REVOKED_ACTOR: AuthenticatedActor = {
  memberId: memberCaseyId,
};
