import {
  DomainValidationError,
  SYNTHETIC_FAMILY_QUESTS,
  SYNTHETIC_MEMBERS,
  applyQuestTransitionMutation,
  parseIsoDateTime,
  type ProgressEvent,
} from '@peterjokumsen/family-quest/domain';
import {
  decodeQuestProgressRowV2,
  encodeQuestProgressRowV2,
  parseV2Id,
} from './rows';

const T0 = parseIsoDateTime('2026-01-10T00:00:00.000Z');

function event(overrides: Partial<ProgressEvent> = {}): ProgressEvent {
  return {
    id: parseV2Id('progress-quest-picnic-meadow-2', 'progress', 'id'),
    questId: parseV2Id('quest-picnic-meadow', 'quest', 'questId'),
    revision: 2,
    type: 'started',
    actorMemberId: SYNTHETIC_MEMBERS[1].id,
    occurredAt: T0,
    previousStatus: 'open',
    newStatus: 'in-progress',
    ...overrides,
  };
}

describe('Family Quest v2 QuestProgress row mappers', () => {
  it('preserves previous/new status, reason, note, related event and source provenance', () => {
    const full = event({
      reason: 'Synthetic reason',
      note: 'Synthetic note',
      relatedEventId: parseV2Id(
        'progress-quest-picnic-meadow-1',
        'progress',
        'relatedEventId',
      ),
      sourceBlockId: 'block-progress-1',
    });
    const row = encodeQuestProgressRowV2(full);
    expect(row).toEqual([
      'progress-quest-picnic-meadow-2',
      'quest-picnic-meadow',
      'started',
      'member-sage',
      T0,
      'open',
      'in-progress',
      'Synthetic reason',
      'progress-quest-picnic-meadow-1',
      '2',
      'block-progress-1',
      'Synthetic note',
    ]);
    expect(decodeQuestProgressRowV2(row)).toEqual(full);

    const minimal = event();
    const minimalRow = encodeQuestProgressRowV2(minimal);
    expect(minimalRow.slice(7)).toEqual(['', '', '2', '', '']);
    const decoded = decodeQuestProgressRowV2(minimalRow);
    expect(decoded).toEqual(minimal);
    expect(decoded).not.toHaveProperty('reason');
    expect(decoded).not.toHaveProperty('note');
    expect(decoded).not.toHaveProperty('relatedEventId');
    expect(decoded).not.toHaveProperty('sourceBlockId');
  });

  it('never fabricates missing historical status information', () => {
    expect(() =>
      encodeQuestProgressRowV2({ ...event(), previousStatus: undefined }),
    ).toThrow(/previousStatus and newStatus are required/);
    const row = encodeQuestProgressRowV2(event());
    const missingStatus = [...row];
    missingStatus[5] = '';
    expect(() => decodeQuestProgressRowV2(missingStatus)).toThrow(
      DomainValidationError,
    );
    const missingNewStatus = [...row];
    missingNewStatus[6] = '';
    expect(() => decodeQuestProgressRowV2(missingNewStatus)).toThrow(
      DomainValidationError,
    );
    const inconsistent = [...row];
    inconsistent[5] = 'in-progress';
    inconsistent[6] = 'completed';
    expect(() => decodeQuestProgressRowV2(inconsistent)).toThrow(
      /must describe a started transition/,
    );
  });

  it('encodes transitioned domain events with real status provenance', () => {
    const started = applyQuestTransitionMutation({
      quest: SYNTHETIC_FAMILY_QUESTS[0],
      expectedRevision: 1,
      actorMemberId: SYNTHETIC_MEMBERS[0].id,
      occurredAt: T0,
      transition: { type: 'start' },
    });
    expect(
      decodeQuestProgressRowV2(encodeQuestProgressRowV2(started.progressEvent)),
    ).toEqual(started.progressEvent);
    expect(started.progressEvent).toMatchObject({
      previousStatus: 'open',
      newStatus: 'in-progress',
    });
    expect(started.progressEvent).not.toHaveProperty('reason');
    expect(started.progressEvent).not.toHaveProperty('note');

    const completed = SYNTHETIC_FAMILY_QUESTS[2];
    const disputed = applyQuestTransitionMutation({
      quest: completed,
      expectedRevision: completed.revision,
      actorMemberId: SYNTHETIC_MEMBERS[1].id,
      occurredAt: T0,
      transition: { type: 'dispute', reason: 'Synthetic dispute' },
    });
    expect(disputed.progressEvent).toMatchObject({
      previousStatus: 'completed',
      newStatus: 'disputed',
      reason: 'Synthetic dispute',
    });
    expect(
      decodeQuestProgressRowV2(
        encodeQuestProgressRowV2(disputed.progressEvent),
      ),
    ).toEqual(disputed.progressEvent);
  });

  it('rejects malformed v2 progress rows', () => {
    const row = encodeQuestProgressRowV2(event({ note: 'Synthetic note' }));
    expect(() => decodeQuestProgressRowV2([...row, 'extra'])).toThrow(
      DomainValidationError,
    );
    for (const [index, value] of [
      [0, 'bad-id'],
      [1, 'bad-quest'],
      [2, 'unknown'],
      [3, 'bad-member'],
      [4, '2026-01-10'],
      [5, 'unknown-status'],
      [6, ''],
      [8, 'bad-related'],
      [9, '0'],
      [9, '1.5'],
    ] as const) {
      const bad = [...row];
      bad[index] = value;
      expect(() => decodeQuestProgressRowV2(bad)).toThrow(
        DomainValidationError,
      );
    }
  });
});
