import {
  AuthenticationError,
  AuthorizationError,
  DomainValidationError,
  IdempotencyConflictError,
  InvalidTransitionError,
  NotFoundError,
  RevisionConflictError,
  SYNTHETIC_IDENTITIES_BY_MEMBER,
  SYNTHETIC_INVITATIONS,
  SYNTHETIC_MEMBERS,
  SYNTHETIC_MEMBER_ACTOR,
  SYNTHETIC_PREVIEW_ACTOR,
  SYNTHETIC_REVOKED_ACTOR,
  assertValidInvitation,
  assertValidMember,
  assertValidQuest,
  parseCharacterId,
  parseIdempotencyKey,
  parseInvitationId,
  parseIsoDateTime,
  parseMemberId,
  parseProgressEventId,
  parseQuestId,
  parseRevisionId,
  type AuthenticatedActor,
  type VerifiedIdentity,
} from '@peterjokumsen/family-quest/domain';
import {
  decodeInvitationRowV2,
  decodeQuestRowV2,
  encodeAssetRowV2,
  encodeCharacterRowV2,
  encodeInvitationRowV2,
  encodeMemberRowV2,
  encodeQuestProgressRowV2,
  encodeQuestRevisionRowV2,
  encodeQuestRowV2,
  type AssetRecordV2,
} from './rows';
import {
  FAMILY_QUEST_V2_SHEET_HEADERS,
  FAMILY_QUEST_V2_SHEET_NAMES,
  type FamilyQuestV2SheetName,
} from './schema';
import { FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST } from './schema-contract';
import { createInMemoryWriteSerializer } from './serializer';
import { SheetsFamilyQuestRepositoryV2 } from './sheets-repository-v2';
import {
  FakeGoogleSheetsTransport,
  SheetsTransportError,
  type SheetCellValue,
} from './transport';

const spreadsheetId = 'v2-repository-test-sheet';
const T0 = parseIsoDateTime('2026-01-10T00:00:00.000Z');
const T1 = parseIsoDateTime('2026-01-11T00:00:00.000Z');
const T2 = parseIsoDateTime('2026-01-17T00:00:00.000Z');
const T3 = parseIsoDateTime('2026-02-01T00:00:00.000Z');

function baseTables(): Record<FamilyQuestV2SheetName, SheetCellValue[][]> {
  const tables = {} as Record<FamilyQuestV2SheetName, SheetCellValue[][]>;
  for (const name of FAMILY_QUEST_V2_SHEET_NAMES) {
    tables[name] = [[...FAMILY_QUEST_V2_SHEET_HEADERS[name]]];
  }
  tables.Meta = [
    ['key', 'value'],
    ['schemaVersion', '2'],
    ['layoutName', 'family-quest'],
    ['schemaDigest', FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST],
    ['initializedAt', T0],
  ];
  const push = (
    sheet: FamilyQuestV2SheetName,
    row: readonly SheetCellValue[],
  ): void => {
    tables[sheet].push([...row]);
  };
  for (const member of SYNTHETIC_MEMBERS) {
    push(
      'Members',
      encodeMemberRowV2({
        member,
        identity: SYNTHETIC_IDENTITIES_BY_MEMBER[member.id],
      }),
    );
  }
  push(
    'Characters',
    encodeCharacterRowV2({
      id: parseCharacterId('character-luna'),
      memberId: parseMemberId('member-robin'),
      name: 'Luna',
      title: 'Lantern Keeper',
      revision: 1,
      updatedAt: T0,
    }),
  );
  const lantern = assertValidQuest({
    id: parseQuestId('quest-lantern-hollow'),
    title: 'The Lantern of Ember Hollow',
    description: 'Gather stories and light the path to the old orchard.',
    status: 'open',
    revision: 1,
    createdAt: T0,
    updatedAt: T0,
    createdByMemberId: parseMemberId('member-robin'),
    completion: null,
    completionHistory: [],
    dispute: null,
    disputeResolution: null,
  });
  push('Quests', encodeQuestRowV2(lantern));
  const picnic = assertValidQuest({
    id: parseQuestId('quest-picnic-meadow'),
    title: 'Picnic in Clover Meadow',
    description: 'Pack a basket and share three favorite family memories.',
    status: 'in-progress',
    revision: 1,
    createdAt: T0,
    updatedAt: T1,
    createdByMemberId: parseMemberId('member-sage'),
    completion: null,
    completionHistory: [],
    dispute: null,
    disputeResolution: null,
  });
  push('Quests', encodeQuestRowV2(picnic));
  push(
    'QuestProgress',
    encodeQuestProgressRowV2({
      id: parseProgressEventId('progress-picnic-meadow-1'),
      questId: parseQuestId('quest-picnic-meadow'),
      revision: 1,
      type: 'started',
      actorMemberId: parseMemberId('member-sage'),
      occurredAt: T1,
      previousStatus: 'open',
      newStatus: 'in-progress',
    }),
  );
  push(
    'Revisions',
    encodeQuestRevisionRowV2({
      id: parseRevisionId('revision-lantern-1'),
      schemaVersion: 2,
      questId: lantern.id,
      revision: 1,
      action: 'initial',
      actorMemberId: parseMemberId('member-robin'),
      recordedAt: T0,
      snapshot: lantern,
    }),
  );
  push(
    'Invitations',
    encodeInvitationRowV2({
      ...SYNTHETIC_INVITATIONS[0],
      issuedAt: T0,
      expiresAt: T3,
    }),
  );
  const asset: AssetRecordV2 = {
    id: 'asset-synthetic-map',
    entityType: 'quest',
    entityId: 'quest-lantern-hollow',
    screen: 'map',
    purpose: 'cover',
    style: 'rpg',
    theme: 'dark',
    driveFileId: 'drive-asset-map',
    version: 1,
    altText: 'A friendly map',
    sortOrder: 0,
    enabled: true,
    fileName: 'map.png',
    folder: 'assets/maps',
    sha256: 'c'.repeat(64),
    ownerMemberId: parseMemberId('member-rowan'),
    kind: 'image',
    mediaType: 'image/png',
    byteSize: 1024,
    storageProvider: 'google-drive',
    visibility: 'private',
    createdAt: T2,
  };
  push('Assets', encodeAssetRowV2(asset));
  push(
    'Assets',
    encodeAssetRowV2({
      ...asset,
      id: 'asset-disabled-complete',
      enabled: false,
    }),
  );
  push(
    'Assets',
    encodeAssetRowV2({
      id: 'asset-disabled-placeholder',
      purpose: 'avatar',
      style: 'pixel',
      theme: 'any',
      version: 1,
      sortOrder: 0,
      enabled: false,
    }),
  );
  return tables;
}

async function setup(
  options: {
    readonly clock?: { now: () => ReturnType<typeof parseIsoDateTime> };
    readonly tables?: Record<FamilyQuestV2SheetName, SheetCellValue[][]>;
  } = {},
) {
  const transport = new FakeGoogleSheetsTransport(
    spreadsheetId,
    'V2 Repository Sheet',
    'staging',
  );
  const tables = options.tables ?? baseTables();
  for (const [name, rows] of Object.entries(tables)) {
    transport.setSheetValues(name, rows);
  }
  const serializer = createInMemoryWriteSerializer();
  const clock = options.clock ?? { now: () => T0 };
  const repository = new SheetsFamilyQuestRepositoryV2({
    transport,
    spreadsheetId,
    environment: 'staging',
    activation: 'enabled',
    serializer,
    clock,
  });
  return { transport, serializer, repository, clock, tables };
}

function createInvitationInput(overrides: Record<string, unknown> = {}) {
  return {
    idempotencyKey: parseIdempotencyKey('v2-invite-1'),
    recipientLabel: 'V2 Recipient',
    recipientIdentityProvider: 'github' as const,
    recipientIdentitySubject: 'synthetic-v2-recipient',
    role: 'member' as const,
    tokenHash: 'f'.repeat(64),
    expiresAt: T3,
    ...overrides,
  } as Parameters<SheetsFamilyQuestRepositoryV2['createInvitation']>[1];
}

const expiryClock = (startMs: number) => {
  let nowMs = startMs;
  return {
    now: () =>
      new Date(nowMs).toISOString() as ReturnType<typeof parseIsoDateTime>,
    advance: (ms: number) => {
      nowMs += ms;
    },
  };
};

describe('SheetsFamilyQuestRepositoryV2 activation and reads', () => {
  it('is disabled by default and requires bound explicit configuration', () => {
    const transport = new FakeGoogleSheetsTransport(
      spreadsheetId,
      'V2 Repository Sheet',
      'staging',
    );
    expect(
      () =>
        new SheetsFamilyQuestRepositoryV2({
          transport,
          spreadsheetId,
          environment: 'staging',
        }),
    ).toThrow(AuthorizationError);
    expect(
      () =>
        new SheetsFamilyQuestRepositoryV2({
          transport,
          spreadsheetId,
          environment: 'staging',
          activation: 'disabled',
        }),
    ).toThrow(AuthorizationError);
    expect(
      () =>
        new SheetsFamilyQuestRepositoryV2({
          transport,
          spreadsheetId,
          environment: 'production',
          activation: 'enabled',
        }),
    ).toThrow(DomainValidationError);
    expect(
      () =>
        new SheetsFamilyQuestRepositoryV2({
          transport,
          spreadsheetId: '',
          environment: 'staging',
          activation: 'enabled',
        }),
    ).toThrow(DomainValidationError);
    const repository = new SheetsFamilyQuestRepositoryV2({
      transport,
      spreadsheetId,
      environment: 'staging',
      activation: 'enabled',
    });
    expect(
      () =>
        new SheetsFamilyQuestRepositoryV2({
          transport: new FakeGoogleSheetsTransport(
            'other-sheet',
            'Other',
            'staging',
          ),
          spreadsheetId,
          environment: 'staging',
          activation: 'enabled',
        }),
    ).toThrow(/does not match the transport/);
    expect(repository.runtimeIdentity).toEqual({
      environment: 'staging',
      spreadsheetId,
    });
    expect(
      () =>
        new SheetsFamilyQuestRepositoryV2({
          transport,
          spreadsheetId,
          environment: 'staging',
          activation: 'enabled',
        }),
    ).not.toThrow();
  });

  it('reads migrated v2 tables with authorization, bounded IDs and assets', async () => {
    const { repository } = await setup();
    await expect(
      repository.listQuests(SYNTHETIC_PREVIEW_ACTOR),
    ).resolves.toEqual([
      expect.objectContaining({
        id: parseQuestId('quest-lantern-hollow'),
        status: 'open',
      }),
      expect.objectContaining({
        id: parseQuestId('quest-picnic-meadow'),
        status: 'in-progress',
      }),
    ]);
    await expect(
      repository.getQuest(
        SYNTHETIC_PREVIEW_ACTOR,
        parseQuestId('quest-lantern-hollow'),
      ),
    ).resolves.toMatchObject({ id: 'quest-lantern-hollow' });
    await expect(
      repository.listQuestRevisions(
        SYNTHETIC_PREVIEW_ACTOR,
        parseQuestId('quest-lantern-hollow'),
      ),
    ).resolves.toHaveLength(1);
    await expect(
      repository.listProgressEvents(
        SYNTHETIC_PREVIEW_ACTOR,
        parseQuestId('quest-lantern-hollow'),
      ),
    ).resolves.toHaveLength(0);
    await expect(
      repository.listProgressEvents(
        SYNTHETIC_PREVIEW_ACTOR,
        parseQuestId('quest-picnic-meadow'),
      ),
    ).resolves.toHaveLength(1);
    await expect(
      repository.listMembers(SYNTHETIC_PREVIEW_ACTOR),
    ).resolves.toEqual(
      SYNTHETIC_MEMBERS.map((member) => ({
        ...member,
        identityProvider: SYNTHETIC_IDENTITIES_BY_MEMBER[member.id].provider,
        identitySubject: SYNTHETIC_IDENTITIES_BY_MEMBER[member.id].subject,
      })),
    );
    await expect(
      repository.listCharacters(SYNTHETIC_PREVIEW_ACTOR),
    ).resolves.toHaveLength(1);
    await expect(
      repository.listInvitations(SYNTHETIC_PREVIEW_ACTOR),
    ).resolves.toEqual([
      expect.objectContaining({ id: SYNTHETIC_INVITATIONS[0].id }),
    ]);
    await expect(
      repository.listAssets(SYNTHETIC_PREVIEW_ACTOR),
    ).resolves.toEqual([
      {
        id: 'asset-synthetic-map',
        questId: parseQuestId('quest-lantern-hollow'),
        ownerMemberId: parseMemberId('member-rowan'),
        kind: 'image',
        mediaType: 'image/png',
        byteSize: 1024,
        checksumSha256: 'c'.repeat(64),
        storageProvider: 'google-drive',
        storageKey: 'drive-asset-map',
        visibility: 'private',
        createdAt: T2,
      },
    ]);
    const identity: VerifiedIdentity = {
      provider: 'github',
      subject: 'synthetic-rowan',
    };
    await expect(
      repository.resolveMemberByIdentity(identity),
    ).resolves.toMatchObject({ id: 'member-rowan', status: 'active' });
    await expect(
      repository.resolveMemberByIdentity({
        provider: 'github',
        subject: 'synthetic-unknown',
      }),
    ).resolves.toBeNull();

    await expect(
      repository.listQuests(SYNTHETIC_REVOKED_ACTOR),
    ).rejects.toThrow(AuthorizationError);
    await expect(
      repository.listQuests(SYNTHETIC_MEMBER_ACTOR),
    ).resolves.toHaveLength(2);
    await expect(
      repository.listInvitations(SYNTHETIC_MEMBER_ACTOR),
    ).rejects.toThrow(AuthorizationError);
    await expect(
      repository.listQuests({
        memberId: parseMemberId('member-unknown'),
      } as AuthenticatedActor),
    ).rejects.toThrow(AuthenticationError);
    await expect(
      repository.getQuest(
        SYNTHETIC_PREVIEW_ACTOR,
        parseQuestId('quest-missing'),
      ),
    ).rejects.toThrow(NotFoundError);
    await expect(
      repository.listQuestRevisions(
        SYNTHETIC_PREVIEW_ACTOR,
        parseQuestId('quest-missing'),
      ),
    ).rejects.toThrow(NotFoundError);
    await expect(
      repository.listProgressEvents(
        SYNTHETIC_PREVIEW_ACTOR,
        parseQuestId('quest-missing'),
      ),
    ).rejects.toThrow(NotFoundError);
    await expect(
      repository.getQuest(SYNTHETIC_PREVIEW_ACTOR, 'Bad' as never),
    ).rejects.toThrow(DomainValidationError);
    await expect(
      repository.resolveMemberByIdentity({ provider: 'github', subject: '' }),
    ).rejects.toThrow(DomainValidationError);
  });

  it('rejects missing serializer, schema drift and v1 schemas', async () => {
    const { transport, repository } = await setup();
    const noSerializer = new SheetsFamilyQuestRepositoryV2({
      transport,
      spreadsheetId,
      environment: 'staging',
      activation: 'enabled',
      clock: { now: () => T0 },
    });
    await expect(
      noSerializer.createInvitation(
        SYNTHETIC_PREVIEW_ACTOR,
        createInvitationInput(),
      ),
    ).rejects.toThrow(/single-writer serializer/);

    const drifted = await setup();
    const questHeader = [...FAMILY_QUEST_V2_SHEET_HEADERS.Quests];
    questHeader[0] = 'wrong';
    drifted.transport.setSheetValues('Quests', [questHeader]);
    await expect(
      drifted.repository.listQuests(SYNTHETIC_PREVIEW_ACTOR),
    ).rejects.toThrow(/Quests/);

    const v1 = await setup();
    v1.transport.setSheetValues('Meta', [
      ['key', 'value'],
      ['schemaVersion', '1'],
      ['initializedAt', T0],
    ]);
    await expect(
      v1.repository.listQuests(SYNTHETIC_PREVIEW_ACTOR),
    ).rejects.toThrow(DomainValidationError);
    expect(repository.runtimeIdentity.spreadsheetId).toBe(spreadsheetId);
  });
});

describe('SheetsFamilyQuestRepositoryV2 mutations', () => {
  it('applies quest transitions, disputes and revisions with durable idempotency', async () => {
    const { repository, transport } = await setup();
    const lanternId = parseQuestId('quest-lantern-hollow');
    const startInput = {
      questId: lanternId,
      expectedRevision: 1,
      idempotencyKey: parseIdempotencyKey('v2-transition-start'),
      transition: { type: 'start' as const },
    };
    const started = await repository.transitionQuest(
      SYNTHETIC_MEMBER_ACTOR,
      startInput,
    );
    expect(started.quest).toMatchObject({
      status: 'in-progress',
      revision: 2,
    });
    expect(started.progressEvent).toMatchObject({
      type: 'started',
      previousStatus: 'open',
      newStatus: 'in-progress',
    });
    expect(started.revision).toMatchObject({
      questId: lanternId,
      revision: 2,
      action: 'started',
    });
    await expect(
      repository.transitionQuest(SYNTHETIC_MEMBER_ACTOR, startInput),
    ).resolves.toEqual(started);
    await expect(
      repository.transitionQuest(SYNTHETIC_MEMBER_ACTOR, {
        ...startInput,
        expectedRevision: 2,
      }),
    ).rejects.toThrow(IdempotencyConflictError);
    await expect(
      repository.transitionQuest(SYNTHETIC_MEMBER_ACTOR, {
        ...startInput,
        idempotencyKey: parseIdempotencyKey('v2-transition-stale'),
      }),
    ).rejects.toThrow(RevisionConflictError);
    await expect(
      repository.transitionQuest(SYNTHETIC_MEMBER_ACTOR, {
        ...startInput,
        questId: parseQuestId('quest-missing'),
        idempotencyKey: parseIdempotencyKey('v2-transition-missing'),
      }),
    ).rejects.toThrow(NotFoundError);
    await expect(
      repository.transitionQuest(SYNTHETIC_MEMBER_ACTOR, {
        ...startInput,
        expectedRevision: 2,
        idempotencyKey: parseIdempotencyKey('v2-transition-invalid'),
        transition: { type: 'dispute', reason: 'Not completed yet' },
      }),
    ).rejects.toThrow(InvalidTransitionError);

    const completed = await repository.transitionQuest(SYNTHETIC_MEMBER_ACTOR, {
      questId: lanternId,
      expectedRevision: 2,
      idempotencyKey: parseIdempotencyKey('v2-transition-complete'),
      transition: { type: 'complete', note: '  Finished  ' },
    });
    expect(completed.quest).toMatchObject({
      status: 'completed',
      revision: 3,
      completion: {
        completedByMemberId: parseMemberId('member-rowan'),
        completedAt: T0,
        note: 'Finished',
      },
    });
    const disputed = await repository.transitionQuest(SYNTHETIC_PREVIEW_ACTOR, {
      questId: lanternId,
      expectedRevision: 3,
      idempotencyKey: parseIdempotencyKey('v2-transition-dispute'),
      transition: { type: 'dispute', reason: 'Needs review' },
    });
    expect(disputed.quest).toMatchObject({
      status: 'disputed',
      revision: 4,
      dispute: {
        disputedByMemberId: parseMemberId('member-robin'),
        originalCompletion: {
          completedByMemberId: parseMemberId('member-rowan'),
        },
      },
    });
    expect(disputed.progressEvent).toMatchObject({
      type: 'disputed',
      previousStatus: 'completed',
      newStatus: 'disputed',
      reason: 'Needs review',
    });
    const resolved = await repository.transitionQuest(SYNTHETIC_MEMBER_ACTOR, {
      questId: lanternId,
      expectedRevision: 4,
      idempotencyKey: parseIdempotencyKey('v2-transition-resolve'),
      transition: {
        type: 'resolve-dispute',
        reason: 'Original completion stands',
        outcome: 'upheld-completion',
      },
    });
    expect(resolved.quest).toMatchObject({
      status: 'completed',
      revision: 5,
      disputeResolution: {
        resolvedByMemberId: parseMemberId('member-rowan'),
        outcome: 'upheld-completion',
      },
    });

    const revisions = await repository.listQuestRevisions(
      SYNTHETIC_PREVIEW_ACTOR,
      lanternId,
    );
    expect(revisions).toHaveLength(5);
    expect(revisions.map((revision) => revision.revision)).toEqual([
      1, 2, 3, 4, 5,
    ]);
    const progress = await repository.listProgressEvents(
      SYNTHETIC_PREVIEW_ACTOR,
      lanternId,
    );
    expect(progress.map((event) => event.type)).toEqual([
      'started',
      'completed',
      'disputed',
      'dispute-resolved',
    ]);
    expect(transport.readSheet('MutationJournal')).toHaveLength(5);
    await expect(
      repository.transitionQuest(SYNTHETIC_REVOKED_ACTOR, startInput),
    ).rejects.toThrow(AuthorizationError);
    await expect(
      repository.transitionQuest(
        { memberId: parseMemberId('member-unknown') },
        startInput,
      ),
    ).rejects.toThrow(AuthenticationError);
  });

  it('recovers pending quest mutations across fresh repository instances and conflicts fail closed', async () => {
    const { repository, transport, serializer } = await setup();
    const lanternId = parseQuestId('quest-lantern-hollow');
    const startInput = {
      questId: lanternId,
      expectedRevision: 1,
      idempotencyKey: parseIdempotencyKey('v2-recover-start'),
      transition: { type: 'start' as const },
    };
    transport.queueBatchUpdateValuesFailure('partial', {
      applyCount: 0,
      match: (data) => data.some((item) => item.range === 'Quests!A1'),
    });
    await expect(
      repository.transitionQuest(SYNTHETIC_MEMBER_ACTOR, startInput),
    ).rejects.toThrow(SheetsTransportError);
    expect(
      decodeQuestRowV2(transport.readSheet('Quests')[1] as SheetCellValue[]),
    ).toMatchObject({ revision: 1, status: 'open' });

    const fresh = new SheetsFamilyQuestRepositoryV2({
      transport,
      spreadsheetId,
      environment: 'staging',
      activation: 'enabled',
      serializer,
      clock: { now: () => T1 },
    });
    const recovered = await fresh.transitionQuest(
      SYNTHETIC_MEMBER_ACTOR,
      startInput,
    );
    expect(recovered.quest).toMatchObject({
      id: lanternId,
      status: 'in-progress',
      revision: 2,
    });
    expect(transport.readSheet('MutationJournal')).toHaveLength(2);
    expect(
      decodeQuestRowV2(transport.readSheet('Quests')[1] as SheetCellValue[]),
    ).toMatchObject({ status: 'in-progress', revision: 2 });

    transport.queueBatchUpdateValuesFailure('after', {
      match: (data) => data.some((item) => item.range === 'Quests!A1'),
    });
    const ambiguousInput = {
      questId: lanternId,
      expectedRevision: 2,
      idempotencyKey: parseIdempotencyKey('v2-recover-complete'),
      transition: { type: 'complete' as const },
    };
    await expect(
      fresh.transitionQuest(SYNTHETIC_MEMBER_ACTOR, ambiguousInput),
    ).rejects.toThrow(/ambiguous/);
    const freshAgain = new SheetsFamilyQuestRepositoryV2({
      transport,
      spreadsheetId,
      environment: 'staging',
      activation: 'enabled',
      serializer,
      clock: { now: () => T2 },
    });
    const reconciled = await freshAgain.transitionQuest(
      SYNTHETIC_MEMBER_ACTOR,
      ambiguousInput,
    );
    expect(reconciled.quest).toMatchObject({
      status: 'completed',
      revision: 3,
    });

    transport.queueBatchUpdateValuesFailure('partial', {
      applyCount: 0,
      match: (data) => data.some((item) => item.range === 'Quests!A1'),
    });
    const conflictedInput = {
      questId: lanternId,
      expectedRevision: 3,
      idempotencyKey: parseIdempotencyKey('v2-recover-conflict'),
      transition: { type: 'dispute' as const, reason: 'Later' },
    };
    await expect(
      freshAgain.transitionQuest(SYNTHETIC_MEMBER_ACTOR, conflictedInput),
    ).rejects.toThrow(SheetsTransportError);
    const rows = transport.readSheet('Quests');
    const changed = assertValidQuest({
      ...decodeQuestRowV2(rows[1] as SheetCellValue[]),
      revision: 4,
      title: 'Concurrent edit',
      updatedAt: T2,
    });
    transport.setSheetValues('Quests', [
      rows[0] as SheetCellValue[],
      encodeQuestRowV2(changed),
      ...rows.slice(2),
    ]);
    await expect(
      freshAgain.transitionQuest(SYNTHETIC_MEMBER_ACTOR, conflictedInput),
    ).rejects.toThrow(/recovery conflict on sheet Quests/);
    expect(transport.readSheet('Quests')[1]?.[1]).toBe('Concurrent edit');
  });

  it('recovers pending invitation claims before competing revocation and serializes concurrency', async () => {
    const { repository, transport, serializer } = await setup();
    const identity: VerifiedIdentity = {
      provider: 'github',
      subject: 'synthetic-new-member',
    };
    const claimInput = {
      invitationId: parseInvitationId('invitation-synthetic-1'),
      idempotencyKey: parseIdempotencyKey('v2-claim-1'),
      tokenHash: 'a'.repeat(64),
      memberId: parseMemberId('member-newcomer'),
      displayName: 'Newcomer',
    };
    transport.queueBatchUpdateValuesFailure('partial', {
      applyCount: 0,
      match: (data) => data.some((item) => item.range === 'Invitations!A1'),
    });
    await expect(
      repository.claimInvitation(identity, claimInput),
    ).rejects.toThrow(SheetsTransportError);

    const fresh = new SheetsFamilyQuestRepositoryV2({
      transport,
      spreadsheetId,
      environment: 'staging',
      activation: 'enabled',
      serializer,
      clock: { now: () => T1 },
    });
    await expect(
      fresh.revokeInvitation(SYNTHETIC_PREVIEW_ACTOR, {
        invitationId: parseInvitationId('invitation-synthetic-1'),
        idempotencyKey: parseIdempotencyKey('v2-competing-revoke'),
      }),
    ).rejects.toThrow(AuthorizationError);
    expect(
      decodeInvitationRowV2(
        transport.readSheet('Invitations')[1] as SheetCellValue[],
      ),
    ).toMatchObject({
      status: 'accepted',
      acceptedByMemberId: parseMemberId('member-newcomer'),
    });
    const members = await fresh.listMembers(SYNTHETIC_PREVIEW_ACTOR);
    expect(members.some((member) => member.id === 'member-newcomer')).toBe(
      true,
    );
    const claimedAgain = await fresh.claimInvitation(identity, claimInput);
    expect(claimedAgain.member).toMatchObject({
      id: 'member-newcomer',
      identityProvider: 'github',
      identitySubject: 'synthetic-new-member',
    });
    await expect(
      fresh.resolveMemberByIdentity(identity),
    ).resolves.toMatchObject({ id: 'member-newcomer' });

    const second = new SheetsFamilyQuestRepositoryV2({
      transport,
      spreadsheetId,
      environment: 'staging',
      activation: 'enabled',
      serializer,
      clock: { now: () => T0 },
    });
    const results = await Promise.allSettled([
      repository.transitionQuest(SYNTHETIC_MEMBER_ACTOR, {
        questId: parseQuestId('quest-lantern-hollow'),
        expectedRevision: 1,
        idempotencyKey: parseIdempotencyKey('v2-concurrent-a'),
        transition: { type: 'start' },
      }),
      second.transitionQuest(SYNTHETIC_PREVIEW_ACTOR, {
        questId: parseQuestId('quest-lantern-hollow'),
        expectedRevision: 1,
        idempotencyKey: parseIdempotencyKey('v2-concurrent-b'),
        transition: { type: 'start' },
      }),
    ]);
    const fulfilled = results.filter((result) => result.status === 'fulfilled');
    const rejected = results.filter((result) => result.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
  });

  it('creates, revokes and claims invitations with identity binding and expiry enforcement', async () => {
    const clock = expiryClock(Date.parse(T0));
    const { repository, transport } = await setup({ clock });
    const created = await repository.createInvitation(
      SYNTHETIC_PREVIEW_ACTOR,
      createInvitationInput(),
    );
    expect(created).toMatchObject({
      status: 'pending',
      recipientIdentityProvider: 'github',
      recipientIdentitySubject: 'synthetic-v2-recipient',
    });
    await expect(
      repository.createInvitation(
        SYNTHETIC_PREVIEW_ACTOR,
        createInvitationInput(),
      ),
    ).resolves.toEqual(created);
    await expect(
      repository.createInvitation(
        SYNTHETIC_PREVIEW_ACTOR,
        createInvitationInput({
          idempotencyKey: parseIdempotencyKey('v2-invite-duplicate-recipient'),
          recipientLabel: 'Different',
          tokenHash: 'e'.repeat(64),
        }),
      ),
    ).rejects.toThrow(/recipient identities must be unique/);
    await expect(
      repository.createInvitation(
        SYNTHETIC_PREVIEW_ACTOR,
        createInvitationInput({
          idempotencyKey: parseIdempotencyKey('v2-invite-duplicate-token'),
          recipientIdentitySubject: 'synthetic-other-recipient',
        }),
      ),
    ).rejects.toThrow(/token hashes must be unique/);
    const extraInvitation = await repository.createInvitation(
      SYNTHETIC_PREVIEW_ACTOR,
      createInvitationInput({
        idempotencyKey: parseIdempotencyKey('v2-invite-extra'),
        recipientLabel: 'Different',
        recipientIdentitySubject: 'synthetic-extra-recipient',
        tokenHash: 'e'.repeat(64),
      }),
    );
    expect(extraInvitation).toMatchObject({ recipientLabel: 'Different' });
    await expect(
      repository.createInvitation(
        SYNTHETIC_PREVIEW_ACTOR,
        createInvitationInput({
          recipientLabel: 'Different again',
        }),
      ),
    ).rejects.toThrow(IdempotencyConflictError);
    await expect(
      repository.createInvitation(
        SYNTHETIC_MEMBER_ACTOR,
        createInvitationInput({
          idempotencyKey: parseIdempotencyKey('v2-invite-forbidden'),
        }),
      ),
    ).rejects.toThrow(AuthorizationError);

    const revoked = await repository.revokeInvitation(SYNTHETIC_PREVIEW_ACTOR, {
      invitationId: created.id,
      idempotencyKey: parseIdempotencyKey('v2-revoke-created'),
    });
    expect(revoked).toMatchObject({
      status: 'revoked',
      revokedAt: T0,
    });
    await expect(
      repository.revokeInvitation(SYNTHETIC_PREVIEW_ACTOR, {
        invitationId: created.id,
        idempotencyKey: parseIdempotencyKey('v2-revoke-again'),
      }),
    ).rejects.toThrow(AuthorizationError);
    await expect(
      repository.claimInvitation(
        {
          provider: 'github',
          subject: 'synthetic-v2-recipient',
        },
        {
          invitationId: created.id,
          idempotencyKey: parseIdempotencyKey('v2-claim-revoked'),
          tokenHash: 'a'.repeat(64),
          memberId: parseMemberId('member-revoked-invite'),
          displayName: 'Revoked',
        },
      ),
    ).rejects.toThrow(AuthorizationError);

    const freshInvitation = await repository.createInvitation(
      SYNTHETIC_PREVIEW_ACTOR,
      createInvitationInput({
        idempotencyKey: parseIdempotencyKey('v2-invite-fresh'),
        recipientIdentitySubject: 'synthetic-fresh-member',
        recipientLabel: 'Fresh Member',
        tokenHash: 'd'.repeat(64),
      }),
    );
    await expect(
      repository.claimInvitation(
        { provider: 'github', subject: 'synthetic-fresh-member' },
        {
          invitationId: freshInvitation.id,
          idempotencyKey: parseIdempotencyKey('v2-claim-wrong-token'),
          tokenHash: 'b'.repeat(64),
          memberId: parseMemberId('member-fresh'),
          displayName: 'Fresh',
        },
      ),
    ).rejects.toThrow(AuthenticationError);
    await expect(
      repository.claimInvitation(
        { provider: 'microsoft-entra', subject: 'synthetic-fresh-member' },
        {
          invitationId: freshInvitation.id,
          idempotencyKey: parseIdempotencyKey('v2-claim-wrong-identity'),
          tokenHash: 'd'.repeat(64),
          memberId: parseMemberId('member-fresh'),
          displayName: 'Fresh',
        },
      ),
    ).rejects.toThrow(AuthorizationError);
    const claimed = await repository.claimInvitation(
      { provider: 'github', subject: 'synthetic-fresh-member' },
      {
        invitationId: freshInvitation.id,
        idempotencyKey: parseIdempotencyKey('v2-claim-fresh'),
        tokenHash: 'd'.repeat(64),
        memberId: parseMemberId('member-fresh'),
        displayName: 'Fresh',
      },
    );
    expect(claimed.invitation).toMatchObject({
      status: 'accepted',
      acceptedByMemberId: parseMemberId('member-fresh'),
      claimedAt: T0,
    });
    expect(claimed.member).toMatchObject({
      id: parseMemberId('member-fresh'),
      role: 'member',
      status: 'active',
      identityProvider: 'github',
      identitySubject: 'synthetic-fresh-member',
    });
    await expect(
      repository.claimInvitation(
        { provider: 'github', subject: 'synthetic-fresh-member' },
        {
          invitationId: freshInvitation.id,
          idempotencyKey: parseIdempotencyKey('v2-claim-fresh'),
          tokenHash: 'd'.repeat(64),
          memberId: parseMemberId('member-fresh'),
          displayName: 'Fresh',
        },
      ),
    ).resolves.toEqual(claimed);
    await expect(
      repository.claimInvitation(
        { provider: 'github', subject: 'synthetic-fresh-member' },
        {
          invitationId: freshInvitation.id,
          idempotencyKey: parseIdempotencyKey('v2-claim-duplicate'),
          tokenHash: 'd'.repeat(64),
          memberId: parseMemberId('member-other'),
          displayName: 'Other',
        },
      ),
    ).rejects.toThrow(AuthorizationError);

    const expiring = await repository.createInvitation(
      SYNTHETIC_PREVIEW_ACTOR,
      createInvitationInput({
        idempotencyKey: parseIdempotencyKey('v2-invite-expiring'),
        recipientIdentitySubject: 'synthetic-expiring',
        recipientLabel: 'Expiring',
        tokenHash: 'c'.repeat(64),
        expiresAt: parseIsoDateTime('2026-01-10T00:01:00.000Z'),
      }),
    );
    clock.advance(2 * 60 * 1000);
    await expect(
      repository.claimInvitation(
        { provider: 'github', subject: 'synthetic-expiring' },
        {
          invitationId: expiring.id,
          idempotencyKey: parseIdempotencyKey('v2-claim-expired'),
          tokenHash: 'c'.repeat(64),
          memberId: parseMemberId('member-expired'),
          displayName: 'Expired',
        },
      ),
    ).rejects.toThrow(AuthenticationError);
    expect(transport.readSheet('Invitations').length).toBeGreaterThan(1);
    const createdRows = transport.readSheet('Invitations');
    const createdRow = createdRows.find(
      (row) => row[0] === created.id,
    ) as SheetCellValue[];
    expect(
      assertValidInvitation(decodeInvitationRowV2(createdRow)).status,
    ).toBe('revoked');
    expect(assertValidMember(claimed.member).identityProvider).toBe('github');
  });

  it('rejects duplicate invitation state before persisting rows or journal entries', async () => {
    const { repository, transport } = await setup();
    const created = await repository.createInvitation(
      SYNTHETIC_PREVIEW_ACTOR,
      createInvitationInput(),
    );
    const invitationCount = transport.readSheet('Invitations').length;
    const journalCount = transport.readSheet('MutationJournal').length;
    await expect(
      repository.createInvitation(
        SYNTHETIC_PREVIEW_ACTOR,
        createInvitationInput({
          idempotencyKey: parseIdempotencyKey('v2-duplicate-recipient'),
          tokenHash: 'e'.repeat(64),
        }),
      ),
    ).rejects.toThrow(/recipient identities must be unique/);
    await expect(
      repository.createInvitation(
        SYNTHETIC_PREVIEW_ACTOR,
        createInvitationInput({
          idempotencyKey: parseIdempotencyKey('v2-duplicate-token'),
          recipientIdentitySubject: 'synthetic-duplicate-other',
        }),
      ),
    ).rejects.toThrow(/token hashes must be unique/);
    expect(transport.readSheet('Invitations')).toHaveLength(invitationCount);
    expect(transport.readSheet('MutationJournal')).toHaveLength(journalCount);
    await expect(
      repository.listInvitations(SYNTHETIC_PREVIEW_ACTOR),
    ).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: created.id, status: 'pending' }),
      ]),
    );
  });

  it('keeps v1 schema writes compatible while v2 activation remains explicit', async () => {
    const { transport } = await setup();
    const v2 = new SheetsFamilyQuestRepositoryV2({
      transport,
      spreadsheetId,
      environment: 'staging',
      activation: 'enabled',
      serializer: createInMemoryWriteSerializer(),
    });
    expect(v2.environment).toBe('staging');
    const disabled = (() => {
      try {
        return new SheetsFamilyQuestRepositoryV2({
          transport,
          spreadsheetId,
          environment: 'staging',
        });
      } catch (error) {
        return error;
      }
    })();
    expect(disabled).toBeInstanceOf(AuthorizationError);
    expect(
      encodeInvitationRowV2({
        ...SYNTHETIC_INVITATIONS[0],
        issuedAt: T0,
        expiresAt: T3,
      })[0],
    ).toBe('invitation-synthetic-1');
  });
});
