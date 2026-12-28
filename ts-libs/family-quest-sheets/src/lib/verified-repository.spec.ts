import {
  AuthorizationError,
  createDeterministicClock,
  parseIdempotencyKey,
  parseIsoDateTime,
  parseMemberId,
  parseQuestId,
  SYNTHETIC_PREVIEW_ACTOR,
  SyntheticFamilyQuestRepository,
  type AuthenticatedActor,
  type FamilyQuestRepository,
} from '@peterjokumsen/family-quest/domain';
import {
  FamilyQuestRuntimeConfigurationError,
  type FamilyQuestRuntimeVerifier,
  type VerifiedFamilyQuestRuntime,
} from './runtime-verification';
import {
  FAMILY_QUEST_SHEET_HEADERS,
  initializeFamilyQuestSchema,
} from './schema';
import { seedFamilyQuestSheets } from './seed';
import { createInMemoryWriteSerializer } from './serializer';
import { SheetsFamilyQuestRepository } from './sheets-repository';
import { FakeGoogleSheetsTransport } from './transport';
import {
  createVerifiedFamilyQuestRepository,
  VerifiedFamilyQuestRepository,
} from './verified-repository';

const spreadsheetId = 'verified-repository-sheet';
const verifiedRuntime: VerifiedFamilyQuestRuntime = {
  environment: 'staging',
  spreadsheetId: 'verified-repository-sheet',
  schemaVersion: 2,
  layoutName: 'family-quest',
  schemaDigest:
    '85d33707b60a60e8fd12d6be5f32458130141ecee0f6e2bb63a3ab81b0fcf351',
  verifiedAt: parseIsoDateTime('2026-01-10T00:00:00.000Z'),
};

function stubVerifier(
  overrides: {
    readonly verify?: () => Promise<VerifiedFamilyQuestRuntime>;
    readonly verifyAfterWrite?: () => Promise<VerifiedFamilyQuestRuntime>;
    readonly invalidate?: () => void;
  } = {},
): FamilyQuestRuntimeVerifier {
  return {
    identity: {
      environment: 'staging',
      spreadsheetId: 'verified-repository-sheet',
    },
    verify: overrides.verify ?? jest.fn(async () => verifiedRuntime),
    verifyAfterWrite:
      overrides.verifyAfterWrite ?? jest.fn(async () => verifiedRuntime),
    invalidate: overrides.invalidate ?? jest.fn(),
  };
}

function bindRepository<T extends FamilyQuestRepository>(
  repository: T,
  identity: {
    readonly environment: 'staging' | 'production';
    readonly spreadsheetId: string;
  } = {
    environment: 'staging',
    spreadsheetId,
  },
): T {
  return Object.assign(repository, { runtimeIdentity: identity });
}

describe('VerifiedFamilyQuestRepository runtime guard', () => {
  it('verifies before reads and revalidates after writes without caching authorization', async () => {
    const verify = jest.fn(async () => verifiedRuntime);
    const verifyAfterWrite = jest.fn(async () => verifiedRuntime);
    const repository = bindRepository(
      new SyntheticFamilyQuestRepository({
        clock: createDeterministicClock(),
      }),
    );
    const wrapped = new VerifiedFamilyQuestRepository(
      repository,
      stubVerifier({ verify, verifyAfterWrite }),
    );
    const actor: AuthenticatedActor = SYNTHETIC_PREVIEW_ACTOR;
    await wrapped.listQuests(actor);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(verifyAfterWrite).not.toHaveBeenCalled();

    const created = await wrapped.createInvitation(actor, {
      idempotencyKey: parseIdempotencyKey('guard-invite-1'),
      recipientLabel: 'Synthetic Recipient',
      recipientIdentityProvider: 'github',
      recipientIdentitySubject: 'synthetic-guard',
      role: 'member',
      tokenHash: 'a'.repeat(64),
      expiresAt: parseIsoDateTime('2030-01-01T00:00:00.000Z'),
    });
    expect(created.status).toBe('pending');
    expect(verify).toHaveBeenCalledTimes(2);
    expect(verifyAfterWrite).toHaveBeenCalledTimes(1);

    const transition = await wrapped.transitionQuest(actor, {
      questId: parseQuestId('quest-lantern-hollow'),
      expectedRevision: 1,
      idempotencyKey: parseIdempotencyKey('guard-transition-1'),
      transition: { type: 'start' },
    });
    expect(transition.quest.status).toBe('in-progress');
    expect(verifyAfterWrite).toHaveBeenCalledTimes(2);
  });

  it('fails closed before touching the repository when verification is unavailable', async () => {
    const repository = bindRepository(new SyntheticFamilyQuestRepository());
    const listSpy = jest.spyOn(repository, 'listQuests');
    const failingVerifier = stubVerifier({
      verify: async () => {
        throw new FamilyQuestRuntimeConfigurationError();
      },
    });
    const wrapped = createVerifiedFamilyQuestRepository(
      repository,
      failingVerifier,
    );
    await expect(wrapped.listQuests(SYNTHETIC_PREVIEW_ACTOR)).rejects.toThrow(
      FamilyQuestRuntimeConfigurationError,
    );
    expect(listSpy).not.toHaveBeenCalled();
  });

  it('uses fresh member authorization reads even while runtime schema cache is warm', async () => {
    const transport = new FakeGoogleSheetsTransport(spreadsheetId);
    const serializer = createInMemoryWriteSerializer();
    const clock = createDeterministicClock();
    const schemaOptions = { transport, spreadsheetId, serializer, clock };
    await initializeFamilyQuestSchema(schemaOptions);
    await seedFamilyQuestSheets(schemaOptions);
    const sheetsRepository = new SheetsFamilyQuestRepository({
      transport,
      spreadsheetId,
      environment: 'staging',
      serializer,
      clock,
    });
    const verify = jest.fn(async () => verifiedRuntime);
    const wrapped = new VerifiedFamilyQuestRepository(
      sheetsRepository,
      stubVerifier({ verify }),
    );
    const activeActor: AuthenticatedActor = {
      memberId: parseMemberId('member-rowan'),
    };
    await expect(wrapped.listQuests(activeActor)).resolves.toHaveLength(3);
    expect(verify).toHaveBeenCalledTimes(1);

    const members = transport.readSheet('Members');
    const memberRowIndex = members.findIndex(
      (row) => row[0] === 'member-rowan',
    );
    expect(memberRowIndex).toBeGreaterThan(0);
    const statusColumn = FAMILY_QUEST_SHEET_HEADERS.Members.indexOf('status');
    (members[memberRowIndex] as string[])[statusColumn] = 'revoked';
    transport.setSheetValues('Members', members);

    await expect(wrapped.listQuests(activeActor)).rejects.toThrow(
      AuthorizationError,
    );
    expect(verify).toHaveBeenCalledTimes(2);
  });

  it('rejects mismatched repository, verifier, environment and spreadsheet bindings', () => {
    const base = new SyntheticFamilyQuestRepository();
    const matching = Object.assign(base, {
      runtimeIdentity: {
        environment: 'staging' as const,
        spreadsheetId: 'verified-repository-sheet',
      },
    });
    expect(
      () => new VerifiedFamilyQuestRepository(matching, stubVerifier()),
    ).not.toThrow();
    const wrongEnvironment = Object.assign(
      new SyntheticFamilyQuestRepository(),
      {
        runtimeIdentity: {
          environment: 'production' as const,
          spreadsheetId: 'verified-repository-sheet',
        },
      },
    );
    expect(
      () => new VerifiedFamilyQuestRepository(wrongEnvironment, stubVerifier()),
    ).toThrow(FamilyQuestRuntimeConfigurationError);
    const wrongSpreadsheet = Object.assign(
      new SyntheticFamilyQuestRepository(),
      {
        runtimeIdentity: {
          environment: 'staging' as const,
          spreadsheetId: 'other-spreadsheet',
        },
      },
    );
    expect(
      () => new VerifiedFamilyQuestRepository(wrongSpreadsheet, stubVerifier()),
    ).toThrow(FamilyQuestRuntimeConfigurationError);
    const unboundRepository = new SyntheticFamilyQuestRepository();
    expect(
      () =>
        new VerifiedFamilyQuestRepository(unboundRepository, stubVerifier()),
    ).toThrow(FamilyQuestRuntimeConfigurationError);
    const boundStaging = bindRepository(new SyntheticFamilyQuestRepository());
    expect(
      () =>
        new VerifiedFamilyQuestRepository(boundStaging, {
          ...stubVerifier(),
          identity: {
            environment: 'production',
            spreadsheetId: 'verified-repository-sheet',
          },
          verify: async () => ({
            ...verifiedRuntime,
            environment: 'production',
          }),
        }),
    ).toThrow(FamilyQuestRuntimeConfigurationError);
  });

  it('invalidates verification state after every attempted mutation including failed writes', async () => {
    const invalidate = jest.fn();
    const verifyAfterWrite = jest.fn(async () => verifiedRuntime);
    const repository = bindRepository(
      new SyntheticFamilyQuestRepository({
        clock: createDeterministicClock(),
      }),
    );
    const wrapped = new VerifiedFamilyQuestRepository(
      repository,
      stubVerifier({ invalidate, verifyAfterWrite }),
    );
    await expect(
      wrapped.transitionQuest(SYNTHETIC_PREVIEW_ACTOR, {
        questId: parseQuestId('quest-lantern-hollow'),
        expectedRevision: 99,
        idempotencyKey: parseIdempotencyKey('guard-failed-write'),
        transition: { type: 'start' },
      }),
    ).rejects.toThrow();
    expect(invalidate).toHaveBeenCalledTimes(2);
    expect(verifyAfterWrite).not.toHaveBeenCalled();
    invalidate.mockClear();
    jest
      .spyOn(repository, 'transitionQuest')
      .mockRejectedValueOnce(new Error('ambiguous provider response'));
    await expect(
      wrapped.transitionQuest(SYNTHETIC_PREVIEW_ACTOR, {
        questId: parseQuestId('quest-lantern-hollow'),
        expectedRevision: 1,
        idempotencyKey: parseIdempotencyKey('guard-ambiguous-write'),
        transition: { type: 'start' },
      }),
    ).rejects.toThrow('ambiguous provider response');
    expect(invalidate).toHaveBeenCalledTimes(2);
    expect(verifyAfterWrite).not.toHaveBeenCalled();
    invalidate.mockClear();
    await wrapped.createInvitation(SYNTHETIC_PREVIEW_ACTOR, {
      idempotencyKey: parseIdempotencyKey('guard-successful-write'),
      recipientLabel: 'Synthetic Recipient',
      recipientIdentityProvider: 'github',
      recipientIdentitySubject: 'synthetic-guard-success',
      role: 'member',
      tokenHash: 'c'.repeat(64),
      expiresAt: parseIsoDateTime('2030-01-01T00:00:00.000Z'),
    });
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(verifyAfterWrite).toHaveBeenCalledTimes(1);
  });

  it('surfaces verification failures after writes without silently succeeding', async () => {
    const repository: FamilyQuestRepository = bindRepository(
      new SyntheticFamilyQuestRepository(),
    );
    const wrapped = createVerifiedFamilyQuestRepository(
      repository,
      stubVerifier({
        verifyAfterWrite: async () => {
          throw new FamilyQuestRuntimeConfigurationError();
        },
      }),
    );
    await expect(
      wrapped.createInvitation(SYNTHETIC_PREVIEW_ACTOR, {
        idempotencyKey: parseIdempotencyKey('guard-invite-2'),
        recipientLabel: 'Synthetic Recipient',
        recipientIdentityProvider: 'github',
        recipientIdentitySubject: 'synthetic-guard-2',
        role: 'member',
        tokenHash: 'b'.repeat(64),
        expiresAt: parseIsoDateTime('2030-01-01T00:00:00.000Z'),
      }),
    ).rejects.toThrow(FamilyQuestRuntimeConfigurationError);
  });
});
