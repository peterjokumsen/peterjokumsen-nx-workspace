import {
  DomainValidationError,
  assertValidQuestRevision,
  type Ability,
  type Adventure,
  type Campaign,
  type Character,
  type EditorialRequest,
  type GuideBlock,
  type InventoryItem,
  type Invitation,
  type Location,
  type MemberId,
  type ProgressEvent,
  type Prompt,
  type Quest,
  type QuestMilestone,
  type VerifiedIdentity,
  type Villain,
} from '@peterjokumsen/family-quest/domain';
import type {
  AssetRecordV2,
  DurableRequestRecord,
  RevisionRecordV2,
  StoredMember,
} from './rows';
import type { FamilyQuestV2SheetName } from './schema';

type DecodedTables = Readonly<
  Record<FamilyQuestV2SheetName, readonly unknown[]>
>;

type EntityIdMap = Readonly<Record<string, ReadonlySet<string>>>;

interface EntityIndex {
  readonly memberIds: ReadonlySet<string>;
  readonly entityIds: EntityIdMap;
}

function fail(message: string, field: string): never {
  throw new DomainValidationError(message, { field });
}

function assertMemberExists(
  memberIds: ReadonlySet<string>,
  memberId: MemberId | null | undefined,
  field: string,
): void {
  if (memberId !== null && memberId !== undefined && !memberIds.has(memberId)) {
    fail('Referenced member does not exist.', field);
  }
}

const SUPPORTED_IMAGE_TYPES: Readonly<Record<string, readonly string[]>> = {
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/webp': ['.webp'],
  'image/gif': ['.gif'],
};

function idsOf(values: readonly { readonly id: string }[]): Set<string> {
  return new Set(values.map((value) => value.id));
}

function buildEntityIndex(rawTables: DecodedTables): EntityIndex {
  const members = rawTables.Members as readonly StoredMember[];
  const characters = rawTables.Characters as readonly Character[];
  const abilities = rawTables.Abilities as readonly Ability[];
  const quests = rawTables.Quests as readonly Quest[];
  const progress = rawTables.QuestProgress as readonly ProgressEvent[];
  const milestones = rawTables.QuestMilestones as readonly QuestMilestone[];
  const adventures = rawTables.Adventures as readonly Adventure[];
  const inventory = rawTables.Inventory as readonly InventoryItem[];
  const locations = rawTables.Locations as readonly Location[];
  const villains = rawTables.Villains as readonly Villain[];
  const prompts = rawTables.Prompts as readonly Prompt[];
  const campaigns = rawTables.Campaign as readonly Campaign[];
  const invitations = rawTables.Invitations as readonly Invitation[];
  const revisions = rawTables.Revisions as readonly RevisionRecordV2[];
  const requests = rawTables.Requests as readonly EditorialRequest[];
  const assets = rawTables.Assets as readonly AssetRecordV2[];
  const guideBlocks = rawTables.GuideBlocks as readonly GuideBlock[];

  const memberIds = new Set<string>(members.map((member) => member.member.id));
  const characterIds = idsOf(characters);
  const abilityIds = idsOf(abilities);
  const questIds = idsOf(quests);
  const progressIds = idsOf(progress);
  const milestoneIds = idsOf(milestones);
  const adventureIds = idsOf(adventures);
  const inventoryIds = idsOf(inventory);
  const locationIds = idsOf(locations);
  const villainIds = idsOf(villains);
  const promptIds = idsOf(prompts);
  const campaignIds = idsOf(campaigns);
  const invitationIds = idsOf(invitations);
  const revisionIds = idsOf(revisions);
  const requestIds = idsOf(requests);
  const assetIds = idsOf(assets);
  const guideBlockIds = new Set(guideBlocks.map((item) => item.blockId));
  return {
    memberIds,
    entityIds: {
      quest: questIds,
      character: characterIds,
      member: memberIds,
      invitation: invitationIds,
      asset: assetIds,
      ability: abilityIds,
      milestone: milestoneIds,
      adventure: adventureIds,
      item: inventoryIds,
      inventory: inventoryIds,
      location: locationIds,
      villain: villainIds,
      prompt: promptIds,
      campaign: campaignIds,
      guideBlock: guideBlockIds,
      request: requestIds,
      progress: progressIds,
      revision: revisionIds,
    },
  };
}

function validateMemberBindings(members: readonly StoredMember[]): void {
  const identityBindings = new Set<string>();
  for (const stored of members) {
    const identity: VerifiedIdentity = stored.identity;
    const key = `${identity.provider}:${identity.subject}`;
    if (identityBindings.has(key)) {
      fail(
        'Member identity bindings must be unique.',
        'Members.identityProvider',
      );
    }
    identityBindings.add(key);
  }
}

function validateCharacterRefs(
  characters: readonly Character[],
  index: EntityIndex,
): void {
  for (const character of characters) {
    assertMemberExists(
      index.memberIds,
      character.memberId,
      'Characters.memberId',
    );
  }
}

function validateAbilityRefs(
  abilities: readonly Ability[],
  index: EntityIndex,
): void {
  const characterIds = index.entityIds['character'] as ReadonlySet<string>;
  for (const ability of abilities) {
    if (!characterIds.has(ability.characterId)) {
      fail(
        'Ability characterId references a missing character.',
        'Abilities.characterId',
      );
    }
  }
}

function validateQuestCompletionMembers(
  quest: Quest,
  memberIds: ReadonlySet<string>,
): void {
  assertMemberExists(
    memberIds,
    quest.completion?.completedByMemberId,
    'Quests.completion.completedByMemberId',
  );
  quest.completionHistory.forEach((entry, index) => {
    assertMemberExists(
      memberIds,
      entry.completedByMemberId,
      `Quests.completionHistory[${index}].completedByMemberId`,
    );
  });
  if (quest.dispute !== null) {
    assertMemberExists(
      memberIds,
      quest.dispute.disputedByMemberId,
      'Quests.dispute.disputedByMemberId',
    );
    assertMemberExists(
      memberIds,
      quest.dispute.originalCompletion.completedByMemberId,
      'Quests.dispute.originalCompletion.completedByMemberId',
    );
  }
  if (quest.disputeResolution !== null) {
    assertMemberExists(
      memberIds,
      quest.disputeResolution.resolvedByMemberId,
      'Quests.disputeResolution.resolvedByMemberId',
    );
  }
}

function validateQuestRefs(quests: readonly Quest[], index: EntityIndex): void {
  for (const quest of quests) {
    assertMemberExists(
      index.memberIds,
      quest.createdByMemberId,
      'Quests.createdByMemberId',
    );
    assertMemberExists(
      index.memberIds,
      quest.completedByMemberId,
      'Quests.completedByMemberId',
    );
    validateQuestCompletionMembers(quest, index.memberIds);
  }
}

function validateProgressRefs(
  progress: readonly ProgressEvent[],
  index: EntityIndex,
): void {
  const questIds = index.entityIds['quest'] as ReadonlySet<string>;
  const progressById = new Map(
    progress.map((event) => [event.id as string, event]),
  );
  for (const event of progress) {
    if (!questIds.has(event.questId)) {
      fail(
        'QuestProgress questId references a missing quest.',
        'QuestProgress.questId',
      );
    }
    assertMemberExists(
      index.memberIds,
      event.actorMemberId,
      'QuestProgress.actorId',
    );
    if (event.relatedEventId !== undefined) {
      const related = progressById.get(event.relatedEventId);
      if (related === undefined) {
        fail(
          'QuestProgress relatedEventId references a missing event.',
          'QuestProgress.relatedEventId',
        );
      }
      if (related.questId !== event.questId) {
        fail(
          'QuestProgress relatedEventId references an event for a different quest.',
          'QuestProgress.relatedEventId',
        );
      }
    }
  }
}

function validateMilestoneRefs(
  milestones: readonly QuestMilestone[],
  index: EntityIndex,
): void {
  const questIds = index.entityIds['quest'] as ReadonlySet<string>;
  for (const milestone of milestones) {
    if (!questIds.has(milestone.questId)) {
      fail(
        'QuestMilestone questId references a missing quest.',
        'QuestMilestones.questId',
      );
    }
  }
}

function validateAdventureRefs(
  adventures: readonly Adventure[],
  index: EntityIndex,
): void {
  const questIds = index.entityIds['quest'] as ReadonlySet<string>;
  const locationIds = index.entityIds['location'] as ReadonlySet<string>;
  for (const adventure of adventures) {
    if (adventure.questId !== undefined && !questIds.has(adventure.questId)) {
      fail(
        'Adventure questId references a missing quest.',
        'Adventures.questId',
      );
    }
    if (
      adventure.locationId !== undefined &&
      !locationIds.has(adventure.locationId)
    ) {
      fail(
        'Adventure locationId references a missing location.',
        'Adventures.locationId',
      );
    }
  }
}

function validateInventoryRefs(
  inventory: readonly InventoryItem[],
  index: EntityIndex,
): void {
  const characterIds = index.entityIds['character'] as ReadonlySet<string>;
  for (const item of inventory) {
    if (item.characterId !== undefined && !characterIds.has(item.characterId)) {
      fail(
        'Inventory characterId references a missing character.',
        'Inventory.characterId',
      );
    }
  }
}

function validateLocationRefs(
  locations: readonly Location[],
  index: EntityIndex,
): void {
  const questIds = index.entityIds['quest'] as ReadonlySet<string>;
  for (const location of locations) {
    if (location.questId !== undefined && !questIds.has(location.questId)) {
      fail('Location questId references a missing quest.', 'Locations.questId');
    }
  }
}

function validateInvitationRefs(
  invitations: readonly Invitation[],
  storedMembers: readonly StoredMember[],
  index: EntityIndex,
): void {
  const membersById = new Map(
    storedMembers.map((stored) => [stored.member.id as string, stored]),
  );
  for (const invitation of invitations) {
    assertMemberExists(
      index.memberIds,
      invitation.issuedByMemberId,
      'Invitations.issuerId',
    );
    assertMemberExists(
      index.memberIds,
      invitation.acceptedByMemberId,
      'Invitations.claimedBy',
    );
    if (invitation.status === 'accepted') {
      if (invitation.acceptedByMemberId === undefined) {
        fail(
          'Accepted invitations require a claiming member.',
          'Invitations.claimedBy',
        );
      }
      const claimingMember = membersById.get(invitation.acceptedByMemberId);
      if (
        claimingMember === undefined ||
        claimingMember.identity.provider !==
          invitation.recipientIdentityProvider ||
        claimingMember.identity.subject !== invitation.recipientIdentitySubject
      ) {
        fail(
          'Accepted invitation recipient identity must match the claiming member identity.',
          'Invitations.recipientIdentitySubject',
        );
      }
    } else if (invitation.acceptedByMemberId !== undefined) {
      fail(
        'Only accepted invitations may have a claiming member.',
        'Invitations.claimedBy',
      );
    }
  }
}

function validateInvitationUniqueness(
  invitations: readonly Invitation[],
): void {
  const pendingIdentities = new Set<string>();
  const tokenHashes = new Set<string>();
  for (const invitation of invitations) {
    if (tokenHashes.has(invitation.tokenHash)) {
      fail('Invitation token hashes must be unique.', 'Invitations.tokenHash');
    }
    tokenHashes.add(invitation.tokenHash);
    if (invitation.status !== 'pending') {
      continue;
    }
    const key = `${invitation.recipientIdentityProvider}:${invitation.recipientIdentitySubject}`;
    if (pendingIdentities.has(key)) {
      fail(
        'Pending invitation recipient identities must be unique.',
        'Invitations.recipientIdentitySubject',
      );
    }
    pendingIdentities.add(key);
  }
}

function validateQuestRevisionSnapshot(revision: RevisionRecordV2): void {
  if (revision.schemaVersion === undefined || revision.snapshot === null) {
    fail(
      'Quest revision requires schemaVersion and a full snapshot.',
      'Revisions.snapshot',
    );
  }
  try {
    assertValidQuestRevision({
      id: revision.id,
      schemaVersion: revision.schemaVersion,
      questId: revision.entityId,
      revision: revision.newVersion,
      action: revision.operation,
      actorMemberId: revision.actorId,
      recordedAt: revision.occurredAt,
      snapshot: revision.snapshot as unknown as Quest,
      ...(revision.reason === undefined ? {} : { reason: revision.reason }),
      ...(revision.previousSnapshot === null
        ? {}
        : {
            previousSnapshot: revision.previousSnapshot as unknown as Quest,
          }),
      ...(revision.idempotencyKey === undefined
        ? {}
        : { idempotencyKey: revision.idempotencyKey }),
    });
  } catch {
    fail(
      'Quest revision snapshot is invalid or mismatched.',
      'Revisions.snapshot',
    );
  }
}

function validateRevisionRefs(
  revisions: readonly RevisionRecordV2[],
  index: EntityIndex,
): void {
  for (const revision of revisions) {
    assertMemberExists(index.memberIds, revision.actorId, 'Revisions.actorId');
    const entityIds = index.entityIds[revision.entityType];
    if (entityIds === undefined) {
      fail(
        'Revision entityType is not supported for relationship validation.',
        'Revisions.entityType',
      );
    }
    if (!entityIds.has(revision.entityId)) {
      fail(
        'Revision entityId references a missing entity.',
        'Revisions.entityId',
      );
    }
    if (revision.entityType === 'quest') {
      validateQuestRevisionSnapshot(revision);
    }
  }
}

function validateRequestRefs(
  requests: readonly EditorialRequest[],
  index: EntityIndex,
): void {
  for (const request of requests) {
    assertMemberExists(
      index.memberIds,
      request.requesterId,
      'Requests.requesterId',
    );
    if (
      request.processorId !== undefined &&
      request.processorId === request.requesterId
    ) {
      fail(
        'Request processor must be distinct from requester.',
        'Requests.processorId',
      );
    }
    if (request.targetEntityId !== undefined) {
      const prefix = request.targetEntityId.split('-')[0] ?? '';
      const entityIds = index.entityIds[prefix];
      if (!entityIds?.has(request.targetEntityId)) {
        fail(
          'Request targetEntityId references a missing entity.',
          'Requests.targetEntityId',
        );
      }
    }
  }
}

function validateAssetEntityRef(
  asset: AssetRecordV2,
  index: EntityIndex,
): void {
  if (asset.entityType !== undefined && asset.entityId !== undefined) {
    const entityIds = index.entityIds[asset.entityType];
    if (!entityIds?.has(asset.entityId)) {
      fail('Asset entityId references a missing entity.', 'Assets.entityId');
    }
    return;
  }
  if (asset.entityId === undefined) {
    return;
  }
  const prefix = asset.entityId.split('-')[0] ?? '';
  const entityIds = index.entityIds[prefix];
  if (!entityIds?.has(asset.entityId)) {
    fail('Asset entityId references a missing entity.', 'Assets.entityId');
  }
}

function validateEnabledAssetFile(asset: AssetRecordV2): void {
  if (asset.driveFileId === undefined || asset.driveFileId === '') {
    fail(
      'Enabled asset requires an environment-local Drive file ID.',
      'Assets.driveFileId',
    );
  }
  if (asset.screen === undefined && asset.entityId === undefined) {
    fail(
      'Enabled asset requires a validated entity reference or screen.',
      'Assets.screen',
    );
  }
  if (asset.mediaType === undefined) {
    fail('Enabled asset requires a supported MIME type.', 'Assets.mediaType');
  }
  const expectedExtensions = SUPPORTED_IMAGE_TYPES[asset.mediaType];
  if (expectedExtensions === undefined) {
    fail('Enabled asset MIME type is not supported.', 'Assets.mediaType');
  }
  if (
    asset.fileName === undefined ||
    !expectedExtensions.some((extension) =>
      asset.fileName?.toLowerCase().endsWith(extension),
    )
  ) {
    fail(
      'Enabled asset fileName does not match its MIME type.',
      'Assets.fileName',
    );
  }
}

function validateEnabledAssetMetadata(asset: AssetRecordV2): void {
  if (
    asset.altText === undefined ||
    asset.altText.trim() === '' ||
    asset.byteSize === undefined ||
    asset.sha256 === undefined ||
    asset.ownerMemberId === undefined ||
    asset.kind !== 'image' ||
    asset.visibility !== 'private'
  ) {
    fail(
      'Enabled asset requires verified metadata, hash, owner and privacy.',
      'Assets.enabled',
    );
  }
}

function validateAssetRefs(
  assets: readonly AssetRecordV2[],
  index: EntityIndex,
): void {
  for (const asset of assets) {
    assertMemberExists(
      index.memberIds,
      asset.ownerMemberId,
      'Assets.ownerMemberId',
    );
    validateAssetEntityRef(asset, index);
    if (!asset.enabled) {
      continue;
    }
    validateEnabledAssetFile(asset);
    validateEnabledAssetMetadata(asset);
  }
}

function validateJournal(journal: readonly DurableRequestRecord[]): void {
  const journalKeys = new Set<string>();
  for (const entry of journal) {
    const key = `${entry.actorKey}\u0000${entry.idempotencyKey}`;
    if (journalKeys.has(key)) {
      fail(
        'MutationJournal entries must be unique by actor and idempotency key.',
        'MutationJournal.idempotencyKey',
      );
    }
    journalKeys.add(key);
    if (Date.parse(entry.updatedAt) < Date.parse(entry.createdAt)) {
      fail(
        'MutationJournal updatedAt must not precede createdAt.',
        'MutationJournal.updatedAt',
      );
    }
  }
}

export function assertFamilyQuestV2Relationships(
  rawTables: DecodedTables,
): void {
  const index = buildEntityIndex(rawTables);
  validateMemberBindings(rawTables.Members as readonly StoredMember[]);
  validateCharacterRefs(rawTables.Characters as readonly Character[], index);
  validateAbilityRefs(rawTables.Abilities as readonly Ability[], index);
  validateQuestRefs(rawTables.Quests as readonly Quest[], index);
  validateProgressRefs(
    rawTables.QuestProgress as readonly ProgressEvent[],
    index,
  );
  validateMilestoneRefs(
    rawTables.QuestMilestones as readonly QuestMilestone[],
    index,
  );
  validateAdventureRefs(rawTables.Adventures as readonly Adventure[], index);
  validateInventoryRefs(rawTables.Inventory as readonly InventoryItem[], index);
  validateLocationRefs(rawTables.Locations as readonly Location[], index);
  validateInvitationRefs(
    rawTables.Invitations as readonly Invitation[],
    rawTables.Members as readonly StoredMember[],
    index,
  );
  validateInvitationUniqueness(rawTables.Invitations as readonly Invitation[]);
  validateRevisionRefs(
    rawTables.Revisions as readonly RevisionRecordV2[],
    index,
  );
  validateRequestRefs(rawTables.Requests as readonly EditorialRequest[], index);
  validateAssetRefs(rawTables.Assets as readonly AssetRecordV2[], index);
  validateJournal(rawTables.MutationJournal as readonly DurableRequestRecord[]);
}
