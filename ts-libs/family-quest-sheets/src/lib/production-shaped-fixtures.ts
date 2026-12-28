import {
  appendCanonicalMetaRows,
  createEmptyCanonicalTables,
  rowFor,
} from './schema-table-helpers';
import type { SheetCellValue } from './transport';

export const PRODUCTION_FIXTURE_INITIALIZED_AT = '2026-01-10T00:00:00.000Z';

/**
 * Data-free production-shaped workbook covering historical stable content IDs,
 * date-only timestamps, zero-padded episodes, imported progress provenance and
 * asset purpose/style vocabulary. Used by canonical schema and repository tests.
 */
export function createProductionShapedFamilyQuestTables(): Record<
  string,
  SheetCellValue[][]
> {
  const tables = createEmptyCanonicalTables();
  appendCanonicalMetaRows(tables, PRODUCTION_FIXTURE_INITIALIZED_AT);
  tables['Members']?.push(
    rowFor('Members', {
      id: 'member-robin',
      displayName: 'Robin',
      role: 'admin',
      status: 'active',
      createdAt: PRODUCTION_FIXTURE_INITIALIZED_AT,
      identityProvider: 'github',
      identitySubject: 'synthetic-robin',
    }),
    rowFor('Members', {
      id: 'member-sage',
      displayName: 'Sage',
      role: 'member',
      status: 'active',
      createdAt: PRODUCTION_FIXTURE_INITIALIZED_AT,
      identityProvider: 'microsoft-entra',
      identitySubject: 'synthetic-sage',
    }),
  );
  tables['Characters']?.push(
    rowFor('Characters', {
      id: 'luna',
      name: 'Luna',
      title: 'Lantern Keeper',
      summary: 'Keeps the lantern.',
      revision: 2,
      updatedAt: '2025-11-02',
      memberId: 'member-robin',
    }),
    rowFor('Characters', {
      id: 'bramble-2',
      name: 'Bramble',
      title: 'Pathfinder',
      revision: 1,
      updatedAt: '2025-11-01T08:30:00.000Z',
      memberId: 'member-sage',
    }),
  );
  tables['Abilities']?.push(
    rowFor('Abilities', {
      id: 'ember-spark',
      characterId: 'luna',
      name: 'Ember Spark',
      description: 'Lights the path.',
      isUltimate: false,
      isSignature: true,
      sortOrder: 0,
      revision: 1,
    }),
  );
  tables['Quests']?.push(
    rowFor('Quests', {
      id: 'lantern-hollow',
      title: 'The Lantern of Ember Hollow',
      objective: 'Light the old orchard.',
      description: 'Gather stories and light the path to the old orchard.',
      dueDate: '2025-12-01',
      status: 'open',
      reward: 'Sticker',
      revision: 2,
      updatedAt: '2025-11-03',
    }),
    rowFor('Quests', {
      id: 'picnic-2',
      title: 'Picnic in Clover Meadow',
      objective: 'Pack a basket and share memories.',
      status: 'in-progress',
      revision: 1,
      updatedAt: '2025-11-04T12:00:00.000Z',
    }),
  );
  tables['QuestProgress']?.push(
    rowFor('QuestProgress', {
      id: 'lantern-event-1',
      questId: 'lantern-hollow',
      eventType: 'imported-completion',
      actorId: 'member-sage',
      occurredAt: '2025-11-01',
      previousStatus: 'open',
      newStatus: 'completed',
      reason: 'Historical import only.',
      revision: 1,
      note: 'Preserved historical provenance; not an executable action.',
    }),
  );
  tables['QuestMilestones']?.push(
    rowFor('QuestMilestones', {
      id: 'lantern-milestone-1',
      questId: 'lantern-hollow',
      title: 'Find the lantern',
      description: 'Locate the old lantern.',
      dueDate: '2025-11-20',
      isCompleted: true,
      sortOrder: 0,
    }),
  );
  tables['Adventures']?.push(
    rowFor('Adventures', {
      id: 'ember-tale-01',
      episode: '007',
      title: 'The Ember Orchard',
      questId: 'lantern-hollow',
      locationId: 'ember-hollow',
      occurredDate: '2025-11-05',
      description: 'A lantern lit the orchard.',
      newCanon: 'The orchard path is safe.',
      xp: 50,
      status: 'recorded',
      revision: 1,
      updatedAt: '2025-11-05',
    }),
  );
  tables['Inventory']?.push(
    rowFor('Inventory', {
      id: 'lantern-charm',
      name: 'Lantern Charm',
      rarity: 'rare',
      effect: 'Glows softly.',
      characterId: 'luna',
      revision: 1,
    }),
  );
  tables['Locations']?.push(
    rowFor('Locations', {
      id: 'ember-hollow',
      name: 'Ember Hollow',
      description: 'An old orchard.',
      status: 'known',
      questId: 'lantern-hollow',
      revision: 1,
    }),
  );
  tables['Villains']?.push(
    rowFor('Villains', {
      id: 'shadow-fox',
      name: 'Shadow Fox',
      description: 'Steals lantern light.',
      revision: 1,
    }),
  );
  tables['Prompts']?.push(
    rowFor('Prompts', {
      id: 'lantern-scene',
      name: 'Lantern Scene',
      style: 'pixel-art',
      prompt: 'A cozy lantern-lit orchard in pixel art.',
    }),
  );
  tables['Campaign']?.push(
    rowFor('Campaign', {
      id: 'ember-arc',
      title: 'The Ember Arc',
      content: 'A campaign about lighting the orchard.',
      revision: 1,
    }),
  );
  tables['Invitations']?.push(
    rowFor('Invitations', {
      id: 'invitation-prod-1',
      tokenHash: 'a'.repeat(64),
      intendedRole: 'member',
      expiresAt: '2030-01-01T00:00:00.000Z',
      status: 'pending',
      issuerId: 'member-robin',
      createdAt: PRODUCTION_FIXTURE_INITIALIZED_AT,
    }),
  );
  tables['Revisions']?.push(
    rowFor('Revisions', {
      id: 'revision-lantern-hollow-1',
      entityType: 'quest',
      entityId: 'lantern-hollow',
      actorId: 'member-sage',
      occurredAt: '2025-11-03T00:00:00.000Z',
      operation: 'imported',
      previousVersion: 0,
      newVersion: 2,
      reason: 'Historical import.',
      schemaVersion: 3,
      snapshot: JSON.stringify({
        id: 'lantern-hollow',
        title: 'The Lantern of Ember Hollow',
        status: 'open',
        revision: 2,
        updatedAt: '2025-11-03',
      }),
    }),
  );
  tables['Assets']?.push(
    rowFor('Assets', {
      id: 'lantern-crest',
      entityType: 'character',
      entityId: 'luna',
      purpose: 'crest',
      style: 'any',
      theme: 'any',
      version: 1,
      altText: 'Lantern crest placeholder',
      sortOrder: 0,
      enabled: false,
    }),
    rowFor('Assets', {
      id: 'lantern-map',
      entityType: 'quest',
      entityId: 'lantern-hollow',
      purpose: 'map',
      style: 'pixel-art',
      theme: 'light',
      version: 1,
      altText: 'Orchard map placeholder',
      sortOrder: 1,
      enabled: false,
    }),
    rowFor('Assets', {
      id: 'lantern-card',
      entityType: 'quest',
      entityId: 'lantern-hollow',
      purpose: 'card',
      style: 'rpg',
      theme: 'dark',
      version: 1,
      altText: 'Quest card placeholder',
      sortOrder: 2,
      enabled: false,
    }),
  );
  tables['GuideBlocks']?.push(
    rowFor('GuideBlocks', {
      blockId: 'guide-block-1',
      sortOrder: 0,
      markdown: '# Guide block',
      sourcePage: 'Page 1',
      sourceSequence: 0,
    }),
  );
  return tables;
}
