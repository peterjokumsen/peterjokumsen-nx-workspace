import {
  SYNTHETIC_ASSETS,
  SYNTHETIC_CHARACTERS,
  SYNTHETIC_FAMILY_QUESTS,
  SYNTHETIC_INVITATIONS,
  SYNTHETIC_MEMBERS,
  SYNTHETIC_PROGRESS_EVENTS,
  SYNTHETIC_QUEST_REVISIONS,
  parseIsoDateTime,
} from '@peterjokumsen/family-quest/domain';
import {
  FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST,
  FAMILY_QUEST_LAYOUT_NAME,
  FAMILY_QUEST_SCHEMA_VERSION,
  FAMILY_QUEST_SHEET_HEADERS,
  FAMILY_QUEST_SHEET_NAMES,
} from './schema';
import type { SheetCellValue } from './transport';

const T0 = parseIsoDateTime('2026-01-10T00:00:00.000Z');

export function rowFor(
  sheet: string,
  values: Readonly<Record<string, SheetCellValue | undefined>>,
): SheetCellValue[] {
  return (FAMILY_QUEST_SHEET_HEADERS[sheet] as readonly string[]).map(
    (header) => values[header] ?? '',
  );
}

export function createCanonicalTables(): Record<string, SheetCellValue[][]> {
  const tables: Record<string, SheetCellValue[][]> = {};
  for (const name of FAMILY_QUEST_SHEET_NAMES) {
    tables[name] = [[...FAMILY_QUEST_SHEET_HEADERS[name]]];
  }
  tables['Meta']?.push(
    rowFor('Meta', {
      key: 'schemaVersion',
      value: String(FAMILY_QUEST_SCHEMA_VERSION),
    }),
    rowFor('Meta', { key: 'layoutName', value: FAMILY_QUEST_LAYOUT_NAME }),
    rowFor('Meta', {
      key: 'schemaDigest',
      value: FAMILY_QUEST_CANONICAL_SCHEMA_DIGEST,
    }),
    rowFor('Meta', { key: 'initializedAt', value: T0 }),
  );
  for (const member of SYNTHETIC_MEMBERS) {
    tables['Members']?.push(
      rowFor('Members', {
        id: member.id,
        displayName: member.displayName,
        role: member.role,
        status: member.status,
        createdAt: member.createdAt ?? '',
        identityProvider: member.identityProvider ?? '',
        identitySubject: member.identitySubject ?? '',
      }),
    );
  }
  for (const character of SYNTHETIC_CHARACTERS) {
    tables['Characters']?.push(
      rowFor('Characters', {
        id: character.id,
        memberId: character.memberId ?? '',
        name: character.name,
        title: character.title ?? '',
        revision: character.revision ?? 1,
        updatedAt: character.updatedAt ?? '',
      }),
    );
  }
  for (const quest of SYNTHETIC_FAMILY_QUESTS) {
    tables['Quests']?.push(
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
    );
  }
  for (const event of SYNTHETIC_PROGRESS_EVENTS) {
    tables['QuestProgress']?.push(
      rowFor('QuestProgress', {
        id: event.id,
        questId: event.questId,
        eventType: event.type,
        actorId: event.actorMemberId ?? '',
        occurredAt: event.occurredAt ?? '',
        previousStatus: event.previousStatus ?? '',
        newStatus: event.newStatus ?? '',
        reason: event.reason ?? '',
        relatedEventId: event.relatedEventId ?? '',
        revision: event.revision ?? 1,
        sourceBlockId: event.sourceBlockId ?? '',
        note: event.note ?? '',
      }),
    );
  }
  for (const revision of SYNTHETIC_QUEST_REVISIONS) {
    tables['Revisions']?.push(
      rowFor('Revisions', {
        id: revision.id,
        entityType: revision.entityType,
        entityId: revision.entityId,
        actorId: revision.actorId ?? '',
        occurredAt: revision.occurredAt ?? '',
        operation: revision.operation,
        previousVersion: revision.previousVersion ?? '',
        newVersion: revision.newVersion,
        reason: revision.reason ?? '',
        idempotencyKey: revision.idempotencyKey ?? '',
        schemaVersion: revision.schemaVersion ?? '',
        snapshot:
          revision.snapshot === null ? '' : JSON.stringify(revision.snapshot),
      }),
    );
  }
  for (const invitation of SYNTHETIC_INVITATIONS) {
    tables['Invitations']?.push(
      rowFor('Invitations', {
        id: invitation.id,
        recipientReference: invitation.recipientLabel ?? '',
        tokenHash: invitation.tokenHash,
        intendedRole: invitation.role,
        expiresAt: invitation.expiresAt,
        status: invitation.status,
        issuerId: invitation.issuedByMemberId ?? '',
        claimedBy: invitation.acceptedByMemberId ?? '',
        createdAt: invitation.issuedAt ?? '',
        claimedAt: invitation.claimedAt ?? '',
        recipientIdentityProvider: invitation.recipientIdentityProvider ?? '',
        recipientIdentitySubject: invitation.recipientIdentitySubject ?? '',
        revokedAt: invitation.revokedAt ?? '',
      }),
    );
  }
  for (const asset of SYNTHETIC_ASSETS) {
    tables['Assets']?.push(
      rowFor('Assets', {
        id: asset.id,
        entityType: asset.entityType ?? '',
        entityId: asset.entityId ?? '',
        screen: asset.screen ?? '',
        purpose: asset.purpose,
        style: asset.style,
        theme: asset.theme,
        driveFileId: asset.driveFileId ?? '',
        version: asset.version,
        altText: asset.altText ?? '',
        sortOrder: asset.sortOrder,
        enabled: asset.enabled,
        fileName: asset.fileName ?? '',
        folder: asset.folder ?? '',
        sourceBlockId: asset.sourceBlockId ?? '',
        sourceReference: asset.sourceReference ?? '',
        sha256: asset.checksumSha256 ?? '',
      }),
    );
  }
  return tables;
}
