import { DomainValidationError } from './errors';
import {
  buildProgressEventId,
  buildRevisionId,
  parseAssetId,
  parseCharacterId,
  parseIdempotencyKey,
  parseInvitationId,
  parseMemberId,
  parseProgressEventId,
  parseQuestId,
  parseRevisionId,
  STABLE_ID_PATTERN,
} from './ids';

describe('stable IDs', () => {
  it('parses valid stable identifiers for each contract type', () => {
    expect(parseMemberId('member-robin')).toBe('member-robin');
    expect(parseCharacterId('character-luna')).toBe('character-luna');
    expect(parseQuestId('quest-lantern-hollow')).toBe('quest-lantern-hollow');
    expect(parseProgressEventId('progress-1')).toBe('progress-1');
    expect(parseInvitationId('invitation-synthetic-1')).toBe(
      'invitation-synthetic-1',
    );
    expect(parseRevisionId('revision-1')).toBe('revision-1');
    expect(parseAssetId('asset-synthetic-map')).toBe('asset-synthetic-map');
  });

  it.each([
    ['non-string', 123],
    ['empty', ''],
    ['too long', `a${'b'.repeat(80)}`],
    ['unsupported pattern', 'Quest_Upper'],
  ])('rejects invalid member id: %s', (_name, value) => {
    expect(() => parseMemberId(value)).toThrow(DomainValidationError);
  });

  it('parses valid idempotency keys', () => {
    expect(parseIdempotencyKey('retry-key:1')).toBe('retry-key:1');
  });

  it.each([
    ['non-string', 42],
    ['too short', 'ab'],
    ['too long', `a${'b'.repeat(128)}`],
    ['unsupported characters', 'retry key!'],
  ])('rejects invalid idempotency key: %s', (_name, value) => {
    expect(() => parseIdempotencyKey(value)).toThrow(DomainValidationError);
  });

  it('builds bounded stable progress and revision IDs for maximum-length quest IDs', () => {
    const maxQuestId = parseQuestId('q'.repeat(80));
    const progressId = buildProgressEventId(maxQuestId, 12);
    const revisionId = buildRevisionId(maxQuestId, 12);
    expect(progressId.length).toBeLessThanOrEqual(80);
    expect(revisionId.length).toBeLessThanOrEqual(80);
    expect(progressId).toMatch(STABLE_ID_PATTERN);
    expect(revisionId).toMatch(STABLE_ID_PATTERN);
    expect(progressId).not.toBe(
      buildProgressEventId(parseQuestId('q'.repeat(79) + 'r'), 12),
    );
    expect(buildProgressEventId(parseQuestId('quest-short'), 2)).toBe(
      'progress-quest-short-2',
    );
    expect(buildRevisionId(parseQuestId('quest-short'), 2)).toBe(
      'revision-quest-short-2',
    );
  });
});
