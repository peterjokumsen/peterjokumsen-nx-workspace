import { DomainValidationError } from './errors';
import {
  parseAssetId,
  parseCharacterId,
  parseIdempotencyKey,
  parseInvitationId,
  parseMemberId,
  parseProgressEventId,
  parseQuestId,
  parseRevisionId,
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
});
