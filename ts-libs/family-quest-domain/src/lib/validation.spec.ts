import { DomainValidationError } from './errors';
import {
  SYNTHETIC_ASSETS,
  SYNTHETIC_CHARACTERS,
  SYNTHETIC_FAMILY_QUESTS,
  SYNTHETIC_INVITATIONS,
  SYNTHETIC_MEMBERS,
  SYNTHETIC_PREVIEW_ACTOR,
  SYNTHETIC_PROGRESS_EVENTS,
  SYNTHETIC_QUEST_REVISIONS,
} from './fixtures';
import { parseQuestId, parseRevisionId } from './ids';
import { validateRequestSubmission } from './request-validation';
import {
  assertEnum,
  assertNonNegativeInteger,
  assertOptionalText,
  assertPositiveInteger,
  assertRecord,
  assertSha256Hex,
  assertStableIdText,
  assertText,
  assertValidAssetMetadata,
  assertValidCharacter,
  assertValidFamilyQuestRequest,
  assertValidInvitation,
  assertValidMember,
  assertValidProgressEvent,
  assertValidQuest,
  assertValidRevisionRecord,
  parseIsoDate,
  parseIsoDateTime,
  validateIdentity,
} from './validation';

describe('validation primitives', () => {
  it('validates objects, enums, text, integers, digests, dates and identities', () => {
    expect(assertRecord({ a: 1 }, 'value')).toEqual({ a: 1 });
    expect(assertEnum('admin', ['admin', 'member'] as const, 'role')).toBe(
      'admin',
    );
    expect(assertText(' Robin ', 'name', 1, 80)).toBe(' Robin ');
    expect(assertOptionalText(undefined, 'note', 10)).toBeUndefined();
    expect(assertPositiveInteger(2, 'revision')).toBe(2);
    expect(assertNonNegativeInteger(0, 'sortOrder')).toBe(0);
    expect(assertStableIdText('quest-one', 'id')).toBe('quest-one');
    expect(assertSha256Hex('a'.repeat(64), 'hash')).toBe('a'.repeat(64));
    expect(parseIsoDate('2026-01-10')).toBe('2026-01-10');
    expect(parseIsoDateTime('2026-01-10T00:00:00.000Z')).toBe(
      '2026-01-10T00:00:00.000Z',
    );
    expect(
      validateIdentity({ provider: 'github', subject: 'synthetic-robin' }),
    ).toEqual({ provider: 'github', subject: 'synthetic-robin' });
  });

  it('rejects malformed primitive values', () => {
    expect(() => assertRecord([], 'value')).toThrow(DomainValidationError);
    expect(() =>
      assertEnum('owner', ['admin', 'member'] as const, 'role'),
    ).toThrow(DomainValidationError);
    expect(() => assertText(' ', 'name', 1, 10)).toThrow(DomainValidationError);
    expect(() => assertPositiveInteger(0, 'revision')).toThrow(
      DomainValidationError,
    );
    expect(() => assertNonNegativeInteger(-1, 'sortOrder')).toThrow(
      DomainValidationError,
    );
    expect(() => assertStableIdText('Bad ID', 'id')).toThrow(
      DomainValidationError,
    );
    expect(() => assertSha256Hex('bad', 'hash')).toThrow(DomainValidationError);
    expect(() => parseIsoDate('2026-02-30')).toThrow(DomainValidationError);
    expect(() => parseIsoDateTime('2026-01-10')).toThrow(DomainValidationError);
    expect(() =>
      validateIdentity({ provider: 'google', subject: 'x' }),
    ).toThrow(DomainValidationError);
  });
});

describe('canonical model validation', () => {
  it('accepts synthetic models and optional historical omissions', () => {
    expect(SYNTHETIC_MEMBERS.map(assertValidMember)).toHaveLength(4);
    expect(SYNTHETIC_CHARACTERS.map(assertValidCharacter)).toHaveLength(3);
    expect(SYNTHETIC_FAMILY_QUESTS.map(assertValidQuest)).toHaveLength(3);
    expect(
      SYNTHETIC_PROGRESS_EVENTS.map(assertValidProgressEvent),
    ).toHaveLength(2);
    expect(SYNTHETIC_INVITATIONS.map(assertValidInvitation)).toHaveLength(1);
    expect(
      SYNTHETIC_QUEST_REVISIONS.map(assertValidRevisionRecord),
    ).toHaveLength(4);
    expect(SYNTHETIC_ASSETS.map(assertValidAssetMetadata)).toHaveLength(1);

    expect(
      assertValidMember({
        id: 'member-historical',
        displayName: 'Historical',
        role: 'member',
        status: 'active',
      }),
    ).toEqual({
      id: 'member-historical',
      displayName: 'Historical',
      role: 'member',
      status: 'active',
    });
    expect(
      assertValidCharacter({
        id: 'character-pet',
        memberId: null,
        name: 'Pet',
      }),
    ).toMatchObject({ id: 'character-pet', memberId: null, name: 'Pet' });
    expect(
      assertValidProgressEvent({
        id: 'progress-old',
        questId: 'quest-old',
        type: 'started',
      }),
    ).toMatchObject({ id: 'progress-old', type: 'started' });
    expect(
      assertValidInvitation({
        id: 'invitation-old',
        role: 'member',
        tokenHash: 'a'.repeat(64),
        expiresAt: '2030-01-01T00:00:00.000Z',
        status: 'pending',
      }),
    ).toMatchObject({ id: 'invitation-old', status: 'pending' });
    expect(
      assertValidRevisionRecord({
        id: 'revision-old',
        entityType: 'quest',
        entityId: 'quest-old',
        operation: 'legacy-import',
        newVersion: 1,
        snapshot: null,
      }),
    ).toMatchObject({ id: 'revision-old', snapshot: null });
    expect(
      assertValidAssetMetadata({
        id: 'asset-old',
        purpose: 'cover',
        style: 'rpg',
        theme: 'any',
        version: 1,
        sortOrder: 0,
        enabled: false,
      }),
    ).toMatchObject({ enabled: false });
    expect(
      assertValidFamilyQuestRequest({
        id: 'request-12345678',
        type: 'quest.start',
        payload: {},
        requesterId: 'member-robin',
        requestedAt: '2026-01-10T00:00:00.000Z',
        status: 'pending',
        idempotencyKey: 'key-1',
      }),
    ).toMatchObject({ status: 'pending', resultReferences: null });
  });

  it('accepts historical quests without descriptions and falls back to objectives', () => {
    expect(
      assertValidQuest({
        id: 'historic-quest',
        title: 'Historic Quest',
        objective: 'Preserved objective.',
        status: 'open',
        revision: 1,
        updatedAt: '2025-11-03',
      }),
    ).toEqual({
      id: 'historic-quest',
      title: 'Historic Quest',
      objective: 'Preserved objective.',
      status: 'open',
      revision: 1,
      updatedAt: '2025-11-03',
    });
    expect(
      assertValidQuest({
        id: 'historic-quest',
        title: 'Historic Quest',
        description: '   ',
        objective: 'Preserved objective.',
        status: 'open',
        revision: 1,
        updatedAt: '2025-11-03',
      }),
    ).not.toHaveProperty('description');
    expect(
      assertValidQuest({
        id: 'current-quest',
        title: 'Current Quest',
        description: 'Current description.',
        status: 'open',
        revision: 1,
        updatedAt: '2025-11-03',
      }),
    ).toMatchObject({ description: 'Current description.' });
  });

  it('keeps new quest creation requests strict about descriptions', () => {
    for (const payload of [
      { title: 'New Quest' },
      { title: 'New Quest', description: '   ' },
      { title: 'New Quest', description: null },
    ]) {
      expect(() =>
        validateRequestSubmission(SYNTHETIC_PREVIEW_ACTOR, {
          idempotencyKey: 'new-quest-strict',
          type: 'quest.create',
          payload,
        }),
      ).toThrow(DomainValidationError);
    }
  });

  it('rejects malformed model fields', () => {
    expect(() =>
      assertValidMember({
        ...SYNTHETIC_MEMBERS[0],
        identitySubject: undefined,
      }),
    ).toThrow(DomainValidationError);
    expect(() =>
      assertValidCharacter({ ...SYNTHETIC_CHARACTERS[0], name: '' }),
    ).toThrow(DomainValidationError);
    expect(() =>
      assertValidQuest({ ...SYNTHETIC_FAMILY_QUESTS[0], status: 'Open' }),
    ).toThrow(DomainValidationError);
    expect(() =>
      assertValidProgressEvent({
        ...SYNTHETIC_PROGRESS_EVENTS[0],
        type: 'unknown',
      }),
    ).toThrow(DomainValidationError);
    expect(() =>
      assertValidInvitation({
        ...SYNTHETIC_INVITATIONS[0],
        expiresAt: 'not-a-time',
      }),
    ).toThrow(DomainValidationError);
    expect(() =>
      assertValidRevisionRecord({
        ...SYNTHETIC_QUEST_REVISIONS[0],
        snapshot: [],
      }),
    ).toThrow(DomainValidationError);
    expect(() =>
      assertValidAssetMetadata({ ...SYNTHETIC_ASSETS[0], enabled: 'yes' }),
    ).toThrow(DomainValidationError);
    expect(() =>
      assertValidFamilyQuestRequest({
        id: 'request-12345678',
        type: 'quest.start',
        payload: [],
        requesterId: 'member-robin',
        requestedAt: '2026-01-10T00:00:00.000Z',
        status: 'pending',
        idempotencyKey: 'key-1',
      }),
    ).toThrow(DomainValidationError);
  });
});

describe('request submission validation', () => {
  const actor = SYNTHETIC_PREVIEW_ACTOR;

  it('validates every supported request type and normalizes derived request ids', () => {
    const validInputs = [
      {
        idempotencyKey: 'create-quest-1',
        type: 'quest.create',
        payload: {
          title: 'Walk the dog',
          description: 'Take the dog around the block.',
          dueDate: '2026-02-01',
          objective: 'Exercise',
        },
      },
      {
        idempotencyKey: 'edit-quest-1',
        type: 'content.edit',
        targetEntityId: 'quest-lantern-hollow',
        targetVersion: 1,
        payload: {
          entityType: 'quest',
          changes: { title: 'New title', objective: null },
        },
      },
      {
        idempotencyKey: 'edit-character-1',
        type: 'content.edit',
        targetEntityId: 'character-luna',
        payload: {
          entityType: 'character',
          changes: { title: 'Story Keeper', memberId: null },
        },
      },
      {
        idempotencyKey: 'revert-quest-1',
        type: 'content.revert',
        targetEntityId: 'quest-library-map',
        targetVersion: 1,
        payload: {
          entityType: 'quest',
          revisionId: 'revision-quest-library-map-1',
        },
      },
      {
        idempotencyKey: 'start-quest-1',
        type: 'quest.start',
        targetEntityId: 'quest-lantern-hollow',
        payload: {},
      },
      {
        idempotencyKey: 'complete-quest-1',
        type: 'quest.complete',
        targetEntityId: 'quest-picnic-meadow',
        payload: { note: 'Done' },
      },
      {
        idempotencyKey: 'dispute-quest-1',
        type: 'quest.dispute',
        targetEntityId: 'quest-library-map',
        payload: { reason: 'Please check' },
      },
      {
        idempotencyKey: 'resolve-quest-1',
        type: 'quest.resolve-dispute',
        targetEntityId: 'quest-library-map',
        payload: { reason: 'Upheld', outcome: 'upheld-completion' },
      },
      {
        idempotencyKey: 'profile-edit-1',
        type: 'profile.edit',
        targetEntityId: 'member-robin',
        payload: { displayName: 'Robin Updated', title: 'Story Guide' },
      },
    ];
    for (const input of validInputs) {
      const validated = validateRequestSubmission(actor, input);
      expect(validated.id).toMatch(/^request-[a-f0-9]{16}$/);
      expect(validated.type).toBe(input.type);
      expect(validated.idempotencyKey).toBe(input.idempotencyKey);
    }
  });

  it('rejects unsupported, malformed and out-of-scope submissions', () => {
    const invalidInputs: readonly unknown[] = [
      {},
      {
        idempotencyKey: 'x',
        type: 'quest.start',
        targetEntityId: 'q',
        payload: {},
      },
      {
        idempotencyKey: 'key-1',
        type: 'unknown',
        targetEntityId: 'q',
        payload: {},
      },
      { idempotencyKey: 'key-1', type: 'quest.start', payload: {} },
      {
        idempotencyKey: 'key-1',
        type: 'quest.start',
        targetEntityId: 'quest-one',
        payload: { extra: true },
      },
      {
        idempotencyKey: 'key-1',
        type: 'quest.create',
        targetEntityId: 'quest-one',
        payload: { title: 'A', description: 'B' },
      },
      {
        idempotencyKey: 'key-1',
        type: 'quest.create',
        payload: { title: ' ', description: 'B' },
      },
      {
        idempotencyKey: 'key-1',
        type: 'content.edit',
        targetEntityId: 'quest-one',
        payload: { entityType: 'quest', changes: {} },
      },
      {
        idempotencyKey: 'key-1',
        type: 'content.edit',
        targetEntityId: 'quest-one',
        payload: {
          entityType: 'quest',
          changes: { title: null },
        },
      },
      {
        idempotencyKey: 'key-1',
        type: 'content.edit',
        targetEntityId: 'quest-one',
        payload: {
          entityType: 'quest',
          changes: { unsupported: 'value' },
        },
      },
      {
        idempotencyKey: 'key-1',
        type: 'content.edit',
        targetEntityId: 'quest-one',
        payload: {
          entityType: 'quest',
          changes: { dueDate: 'not-a-date' },
        },
      },
      {
        idempotencyKey: 'key-1',
        type: 'content.edit',
        targetEntityId: 'character-luna',
        payload: {
          entityType: 'character',
          changes: { memberId: 'Bad Member' },
        },
      },
      {
        idempotencyKey: 'key-1',
        type: 'content.revert',
        targetEntityId: 'quest-one',
        payload: { entityType: 'character', revisionId: 'revision-1' },
      },
      {
        idempotencyKey: 'key-1',
        type: 'quest.dispute',
        targetEntityId: 'quest-one',
        payload: { reason: '' },
      },
      {
        idempotencyKey: 'key-1',
        type: 'quest.resolve-dispute',
        targetEntityId: 'quest-one',
        payload: { reason: 'Because', outcome: 'other' },
      },
      {
        idempotencyKey: 'key-1',
        type: 'profile.edit',
        targetEntityId: 'member-sage',
        payload: { displayName: 'Nope' },
      },
      {
        idempotencyKey: 'key-1',
        type: 'profile.edit',
        targetEntityId: 'member-robin',
        targetVersion: 1,
        payload: { displayName: 'Nope' },
      },
      {
        idempotencyKey: 'key-1',
        type: 'quest.start',
        targetEntityId: 'Bad ID',
        payload: {},
      },
      {
        idempotencyKey: 'key-1',
        type: 'quest.start',
        targetEntityId: 'quest-one',
        targetVersion: -1,
        payload: {},
      },
    ];
    for (const input of invalidInputs) {
      expect(() => validateRequestSubmission(actor, input)).toThrow(
        DomainValidationError,
      );
    }
  });
});

describe('target validation helpers', () => {
  it('exposes stable target helpers', () => {
    expect(parseQuestId('quest-one')).toBe('quest-one');
    expect(parseRevisionId('revision-1')).toBe('revision-1');
  });
});

describe('production compatibility values', () => {
  it('accepts unprefixed historical content IDs while preserving security ID contracts', () => {
    expect(parseQuestId('lantern-hollow')).toBe('lantern-hollow');
    expect(parseQuestId('lantern-hollow')).not.toMatch(/^quest-/);
    expect(
      assertValidCharacter({
        id: 'luna',
        memberId: null,
        name: 'Luna',
        title: 'Lantern Keeper',
        updatedAt: '2025-11-02',
      }),
    ).toMatchObject({ id: 'luna', updatedAt: '2025-11-02' });
    expect(
      assertValidQuest({
        id: 'picnic-2',
        title: 'Picnic',
        description: 'Pack a basket.',
        status: 'open',
        revision: 1,
        updatedAt: '2025-11-03',
      }),
    ).toMatchObject({ id: 'picnic-2', updatedAt: '2025-11-03' });
    expect(() =>
      assertValidCharacter({
        id: 'character-luna',
        memberId: 'robin',
        name: 'Luna',
      }),
    ).toThrow(DomainValidationError);
    expect(() => parseQuestId('Bad ID')).toThrow(DomainValidationError);
  });

  it('accepts historical date-only and imported-completion provenance but keeps strict new timestamps', () => {
    expect(
      assertValidProgressEvent({
        id: 'lantern-event-1',
        questId: 'lantern-hollow',
        type: 'imported-completion',
        actorMemberId: 'member-sage',
        occurredAt: '2025-11-01',
        previousStatus: 'open',
        newStatus: 'completed',
      }),
    ).toMatchObject({
      id: 'lantern-event-1',
      type: 'imported-completion',
      occurredAt: '2025-11-01',
    });
    expect(() => parseIsoDate('2025-02-30')).toThrow(DomainValidationError);
    expect(() =>
      assertValidMember({
        ...SYNTHETIC_MEMBERS[0],
        updatedAt: '2025-11-01',
      }),
    ).toThrow(DomainValidationError);
    expect(() =>
      assertValidFamilyQuestRequest({
        id: 'request-12345678',
        type: 'quest.start',
        payload: {},
        requesterId: 'member-robin',
        requestedAt: '2026-01-10',
        status: 'pending',
        idempotencyKey: 'key-1',
      }),
    ).toThrow(DomainValidationError);
  });

  it('accepts production asset purposes and styles and avoids unknown-value coercion', () => {
    expect(
      assertValidAssetMetadata({
        id: 'lantern-map',
        purpose: 'map',
        style: 'pixel-art',
        theme: 'any',
        version: 1,
        sortOrder: 0,
        enabled: false,
      }),
    ).toMatchObject({ id: 'lantern-map', purpose: 'map', style: 'pixel-art' });
    for (const purpose of ['crest', 'map', 'card'] as const) {
      expect(
        assertValidAssetMetadata({
          id: `asset-${purpose}`,
          purpose,
          style: 'any',
          theme: 'light',
          version: 1,
          sortOrder: 0,
          enabled: false,
        }).purpose,
      ).toBe(purpose);
    }
    expect(() =>
      assertValidAssetMetadata({
        id: 'asset-bad',
        purpose: 'poster',
        style: 'watercolor',
        theme: 'any',
        version: 1,
        sortOrder: 0,
        enabled: false,
      }),
    ).toThrow(DomainValidationError);
  });

  it('allows request submissions targeting existing unprefixed quest and character IDs', () => {
    const actor = SYNTHETIC_PREVIEW_ACTOR;
    expect(
      validateRequestSubmission(actor, {
        idempotencyKey: 'prod-start-1',
        type: 'quest.start',
        targetEntityId: 'lantern-hollow',
        payload: {},
      }),
    ).toMatchObject({ targetEntityId: 'lantern-hollow' });
    expect(
      validateRequestSubmission(actor, {
        idempotencyKey: 'prod-edit-character-1',
        type: 'content.edit',
        targetEntityId: 'luna',
        payload: {
          entityType: 'character',
          changes: { title: 'Story Keeper' },
        },
      }),
    ).toMatchObject({ targetEntityId: 'luna' });
  });
});
