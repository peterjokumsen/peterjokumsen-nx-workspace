import type { FamilyQuestApiOptions } from '@peterjokumsen/family-quest/api';
import {
  AuthenticationError,
  AuthorizationError,
  DomainValidationError,
  IdempotencyConflictError,
  InvalidTransitionError,
  NotFoundError,
  RevisionConflictError,
  SYNTHETIC_ASSETS,
  SYNTHETIC_CHARACTERS,
  SYNTHETIC_FAMILY_QUESTS,
  SYNTHETIC_IDENTITIES_BY_MEMBER,
  SYNTHETIC_INVITATIONS,
  SYNTHETIC_MEMBERS,
  SYNTHETIC_MEMBER_ACTOR,
  SYNTHETIC_PREVIEW_ACTOR,
  SYNTHETIC_PROGRESS_EVENTS,
  SYNTHETIC_QUEST_REVISIONS,
  SYNTHETIC_REVOKED_ACTOR,
  assertValidInvitation,
  assertValidQuest,
  assertValidQuestRevision,
  buildProgressEventId,
  buildRevisionId,
  createDeterministicClock,
  parseIdempotencyKey,
  parseInvitationId,
  parseIsoDateTime,
  parseMemberId,
  parseQuestId,
  parseRevisionId,
  type AuthenticatedActor,
  type Quest,
  type QuestRevision,
  type VerifiedIdentity,
} from '@peterjokumsen/family-quest/domain';
import {
  decodeInvitationRow,
  decodeQuestRevisionRow,
  decodeQuestRow,
  decodeRequestRow,
  encodeInvitationRow,
  encodeQuestRevisionRow,
  encodeQuestRow,
} from './rows';
import {
  FAMILY_QUEST_SHEETS_SCHEMA_VERSION,
  FAMILY_QUEST_SHEET_HEADERS,
  initializeFamilyQuestSchema,
  readFamilyQuestSheetTables,
} from './schema';
import {
  createSyntheticFamilyQuestSeed,
  seedFamilyQuestSheets,
  type FamilyQuestSheetSeed,
} from './seed';
import { createInMemoryWriteSerializer } from './serializer';
import {
  SheetsFamilyQuestRepository,
  type SheetsFamilyQuestRepositoryOptions,
} from './sheets-repository';
import { FakeGoogleSheetsTransport, SheetsTransportError } from './transport';

const spreadsheetId = 'repository-test-sheet';
const adminSage: AuthenticatedActor = {
  memberId: parseMemberId('member-sage'),
};
const unknownActor: AuthenticatedActor = {
  memberId: parseMemberId('member-unknown'),
};
const lanternId = parseQuestId('quest-lantern-hollow');
const picnicId = parseQuestId('quest-picnic-meadow');
const libraryId = parseQuestId('quest-library-map');
const missingQuestId = parseQuestId('quest-missing');
const githubIdentity: VerifiedIdentity = {
  provider: 'github',
  subject: 'synthetic-rowan',
};

async function setup(
  seed: FamilyQuestSheetSeed = createSyntheticFamilyQuestSeed(),
) {
  const transport = new FakeGoogleSheetsTransport(spreadsheetId);
  const serializer = createInMemoryWriteSerializer();
  const clock = createDeterministicClock();
  const schemaOptions = { transport, spreadsheetId, serializer, clock };
  await initializeFamilyQuestSchema(schemaOptions);
  await seedFamilyQuestSheets(schemaOptions, seed);
  const options: SheetsFamilyQuestRepositoryOptions = {
    transport,
    spreadsheetId,
    serializer,
    clock,
  };
  const repository = new SheetsFamilyQuestRepository(options);
  return { transport, serializer, repository, options };
}

function createInvitationInput(
  overrides: Record<string, unknown> = {},
): Parameters<SheetsFamilyQuestRepository['createInvitation']>[1] {
  return {
    idempotencyKey: parseIdempotencyKey('sheet-invite-1'),
    recipientLabel: 'Synthetic Recipient',
    recipientIdentityProvider: 'github',
    recipientIdentitySubject: 'synthetic-sheet-recipient',
    role: 'member',
    tokenHash: 'a'.repeat(64),
    expiresAt: parseIsoDateTime('2030-01-01T00:00:00.000Z'),
    ...overrides,
  } as Parameters<SheetsFamilyQuestRepository['createInvitation']>[1];
}

describe('SheetsFamilyQuestRepository contract', () => {
  it('implements deterministic reads, batch reads and authorization', async () => {
    const { repository, transport } = await setup();
    const batchGetSpy = jest.spyOn(transport, 'batchGetValues');

    const quests = await repository.listQuests(SYNTHETIC_PREVIEW_ACTOR);
    expect(quests).toEqual(SYNTHETIC_FAMILY_QUESTS);
    expect(await repository.listQuests(SYNTHETIC_MEMBER_ACTOR)).toEqual(
      SYNTHETIC_FAMILY_QUESTS,
    );
    expect(batchGetSpy).toHaveBeenCalledTimes(2);
    const queriedSheet = transport.readSheet('Quests');
    expect(queriedSheet).toHaveLength(SYNTHETIC_FAMILY_QUESTS.length + 1);
    expect(
      await repository.getQuest(SYNTHETIC_PREVIEW_ACTOR, lanternId),
    ).toEqual(SYNTHETIC_FAMILY_QUESTS[0]);
    expect(await repository.listMembers(SYNTHETIC_PREVIEW_ACTOR)).toEqual(
      SYNTHETIC_MEMBERS,
    );
    expect(await repository.listCharacters(SYNTHETIC_PREVIEW_ACTOR)).toEqual(
      SYNTHETIC_CHARACTERS,
    );
    expect(await repository.listInvitations(SYNTHETIC_PREVIEW_ACTOR)).toEqual(
      SYNTHETIC_INVITATIONS,
    );
    expect(await repository.listAssets(SYNTHETIC_PREVIEW_ACTOR)).toEqual(
      SYNTHETIC_ASSETS,
    );
    expect(
      await repository.listQuestRevisions(SYNTHETIC_PREVIEW_ACTOR, lanternId),
    ).toEqual(
      SYNTHETIC_QUEST_REVISIONS.filter(
        (revision) => revision.questId === lanternId,
      ),
    );
    expect(
      await repository.listProgressEvents(SYNTHETIC_PREVIEW_ACTOR, picnicId),
    ).toEqual(
      SYNTHETIC_PROGRESS_EVENTS.filter((event) => event.questId === picnicId),
    );
    expect(
      await repository.resolveMemberByIdentity(githubIdentity),
    ).toMatchObject({ id: 'member-rowan' });
    expect(
      await repository.resolveMemberByIdentity({
        provider: 'github',
        subject: 'synthetic-unknown-identity',
      }),
    ).toBeNull();
    expect(
      await repository.resolveMemberByIdentity({
        provider: 'github',
        subject: 'synthetic-casey',
      }),
    ).toMatchObject({ id: 'member-casey', status: 'revoked' });

    const apiOptions: FamilyQuestApiOptions = { repository };
    expect(apiOptions.repository).toBe(repository);

    await expect(repository.listQuests(unknownActor)).rejects.toThrow(
      AuthenticationError,
    );
    await expect(
      repository.listMembers(SYNTHETIC_REVOKED_ACTOR),
    ).rejects.toThrow(AuthorizationError);
    await expect(
      repository.listInvitations(SYNTHETIC_MEMBER_ACTOR),
    ).rejects.toThrow(AuthorizationError);
    await expect(
      repository.getQuest(SYNTHETIC_PREVIEW_ACTOR, missingQuestId),
    ).rejects.toThrow(NotFoundError);
    await expect(
      repository.listQuestRevisions(SYNTHETIC_PREVIEW_ACTOR, missingQuestId),
    ).rejects.toThrow(NotFoundError);
    await expect(
      repository.listProgressEvents(SYNTHETIC_PREVIEW_ACTOR, missingQuestId),
    ).rejects.toThrow(NotFoundError);
    await expect(
      repository.getQuest(SYNTHETIC_PREVIEW_ACTOR, 'Bad' as typeof lanternId),
    ).rejects.toThrow(DomainValidationError);
    await expect(
      repository.resolveMemberByIdentity({
        provider: 'github',
        subject: '',
      }),
    ).rejects.toThrow(DomainValidationError);
  });

  it('transitions quests with durable idempotency, revisions, conflicts and recovery', async () => {
    const { repository, transport, serializer } = await setup();
    const startInput = {
      questId: lanternId,
      expectedRevision: 1,
      idempotencyKey: parseIdempotencyKey('sheet-start-1'),
      transition: { type: 'start' as const },
    };
    const first = await repository.transitionQuest(
      SYNTHETIC_MEMBER_ACTOR,
      startInput,
    );
    expect(first.quest).toMatchObject({
      id: lanternId,
      status: 'in-progress',
      revision: 2,
    });
    expect(first.progressEvent.id).toBe('progress-quest-lantern-hollow-2');
    expect(first.revision.id).toBe('revision-quest-lantern-hollow-2');

    const retry = await repository.transitionQuest(
      SYNTHETIC_MEMBER_ACTOR,
      startInput,
    );
    expect(retry).toEqual(first);
    await expect(
      repository.transitionQuest(SYNTHETIC_MEMBER_ACTOR, {
        ...startInput,
        expectedRevision: 2,
      }),
    ).rejects.toThrow(IdempotencyConflictError);
    await expect(
      repository.transitionQuest(SYNTHETIC_MEMBER_ACTOR, {
        ...startInput,
        idempotencyKey: parseIdempotencyKey('sheet-start-stale'),
      }),
    ).rejects.toThrow(RevisionConflictError);
    await expect(
      repository.transitionQuest(SYNTHETIC_MEMBER_ACTOR, {
        ...startInput,
        questId: missingQuestId,
        idempotencyKey: parseIdempotencyKey('sheet-start-missing'),
      }),
    ).rejects.toThrow(NotFoundError);
    await expect(
      repository.transitionQuest(SYNTHETIC_MEMBER_ACTOR, {
        ...startInput,
        questId: picnicId,
        idempotencyKey: parseIdempotencyKey('sheet-start-invalid'),
      }),
    ).rejects.toThrow(InvalidTransitionError);
    await expect(
      repository.transitionQuest(SYNTHETIC_MEMBER_ACTOR, {
        ...startInput,
        expectedRevision: 0,
        idempotencyKey: parseIdempotencyKey('sheet-start-bad-revision'),
      }),
    ).rejects.toThrow(DomainValidationError);
    await expect(
      repository.transitionQuest(unknownActor, startInput),
    ).rejects.toThrow(AuthenticationError);
    await expect(
      repository.transitionQuest(SYNTHETIC_REVOKED_ACTOR, startInput),
    ).rejects.toThrow(AuthorizationError);

    expect(
      await repository.listQuestRevisions(SYNTHETIC_PREVIEW_ACTOR, lanternId),
    ).toHaveLength(2);
    expect(
      await repository.listProgressEvents(SYNTHETIC_PREVIEW_ACTOR, lanternId),
    ).toHaveLength(1);

    // Partial entity write leaves the pending request; a fresh instance repairs it.
    transport.queueBatchUpdateValuesFailure('partial', {
      applyCount: 0,
      match: (data) => data.some((item) => item.range === 'Quests!A1'),
    });
    const partialInput = {
      questId: picnicId,
      expectedRevision: 1,
      idempotencyKey: parseIdempotencyKey('sheet-complete-partial'),
      transition: { type: 'complete' as const, note: 'Synthetic note' },
    };
    await expect(
      repository.transitionQuest(SYNTHETIC_MEMBER_ACTOR, partialInput),
    ).rejects.toThrow(SheetsTransportError);
    const freshInstance = new SheetsFamilyQuestRepository({
      transport,
      spreadsheetId,
      clock: createDeterministicClock('2026-02-01T00:00:00.000Z'),
      serializer,
    });
    const recovered = await freshInstance.transitionQuest(
      SYNTHETIC_MEMBER_ACTOR,
      partialInput,
    );
    expect(recovered.quest).toMatchObject({
      id: picnicId,
      status: 'completed',
    });
    expect(
      await freshInstance.getQuest(SYNTHETIC_PREVIEW_ACTOR, picnicId),
    ).toEqual(recovered.quest);

    // Ambiguous failure after entity writes: retry reconciles matching rows.
    transport.queueBatchUpdateValuesFailure('after', {
      match: (data) => data.some((item) => item.range === 'Quests!A1'),
    });
    const ambiguousInput = {
      questId: libraryId,
      expectedRevision: 1,
      idempotencyKey: parseIdempotencyKey('sheet-dispute-ambiguous'),
      transition: { type: 'dispute' as const, reason: 'Synthetic dispute' },
    };
    await expect(
      repository.transitionQuest(SYNTHETIC_MEMBER_ACTOR, ambiguousInput),
    ).rejects.toThrow(SheetsTransportError);
    const reconciled = await freshInstance.transitionQuest(
      SYNTHETIC_MEMBER_ACTOR,
      ambiguousInput,
    );
    expect(reconciled.quest).toMatchObject({
      id: libraryId,
      status: 'disputed',
      revision: 2,
    });
    expect(
      await freshInstance.listQuestRevisions(
        SYNTHETIC_PREVIEW_ACTOR,
        libraryId,
      ),
    ).toHaveLength(2);
    expect(
      await freshInstance.listProgressEvents(
        SYNTHETIC_PREVIEW_ACTOR,
        libraryId,
      ),
    ).toHaveLength(2);

    // Partial failure on a completed quest state exercises replace-on-recovery.
    transport.queueBatchUpdateValuesFailure('partial', {
      applyCount: 0,
      match: (data) => data.some((item) => item.range === 'Quests!A1'),
    });
    const replaceInput = {
      questId: lanternId,
      expectedRevision: 2,
      idempotencyKey: parseIdempotencyKey('sheet-complete-lantern'),
      transition: { type: 'complete' as const },
    };
    await expect(
      repository.transitionQuest(SYNTHETIC_MEMBER_ACTOR, replaceInput),
    ).rejects.toThrow(SheetsTransportError);
    const replaced = await freshInstance.transitionQuest(
      SYNTHETIC_MEMBER_ACTOR,
      replaceInput,
    );
    expect(replaced.quest.status).toBe('completed');
    expect(replaced.quest.completionHistory).toHaveLength(1);

    // Explain/cover getQuest NotFound branch and invalid transition request.
    await expect(
      freshInstance.transitionQuest(SYNTHETIC_MEMBER_ACTOR, {
        ...startInput,
        idempotencyKey: parseIdempotencyKey('sheet-invalid-transition-input'),
        transition: { type: 'dispute', reason: ' ' },
      }),
    ).rejects.toThrow(DomainValidationError);
  });

  it('rejects recovery conflicts and unsupported pending operations', async () => {
    const { repository, transport } = await setup();
    const input = {
      questId: lanternId,
      expectedRevision: 1,
      idempotencyKey: parseIdempotencyKey('sheet-conflict-start'),
      transition: { type: 'start' as const },
    };
    transport.queueBatchUpdateValuesFailure('partial', {
      applyCount: 0,
      match: (data) => data.some((item) => item.range === 'Quests!A1'),
    });
    await expect(
      repository.transitionQuest(SYNTHETIC_MEMBER_ACTOR, input),
    ).rejects.toThrow(SheetsTransportError);

    // A newer competing quest revision cannot be overwritten by recovery.
    const questRows = transport.readSheet('Quests');
    const lanternRow = questRows.find(
      (row) => row[0] === lanternId,
    ) as string[];
    const altered = assertValidQuest({
      ...decodeQuestRow(lanternRow),
      revision: 3,
      title: 'Concurrent writer',
    });
    transport.setSheetValues(
      'Quests',
      questRows.map((row) =>
        row[0] === lanternId ? encodeQuestRow(altered) : row,
      ),
    );
    await expect(
      repository.transitionQuest(SYNTHETIC_MEMBER_ACTOR, input),
    ).rejects.toThrow(/recovery conflict on sheet Quests/);

    // Restore and test invitation pending replacement conflict.
    const invitationSetup = await setup();
    const revokeInput = {
      invitationId: parseInvitationId('invitation-synthetic-1'),
      idempotencyKey: parseIdempotencyKey('sheet-revoke-conflict'),
    };
    invitationSetup.transport.queueBatchUpdateValuesFailure('partial', {
      applyCount: 0,
      match: (data) => data.some((item) => item.range === 'Invitations!A1'),
    });
    await expect(
      invitationSetup.repository.revokeInvitation(
        SYNTHETIC_PREVIEW_ACTOR,
        revokeInput,
      ),
    ).rejects.toThrow(SheetsTransportError);
    const invitationRows = invitationSetup.transport.readSheet('Invitations');
    const invitationRow = invitationRows[1] as string[];
    const accepted = assertValidInvitation({
      ...decodeInvitationRow(invitationRow),
      status: 'accepted',
      acceptedByMemberId: parseMemberId('member-rowan'),
    });
    invitationSetup.transport.setSheetValues('Invitations', [
      invitationRows[0] as string[],
      encodeInvitationRow(accepted),
      ...invitationRows.slice(2),
    ]);
    await expect(
      invitationSetup.repository.revokeInvitation(
        SYNTHETIC_PREVIEW_ACTOR,
        revokeInput,
      ),
    ).rejects.toThrow(/recovery conflict on sheet Invitations/);

    // Non-quest/invitation sheets are insert-only during recovery.
    const revisionSetup = await setup();
    revisionSetup.transport.queueBatchUpdateValuesFailure('partial', {
      applyCount: 0,
      match: (data) => data.some((item) => item.range === 'Quests!A1'),
    });
    await expect(
      revisionSetup.repository.transitionQuest(SYNTHETIC_MEMBER_ACTOR, input),
    ).rejects.toThrow(SheetsTransportError);
    const requestsTable = await readFamilyQuestSheetTables(
      revisionSetup.transport,
      spreadsheetId,
      ['Requests'],
    );
    const requestRows = requestsTable.Requests as string[][];
    const pendingResult = decodeRequestRow(requestRows[1] as string[])
      .result as {
      revision: QuestRevision;
    };
    const conflictingRevision = assertValidQuestRevision({
      ...pendingResult.revision,
      actorMemberId: parseMemberId('member-sage'),
    });
    const revisionsRows = revisionSetup.transport.readSheet('Revisions');
    revisionSetup.transport.setSheetValues('Revisions', [
      ...revisionsRows,
      encodeQuestRevisionRow(conflictingRevision),
    ]);
    await expect(
      revisionSetup.repository.transitionQuest(SYNTHETIC_MEMBER_ACTOR, input),
    ).rejects.toThrow(/recovery conflict on sheet Revisions/);

    // Corrupt a pending operation name to verify fail-closed dispatch.
    const unknownSetup = await setup();
    unknownSetup.transport.queueBatchUpdateValuesFailure('partial', {
      applyCount: 0,
      match: (data) => data.some((item) => item.range === 'Quests!A1'),
    });
    await expect(
      unknownSetup.repository.transitionQuest(SYNTHETIC_MEMBER_ACTOR, input),
    ).rejects.toThrow(SheetsTransportError);
    const pendingRows = unknownSetup.transport.readSheet('Requests');
    const pendingRow = [...(pendingRows[1] as string[])];
    pendingRow[3] = 'unsupportedOperation';
    unknownSetup.transport.setSheetValues('Requests', [
      pendingRows[0] as string[],
      pendingRow,
    ]);
    await expect(
      unknownSetup.repository.transitionQuest(SYNTHETIC_MEMBER_ACTOR, input),
    ).rejects.toThrow(/Unsupported Family Quest durable request operation/);
    const invalidQuestsRow = unknownSetup.transport.readSheet('Quests');
    expect(invalidQuestsRow.length).toBeGreaterThan(1);
    expect(invalidQuestsRow[0]).toEqual([...FAMILY_QUEST_SHEET_HEADERS.Quests]);
    expect(FAMILY_QUEST_SHEET_HEADERS.Requests.includes('result')).toBe(true);
  });

  it('serializes concurrent transition attempts across repository instances', async () => {
    const { repository, transport, serializer } = await setup();
    const secondRepository = new SheetsFamilyQuestRepository({
      transport,
      spreadsheetId,
      serializer,
    });
    const results = await Promise.allSettled([
      repository.transitionQuest(SYNTHETIC_MEMBER_ACTOR, {
        questId: lanternId,
        expectedRevision: 1,
        idempotencyKey: parseIdempotencyKey('sheet-concurrent-a'),
        transition: { type: 'start' as const },
      }),
      secondRepository.transitionQuest(adminSage, {
        questId: lanternId,
        expectedRevision: 1,
        idempotencyKey: parseIdempotencyKey('sheet-concurrent-b'),
        transition: { type: 'start' as const },
      }),
    ]);
    const fulfilled = results.filter((result) => result.status === 'fulfilled');
    const rejected = results.filter((result) => result.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(
      RevisionConflictError,
    );
    expect(
      await repository.listQuestRevisions(SYNTHETIC_PREVIEW_ACTOR, lanternId),
    ).toHaveLength(2);
  });

  it('creates, claims and revokes invitations with durable idempotency and authorization', async () => {
    const { repository, transport, serializer } = await setup();
    const createInput = createInvitationInput();
    const created = await repository.createInvitation(adminSage, createInput);
    expect(created).toEqual({
      id: 'invitation-synthetic-2',
      recipientLabel: 'Synthetic Recipient',
      recipientIdentityProvider: 'github',
      recipientIdentitySubject: 'synthetic-sheet-recipient',
      role: 'member',
      tokenHash: 'a'.repeat(64),
      issuedByMemberId: 'member-sage',
      issuedAt: '2026-01-10T00:01:00.000Z',
      expiresAt: '2030-01-01T00:00:00.000Z',
      status: 'pending',
    });
    expect(await repository.createInvitation(adminSage, createInput)).toEqual(
      created,
    );
    await expect(
      repository.createInvitation(adminSage, {
        ...createInput,
        recipientLabel: 'Different Payload',
      }),
    ).rejects.toThrow(IdempotencyConflictError);
    await expect(
      repository.createInvitation(SYNTHETIC_MEMBER_ACTOR, {
        ...createInput,
        idempotencyKey: parseIdempotencyKey('sheet-invite-member-denied'),
      }),
    ).rejects.toThrow(AuthorizationError);
    await expect(
      repository.createInvitation(adminSage, {
        ...createInput,
        idempotencyKey: parseIdempotencyKey('sheet-invite-bad'),
        recipientLabel: ' ',
      }),
    ).rejects.toThrow(DomainValidationError);
    expect(
      await repository.listInvitations(SYNTHETIC_PREVIEW_ACTOR),
    ).toHaveLength(2);

    const identity: VerifiedIdentity = {
      provider: 'github',
      subject: 'synthetic-sheet-recipient',
    };
    const claimInput = {
      invitationId: parseInvitationId(created.id),
      idempotencyKey: parseIdempotencyKey('sheet-claim-1'),
      tokenHash: 'a'.repeat(64),
      memberId: parseMemberId('member-sheet-new'),
      displayName: 'Sheet New Member',
    };
    const claimed = await repository.claimInvitation(identity, claimInput);
    expect(claimed.member).toMatchObject({
      id: 'member-sheet-new',
      role: 'member',
      status: 'active',
    });
    expect(claimed.invitation.status).toBe('accepted');
    expect(await repository.claimInvitation(identity, claimInput)).toEqual(
      claimed,
    );
    await expect(repository.resolveMemberByIdentity(identity)).resolves.toEqual(
      claimed.member,
    );
    expect(await repository.listMembers(SYNTHETIC_PREVIEW_ACTOR)).toHaveLength(
      SYNTHETIC_MEMBERS.length + 1,
    );
    await expect(
      repository.claimInvitation(identity, {
        ...claimInput,
        idempotencyKey: parseIdempotencyKey('sheet-claim-reuse'),
        memberId: parseMemberId('member-sheet-second'),
      }),
    ).rejects.toThrow(AuthorizationError);

    const secondInvitation = await repository.createInvitation(adminSage, {
      ...createInput,
      idempotencyKey: parseIdempotencyKey('sheet-invite-second'),
      recipientIdentitySubject: 'synthetic-sheet-second',
    });
    // Partial failure while claiming repairs the inserted member and accepted invitation.
    transport.queueBatchUpdateValuesFailure('partial', {
      applyCount: 1,
      match: (data) => data.some((item) => item.range === 'Invitations!A1'),
    });
    const secondIdentity: VerifiedIdentity = {
      provider: 'github',
      subject: 'synthetic-sheet-second',
    };
    const secondClaim = {
      invitationId: parseInvitationId(secondInvitation.id),
      idempotencyKey: parseIdempotencyKey('sheet-claim-second'),
      tokenHash: 'a'.repeat(64),
      memberId: parseMemberId('member-sheet-second'),
      displayName: 'Second Sheet Member',
    };
    await expect(
      repository.claimInvitation(secondIdentity, secondClaim),
    ).rejects.toThrow(SheetsTransportError);
    const fresh = new SheetsFamilyQuestRepository({
      transport,
      spreadsheetId,
      serializer,
    });
    const recoveredClaim = await fresh.claimInvitation(
      secondIdentity,
      secondClaim,
    );
    expect(recoveredClaim.member.id).toBe('member-sheet-second');
    expect(recoveredClaim.invitation.status).toBe('accepted');

    const claimValidationScenarios: Array<{
      identity?: VerifiedIdentity;
      input: Record<string, unknown>;
      expected: unknown;
    }> = [
      {
        input: { tokenHash: 'short' },
        expected: DomainValidationError,
      },
      {
        input: {
          invitationId: parseInvitationId('invitation-missing'),
        },
        expected: NotFoundError,
      },
      {
        identity: { provider: 'github', subject: 'wrong-recipient' },
        input: {},
        expected: AuthorizationError,
      },
      {
        input: { tokenHash: 'b'.repeat(64) },
        expected: AuthenticationError,
      },
      {
        input: { memberId: parseMemberId('member-robin') },
        expected: DomainValidationError,
      },
      {
        identity: { provider: 'github', subject: 'synthetic-rowan' },
        input: {},
        expected: AuthorizationError,
      },
    ];
    const thirdInvitation = await repository.createInvitation(adminSage, {
      ...createInput,
      idempotencyKey: parseIdempotencyKey('sheet-invite-third'),
      recipientIdentitySubject: 'synthetic-sheet-third',
    });
    const thirdIdentity: VerifiedIdentity = {
      provider: 'github',
      subject: 'synthetic-sheet-third',
    };
    for (const [index, scenario] of claimValidationScenarios.entries()) {
      await expect(
        repository.claimInvitation(scenario.identity ?? thirdIdentity, {
          invitationId: parseInvitationId(thirdInvitation.id),
          idempotencyKey: parseIdempotencyKey(`sheet-claim-check-${index}`),
          tokenHash: 'a'.repeat(64),
          memberId: parseMemberId(`member-sheet-check-${index}`),
          displayName: 'Synthetic Claim',
          ...(scenario.input as Record<string, never>),
        }),
      ).rejects.toThrow(scenario.expected as never);
    }

    await expect(
      repository.claimInvitation(
        { provider: 'github', subject: 'synthetic-sheet-third' },
        {
          invitationId: parseInvitationId(thirdInvitation.id),
          idempotencyKey: parseIdempotencyKey('sheet-claim-bad-identity'),
          tokenHash: 'a'.repeat(64),
          memberId: parseMemberId('member-sheet-third'),
          displayName: 'Synthetic Claim',
        },
      ),
    ).resolves.toMatchObject({ member: { id: 'member-sheet-third' } });

    const fourthInvitation = await repository.createInvitation(adminSage, {
      ...createInput,
      idempotencyKey: parseIdempotencyKey('sheet-invite-fourth'),
      recipientIdentitySubject: 'synthetic-sheet-fourth',
    });
    const fourthIdentity: VerifiedIdentity = {
      provider: 'github',
      subject: 'synthetic-sheet-fourth',
    };
    const revoked = await repository.revokeInvitation(SYNTHETIC_PREVIEW_ACTOR, {
      invitationId: parseInvitationId(fourthInvitation.id),
      idempotencyKey: parseIdempotencyKey('sheet-revoke-fourth'),
    });
    expect(revoked.status).toBe('revoked');
    await expect(
      repository.revokeInvitation(SYNTHETIC_PREVIEW_ACTOR, {
        invitationId: parseInvitationId(fourthInvitation.id),
        idempotencyKey: parseIdempotencyKey('sheet-revoke-fourth'),
      }),
    ).resolves.toEqual(revoked);
    await expect(
      repository.claimInvitation(fourthIdentity, {
        invitationId: parseInvitationId(fourthInvitation.id),
        idempotencyKey: parseIdempotencyKey('sheet-claim-revoked'),
        tokenHash: 'a'.repeat(64),
        memberId: parseMemberId('member-sheet-fourth'),
        displayName: 'Revoked Claim',
      }),
    ).rejects.toThrow(AuthorizationError);
    await expect(
      repository.revokeInvitation(SYNTHETIC_MEMBER_ACTOR, {
        invitationId: parseInvitationId(fourthInvitation.id),
        idempotencyKey: parseIdempotencyKey('sheet-revoke-denied'),
      }),
    ).rejects.toThrow(AuthorizationError);
    await expect(
      repository.revokeInvitation(SYNTHETIC_PREVIEW_ACTOR, {
        invitationId: parseInvitationId('invitation-missing'),
        idempotencyKey: parseIdempotencyKey('sheet-revoke-missing'),
      }),
    ).rejects.toThrow(NotFoundError);
    await expect(
      repository.revokeInvitation(SYNTHETIC_PREVIEW_ACTOR, {
        invitationId: parseInvitationId(fourthInvitation.id),
        idempotencyKey: parseIdempotencyKey('sheet-revoke-not-pending'),
      }),
    ).rejects.toThrow(AuthorizationError);
  });

  it('rejects expired invitations, bounds generated IDs and fails closed without a serializer', async () => {
    const maxQuestId = parseQuestId('q'.repeat(80));
    const maxQuest: Quest = assertValidQuest({
      ...SYNTHETIC_FAMILY_QUESTS[0],
      id: maxQuestId,
      title: 'Maximum identifier quest',
      revision: 1,
      createdAt: parseIsoDateTime('2026-01-01T00:00:00.000Z'),
      updatedAt: parseIsoDateTime('2026-01-01T00:00:00.000Z'),
    });
    const maxQuestRevision: QuestRevision = assertValidQuestRevision({
      ...SYNTHETIC_QUEST_REVISIONS[0],
      id: parseRevisionId('revision-max-1'),
      questId: maxQuestId,
      snapshot: maxQuest,
    });
    const seed: FamilyQuestSheetSeed = {
      ...createSyntheticFamilyQuestSeed(),
      quests: [maxQuest],
      revisions: [maxQuestRevision],
      progressEvents: [],
    };
    const { repository, transport } = await setup(seed);
    const result = await repository.transitionQuest(SYNTHETIC_MEMBER_ACTOR, {
      questId: maxQuestId,
      expectedRevision: 1,
      idempotencyKey: parseIdempotencyKey('sheet-max-quest-start'),
      transition: { type: 'start' as const },
    });
    expect(result.quest.id).toBe(maxQuestId);
    expect(result.progressEvent.id.length).toBeLessThanOrEqual(80);
    expect(result.revision.id.length).toBeLessThanOrEqual(80);
    expect(result.progressEvent.id).toBe(buildProgressEventId(maxQuestId, 2));
    expect(result.revision.id).toBe(buildRevisionId(maxQuestId, 2));

    const expiredSetup = await setup();
    const expiredInvitation = await expiredSetup.repository.createInvitation(
      SYNTHETIC_PREVIEW_ACTOR,
      createInvitationInput({
        idempotencyKey: parseIdempotencyKey('sheet-expired-invite'),
        recipientIdentitySubject: 'synthetic-expired',
        expiresAt: parseIsoDateTime('2026-01-10T00:02:00.000Z'),
      }),
    );
    const expiredRepo = new SheetsFamilyQuestRepository({
      transport: expiredSetup.transport,
      spreadsheetId,
      clock: createDeterministicClock('2026-01-10T00:02:00.000Z'),
      serializer: expiredSetup.serializer,
    });
    await expect(
      expiredRepo.claimInvitation(
        { provider: 'github', subject: 'synthetic-expired' },
        {
          invitationId: parseInvitationId(expiredInvitation.id),
          idempotencyKey: parseIdempotencyKey('sheet-expired-claim'),
          tokenHash: 'a'.repeat(64),
          memberId: parseMemberId('member-expired'),
          displayName: 'Expired Member',
        },
      ),
    ).rejects.toThrow(AuthenticationError);

    const noSerializer = new SheetsFamilyQuestRepository({
      transport,
      spreadsheetId,
    });
    expect(await noSerializer.listQuests(SYNTHETIC_PREVIEW_ACTOR)).toHaveLength(
      1,
    );
    await expect(
      noSerializer.transitionQuest(SYNTHETIC_MEMBER_ACTOR, {
        questId: maxQuestId,
        expectedRevision: 2,
        idempotencyKey: parseIdempotencyKey('sheet-no-serializer'),
        transition: { type: 'complete' as const },
      }),
    ).rejects.toThrow(AuthorizationError);
    await expect(
      seedFamilyQuestSheets({ transport, spreadsheetId }, seed),
    ).rejects.toThrow(AuthorizationError);
    expect(FAMILY_QUEST_SHEETS_SCHEMA_VERSION).toBe(1);
    await expect(
      repository.createInvitation(adminSage, {
        ...createInvitationInput(),
        idempotencyKey: parseIdempotencyKey('sheet-role-bad'),
        role: 'owner' as 'member',
      }),
    ).rejects.toThrow(DomainValidationError);
    await expect(
      expiredSetup.repository.claimInvitation(
        { provider: 'github', subject: 'wrong' },
        {
          invitationId: parseInvitationId(expiredInvitation.id),
          idempotencyKey: parseIdempotencyKey('sheet-claim-wrong-identity'),
          tokenHash: 'a'.repeat(64),
          memberId: parseMemberId('member-expired-2'),
          displayName: 'Expired Member',
        },
      ),
    ).rejects.toThrow(AuthorizationError);
    // Directly verify decoding of an accepted invitation row and revision row.
    expect(
      decodeInvitationRow(
        encodeInvitationRow({
          ...expiredInvitation,
          status: 'accepted',
          acceptedByMemberId: parseMemberId('member-rowan'),
        }),
      ).status,
    ).toBe('accepted');
    expect(
      decodeQuestRevisionRow(encodeQuestRevisionRow(result.revision)).id,
    ).toBe(result.revision.id);
    const boundInvitation = await repository.createInvitation(adminSage, {
      ...createInvitationInput(),
      idempotencyKey: parseIdempotencyKey('sheet-invite-bound-identity'),
      recipientIdentitySubject: 'synthetic-rowan',
    });
    await expect(
      repository.claimInvitation(
        { provider: 'github', subject: 'synthetic-rowan' },
        {
          invitationId: parseInvitationId(boundInvitation.id),
          idempotencyKey: parseIdempotencyKey('sheet-claim-bound-identity'),
          tokenHash: 'a'.repeat(64),
          memberId: parseMemberId('member-rowan-second'),
          displayName: 'Bound Identity',
        },
      ),
    ).rejects.toThrow(AuthorizationError);
    const members = SYNTHETIC_MEMBERS.map((member) => ({
      member,
      identity: SYNTHETIC_IDENTITIES_BY_MEMBER[member.id],
    }));
    expect(members).toHaveLength(4);
  });

  it('recovers a pending claim before a competing revoke is attempted', async () => {
    const { repository, transport, serializer } = await setup();
    const invitation = await repository.createInvitation(adminSage, {
      ...createInvitationInput(),
      idempotencyKey: parseIdempotencyKey('sheet-pending-competing-invite'),
      recipientIdentitySubject: 'synthetic-pending-competing',
    });
    const identity: VerifiedIdentity = {
      provider: 'github',
      subject: 'synthetic-pending-competing',
    };
    const claimInput = {
      invitationId: parseInvitationId(invitation.id),
      idempotencyKey: parseIdempotencyKey('sheet-pending-competing-claim'),
      tokenHash: 'a'.repeat(64),
      memberId: parseMemberId('member-pending-competing'),
      displayName: 'Pending Competing Member',
    };

    transport.queueBatchUpdateValuesFailure('partial', {
      applyCount: 1,
      match: (data) => data.some((item) => item.range === 'Invitations!A1'),
    });
    await expect(
      repository.claimInvitation(identity, claimInput),
    ).rejects.toThrow(SheetsTransportError);

    await expect(
      repository.revokeInvitation(SYNTHETIC_PREVIEW_ACTOR, {
        invitationId: parseInvitationId(invitation.id),
        idempotencyKey: parseIdempotencyKey('sheet-competing-before-retry'),
      }),
    ).rejects.toThrow(AuthorizationError);

    const fresh = new SheetsFamilyQuestRepository({
      transport,
      spreadsheetId,
      serializer,
    });
    const recovered = await fresh.claimInvitation(identity, claimInput);
    expect(recovered.invitation.status).toBe('accepted');
    expect(await fresh.resolveMemberByIdentity(identity)).toMatchObject({
      id: 'member-pending-competing',
    });
  });

  it('recovers a pending quest transition before a competing transition is attempted', async () => {
    const { repository, transport, serializer } = await setup();
    const input = {
      questId: lanternId,
      expectedRevision: 1,
      idempotencyKey: parseIdempotencyKey('sheet-pending-competing-transition'),
      transition: { type: 'start' as const },
    };

    transport.queueBatchUpdateValuesFailure('partial', {
      applyCount: 0,
      match: (data) => data.some((item) => item.range === 'Quests!A1'),
    });
    await expect(
      repository.transitionQuest(SYNTHETIC_MEMBER_ACTOR, input),
    ).rejects.toThrow(SheetsTransportError);

    await expect(
      repository.transitionQuest(adminSage, {
        questId: lanternId,
        expectedRevision: 1,
        idempotencyKey: parseIdempotencyKey('sheet-competing-transition'),
        transition: { type: 'start' as const },
      }),
    ).rejects.toThrow(RevisionConflictError);

    const fresh = new SheetsFamilyQuestRepository({
      transport,
      spreadsheetId,
      serializer,
    });
    const recovered = await fresh.transitionQuest(
      SYNTHETIC_MEMBER_ACTOR,
      input,
    );
    expect(recovered.quest).toMatchObject({
      id: lanternId,
      status: 'in-progress',
      revision: 2,
    });
  });

  it('keeps pending claims non-authorizing and recovers before conflicting writes', async () => {
    const { repository, transport, serializer } = await setup();
    const invitation = await repository.createInvitation(adminSage, {
      ...createInvitationInput(),
      idempotencyKey: parseIdempotencyKey('sheet-pending-claim-invite'),
      recipientIdentitySubject: 'synthetic-pending-claim',
    });
    const identity: VerifiedIdentity = {
      provider: 'github',
      subject: 'synthetic-pending-claim',
    };
    const claimInput = {
      invitationId: parseInvitationId(invitation.id),
      idempotencyKey: parseIdempotencyKey('sheet-pending-claim'),
      tokenHash: 'a'.repeat(64),
      memberId: parseMemberId('member-pending-claim'),
      displayName: 'Pending Claim Member',
    };

    transport.queueBatchUpdateValuesFailure('partial', {
      applyCount: 1,
      match: (data) => data.some((item) => item.range === 'Invitations!A1'),
    });
    await expect(
      repository.claimInvitation(identity, claimInput),
    ).rejects.toThrow(SheetsTransportError);

    const fresh = new SheetsFamilyQuestRepository({
      transport,
      spreadsheetId,
      serializer,
    });
    expect(await fresh.resolveMemberByIdentity(identity)).toBeNull();
    const recovered = await fresh.claimInvitation(identity, claimInput);
    expect(recovered.member.id).toBe('member-pending-claim');
    expect(recovered.invitation.status).toBe('accepted');

    await expect(
      fresh.revokeInvitation(SYNTHETIC_PREVIEW_ACTOR, {
        invitationId: parseInvitationId(invitation.id),
        idempotencyKey: parseIdempotencyKey('sheet-competing-revoke'),
      }),
    ).rejects.toThrow(AuthorizationError);
  });
});
