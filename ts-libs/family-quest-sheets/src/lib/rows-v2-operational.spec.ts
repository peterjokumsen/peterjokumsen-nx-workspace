import {
  DomainValidationError,
  parseInvitationId,
  parseIsoDateTime,
  parseMemberId,
  type EditorialRequest,
  type Invitation,
} from '@peterjokumsen/family-quest/domain';
import {
  decodeAssetRowV2,
  decodeInvitationRowV2,
  decodeMetaRowV2,
  decodeMutationJournalRowV2,
  decodeRequestRowV2,
  encodeAssetRowV2,
  encodeInvitationRowV2,
  encodeMetaRowV2,
  encodeMutationJournalRowV2,
  encodeRequestRowV2,
  parseV2Id,
  type AssetRecordV2,
  type DurableRequestRecord,
} from './rows';
import { FAMILY_QUEST_V2_SHEET_HEADERS } from './schema';

const T0 = parseIsoDateTime('2026-01-10T00:00:00.000Z');
const T1 = parseIsoDateTime('2026-01-11T00:00:00.000Z');
const T2 = parseIsoDateTime('2026-01-17T00:00:00.000Z');

function expectRejects(
  decode: (row: readonly string[]) => unknown,
  row: readonly string[],
  replacements: readonly (readonly [number, string])[],
): void {
  for (const [index, value] of replacements) {
    const bad = [...row];
    bad[index] = value;
    expect(() => decode(bad)).toThrow(DomainValidationError);
  }
  expect(() => decode([...row, 'extra'])).toThrow(DomainValidationError);
}

describe('Family Quest v2 operational row mappers', () => {
  it('round-trips Invitations with explicit identity and lifecycle timestamps', () => {
    const pending: Invitation = {
      id: parseInvitationId('invitation-synthetic-1'),
      recipientLabel: 'new-synthetic-member',
      recipientIdentityProvider: 'github',
      recipientIdentitySubject: 'synthetic-new-member',
      role: 'member',
      tokenHash: 'a'.repeat(64),
      issuedByMemberId: parseMemberId('member-robin'),
      issuedAt: T0,
      expiresAt: T2,
      status: 'pending',
    };
    const pendingRow = encodeInvitationRowV2(pending);
    expect(pendingRow).toHaveLength(
      FAMILY_QUEST_V2_SHEET_HEADERS.Invitations.length,
    );
    expect(decodeInvitationRowV2(pendingRow)).toEqual(pending);

    const accepted: Invitation = {
      ...pending,
      id: parseInvitationId('invitation-synthetic-2'),
      status: 'accepted',
      acceptedByMemberId: parseMemberId('member-sage'),
      claimedAt: T1,
    };
    expect(decodeInvitationRowV2(encodeInvitationRowV2(accepted))).toEqual(
      accepted,
    );

    const revoked: Invitation = {
      ...pending,
      id: parseInvitationId('invitation-synthetic-3'),
      status: 'revoked',
      revokedAt: T1,
    };
    expect(decodeInvitationRowV2(encodeInvitationRowV2(revoked))).toEqual(
      revoked,
    );

    const noLabel: Invitation = {
      ...pending,
      id: parseInvitationId('invitation-synthetic-4'),
    };
    delete (noLabel as { recipientLabel?: string }).recipientLabel;
    const noLabelDecoded = decodeInvitationRowV2(
      encodeInvitationRowV2(noLabel),
    );
    expect(noLabelDecoded).toEqual(noLabel);
    expect(noLabelDecoded).not.toHaveProperty('recipientLabel');

    expect(() =>
      encodeInvitationRowV2({ ...accepted, claimedAt: undefined }),
    ).toThrow(/require acceptedByMemberId and claimedAt/);
    expect(() =>
      encodeInvitationRowV2({ ...revoked, revokedAt: undefined }),
    ).toThrow(/require revokedAt/);

    expectRejects(decodeInvitationRowV2, pendingRow, [
      [0, 'bad-invitation'],
      [2, 'short'],
      [3, 'owner'],
      [4, '2026-01-10'],
      [5, 'cancelled'],
      [6, 'character-luna'],
      [8, '2026-01-10'],
      [10, 'unknown'],
      [11, ''],
      [12, '2026-01-10'],
    ]);
    const acceptedRow = encodeInvitationRowV2(accepted);
    const missingClaimedAt = [...acceptedRow];
    missingClaimedAt[9] = '';
    expect(() => decodeInvitationRowV2(missingClaimedAt)).toThrow(
      /require acceptedByMemberId and claimedAt/,
    );
  });

  it('round-trips Assets across the full target contract', () => {
    const asset: AssetRecordV2 = {
      id: parseV2Id('asset-synthetic-map', 'asset', 'id'),
      entityType: 'quest',
      entityId: 'quest-library-map',
      screen: 'map',
      purpose: 'cover',
      style: 'rpg',
      theme: 'dark',
      driveFileId: 'drive-file-synthetic',
      version: 2,
      altText: 'A friendly map',
      sortOrder: 1,
      enabled: true,
      fileName: 'map.png',
      folder: 'assets/maps',
      sourceBlockId: 'block-asset',
      sourceReference: 'source-ref',
      sha256: 'c'.repeat(64),
      ownerMemberId: parseMemberId('member-rowan'),
      kind: 'image',
      mediaType: 'image/png',
      byteSize: 1024,
      storageProvider: 'google-drive',
      visibility: 'private',
      createdAt: T0,
    };
    const row = encodeAssetRowV2(asset);
    expect(row).toHaveLength(FAMILY_QUEST_V2_SHEET_HEADERS.Assets.length);
    expect(decodeAssetRowV2(row)).toEqual(asset);

    const minimal: AssetRecordV2 = {
      id: parseV2Id('asset-placeholder', 'asset', 'id'),
      purpose: 'avatar',
      style: 'pixel',
      theme: 'any',
      version: 1,
      sortOrder: 0,
      enabled: false,
    };
    const decodedMinimal = decodeAssetRowV2(encodeAssetRowV2(minimal));
    expect(decodedMinimal).toEqual(minimal);
    expect(decodedMinimal).not.toHaveProperty('driveFileId');
    expect(decodedMinimal).not.toHaveProperty('ownerMemberId');

    expectRejects(decodeAssetRowV2, row, [
      [0, 'quest-library-map'],
      [4, 'poster'],
      [5, 'photo'],
      [6, 'sepia'],
      [8, '0'],
      [10, '-1'],
      [11, 'TRUE'],
      [16, 'abc'],
      [17, 'quest-library-map'],
      [18, 'video'],
      [20, '0'],
      [21, 'dropbox'],
      [22, 'public'],
      [23, '2026-01-10'],
    ]);
  });

  it('keeps editorial Requests separate from the internal MutationJournal', () => {
    const request: EditorialRequest = {
      id: parseV2Id('request-editorial-1', 'request', 'id'),
      type: 'update-character',
      payload: { field: 'summary', value: 'Synthetic' },
      requesterId: parseMemberId('member-robin'),
      requestedAt: T0,
      targetEntityId: 'character-luna',
      targetVersion: 2,
      status: 'processing',
      attemptId: 'attempt-1',
      attemptCount: 1,
      claimedAt: T0,
      leaseUntil: T1,
      resultReferences: [{ assetId: 'asset-synthetic-map' }],
      errorSummary: 'Retry scheduled',
      updatedAt: T1,
      revision: 2,
      idempotencyKey: 'editorial-key-1',
      processorId: 'worker-synthetic-1',
    };
    const row = encodeRequestRowV2(request);
    expect(row).toHaveLength(FAMILY_QUEST_V2_SHEET_HEADERS.Requests.length);
    expect(decodeRequestRowV2(row)).toEqual(request);

    const minimal: EditorialRequest = {
      id: parseV2Id('request-editorial-2', 'request', 'id'),
      type: 'create-note',
      payload: {},
      requesterId: parseMemberId('member-sage'),
      requestedAt: T0,
      status: 'pending',
      attemptCount: 0,
      resultReferences: null,
      updatedAt: T0,
      revision: 1,
      idempotencyKey: 'editorial-key-2',
    };
    expect(decodeRequestRowV2(encodeRequestRowV2(minimal))).toEqual(minimal);

    expectRejects(decodeRequestRowV2, row, [
      [0, 'asset-synthetic-map'],
      [1, ''],
      [2, '{broken'],
      [2, '[]'],
      [2, 'null'],
      [3, 'character-luna'],
      [4, '2026-01-10'],
      [6, '-1'],
      [7, 'unknown'],
      [9, '-1'],
      [12, '{"not":"array"}'],
      [12, '["legacy-text"]'],
      [15, '0'],
      [16, 'bad key'],
      [17, 'member-robin'],
    ]);

    const journal: DurableRequestRecord = {
      requestKey: '["member:member-robin","synthetic-key-1"]',
      actorKey: 'member:member-robin',
      idempotencyKey: 'synthetic-key-1',
      operation: 'transitionQuest',
      fingerprint: 'd'.repeat(64),
      status: 'completed',
      createdAt: T0,
      updatedAt: T1,
      result: { accepted: true },
    };
    const journalRow = encodeMutationJournalRowV2(journal);
    expect(journalRow).toHaveLength(
      FAMILY_QUEST_V2_SHEET_HEADERS.MutationJournal.length,
    );
    expect(decodeMutationJournalRowV2(journalRow)).toEqual(journal);
    expect(journalRow).not.toEqual(row);

    const nullResult: DurableRequestRecord = {
      ...journal,
      requestKey: '["member:member-robin","synthetic-key-2"]',
      idempotencyKey: 'synthetic-key-2',
      status: 'pending',
      result: null,
    };
    const nullResultRow = encodeMutationJournalRowV2(nullResult);
    expect(nullResultRow[8]).toBe('null');
    expect(decodeMutationJournalRowV2(nullResultRow)).toEqual(nullResult);

    expectRejects(decodeMutationJournalRowV2, journalRow, [
      [0, ''],
      [1, ''],
      [2, 'bad key'],
      [3, ''],
      [4, 'fingerprint'],
      [5, 'unknown'],
      [6, '2026-01-10'],
      [7, '2026-01-10'],
      [8, ''],
      [8, '[]'],
      [8, '"result"'],
    ]);
  });

  it('round-trips and strictly validates Meta rows', () => {
    const row = encodeMetaRowV2('schemaDigest', 'a'.repeat(64));
    expect(row).toEqual(['schemaDigest', 'a'.repeat(64)]);
    expect(decodeMetaRowV2(row)).toEqual({
      key: 'schemaDigest',
      value: 'a'.repeat(64),
    });
    expect(() => decodeMetaRowV2(['', 'value'])).toThrow(DomainValidationError);
    expect(() => decodeMetaRowV2(['key', ''])).toThrow(DomainValidationError);
    expect(() => decodeMetaRowV2(['key', 'value', 'extra'])).toThrow(
      DomainValidationError,
    );
    expect(() => encodeMetaRowV2('', 'value')).toThrow(DomainValidationError);
  });
});
