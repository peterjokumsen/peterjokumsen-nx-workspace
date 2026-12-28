import {
  SYNTHETIC_ASSETS,
  SYNTHETIC_FAMILY_QUESTS,
  SYNTHETIC_INVITATIONS,
  SYNTHETIC_MEMBERS,
  SYNTHETIC_PROGRESS_EVENTS,
  parseIsoDateTime,
  type FamilyQuestRequest,
} from '@peterjokumsen/family-quest/domain';
import {
  decodeAssetRow,
  decodeCharacterRow,
  decodeInvitationRow,
  decodeMemberRow,
  decodeMetaRows,
  decodeProgressRow,
  decodeQuestRow,
  decodeRequestRow,
  decodeRevisionRow,
  decodeTableRows,
  encodeInvitationRow,
  encodeMemberRow,
  encodeRequestRow,
} from './rows';
import { FAMILY_QUEST_SHEET_HEADERS } from './schema';
import type { SheetCellValue } from './transport';

const T0 = parseIsoDateTime('2026-01-10T00:00:00.000Z');

function rowFor(
  sheet: string,
  values: Readonly<Record<string, SheetCellValue | undefined>>,
): SheetCellValue[] {
  return (FAMILY_QUEST_SHEET_HEADERS[sheet] as readonly string[]).map(
    (header) => values[header] ?? '',
  );
}

function requestFixture(): FamilyQuestRequest {
  return {
    id: 'request-1234567890abcdef' as FamilyQuestRequest['id'],
    type: 'quest.start',
    payload: { key: 'value' },
    requesterId: SYNTHETIC_MEMBERS[0].id,
    requestedAt: T0,
    status: 'pending',
    resultReferences: null,
    updatedAt: T0,
    revision: 1,
    idempotencyKey: 'queue-key-1',
  };
}

describe('canonical row codecs', () => {
  it('decodes and encodes members and invitations including historical omissions', () => {
    const memberRow = rowFor('Members', {
      id: 'member-robin',
      identityProviderSubject: 'github:synthetic-robin',
      displayName: 'Robin',
      role: 'admin',
      status: 'active',
      createdAt: T0,
      updatedAt: T0,
      identityProvider: 'github',
      identitySubject: 'synthetic-robin',
    });
    const member = decodeMemberRow(memberRow);
    expect(member).toMatchObject({
      id: 'member-robin',
      role: 'admin',
      identityProvider: 'github',
    });
    expect(encodeMemberRow(member)).toEqual(memberRow);
    expect(() =>
      decodeMemberRow(
        rowFor('Members', {
          id: 'member-legacy',
          displayName: 'Legacy',
          role: 'member',
          status: 'active',
          createdAt: 'not-a-date',
        }),
      ),
    ).toThrow();
    expect(
      decodeMemberRow(
        rowFor('Members', {
          id: 'member-legacy',
          displayName: 'Legacy',
          role: 'member',
          status: 'active',
        }),
      ),
    ).toEqual({
      id: 'member-legacy',
      displayName: 'Legacy',
      role: 'member',
      status: 'active',
    });

    const invitation = SYNTHETIC_INVITATIONS[0];
    const invitationRow = encodeInvitationRow(invitation);
    expect(decodeInvitationRow(invitationRow)).toEqual(invitation);
    expect(
      decodeInvitationRow(
        rowFor('Invitations', {
          id: 'invitation-legacy',
          tokenHash: 'a'.repeat(64),
          intendedRole: 'member',
          expiresAt: '2030-01-01T00:00:00.000Z',
          status: 'pending',
        }),
      ),
    ).toMatchObject({ id: 'invitation-legacy', status: 'pending' });
    expect(() =>
      decodeInvitationRow(
        rowFor('Invitations', {
          id: 'invitation-bad',
          tokenHash: '',
          intendedRole: 'member',
          expiresAt: '2030-01-01T00:00:00.000Z',
          status: 'pending',
        }),
      ),
    ).toThrow();
  });

  it('decodes characters, quests, progress, revisions, assets and requests', () => {
    const quest = SYNTHETIC_FAMILY_QUESTS[2];
    expect(
      decodeQuestRow(
        rowFor('Quests', {
          id: quest.id,
          title: quest.title,
          description: quest.description,
          status: quest.status,
          revision: quest.revision,
          updatedAt: quest.updatedAt,
          completedDate: quest.completedDate ?? '',
          completedByMemberId: quest.completedByMemberId ?? '',
        }),
      ),
    ).toEqual(quest);
    expect(() =>
      decodeQuestRow(
        rowFor('Quests', {
          id: quest.id,
          title: quest.title,
          description: quest.description,
          status: quest.status,
          revision: '',
          updatedAt: quest.updatedAt,
        }),
      ),
    ).toThrow();

    expect(
      decodeCharacterRow(
        rowFor('Characters', {
          id: 'character-luna',
          memberId: 'member-robin',
          name: 'Luna',
          title: 'Lantern Keeper',
          revision: 2,
          updatedAt: T0,
        }),
      ),
    ).toMatchObject({ id: 'character-luna', revision: 2 });
    expect(
      decodeCharacterRow(
        rowFor('Characters', {
          id: 'character-pet',
          name: 'Pet',
        }),
      ),
    ).toEqual({ id: 'character-pet', memberId: null, name: 'Pet' });

    const event = SYNTHETIC_PROGRESS_EVENTS[1];
    expect(
      decodeProgressRow(
        rowFor('QuestProgress', {
          id: event.id,
          questId: event.questId,
          eventType: event.type,
          actorId: event.actorMemberId,
          occurredAt: event.occurredAt,
          previousStatus: event.previousStatus,
          newStatus: event.newStatus,
          reason: event.reason,
          relatedEventId: event.relatedEventId,
          revision: event.revision,
          note: event.note,
        }),
      ),
    ).toEqual(event);

    expect(
      decodeRevisionRow(
        rowFor('Revisions', {
          id: 'revision-one',
          entityType: 'quest',
          entityId: 'quest-one',
          actorId: 'member-robin',
          occurredAt: T0,
          operation: 'created',
          previousVersion: 0,
          newVersion: 1,
          reason: 'Initial',
          idempotencyKey: 'key-1',
          schemaVersion: 3,
          snapshot: JSON.stringify({ id: 'quest-one' }),
        }),
      ),
    ).toMatchObject({
      id: 'revision-one',
      snapshot: { id: 'quest-one' },
    });
    expect(
      decodeRevisionRow(
        rowFor('Revisions', {
          id: 'revision-legacy',
          entityType: 'quest',
          entityId: 'quest-one',
          operation: 'legacy',
          newVersion: 1,
        }),
      ),
    ).toMatchObject({ snapshot: null });
    expect(() =>
      decodeRevisionRow(
        rowFor('Revisions', {
          id: 'revision-bad',
          entityType: 'quest',
          entityId: 'quest-one',
          operation: 'bad',
          newVersion: 1,
          snapshot: '{bad json',
        }),
      ),
    ).toThrow();

    const asset = SYNTHETIC_ASSETS[0];
    expect(
      decodeAssetRow(
        rowFor('Assets', {
          id: asset.id,
          entityType: asset.entityType,
          entityId: asset.entityId,
          purpose: asset.purpose,
          style: asset.style,
          theme: asset.theme,
          driveFileId: asset.driveFileId,
          version: asset.version,
          altText: asset.altText,
          sortOrder: asset.sortOrder,
          enabled: asset.enabled,
          fileName: asset.fileName,
          folder: asset.folder,
          sha256: asset.checksumSha256,
        }),
      ),
    ).toEqual(asset);
    expect(() =>
      decodeAssetRow(
        rowFor('Assets', {
          id: 'asset-bad',
          purpose: 'cover',
          style: 'rpg',
          theme: 'any',
          version: 1,
          sortOrder: 0,
          enabled: 'not-bool',
        }),
      ),
    ).toThrow();

    const request = requestFixture();
    const requestRow = encodeRequestRow(request);
    expect(decodeRequestRow(requestRow)).toEqual(request);
    const withOptional = {
      ...request,
      targetEntityId: 'quest-one',
      targetVersion: 1,
      attemptId: 'attempt-1',
      attemptCount: 1,
      claimedAt: T0,
      leaseUntil: T0,
      resultReferences: [{ entityType: 'quest', entityId: 'quest-one' }],
      errorSummary: 'None',
      processorId: 'processor',
      processedAt: T0,
    };
    expect(decodeRequestRow(encodeRequestRow(withOptional))).toEqual(
      withOptional,
    );
    expect(() =>
      decodeRequestRow(
        rowFor('Requests', {
          id: 'request-bad',
          type: 'quest.start',
          payload: 'not json',
          requesterId: 'member-robin',
          requestedAt: T0,
          status: 'pending',
          updatedAt: T0,
          revision: 1,
          idempotencyKey: 'key-1',
        }),
      ),
    ).toThrow();
    expect(() =>
      decodeRequestRow(
        rowFor('Requests', {
          id: 'request-bad',
          type: 'quest.start',
          requesterId: 'member-robin',
          requestedAt: T0,
          status: 'pending',
          updatedAt: T0,
          revision: 1,
          idempotencyKey: 'key-1',
        }),
      ),
    ).toThrow(/payload/);
  });

  it('decodes table rows, rejects missing headers and parses meta rows', () => {
    const header = [...FAMILY_QUEST_SHEET_HEADERS['Members']];
    const rows = [
      header,
      rowFor('Members', {
        id: 'member-robin',
        displayName: 'Robin',
        role: 'admin',
        status: 'active',
      }),
      ['', '', '', '', '', '', '', '', ''],
    ];
    expect(decodeTableRows('Members', rows, decodeMemberRow)).toHaveLength(1);
    expect(() => decodeTableRows('Members', [], decodeMemberRow)).toThrow(
      /missing headers/,
    );
    expect(
      decodeMetaRows([
        ['key', 'value'],
        ['schemaVersion', '3'],
        ['', ''],
        [4, 'bad'],
      ]),
    ).toEqual({ schemaVersion: '3' });
    expect(() =>
      decodeMemberRow(
        rowFor('Members', {
          id: 'member-bad',
          displayName: 'Bad',
          role: 'admin',
          status: 'active',
          createdAt: T0,
          identityProvider: 'github',
          identitySubject: '',
        }),
      ),
    ).toThrow();
  });

  it('decodes production-shaped unprefixed IDs, date-only values, imported provenance and asset vocabulary', () => {
    const quest = decodeQuestRow(
      rowFor('Quests', {
        id: 'lantern-hollow',
        title: 'The Lantern of Ember Hollow',
        description: 'Gather stories.',
        status: 'open',
        revision: 2,
        updatedAt: '2025-11-03',
      }),
    );
    expect(quest).toMatchObject({
      id: 'lantern-hollow',
      updatedAt: '2025-11-03',
    });
    expect(
      decodeCharacterRow(
        rowFor('Characters', {
          id: 'luna',
          name: 'Luna',
          title: 'Lantern Keeper',
          revision: 2,
          updatedAt: '2025-11-02',
        }),
      ),
    ).toMatchObject({ id: 'luna', updatedAt: '2025-11-02' });
    expect(
      decodeProgressRow(
        rowFor('QuestProgress', {
          id: 'lantern-event-1',
          questId: 'lantern-hollow',
          eventType: 'imported-completion',
          actorId: 'member-sage',
          occurredAt: '2025-11-01',
          previousStatus: 'open',
          newStatus: 'completed',
          revision: 1,
        }),
      ),
    ).toMatchObject({
      id: 'lantern-event-1',
      questId: 'lantern-hollow',
      type: 'imported-completion',
      occurredAt: '2025-11-01',
    });
    for (const [id, purpose, style] of [
      ['lantern-crest', 'crest', 'any'],
      ['lantern-map', 'map', 'pixel-art'],
      ['lantern-card', 'card', 'rpg'],
    ] as const) {
      expect(
        decodeAssetRow(
          rowFor('Assets', {
            id,
            purpose,
            style,
            theme: 'any',
            version: 1,
            sortOrder: 0,
            enabled: false,
          }),
        ),
      ).toMatchObject({ id, purpose, style, enabled: false });
    }
    expect(() =>
      decodeRequestRow(
        rowFor('Requests', {
          id: 'request-prod',
          type: 'quest.start',
          payload: '{}',
          requesterId: 'member-robin',
          requestedAt: '2026-01-10',
          status: 'pending',
          updatedAt: T0,
          revision: 1,
          idempotencyKey: 'key-1',
        }),
      ),
    ).toThrow();
  });

  it('decodes historical quests with blank descriptions while preserving objectives', () => {
    const quest = decodeQuestRow(
      rowFor('Quests', {
        id: 'picnic-2',
        title: 'Picnic in Clover Meadow',
        objective: 'Pack a basket and share memories.',
        description: '',
        status: 'in-progress',
        revision: 1,
        updatedAt: '2025-11-03',
      }),
    );
    expect(quest).toEqual({
      id: 'picnic-2',
      title: 'Picnic in Clover Meadow',
      objective: 'Pack a basket and share memories.',
      status: 'in-progress',
      revision: 1,
      updatedAt: '2025-11-03',
    });
    expect(quest).not.toHaveProperty('description');
  });
});
