import { DomainValidationError } from './errors';
import {
  buildInvitationId,
  buildProgressEventId,
  buildRequestId,
  buildRevisionId,
  parseAssetId,
  parseCharacterId,
  parseIdempotencyKey,
  parseInvitationId,
  parseMemberId,
  parseProgressEventId,
  parseQuestId,
  parseRequestId,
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
    expect(parseRequestId('request-abc123')).toBe('request-abc123');
  });

  it('derives small stable request and invitation IDs from actor-bound idempotency keys', () => {
    const actor = parseMemberId('member-robin');
    const requestId = buildRequestId(actor, 'queue-key-1');
    const invitationId = buildInvitationId(actor, 'invite-key-1');
    expect(requestId).toMatch(/^request-[a-f0-9]{16}$/);
    expect(invitationId).toMatch(/^invitation-[a-f0-9]{16}$/);
    expect(buildRequestId(actor, 'queue-key-1')).toBe(requestId);
    expect(buildRequestId(actor, 'queue-key-2')).not.toBe(requestId);
    expect(buildInvitationId(actor, 'invite-key-1')).toBe(invitationId);
  });

  it.each([
    ['non-string', 123],
    ['empty', ''],
    ['too long', `a${'b'.repeat(80)}`],
    ['unsupported pattern', 'Quest_Upper'],
  ])('rejects invalid member id: %s', (_name, value) => {
    expect(() => parseMemberId(value)).toThrow(DomainValidationError);
  });

  it('accepts unprefixed historical content IDs without loosening security ID prefixes', () => {
    expect(parseCharacterId('luna')).toBe('luna');
    expect(parseQuestId('lantern-hollow')).toBe('lantern-hollow');
    expect(parseProgressEventId('lantern-event-1')).toBe('lantern-event-1');
    expect(parseAssetId('lantern-map')).toBe('lantern-map');
    expect(() => parseMemberId('robin')).toThrow(DomainValidationError);
    expect(() => parseInvitationId('synthetic-1')).toThrow(
      DomainValidationError,
    );
    expect(() => parseRequestId('1234567890abcdef')).toThrow(
      DomainValidationError,
    );
    expect(() => parseRevisionId('lantern-hollow-1')).toThrow(
      DomainValidationError,
    );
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
