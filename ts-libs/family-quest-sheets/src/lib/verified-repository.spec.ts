import {
  AuthorizationError,
  SYNTHETIC_PREVIEW_ACTOR,
  SyntheticFamilyQuestRepository,
  createDeterministicClock,
  parseIdempotencyKey,
  parseIsoDateTime,
  parseMemberId,
  parseQuestId,
  type AuthenticatedActor,
  type FamilyQuestRepository,
} from '@peterjokumsen/family-quest/domain';
import {
  FamilyQuestRuntimeConfigurationError,
  type FamilyQuestRuntimeVerifier,
  type VerifiedFamilyQuestRuntime,
} from './runtime-verification';
import { FAMILY_QUEST_SHEET_HEADERS, FAMILY_QUEST_SHEET_NAMES } from './schema';
import {
  SheetsFamilyQuestRepository,
  type SheetsFamilyQuestRepositoryOptions,
} from './sheets-repository';
import { createCanonicalTables } from './test-fixtures';
import { FakeGoogleSheetsTransport } from './transport';
import {
  VerifiedFamilyQuestRepository,
  createVerifiedFamilyQuestRepository,
} from './verified-repository';

const spreadsheetId = 'verified-repository-sheet';
const verifiedRuntime: VerifiedFamilyQuestRuntime = {
  environment: 'staging',
  spreadsheetId,
  schemaVersion: 3,
  layoutName: 'family-quest',
  schemaDigest:
    '43ad6d61d07cd7c501c337f4eb7ddc734612dd34085be35cd028e681afb05925',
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
    identity: { environment: 'staging', spreadsheetId },
    verify: overrides.verify ?? jest.fn(async () => verifiedRuntime),
    verifyAfterWrite:
      overrides.verifyAfterWrite ?? jest.fn(async () => verifiedRuntime),
    invalidate: overrides.invalidate ?? jest.fn(),
  };
}

function bind<T extends FamilyQuestRepository>(
  repository: T,
  identity = { environment: 'staging' as const, spreadsheetId },
): T {
  return Object.assign(repository, { runtimeIdentity: identity });
}

describe('VerifiedFamilyQuestRepository runtime guard', () => {
  it('verifies reads and invalidates/revalidates around request writes', async () => {
    const verify = jest.fn(async () => verifiedRuntime);
    const verifyAfterWrite = jest.fn(async () => verifiedRuntime);
    const invalidate = jest.fn();
    const repository = bind(new SyntheticFamilyQuestRepository());
    const wrapped = new VerifiedFamilyQuestRepository(
      repository,
      stubVerifier({ verify, verifyAfterWrite, invalidate }),
    );
    await wrapped.listQuests(SYNTHETIC_PREVIEW_ACTOR);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(verifyAfterWrite).not.toHaveBeenCalled();

    const request = await wrapped.submitRequest(SYNTHETIC_PREVIEW_ACTOR, {
      idempotencyKey: 'verify-request-1',
      type: 'quest.start',
      targetEntityId: 'quest-lantern-hollow',
      payload: {},
    });
    expect(request.status).toBe('pending');
    expect(verify).toHaveBeenCalledTimes(2);
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(verifyAfterWrite).toHaveBeenCalledTimes(1);
    await wrapped.listRequests(SYNTHETIC_PREVIEW_ACTOR);
    expect(verify).toHaveBeenCalledTimes(3);

    const invitation = await wrapped.createInvitation(SYNTHETIC_PREVIEW_ACTOR, {
      idempotencyKey: 'verify-invite-1',
      recipientLabel: 'Recipient',
      recipientIdentityProvider: 'github',
      recipientIdentitySubject: 'synthetic-verify',
      role: 'member',
      tokenHash: 'a'.repeat(64),
      expiresAt: '2030-01-01T00:00:00.000Z',
    });
    expect(invitation.status).toBe('pending');
    expect(verifyAfterWrite).toHaveBeenCalledTimes(2);
    await wrapped.revokeInvitation(SYNTHETIC_PREVIEW_ACTOR, {
      invitationId: invitation.id,
      idempotencyKey: parseIdempotencyKey('verify-revoke-1'),
    });
    expect(verifyAfterWrite).toHaveBeenCalledTimes(3);
  });

  it('fails closed when verification is unavailable or bindings mismatch', async () => {
    const repository = bind(new SyntheticFamilyQuestRepository());
    const listSpy = jest.spyOn(repository, 'listQuests');
    const failing = stubVerifier({
      verify: async () => {
        throw new FamilyQuestRuntimeConfigurationError();
      },
    });
    const wrapped = createVerifiedFamilyQuestRepository(repository, failing);
    await expect(wrapped.listQuests(SYNTHETIC_PREVIEW_ACTOR)).rejects.toThrow(
      FamilyQuestRuntimeConfigurationError,
    );
    expect(listSpy).not.toHaveBeenCalled();

    expect(
      () =>
        new VerifiedFamilyQuestRepository(
          Object.assign(new SyntheticFamilyQuestRepository(), {
            runtimeIdentity: {
              environment: 'production' as const,
              spreadsheetId,
            },
          }),
          stubVerifier(),
        ),
    ).toThrow(FamilyQuestRuntimeConfigurationError);
    expect(
      () =>
        new VerifiedFamilyQuestRepository(
          Object.assign(new SyntheticFamilyQuestRepository(), {
            runtimeIdentity: {
              environment: 'staging' as const,
              spreadsheetId: 'other',
            },
          }),
          stubVerifier(),
        ),
    ).toThrow(FamilyQuestRuntimeConfigurationError);
    expect(
      () =>
        new VerifiedFamilyQuestRepository(
          new SyntheticFamilyQuestRepository(),
          stubVerifier(),
        ),
    ).toThrow(FamilyQuestRuntimeConfigurationError);
    expect(
      () =>
        new VerifiedFamilyQuestRepository(repository, {
          ...stubVerifier(),
          identity: { environment: 'production', spreadsheetId },
        }),
    ).toThrow(FamilyQuestRuntimeConfigurationError);
    expect(
      () =>
        new VerifiedFamilyQuestRepository(bind(repository), {
          ...stubVerifier(),
          identity: { environment: 'staging', spreadsheetId: '' },
        }),
    ).toThrow(FamilyQuestRuntimeConfigurationError);
  });

  it('reads fresh member authorization even while runtime verification is cached', async () => {
    const transport = new FakeGoogleSheetsTransport(
      spreadsheetId,
      'Verified Sheet',
      'staging',
    );
    for (const [name, rows] of Object.entries(createCanonicalTables())) {
      transport.setSheetValues(name, rows);
    }
    const options: SheetsFamilyQuestRepositoryOptions = {
      transport,
      spreadsheetId,
      environment: 'staging',
      writeEnabled: true,
      clock: createDeterministicClock(),
    };
    const sheetsRepository = new SheetsFamilyQuestRepository(options);
    const verify = jest.fn(async () => verifiedRuntime);
    const wrapped = new VerifiedFamilyQuestRepository(
      sheetsRepository,
      stubVerifier({ verify }),
    );
    const actor: AuthenticatedActor = {
      memberId: parseMemberId('member-rowan'),
    };
    await expect(wrapped.listQuests(actor)).resolves.toHaveLength(3);
    expect(verify).toHaveBeenCalledTimes(1);
    const members = transport.readSheet('Members');
    const rowIndex = members.findIndex((row) => row[0] === 'member-rowan');
    expect(rowIndex).toBeGreaterThan(0);
    const statusColumn = FAMILY_QUEST_SHEET_HEADERS['Members']?.indexOf(
      'status',
    ) as number;
    (members[rowIndex] as string[])[statusColumn] = 'revoked';
    transport.setSheetValues('Members', members);
    await expect(wrapped.listQuests(actor)).rejects.toThrow(AuthorizationError);
    expect(verify).toHaveBeenCalledTimes(2);
    expect(FAMILY_QUEST_SHEET_NAMES).toContain('Requests');
    expect(parseQuestId('quest-lantern-hollow')).toBe('quest-lantern-hollow');
  });
});
