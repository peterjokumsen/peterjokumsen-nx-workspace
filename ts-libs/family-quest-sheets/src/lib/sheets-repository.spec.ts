import {
  AuthorizationError,
  DomainValidationError,
  IdempotencyConflictError,
  NotFoundError,
  SYNTHETIC_FAMILY_QUESTS,
  createDeterministicClock,
  parseInvitationId,
  parseMemberId,
  parseQuestId,
  type AuthenticatedActor,
} from '@peterjokumsen/family-quest/domain';
import { createProductionShapedFamilyQuestTables } from './production-shaped-fixtures';
import { FAMILY_QUEST_SHEET_HEADERS, FAMILY_QUEST_SHEET_NAMES } from './schema';
import {
  SheetsFamilyQuestRepository,
  type SheetsFamilyQuestRepositoryOptions,
} from './sheets-repository';
import { createCanonicalTables } from './test-fixtures';
import {
  FakeGoogleSheetsTransport,
  type GoogleSheetsTransport,
  type SheetInputValues,
  type SheetsAppendOptions,
  type SheetsTransportDataUpdate,
  type SheetsTransportValueRange,
  type SpreadsheetMetadata,
} from './transport';

const spreadsheetId = 'repository-test-sheet';
const robin: AuthenticatedActor = { memberId: parseMemberId('member-robin') };
const sage: AuthenticatedActor = { memberId: parseMemberId('member-sage') };
const rowan: AuthenticatedActor = { memberId: parseMemberId('member-rowan') };
const casey: AuthenticatedActor = { memberId: parseMemberId('member-casey') };

function setup(options: Partial<SheetsFamilyQuestRepositoryOptions> = {}): {
  readonly transport: FakeGoogleSheetsTransport;
  readonly repository: SheetsFamilyQuestRepository;
} {
  const transport = new FakeGoogleSheetsTransport(
    spreadsheetId,
    'Synthetic Repository Sheet',
    'staging',
  );
  for (const [name, rows] of Object.entries(createCanonicalTables())) {
    transport.setSheetValues(name, rows);
  }
  const repository = new SheetsFamilyQuestRepository({
    transport,
    spreadsheetId,
    environment: 'staging',
    clock: createDeterministicClock(),
    writeEnabled: true,
    ...options,
  });
  return { transport, repository };
}

function createRepository(
  base: FakeGoogleSheetsTransport,
  transport: GoogleSheetsTransport = base,
): SheetsFamilyQuestRepository {
  return new SheetsFamilyQuestRepository({
    transport,
    spreadsheetId: base.spreadsheetId,
    environment: 'staging',
    clock: createDeterministicClock(),
    writeEnabled: true,
  });
}

function requestRows(
  transport: FakeGoogleSheetsTransport,
): readonly (readonly (string | number | boolean)[])[] {
  return transport
    .readSheet('Requests')
    .slice(1)
    .filter((row) => row.some((cell) => cell !== ''));
}

class BarrierSheetsTransport implements GoogleSheetsTransport {
  private arrivals = 0;
  private readonly gate: Promise<void>;
  private release!: () => void;

  constructor(
    private readonly base: FakeGoogleSheetsTransport,
    private readonly expected: number,
  ) {
    this.gate = new Promise<void>((resolve) => {
      this.release = resolve;
    });
  }

  get spreadsheetId(): string | undefined {
    return this.base.spreadsheetId;
  }

  getSpreadsheet(spreadsheetId: string): Promise<SpreadsheetMetadata> {
    return this.base.getSpreadsheet(spreadsheetId);
  }

  async batchGetValues(
    spreadsheetId: string,
    ranges: readonly string[],
  ): Promise<readonly SheetsTransportValueRange[]> {
    if (this.arrivals < this.expected) {
      this.arrivals += 1;
      if (this.arrivals === this.expected) {
        this.release();
      }
      await this.gate;
    }
    return this.base.batchGetValues(spreadsheetId, ranges);
  }

  batchUpdateValues(
    spreadsheetId: string,
    data: readonly SheetsTransportDataUpdate[],
    valueInputOption?: 'RAW' | 'USER_ENTERED',
  ): Promise<void> {
    return this.base.batchUpdateValues(spreadsheetId, data, valueInputOption);
  }

  appendValues(
    spreadsheetId: string,
    range: string,
    values: SheetInputValues,
    options?: SheetsAppendOptions,
  ): Promise<void> {
    return this.base.appendValues(spreadsheetId, range, values, options);
  }
}

describe('SheetsFamilyQuestRepository', () => {
  it('reads canonical content with strict authorization and fail-closed schema checks', async () => {
    const { repository, transport } = setup();
    await expect(repository.listQuests(robin)).resolves.toHaveLength(3);
    await expect(
      repository.getQuest(robin, parseQuestId('quest-library-map')),
    ).resolves.toMatchObject({ status: 'completed' });
    await expect(
      repository.listQuestRevisions(robin, parseQuestId('quest-library-map')),
    ).resolves.toHaveLength(2);
    await expect(
      repository.listProgressEvents(robin, parseQuestId('quest-picnic-meadow')),
    ).resolves.toHaveLength(1);
    await expect(repository.listMembers(rowan)).resolves.toHaveLength(4);
    await expect(repository.listCharacters(robin)).resolves.toHaveLength(3);
    await expect(repository.listAssets(robin)).resolves.toHaveLength(1);
    await expect(repository.listRequests(rowan)).resolves.toEqual([]);
    await expect(repository.listInvitations(robin)).resolves.toHaveLength(1);
    await expect(
      repository.resolveMemberByIdentity({
        provider: 'github',
        subject: 'synthetic-robin',
      }),
    ).resolves.toMatchObject({ id: 'member-robin', role: 'admin' });
    await expect(
      repository.resolveMemberByIdentity({
        provider: 'github',
        subject: 'missing',
      }),
    ).resolves.toBeNull();

    await expect(repository.listQuests(casey)).rejects.toThrow(
      AuthorizationError,
    );
    await expect(
      repository.listQuests({ memberId: parseMemberId('member-missing') }),
    ).rejects.toThrow(/known member/);
    await expect(repository.listInvitations(rowan)).rejects.toThrow(
      AuthorizationError,
    );
    await expect(
      repository.getQuest(robin, parseQuestId('quest-missing')),
    ).rejects.toThrow(NotFoundError);
    await expect(
      repository.listQuestRevisions(robin, parseQuestId('quest-missing')),
    ).rejects.toThrow(NotFoundError);
    await expect(
      repository.listProgressEvents(robin, parseQuestId('quest-missing')),
    ).rejects.toThrow(NotFoundError);

    const quests = transport.readSheet('Quests');
    const statusColumn =
      FAMILY_QUEST_SHEET_HEADERS['Quests']?.indexOf('status');
    const row = quests[1] as string[];
    row[statusColumn as number] = 'Open';
    transport.setSheetValues('Quests', quests);
    await expect(repository.listQuests(robin)).rejects.toThrow(
      DomainValidationError,
    );
  });

  it('submits every supported request through the queue without touching canonical content', async () => {
    const { repository, transport } = setup();
    const before = Object.fromEntries(
      FAMILY_QUEST_SHEET_NAMES.filter((name) => name !== 'Requests').map(
        (name) => [name, transport.readSheet(name)],
      ),
    );
    const appendSpy = jest.spyOn(transport, 'appendValues');
    const writeSpy = jest.spyOn(transport, 'batchUpdateValues');
    const inputs = [
      {
        idempotencyKey: 'create-1',
        type: 'quest.create',
        payload: {
          title: 'Bake bread',
          description: 'Bake a loaf together.',
          objective: 'Warm kitchen',
          dueDate: '2026-02-01',
          reward: 'Butter',
        },
      },
      {
        idempotencyKey: 'edit-quest-1',
        type: 'content.edit',
        targetEntityId: 'quest-lantern-hollow',
        targetVersion: 1,
        payload: {
          entityType: 'quest',
          changes: { title: 'Lantern Updated' },
        },
      },
      {
        idempotencyKey: 'edit-character-1',
        type: 'content.edit',
        targetEntityId: 'character-luna',
        payload: {
          entityType: 'character',
          changes: { title: 'Story Keeper' },
        },
      },
      {
        idempotencyKey: 'start-1',
        type: 'quest.start',
        targetEntityId: 'quest-lantern-hollow',
        targetVersion: 1,
        payload: {},
      },
      {
        idempotencyKey: 'complete-1',
        type: 'quest.complete',
        targetEntityId: 'quest-picnic-meadow',
        targetVersion: 1,
        payload: { note: 'Packed' },
      },
      {
        idempotencyKey: 'dispute-1',
        type: 'quest.dispute',
        targetEntityId: 'quest-library-map',
        targetVersion: 1,
        payload: { reason: 'Check map' },
      },
      {
        idempotencyKey: 'resolve-1',
        type: 'quest.resolve-dispute',
        targetEntityId: 'quest-library-map',
        targetVersion: 1,
        payload: { reason: 'Upheld', outcome: 'upheld-completion' },
      },
      {
        idempotencyKey: 'revert-1',
        type: 'content.revert',
        targetEntityId: 'quest-library-map',
        targetVersion: 1,
        payload: {
          entityType: 'quest',
          revisionId: 'revision-quest-library-map-1',
        },
      },
      {
        idempotencyKey: 'profile-1',
        type: 'profile.edit',
        targetEntityId: 'member-robin',
        payload: { displayName: 'Robin Updated', title: 'Story Guide' },
      },
    ];
    for (const input of inputs) {
      const actor = input.idempotencyKey === 'dispute-1' ? sage : robin;
      const request = await repository.submitRequest(actor, input);
      expect(request).toMatchObject({
        status: 'pending',
        requesterId: actor.memberId,
        idempotencyKey: input.idempotencyKey,
      });
      await expect(repository.submitRequest(actor, input)).resolves.toEqual(
        request,
      );
    }
    expect(appendSpy).toHaveBeenCalledTimes(inputs.length);
    for (const call of appendSpy.mock.calls) {
      expect(call[1]).toBe('Requests!A1');
      expect(call[2]).toHaveLength(1);
      expect(call[3]).toEqual({
        valueInputOption: 'RAW',
        insertDataOption: 'INSERT_ROWS',
      });
    }
    expect(writeSpy).not.toHaveBeenCalled();
    for (const [name, rows] of Object.entries(before)) {
      expect(transport.readSheet(name)).toEqual(rows);
    }
    const requests = await repository.listRequests(rowan);
    expect(requests).toHaveLength(inputs.length);
    await expect(
      repository.submitRequest(robin, {
        ...inputs[0],
        payload: { ...inputs[0].payload, title: 'Other title' },
      }),
    ).rejects.toThrow(IdempotencyConflictError);

    const reloaded = new SheetsFamilyQuestRepository({
      transport,
      spreadsheetId,
      environment: 'staging',
      writeEnabled: true,
    });
    await expect(reloaded.listRequests(rowan)).resolves.toHaveLength(
      inputs.length,
    );
    await expect(reloaded.listQuests(robin)).resolves.toEqual(
      SYNTHETIC_FAMILY_QUESTS,
    );
  });

  it('fails closed for disabled writes and invalid request targets', async () => {
    const transport = new FakeGoogleSheetsTransport(
      spreadsheetId,
      'Readonly Sheet',
      'staging',
    );
    for (const [name, rows] of Object.entries(createCanonicalTables())) {
      transport.setSheetValues(name, rows);
    }
    const readonlyRepository = new SheetsFamilyQuestRepository({
      transport,
      spreadsheetId,
      environment: 'staging',
    });
    const writeSpy = jest.spyOn(transport, 'batchUpdateValues');
    await expect(
      readonlyRepository.submitRequest(robin, {
        idempotencyKey: 'read-only-1',
        type: 'quest.start',
        targetEntityId: 'quest-lantern-hollow',
        payload: {},
      }),
    ).rejects.toThrow(AuthorizationError);
    await expect(
      readonlyRepository.createInvitation(robin, {
        idempotencyKey: 'read-only-invite',
        recipientLabel: 'Read Only',
        recipientIdentityProvider: 'github',
        recipientIdentitySubject: 'synthetic-readonly',
        role: 'member',
        tokenHash: 'a'.repeat(64),
        expiresAt: '2030-01-01T00:00:00.000Z',
      }),
    ).rejects.toThrow(AuthorizationError);
    expect(writeSpy).not.toHaveBeenCalled();

    const { repository } = setup();
    await expect(
      repository.submitRequest(robin, {
        idempotencyKey: 'legacy-revert',
        type: 'content.revert',
        targetEntityId: 'quest-library-map',
        payload: {
          entityType: 'quest',
          revisionId: 'revision-quest-library-map-legacy',
        },
      }),
    ).rejects.toThrow(DomainValidationError);
    await expect(
      repository.submitRequest(robin, {
        idempotencyKey: 'missing-quest',
        type: 'quest.start',
        targetEntityId: 'quest-missing',
        payload: {},
      }),
    ).rejects.toThrow(DomainValidationError);
    await expect(
      repository.submitRequest(robin, {
        idempotencyKey: 'missing-character',
        type: 'content.edit',
        targetEntityId: 'character-missing',
        payload: {
          entityType: 'character',
          changes: { title: 'Nope' },
        },
      }),
    ).rejects.toThrow(DomainValidationError);
    await expect(
      repository.submitRequest(robin, {
        idempotencyKey: 'profile-other',
        type: 'profile.edit',
        targetEntityId: 'member-sage',
        payload: { displayName: 'Nope' },
      }),
    ).rejects.toThrow(DomainValidationError);
  });

  it('manages invitations with narrow security-only writes and retry recovery', async () => {
    const { repository, transport } = setup();
    const createInput = {
      idempotencyKey: 'invite-sheets-1',
      recipientLabel: 'Invited Member',
      recipientIdentityProvider: 'github' as const,
      recipientIdentitySubject: 'synthetic-invited',
      role: 'member' as const,
      tokenHash: 'b'.repeat(64),
      expiresAt: '2030-01-01T00:00:00.000Z',
    };
    const writeSpy = jest.spyOn(transport, 'batchUpdateValues');
    const appendSpy = jest.spyOn(transport, 'appendValues');
    const created = await repository.createInvitation(robin, createInput);
    expect(created.id).toMatch(/^invitation-[a-f0-9]{16}$/);
    await expect(
      repository.createInvitation(robin, createInput),
    ).resolves.toEqual(created);
    await expect(
      repository.createInvitation(robin, {
        ...createInput,
        recipientLabel: 'Different',
      }),
    ).rejects.toThrow(IdempotencyConflictError);
    await expect(
      repository.createInvitation(rowan, createInput),
    ).rejects.toThrow(AuthorizationError);
    expect(
      writeSpy.mock.calls.every((call) =>
        call[1].every((update) => update.range.startsWith('Invitations!')),
      ),
    ).toBe(true);
    expect(
      appendSpy.mock.calls.every((call) => call[1].startsWith('Invitations!')),
    ).toBe(true);

    const revoked = await repository.revokeInvitation(robin, {
      invitationId: created.id,
      idempotencyKey: 'revoke-sheets-1',
    });
    expect(revoked.status).toBe('revoked');
    await expect(
      repository.revokeInvitation(robin, {
        invitationId: created.id,
        idempotencyKey: 'revoke-sheets-2',
      }),
    ).resolves.toEqual(revoked);
    await expect(
      repository.revokeInvitation(robin, {
        invitationId: parseInvitationId('invitation-missing'),
        idempotencyKey: 'revoke-missing',
      }),
    ).rejects.toThrow(NotFoundError);

    const claimInvitation = await repository.createInvitation(robin, {
      ...createInput,
      idempotencyKey: 'invite-claim-sheets',
      recipientIdentitySubject: 'synthetic-sheets-claim',
      tokenHash: 'c'.repeat(64),
    });
    const claimInput = {
      invitationId: claimInvitation.id,
      idempotencyKey: 'claim-sheets-1',
      tokenHash: 'c'.repeat(64),
      memberId: parseMemberId('member-sheets-claim'),
      displayName: 'Sheets Claim',
    };
    // Simulate a partial write where Invitations is accepted but Members is missing.
    transport.queueBatchUpdateValuesFailure('partial', { applyCount: 1 });
    await expect(
      repository.claimInvitation(
        { provider: 'github', subject: 'synthetic-sheets-claim' },
        claimInput,
      ),
    ).rejects.toThrow();
    const recovered = await repository.claimInvitation(
      { provider: 'github', subject: 'synthetic-sheets-claim' },
      claimInput,
    );
    expect(recovered.member).toMatchObject({
      id: 'member-sheets-claim',
      identityProvider: 'github',
      identitySubject: 'synthetic-sheets-claim',
    });
    expect(recovered.invitation.status).toBe('accepted');
    await expect(
      repository.claimInvitation(
        { provider: 'github', subject: 'synthetic-sheets-claim' },
        claimInput,
      ),
    ).resolves.toEqual(recovered);
    await expect(
      repository.claimInvitation(
        { provider: 'github', subject: 'synthetic-sheets-claim' },
        {
          ...claimInput,
          idempotencyKey: 'claim-sheets-2',
          memberId: parseMemberId('member-other'),
        },
      ),
    ).rejects.toThrow(AuthorizationError);
    await expect(
      repository.claimInvitation(
        { provider: 'github', subject: 'synthetic-other' },
        {
          invitationId: claimInvitation.id,
          idempotencyKey: 'claim-other',
          tokenHash: 'c'.repeat(64),
          memberId: parseMemberId('member-other'),
          displayName: 'Other',
        },
      ),
    ).rejects.toThrow();
    await expect(
      repository.claimInvitation(
        { provider: 'github', subject: 'synthetic-unknown' },
        {
          invitationId: parseInvitationId('invitation-missing'),
          idempotencyKey: 'claim-missing',
          tokenHash: 'c'.repeat(64),
          memberId: parseMemberId('member-missing'),
          displayName: 'Missing',
        },
      ),
    ).rejects.toThrow(NotFoundError);
    await expect(
      repository.resolveMemberByIdentity({
        provider: 'github',
        subject: 'synthetic-sheets-claim',
      }),
    ).resolves.toMatchObject({ id: 'member-sheets-claim' });
    expect(
      writeSpy.mock.calls.every((call) =>
        call[1].every(
          (update) =>
            update.range.startsWith('Invitations!') ||
            update.range.startsWith('Members!'),
        ),
      ),
    ).toBe(true);
    // Canonical content other than security identity tables remains untouched.
    expect(transport.readSheet('Quests')).toEqual(
      createCanonicalTables()['Quests'],
    );
    expect(transport.readSheet('Requests')).toEqual(
      createCanonicalTables()['Requests'],
    );
  });

  it('rejects duplicate member IDs and already accepted invitations on claim', async () => {
    const { repository } = setup();
    const invitation = await repository.createInvitation(robin, {
      idempotencyKey: 'invite-dup-sheets',
      recipientLabel: 'Dup',
      recipientIdentityProvider: 'github',
      recipientIdentitySubject: 'synthetic-dup-sheets',
      role: 'member',
      tokenHash: 'd'.repeat(64),
      expiresAt: '2030-01-01T00:00:00.000Z',
    });
    await expect(
      repository.claimInvitation(
        { provider: 'github', subject: 'synthetic-dup-sheets' },
        {
          invitationId: invitation.id,
          idempotencyKey: 'claim-dup-sheets',
          tokenHash: 'd'.repeat(64),
          memberId: parseMemberId('member-robin'),
          displayName: 'Duplicate Member',
        },
      ),
    ).rejects.toThrow(DomainValidationError);

    const acceptedInvitation = await repository.createInvitation(robin, {
      idempotencyKey: 'invite-accepted-sheets',
      recipientLabel: 'Accepted',
      recipientIdentityProvider: 'github',
      recipientIdentitySubject: 'synthetic-accepted-sheets',
      role: 'member',
      tokenHash: 'e'.repeat(64),
      expiresAt: '2030-01-01T00:00:00.000Z',
    });
    await repository.claimInvitation(
      { provider: 'github', subject: 'synthetic-accepted-sheets' },
      {
        invitationId: acceptedInvitation.id,
        idempotencyKey: 'claim-accepted-sheets',
        tokenHash: 'e'.repeat(64),
        memberId: parseMemberId('member-accepted-sheets'),
        displayName: 'Accepted Member',
      },
    );
    await expect(
      repository.claimInvitation(
        { provider: 'github', subject: 'synthetic-accepted-sheets' },
        {
          invitationId: acceptedInvitation.id,
          idempotencyKey: 'claim-accepted-sheets-2',
          tokenHash: 'e'.repeat(64),
          memberId: parseMemberId('member-accepted-sheets'),
          displayName: 'Accepted Member',
        },
      ),
    ).resolves.toMatchObject({ member: { id: 'member-accepted-sheets' } });
  });

  it('uses native append and deduplicates concurrent identical submissions from independent instances', async () => {
    const base = new FakeGoogleSheetsTransport(
      spreadsheetId,
      'Synthetic Repository Sheet',
      'staging',
    );
    for (const [name, rows] of Object.entries(createCanonicalTables())) {
      base.setSheetValues(name, rows);
    }
    const transport = new BarrierSheetsTransport(base, 2);
    const first = createRepository(base, transport);
    const second = createRepository(base, transport);
    const input = {
      idempotencyKey: 'concurrent-identical-1',
      type: 'quest.start',
      targetEntityId: 'quest-lantern-hollow',
      targetVersion: 1,
      payload: {},
    };
    const [left, right] = await Promise.all([
      first.submitRequest(robin, input),
      second.submitRequest(robin, input),
    ]);
    expect(left.id).toBe(right.id);
    expect(left.idempotencyKey).toBe(input.idempotencyKey);
    const requests = requestRows(base);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.[0]).toBe(left.id);
    expect(
      requests[0]?.[
        FAMILY_QUEST_SHEET_HEADERS['Requests']?.indexOf('status') as number
      ],
    ).toBe('pending');
  });

  it('preserves both concurrent distinct submissions and rejects concurrent conflicting duplicates', async () => {
    const base = new FakeGoogleSheetsTransport(
      spreadsheetId,
      'Synthetic Repository Sheet',
      'staging',
    );
    for (const [name, rows] of Object.entries(createCanonicalTables())) {
      base.setSheetValues(name, rows);
    }
    const transport = new BarrierSheetsTransport(base, 2);
    const first = createRepository(base, transport);
    const second = createRepository(base, transport);
    const [left, right] = await Promise.all([
      first.submitRequest(robin, {
        idempotencyKey: 'concurrent-distinct-1',
        type: 'quest.start',
        targetEntityId: 'quest-lantern-hollow',
        payload: {},
      }),
      second.submitRequest(robin, {
        idempotencyKey: 'concurrent-distinct-2',
        type: 'quest.start',
        targetEntityId: 'quest-lantern-hollow',
        payload: {},
      }),
    ]);
    expect(left.id).not.toBe(right.id);
    expect(requestRows(base)).toHaveLength(2);

    const conflictBase = new FakeGoogleSheetsTransport(
      spreadsheetId,
      'Synthetic Repository Sheet',
      'staging',
    );
    for (const [name, rows] of Object.entries(createCanonicalTables())) {
      conflictBase.setSheetValues(name, rows);
    }
    const conflictTransport = new BarrierSheetsTransport(conflictBase, 2);
    const conflictFirst = createRepository(conflictBase, conflictTransport);
    const conflictSecond = createRepository(conflictBase, conflictTransport);
    const results = await Promise.allSettled([
      conflictFirst.submitRequest(robin, {
        idempotencyKey: 'concurrent-conflict-1',
        type: 'quest.start',
        targetEntityId: 'quest-lantern-hollow',
        payload: {},
      }),
      conflictSecond.submitRequest(robin, {
        idempotencyKey: 'concurrent-conflict-1',
        type: 'quest.complete',
        targetEntityId: 'quest-picnic-meadow',
        payload: {},
      }),
    ]);
    expect(
      results.filter((entry) => entry.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      results.filter(
        (entry) =>
          entry.status === 'rejected' &&
          entry.reason instanceof IdempotencyConflictError,
      ),
    ).toHaveLength(1);
    expect(requestRows(conflictBase)).toHaveLength(1);
  });

  it('handles ambiguous append failures and safe retries without duplicate rows', async () => {
    const { transport, repository } = setup();
    const input = {
      idempotencyKey: 'after-append',
      type: 'quest.start',
      targetEntityId: 'quest-lantern-hollow',
      payload: {},
    };
    transport.queueAppendValuesFailure('after');
    const reconciled = await repository.submitRequest(robin, input);
    expect(reconciled.status).toBe('pending');
    expect(requestRows(transport)).toHaveLength(1);
    const reloaded = createRepository(transport);
    await expect(reloaded.submitRequest(robin, input)).resolves.toEqual(
      reconciled,
    );
    expect(requestRows(transport)).toHaveLength(1);

    const beforeFailure = setup();
    beforeFailure.transport.queueAppendValuesFailure('before');
    await expect(
      beforeFailure.repository.submitRequest(robin, {
        idempotencyKey: 'before-append',
        type: 'quest.start',
        targetEntityId: 'quest-lantern-hollow',
        payload: {},
      }),
    ).rejects.toThrow(/append failed before apply/);
    expect(requestRows(beforeFailure.transport)).toHaveLength(0);
    const retried = await createRepository(
      beforeFailure.transport,
    ).submitRequest(robin, {
      idempotencyKey: 'before-append',
      type: 'quest.start',
      targetEntityId: 'quest-lantern-hollow',
      payload: {},
    });
    expect(retried.status).toBe('pending');
    expect(requestRows(beforeFailure.transport)).toHaveLength(1);
  });

  it('reads and submits requests against production-shaped content IDs and historical values', async () => {
    const transport = new FakeGoogleSheetsTransport(
      spreadsheetId,
      'Production-Shaped Sheet',
      'staging',
    );
    for (const [name, rows] of Object.entries(
      createProductionShapedFamilyQuestTables(),
    )) {
      transport.setSheetValues(name, rows);
    }
    const repository = new SheetsFamilyQuestRepository({
      transport,
      spreadsheetId,
      environment: 'staging',
      clock: createDeterministicClock(),
      writeEnabled: true,
    });
    const before = Object.fromEntries(
      FAMILY_QUEST_SHEET_NAMES.filter((name) => name !== 'Requests').map(
        (name) => [name, transport.readSheet(name)],
      ),
    );

    await expect(repository.listQuests(robin)).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'lantern-hollow',
          updatedAt: '2025-11-03',
        }),
        expect.objectContaining({ id: 'picnic-2' }),
      ]),
    );
    await expect(
      repository.getQuest(robin, parseQuestId('lantern-hollow')),
    ).resolves.toMatchObject({ title: 'The Lantern of Ember Hollow' });

    const historicalQuest = await repository.getQuest(
      robin,
      parseQuestId('picnic-2'),
    );
    expect(historicalQuest).toMatchObject({
      id: 'picnic-2',
      objective: 'Pack a basket and share memories.',
    });
    expect(historicalQuest.description).toBeUndefined();
    await expect(repository.listCharacters(robin)).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'luna', updatedAt: '2025-11-02' }),
        expect.objectContaining({ id: 'bramble-2' }),
      ]),
    );
    await expect(
      repository.listProgressEvents(robin, parseQuestId('lantern-hollow')),
    ).resolves.toEqual([
      expect.objectContaining({
        id: 'lantern-event-1',
        type: 'imported-completion',
        occurredAt: '2025-11-01',
      }),
    ]);
    await expect(
      repository.listQuestRevisions(robin, parseQuestId('lantern-hollow')),
    ).resolves.toEqual([
      expect.objectContaining({
        id: 'revision-lantern-hollow-1',
        entityId: 'lantern-hollow',
      }),
    ]);
    await expect(repository.listAssets(robin)).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'lantern-crest',
          purpose: 'crest',
          style: 'any',
        }),
        expect.objectContaining({
          id: 'lantern-map',
          purpose: 'map',
          style: 'pixel-art',
        }),
        expect.objectContaining({
          id: 'lantern-card',
          purpose: 'card',
          style: 'rpg',
        }),
      ]),
    );

    const input = {
      idempotencyKey: 'production-start-1',
      type: 'quest.start',
      targetEntityId: 'lantern-hollow',
      targetVersion: 2,
      payload: {},
    };
    const submitted = await repository.submitRequest(robin, input);
    expect(submitted).toMatchObject({
      status: 'pending',
      targetEntityId: 'lantern-hollow',
      targetVersion: 2,
    });
    await expect(repository.submitRequest(robin, input)).resolves.toEqual(
      submitted,
    );
    const characterEdit = await repository.submitRequest(robin, {
      idempotencyKey: 'production-edit-character-1',
      type: 'content.edit',
      targetEntityId: 'luna',
      payload: { entityType: 'character', changes: { title: 'Story Keeper' } },
    });
    expect(characterEdit).toMatchObject({
      targetEntityId: 'luna',
      status: 'pending',
    });
    const revert = await repository.submitRequest(robin, {
      idempotencyKey: 'production-revert-1',
      type: 'content.revert',
      targetEntityId: 'lantern-hollow',
      targetVersion: 2,
      payload: {
        entityType: 'quest',
        revisionId: 'revision-lantern-hollow-1',
      },
    });
    expect(revert).toMatchObject({
      targetEntityId: 'lantern-hollow',
      status: 'pending',
    });
    for (const [name, rows] of Object.entries(before)) {
      expect(transport.readSheet(name)).toEqual(rows);
    }
    await expect(
      repository.submitRequest(robin, {
        idempotencyKey: 'production-missing-1',
        type: 'quest.start',
        targetEntityId: 'missing-quest',
        payload: {},
      }),
    ).rejects.toThrow(DomainValidationError);
    await expect(
      repository.submitRequest(robin, {
        idempotencyKey: 'production-bad-target-1',
        type: 'quest.start',
        targetEntityId: 'Bad ID',
        payload: {},
      }),
    ).rejects.toThrow(DomainValidationError);
  });
});
