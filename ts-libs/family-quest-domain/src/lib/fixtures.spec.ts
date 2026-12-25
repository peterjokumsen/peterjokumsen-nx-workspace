import {
  SYNTHETIC_ASSETS,
  SYNTHETIC_CHARACTERS,
  SYNTHETIC_FAMILY_QUESTS,
  SYNTHETIC_IDENTITIES,
  SYNTHETIC_IDENTITIES_BY_MEMBER,
  SYNTHETIC_INVITATIONS,
  SYNTHETIC_MEMBERS,
  SYNTHETIC_PREVIEW_ACTOR,
  SYNTHETIC_PROGRESS_EVENTS,
  SYNTHETIC_QUEST_REVISIONS,
} from './fixtures';
import { parseMemberId } from './ids';
import {
  assertValidAssetMetadata,
  assertValidCharacter,
  assertValidInvitation,
  assertValidMember,
  assertValidProgressEvent,
  assertValidQuest,
  assertValidQuestRevision,
} from './validation';

describe('synthetic domain fixtures', () => {
  it('are valid, deterministic synthetic contracts with distinct member/character IDs', () => {
    expect(SYNTHETIC_MEMBERS.map(assertValidMember)).toEqual(SYNTHETIC_MEMBERS);
    expect(SYNTHETIC_CHARACTERS.map(assertValidCharacter)).toEqual(
      SYNTHETIC_CHARACTERS,
    );
    expect(SYNTHETIC_FAMILY_QUESTS.map(assertValidQuest)).toEqual(
      SYNTHETIC_FAMILY_QUESTS,
    );
    expect(SYNTHETIC_QUEST_REVISIONS.map(assertValidQuestRevision)).toEqual(
      SYNTHETIC_QUEST_REVISIONS,
    );
    expect(SYNTHETIC_PROGRESS_EVENTS.map(assertValidProgressEvent)).toEqual(
      SYNTHETIC_PROGRESS_EVENTS,
    );
    expect(SYNTHETIC_INVITATIONS.map(assertValidInvitation)).toEqual(
      SYNTHETIC_INVITATIONS,
    );
    expect(SYNTHETIC_ASSETS.map(assertValidAssetMetadata)).toEqual(
      SYNTHETIC_ASSETS,
    );

    expect(
      SYNTHETIC_MEMBERS.filter((member) => member.role === 'admin'),
    ).toHaveLength(2);
    expect(
      SYNTHETIC_MEMBERS.some((member) => member.status === 'revoked'),
    ).toBe(true);
    expect(
      SYNTHETIC_CHARACTERS.every(
        (character) => String(character.id) !== String(character.memberId),
      ),
    ).toBe(true);
    expect(SYNTHETIC_PREVIEW_ACTOR.memberId).toBe('member-robin');
    expect(SYNTHETIC_IDENTITIES).toHaveLength(SYNTHETIC_MEMBERS.length);
    expect(
      SYNTHETIC_IDENTITIES_BY_MEMBER[parseMemberId('member-robin')],
    ).toEqual({
      provider: 'github',
      subject: 'synthetic-robin',
    });
  });
});
