import {
  AuthorizationError,
  SYNTHETIC_ASSETS,
  SYNTHETIC_CHARACTERS,
  SYNTHETIC_FAMILY_QUESTS,
  SYNTHETIC_IDENTITIES_BY_MEMBER,
  SYNTHETIC_INVITATIONS,
  SYNTHETIC_MEMBERS,
  SYNTHETIC_PROGRESS_EVENTS,
  SYNTHETIC_QUEST_REVISIONS,
  type AssetMetadata,
  type Character,
  type Invitation,
  type Member,
  type ProgressEvent,
  type Quest,
  type QuestRevision,
  type VerifiedIdentity,
} from '@peterjokumsen/family-quest/domain';
import {
  encodeAssetRow,
  encodeCharacterRow,
  encodeEntityTable,
  encodeInvitationRow,
  encodeMemberRow,
  encodeProgressEventRow,
  encodeQuestRevisionRow,
  encodeQuestRow,
} from './rows';
import {
  writeFamilyQuestSheetTables,
  type FamilyQuestSheetName,
  type SheetSchemaOperationOptions,
} from './schema';

export interface FamilyQuestSheetSeed {
  readonly members: readonly {
    readonly member: Member;
    readonly identity: VerifiedIdentity;
  }[];
  readonly characters: readonly Character[];
  readonly quests: readonly Quest[];
  readonly revisions: readonly QuestRevision[];
  readonly progressEvents: readonly ProgressEvent[];
  readonly invitations: readonly Invitation[];
  readonly assets: readonly AssetMetadata[];
}

export function createSyntheticFamilyQuestSeed(): FamilyQuestSheetSeed {
  return {
    members: SYNTHETIC_MEMBERS.map((member) => ({
      member,
      identity: SYNTHETIC_IDENTITIES_BY_MEMBER[member.id],
    })),
    characters: SYNTHETIC_CHARACTERS,
    quests: SYNTHETIC_FAMILY_QUESTS,
    revisions: SYNTHETIC_QUEST_REVISIONS,
    progressEvents: SYNTHETIC_PROGRESS_EVENTS,
    invitations: SYNTHETIC_INVITATIONS,
    assets: SYNTHETIC_ASSETS,
  };
}

export async function seedFamilyQuestSheets(
  options: SheetSchemaOperationOptions,
  seed: FamilyQuestSheetSeed = createSyntheticFamilyQuestSeed(),
): Promise<void> {
  if (options.serializer === undefined) {
    throw new AuthorizationError(
      'Family Quest Sheets seeding requires an explicit single-writer serializer.',
    );
  }
  return options.serializer.runExclusive(async () => {
    const tables: Partial<Record<FamilyQuestSheetName, string[][]>> = {
      Members: encodeEntityTable(
        'Members',
        seed.members.map((stored) => encodeMemberRow(stored)),
      ),
      Characters: encodeEntityTable(
        'Characters',
        seed.characters.map((character) => encodeCharacterRow(character)),
      ),
      Quests: encodeEntityTable(
        'Quests',
        seed.quests.map((quest) => encodeQuestRow(quest)),
      ),
      QuestProgress: encodeEntityTable(
        'QuestProgress',
        seed.progressEvents.map((event) => encodeProgressEventRow(event)),
      ),
      Revisions: encodeEntityTable(
        'Revisions',
        seed.revisions.map((revision) => encodeQuestRevisionRow(revision)),
      ),
      Invitations: encodeEntityTable(
        'Invitations',
        seed.invitations.map((invitation) => encodeInvitationRow(invitation)),
      ),
      Assets: encodeEntityTable(
        'Assets',
        seed.assets.map((asset) => encodeAssetRow(asset)),
      ),
    };
    await writeFamilyQuestSheetTables(options, tables);
  });
}
