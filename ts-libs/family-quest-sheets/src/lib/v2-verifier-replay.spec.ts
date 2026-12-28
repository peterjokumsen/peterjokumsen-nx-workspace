import {
  AuthorizationError,
  IdempotencyConflictError,
  SYNTHETIC_CHARACTERS,
  SYNTHETIC_FAMILY_QUESTS,
  SYNTHETIC_IDENTITIES_BY_MEMBER,
  SYNTHETIC_INVITATIONS,
  SYNTHETIC_MEMBERS,
  SYNTHETIC_MEMBER_ACTOR,
  SYNTHETIC_PREVIEW_ACTOR,
  SYNTHETIC_QUEST_REVISIONS,
  parseIdempotencyKey,
  parseInvitationId,
  parseIsoDateTime,
  parseMemberId,
  parseQuestId,
  type AuthenticatedActor,
} from '@peterjokumsen/family-quest/domain';
import { FakeGoogleDriveTransport } from './google-drive-transport';
import {
  migrateFamilyQuestToV2,
  type FamilyQuestMigrationBackup,
  type FamilyQuestMigrationBackupStore,
  type FamilyQuestMigrationState,
  type FamilyQuestMigrationStateStore,
} from './migration';
import {
  decodeRequestRow,
  encodeCharacterRow,
  encodeInvitationRow,
  encodeMemberRow,
  encodeQuestRevisionRow,
  encodeQuestRow,
} from './rows';
import {
  FamilyQuestRuntimeConfigurationError,
  createFamilyQuestRuntimeVerifier,
} from './runtime-verification';
import {
  FAMILY_QUEST_SHEET_HEADERS,
  FAMILY_QUEST_V2_SHEET_HEADERS,
} from './schema';
import { loadCanonicalFamilyQuestSchemaContract } from './schema-contract';
import { createInMemoryWriteSerializer } from './serializer';
import { SheetsFamilyQuestRepository } from './sheets-repository';
import { FakeGoogleSheetsTransport } from './transport';
import { createVerifiedFamilyQuestRepositoryV2 } from './verified-repository-v2';

const spreadsheetId = 'v2-verifier-replay-sheet';
const schemaAssetFileId = 'v2-replay-schema-file';
const schemaAssetFolderId = 'v2-replay-schema-folder';
const T0 = parseIsoDateTime('2026-01-10T00:00:00.000Z');
const T1 = parseIsoDateTime('2026-01-11T00:00:00.000Z');
const T2 = parseIsoDateTime('2026-01-12T00:00:00.000Z');
const T3 = parseIsoDateTime('2026-02-01T00:00:00.000Z');
const adminSage: AuthenticatedActor = {
  memberId: parseMemberId('member-sage'),
};

function v1Tables(): Record<string, string[][]> {
  const tables: Record<string, string[][]> = {};
  const headers = FAMILY_QUEST_SHEET_HEADERS as Record<
    string,
    readonly string[]
  >;
  const add = (name: string, rows: string[][]): void => {
    tables[name] = [[...headers[name]], ...rows];
  };
  add('Meta', [
    ['schemaVersion', '1'],
    ['initializedAt', T0],
  ]);
  add(
    'Members',
    SYNTHETIC_MEMBERS.map((member) =>
      encodeMemberRow({
        member,
        identity: SYNTHETIC_IDENTITIES_BY_MEMBER[member.id],
      }),
    ),
  );
  add(
    'Characters',
    SYNTHETIC_CHARACTERS.map((c) => encodeCharacterRow(c)),
  );
  add(
    'Quests',
    SYNTHETIC_FAMILY_QUESTS.map((q) => encodeQuestRow(q)),
  );
  add('QuestProgress', []);
  add(
    'Revisions',
    SYNTHETIC_QUEST_REVISIONS.map((r) => encodeQuestRevisionRow(r)),
  );
  add('Invitations', [
    encodeInvitationRow({
      ...SYNTHETIC_INVITATIONS[0],
      issuedAt: T0,
      expiresAt: T3,
    }),
  ]);
  add('Assets', []);
  add('Requests', []);
  return tables;
}

function createInMemoryMigrationStores(): {
  readonly backupStore: FamilyQuestMigrationBackupStore;
  readonly stateStore: FamilyQuestMigrationStateStore;
} {
  const backups = new Map<string, FamilyQuestMigrationBackup>();
  const states = new Map<string, FamilyQuestMigrationState>();
  const key = (environment: string, id: string) => `${environment}:${id}`;
  return {
    backupStore: {
      save: async (backupId, backup) => {
        backups.set(backupId, JSON.parse(JSON.stringify(backup)));
      },
      load: async (backupId) => backups.get(backupId),
    },
    stateStore: {
      load: async (environment, id) => states.get(key(environment, id)),
      save: async (state) => {
        states.set(key(state.environment, state.spreadsheetId), state);
      },
      clear: async (environment, id) => {
        states.delete(key(environment, id));
      },
    },
  };
}

function createDrive(): FakeGoogleDriveTransport {
  const drive = new FakeGoogleDriveTransport('staging');
  drive.setFile(
    {
      id: schemaAssetFileId,
      name: 'schema.json',
      mimeType: 'application/json',
      parents: [schemaAssetFolderId],
    },
    loadCanonicalFamilyQuestSchemaContract().raw,
  );
  return drive;
}

function runtimeConfig() {
  return {
    environment: 'staging' as const,
    spreadsheetId,
    schemaAssetFileId,
    schemaAssetFolderId,
  };
}

describe('Family Quest v2 repository integration with verifier and migrated journal', () => {
  it('replays migrated pending and completed mutation-journal records through the verified v2 adapter', async () => {
    const transport = new FakeGoogleSheetsTransport(
      spreadsheetId,
      'V1 Migration Source',
      'staging',
    );
    for (const [name, rows] of Object.entries(v1Tables())) {
      transport.setSheetValues(name, rows);
    }
    const v1Serializer = createInMemoryWriteSerializer();
    const v1Repository = new SheetsFamilyQuestRepository({
      transport,
      spreadsheetId,
      serializer: v1Serializer,
      clock: { now: () => T0 },
    });
    const completedInvitationInput = {
      idempotencyKey: parseIdempotencyKey('v1-completed-invite'),
      recipientLabel: 'Completed Recipient',
      recipientIdentityProvider: 'github' as const,
      recipientIdentitySubject: 'synthetic-completed-recipient',
      role: 'member' as const,
      tokenHash: 'b'.repeat(64),
      expiresAt: T3,
    };
    const v1CompletedResult = await v1Repository.createInvitation(
      adminSage,
      completedInvitationInput,
    );
    expect(v1CompletedResult.id).toBe('invitation-synthetic-2');

    const pendingStartInput = {
      questId: parseQuestId('quest-lantern-hollow'),
      expectedRevision: 1,
      idempotencyKey: parseIdempotencyKey('v1-pending-start'),
      transition: { type: 'start' as const },
    };
    transport.queueBatchUpdateValuesFailure('partial', {
      applyCount: 0,
      match: (data) => data.some((item) => item.range === 'Quests!A1'),
    });
    await expect(
      v1Repository.transitionQuest(SYNTHETIC_MEMBER_ACTOR, pendingStartInput),
    ).rejects.toThrow();
    const v1RequestRows = transport.readSheet('Requests');
    const pendingV1Record = decodeRequestRow(
      v1RequestRows.find(
        (row) => row[0] !== 'requestKey' && row[5] === 'pending',
      ) as string[],
    );
    expect(pendingV1Record).toMatchObject({
      operation: 'transitionQuest',
      status: 'pending',
    });
    const expectedPendingResult = pendingV1Record.result;

    const migrationStores = createInMemoryMigrationStores();
    const migration = await migrateFamilyQuestToV2({
      transport,
      spreadsheetId,
      environment: 'staging',
      backupStore: migrationStores.backupStore,
      stateStore: migrationStores.stateStore,
      serializer: createInMemoryWriteSerializer(),
      clock: { now: () => T0 },
    });
    expect(migration.migrated).toBe(true);
    const journalBefore = transport.readSheet('MutationJournal');
    expect(journalBefore).toHaveLength(3);
    expect(journalBefore.slice(1).map((row) => row[5])).toEqual(
      expect.arrayContaining(['pending', 'completed']),
    );

    const drive = createDrive();
    const verifier = createFamilyQuestRuntimeVerifier({
      config: runtimeConfig(),
      sheetsTransport: transport,
      driveTransport: drive,
      clock: { now: () => T0 },
    });
    await expect(verifier.verify()).resolves.toMatchObject({
      environment: 'staging',
      spreadsheetId,
    });
    const repoOptions = {
      transport,
      spreadsheetId,
      environment: 'staging' as const,
      activation: 'enabled' as const,
      serializer: createInMemoryWriteSerializer(),
      clock: { now: () => T1 },
    };
    const repository = createVerifiedFamilyQuestRepositoryV2(
      repoOptions,
      verifier,
    );

    const replayedPending = await repository.transitionQuest(
      SYNTHETIC_MEMBER_ACTOR,
      pendingStartInput,
    );
    expect(replayedPending).toEqual(expectedPendingResult);
    expect(replayedPending.quest).toMatchObject({
      id: 'quest-lantern-hollow',
      status: 'in-progress',
      revision: 2,
    });
    expect(replayedPending.progressEvent).toMatchObject({
      type: 'started',
      previousStatus: 'open',
      newStatus: 'in-progress',
    });
    const journalAfter = transport.readSheet('MutationJournal');
    expect(journalAfter.slice(1).every((row) => row[5] === 'completed')).toBe(
      true,
    );
    await verifyFamilyQuestV2Target(transport);

    const freshRepository = createVerifiedFamilyQuestRepositoryV2(
      { ...repoOptions, clock: { now: () => T2 } },
      verifier,
    );
    await expect(
      freshRepository.transitionQuest(
        SYNTHETIC_MEMBER_ACTOR,
        pendingStartInput,
      ),
    ).resolves.toEqual(expectedPendingResult);
    const quests = await freshRepository.listQuests(SYNTHETIC_PREVIEW_ACTOR);
    expect(
      quests.find((quest) => quest.id === 'quest-lantern-hollow'),
    ).toMatchObject({ status: 'in-progress', revision: 2 });
    await expect(
      freshRepository.listProgressEvents(
        SYNTHETIC_PREVIEW_ACTOR,
        parseQuestId('quest-lantern-hollow'),
      ),
    ).resolves.toHaveLength(1);
    await expect(
      freshRepository.listQuestRevisions(
        SYNTHETIC_PREVIEW_ACTOR,
        parseQuestId('quest-lantern-hollow'),
      ),
    ).resolves.toHaveLength(2);

    const completedReplay = await freshRepository.createInvitation(
      adminSage,
      completedInvitationInput,
    );
    expect(completedReplay).toEqual(v1CompletedResult);
    await expect(
      freshRepository.listInvitations(adminSage),
    ).resolves.toHaveLength(2);
    await expect(
      freshRepository.createInvitation(adminSage, {
        ...completedInvitationInput,
        recipientLabel: 'Different Completed Payload',
      }),
    ).rejects.toThrow(IdempotencyConflictError);

    const newInvitation = await freshRepository.createInvitation(adminSage, {
      idempotencyKey: parseIdempotencyKey('v2-new-after-replay'),
      recipientLabel: 'New V2 Recipient',
      recipientIdentityProvider: 'github',
      recipientIdentitySubject: 'synthetic-v2-new-recipient',
      role: 'member',
      tokenHash: 'd'.repeat(64),
      expiresAt: T3,
    });
    expect(newInvitation.id).toBe('invitation-synthetic-3');
    await expect(
      freshRepository.listInvitations(adminSage),
    ).resolves.toHaveLength(3);

    const productionVerifier = createFamilyQuestRuntimeVerifier({
      config: { ...runtimeConfig(), environment: 'production' },
      sheetsTransport: transport,
      driveTransport: drive,
    });
    expect(() =>
      createVerifiedFamilyQuestRepositoryV2(repoOptions, productionVerifier),
    ).toThrow(FamilyQuestRuntimeConfigurationError);
    const wrongSpreadsheetVerifier = createFamilyQuestRuntimeVerifier({
      config: runtimeConfig(),
      sheetsTransport: transport,
      driveTransport: drive,
    });
    expect(() =>
      createVerifiedFamilyQuestRepositoryV2(repoOptions, {
        ...wrongSpreadsheetVerifier,
        identity: {
          environment: 'staging',
          spreadsheetId: 'another-sheet',
        },
      }),
    ).toThrow(FamilyQuestRuntimeConfigurationError);

    const revokedMembers = transport.readSheet('Members');
    const rowanIndex = revokedMembers.findIndex(
      (row) => row[0] === 'member-rowan',
    );
    expect(rowanIndex).toBeGreaterThan(0);
    const statusIndex = FAMILY_QUEST_V2_SHEET_HEADERS.Members.indexOf('status');
    (revokedMembers[rowanIndex] as unknown[])[statusIndex] = 'revoked';
    transport.setSheetValues('Members', revokedMembers);
    await expect(
      freshRepository.listQuests(SYNTHETIC_MEMBER_ACTOR),
    ).rejects.toThrow(AuthorizationError);

    const driftedHeader = [...FAMILY_QUEST_V2_SHEET_HEADERS.Abilities];
    driftedHeader[0] = 'wrong';
    transport.setSheetValues('Abilities', [driftedHeader]);
    verifier.invalidate();
    await expect(
      freshRepository.listQuests(SYNTHETIC_PREVIEW_ACTOR),
    ).rejects.toThrow(FamilyQuestRuntimeConfigurationError);
  });
  it('recovers a partially completed invitation claim through strict verification', async () => {
    const transport = new FakeGoogleSheetsTransport(
      spreadsheetId,
      'V1 Partial Claim Sheet',
      'staging',
    );
    for (const [name, rows] of Object.entries(v1Tables())) {
      transport.setSheetValues(name, rows);
    }
    const stores = createInMemoryMigrationStores();
    await migrateFamilyQuestToV2({
      transport,
      spreadsheetId,
      environment: 'staging',
      backupStore: stores.backupStore,
      stateStore: stores.stateStore,
      serializer: createInMemoryWriteSerializer(),
      clock: { now: () => T0 },
    });
    const repoOptions = {
      transport,
      spreadsheetId,
      environment: 'staging' as const,
      activation: 'enabled' as const,
      serializer: createInMemoryWriteSerializer(),
      clock: { now: () => T0 },
    };
    const verifier = createFamilyQuestRuntimeVerifier({
      config: runtimeConfig(),
      sheetsTransport: transport,
      driveTransport: createDrive(),
      clock: { now: () => T0 },
    });
    const repository = createVerifiedFamilyQuestRepositoryV2(
      repoOptions,
      verifier,
    );
    const claimInput = {
      invitationId: parseInvitationId('invitation-synthetic-1'),
      idempotencyKey: parseIdempotencyKey('partial-claim-recovery'),
      tokenHash: 'a'.repeat(64),
      memberId: parseMemberId('member-recruit'),
      displayName: 'Recruit',
    };
    const identity = {
      provider: 'github' as const,
      subject: 'synthetic-new-member',
    };
    transport.queueBatchUpdateValuesFailure('partial', {
      applyCount: 1,
      match: (data) => data.some((item) => item.range === 'Members!A1'),
    });
    await expect(
      repository.claimInvitation(identity, claimInput),
    ).rejects.toThrow();
    expect(
      transport.readSheet('Members').some((row) => row[0] === 'member-recruit'),
    ).toBe(true);
    expect(
      transport
        .readSheet('Invitations')
        .some(
          (row) => row[0] === 'invitation-synthetic-1' && row[5] === 'pending',
        ),
    ).toBe(true);

    const freshRepository = createVerifiedFamilyQuestRepositoryV2(
      {
        ...repoOptions,
        clock: { now: () => T1 },
      },
      createFamilyQuestRuntimeVerifier({
        config: runtimeConfig(),
        sheetsTransport: transport,
        driveTransport: createDrive(),
        clock: { now: () => T1 },
      }),
    );
    const recovered = await freshRepository.claimInvitation(
      identity,
      claimInput,
    );
    expect(recovered.invitation).toMatchObject({
      id: 'invitation-synthetic-1',
      status: 'accepted',
      acceptedByMemberId: 'member-recruit',
    });
    expect(recovered.member).toMatchObject({
      id: 'member-recruit',
      identityProvider: 'github',
      identitySubject: 'synthetic-new-member',
    });
    expect(
      transport
        .readSheet('MutationJournal')
        .slice(1)
        .every((row) => row[5] === 'completed'),
    ).toBe(true);
    await expect(freshRepository.listInvitations(adminSage)).resolves.toEqual([
      expect.objectContaining({
        id: 'invitation-synthetic-1',
        status: 'accepted',
      }),
    ]);
  });
});

async function verifyFamilyQuestV2Target(
  transport: FakeGoogleSheetsTransport,
): Promise<void> {
  const verified = await createFamilyQuestRuntimeVerifier({
    config: runtimeConfig(),
    sheetsTransport: transport,
    driveTransport: createDrive(),
  }).verify();
  if (verified.schemaVersion !== 2) {
    throw new Error('Expected verified v2 schema.');
  }
}
