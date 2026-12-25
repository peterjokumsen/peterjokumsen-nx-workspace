import type { AuthenticatedActor } from './authorization';
import { createDeterministicClock } from './clock';
import {
  AuthenticationError,
  AuthorizationError,
  DomainValidationError,
  IdempotencyConflictError,
  InvalidTransitionError,
  NotFoundError,
  RevisionConflictError,
} from './errors';
import {
  SYNTHETIC_ASSETS,
  SYNTHETIC_CHARACTERS,
  SYNTHETIC_FAMILY_QUESTS,
  SYNTHETIC_INVITATIONS,
  SYNTHETIC_MEMBERS,
  SYNTHETIC_PROGRESS_EVENTS,
  SYNTHETIC_QUEST_REVISIONS,
} from './fixtures';
import { parseIdempotencyKey, parseMemberId, parseQuestId } from './ids';
import { SyntheticFamilyQuestRepository } from './mock-repository';
import { parseIsoDateTime } from './validation';

const adminRobin: AuthenticatedActor = {
  memberId: parseMemberId('member-robin'),
};
const adminSage: AuthenticatedActor = {
  memberId: parseMemberId('member-sage'),
};
const memberRowan: AuthenticatedActor = {
  memberId: parseMemberId('member-rowan'),
};
const revokedCasey: AuthenticatedActor = {
  memberId: parseMemberId('member-casey'),
};
const unknownActor: AuthenticatedActor = {
  memberId: parseMemberId('member-unknown'),
};
const malformedActor = {
  memberId: 'Bad Actor' as AuthenticatedActor['memberId'],
};

const lanternId = parseQuestId('quest-lantern-hollow');
const picnicId = parseQuestId('quest-picnic-meadow');
const libraryId = parseQuestId('quest-library-map');
const missingQuestId = parseQuestId('quest-missing');

describe('FamilyQuestRepository contract (deterministic synthetic mock)', () => {
  it('returns deterministic synthetic reads without Sheets transaction assumptions', async () => {
    const first = new SyntheticFamilyQuestRepository();
    const second = new SyntheticFamilyQuestRepository();

    const quests = await first.listQuests(adminRobin);
    expect(quests).toEqual(SYNTHETIC_FAMILY_QUESTS);
    expect(await first.listQuests(memberRowan)).toBe(quests);
    expect(await second.listQuests(adminSage)).toEqual(quests);
    expect(await first.getQuest(adminRobin, lanternId)).toBe(
      SYNTHETIC_FAMILY_QUESTS[0],
    );
    expect(await first.listMembers(adminRobin)).toEqual(SYNTHETIC_MEMBERS);
    expect(await first.listCharacters(adminRobin)).toEqual(
      SYNTHETIC_CHARACTERS,
    );
    expect(await first.listAssets(adminRobin)).toEqual(SYNTHETIC_ASSETS);
    expect(await first.listInvitations(adminRobin)).toEqual(
      SYNTHETIC_INVITATIONS,
    );
    await expect(first.listInvitations(memberRowan)).rejects.toThrow(
      AuthorizationError,
    );

    await expect(
      first.listQuestRevisions(adminRobin, lanternId),
    ).resolves.toEqual(
      SYNTHETIC_QUEST_REVISIONS.filter(
        (revision) => revision.questId === lanternId,
      ),
    );
    await expect(
      first.listQuestRevisions(adminRobin, picnicId),
    ).resolves.toEqual(
      SYNTHETIC_QUEST_REVISIONS.filter(
        (revision) => revision.questId === picnicId,
      ),
    );
    await expect(
      first.listProgressEvents(adminRobin, lanternId),
    ).resolves.toEqual([]);
    await expect(
      first.listProgressEvents(adminRobin, libraryId),
    ).resolves.toEqual(
      SYNTHETIC_PROGRESS_EVENTS.filter((event) => event.questId === libraryId),
    );
  });

  it('denies unknown, revoked and malformed actors and missing quests', async () => {
    const repository = new SyntheticFamilyQuestRepository();

    await expect(repository.listQuests(unknownActor)).rejects.toThrow(
      AuthenticationError,
    );
    await expect(repository.listQuests(revokedCasey)).rejects.toThrow(
      AuthorizationError,
    );
    await expect(repository.listQuests(malformedActor)).rejects.toThrow(
      DomainValidationError,
    );
    await expect(
      repository.getQuest(adminRobin, 'Bad' as typeof lanternId),
    ).rejects.toThrow(DomainValidationError);
    await expect(
      repository.getQuest(adminRobin, missingQuestId),
    ).rejects.toThrow(NotFoundError);
    await expect(
      repository.listQuestRevisions(adminRobin, missingQuestId),
    ).rejects.toThrow(NotFoundError);
    await expect(
      repository.listProgressEvents(adminRobin, missingQuestId),
    ).rejects.toThrow(NotFoundError);
    await expect(repository.listMembers(revokedCasey)).rejects.toThrow(
      AuthorizationError,
    );
    await expect(repository.listCharacters(revokedCasey)).rejects.toThrow(
      AuthorizationError,
    );
    await expect(repository.listAssets(revokedCasey)).rejects.toThrow(
      AuthorizationError,
    );
    await expect(repository.listInvitations(unknownActor)).rejects.toThrow(
      AuthenticationError,
    );
  });

  it('applies transitions with revision history, idempotent retries and conflict detection', async () => {
    const repository = new SyntheticFamilyQuestRepository();
    const input = {
      questId: lanternId,
      expectedRevision: 1,
      idempotencyKey: parseIdempotencyKey('retry-start-1'),
      transition: { type: 'start' as const },
    };

    const first = await repository.transitionQuest(memberRowan, input);
    expect(first.quest).toMatchObject({
      id: lanternId,
      status: 'in-progress',
      revision: 2,
      updatedAt: '2026-01-10T00:00:00.000Z',
    });
    expect(first.progressEvent).toEqual({
      id: 'progress-quest-lantern-hollow-2',
      questId: lanternId,
      revision: 2,
      type: 'started',
      actorMemberId: 'member-rowan',
      occurredAt: '2026-01-10T00:00:00.000Z',
    });
    expect(first.revision).toMatchObject({
      id: 'revision-quest-lantern-hollow-2',
      schemaVersion: 1,
      questId: lanternId,
      revision: 2,
      action: 'started',
      actorMemberId: 'member-rowan',
      recordedAt: '2026-01-10T00:00:00.000Z',
      snapshot: first.quest,
    });

    const retry = await repository.transitionQuest(memberRowan, input);
    expect(retry).toBe(first);
    expect(
      await repository.listQuestRevisions(adminRobin, lanternId),
    ).toHaveLength(2);
    expect(
      await repository.listProgressEvents(adminRobin, lanternId),
    ).toHaveLength(1);

    await expect(
      repository.transitionQuest(memberRowan, {
        ...input,
        expectedRevision: 2,
      }),
    ).rejects.toThrow(IdempotencyConflictError);
    await expect(
      repository.transitionQuest(memberRowan, {
        ...input,
        idempotencyKey: parseIdempotencyKey('retry-start-2'),
      }),
    ).rejects.toThrow(RevisionConflictError);
    await expect(
      repository.transitionQuest(memberRowan, {
        ...input,
        questId: missingQuestId,
        idempotencyKey: parseIdempotencyKey('retry-start-3'),
      }),
    ).rejects.toThrow(NotFoundError);
    await expect(
      repository.transitionQuest(memberRowan, {
        ...input,
        expectedRevision: 0,
        idempotencyKey: parseIdempotencyKey('retry-start-4'),
      }),
    ).rejects.toThrow(DomainValidationError);
    await expect(
      repository.transitionQuest(memberRowan, {
        ...input,
        idempotencyKey: 'x' as unknown as typeof input.idempotencyKey,
      }),
    ).rejects.toThrow(DomainValidationError);
    await expect(
      repository.transitionQuest(memberRowan, {
        ...input,
        idempotencyKey: parseIdempotencyKey('retry-start-5'),
        transition: { type: 'dispute', reason: '' },
      }),
    ).rejects.toThrow(DomainValidationError);
    await expect(
      repository.transitionQuest(memberRowan, {
        ...input,
        questId: picnicId,
        idempotencyKey: parseIdempotencyKey('retry-start-6'),
        transition: { type: 'start' },
      }),
    ).rejects.toThrow(InvalidTransitionError);
  });

  it('supports completion, dispute, resolution and reopen history through the contract', async () => {
    const repository = new SyntheticFamilyQuestRepository();

    const completed = await repository.transitionQuest(memberRowan, {
      questId: picnicId,
      expectedRevision: 1,
      idempotencyKey: parseIdempotencyKey('complete-picnic'),
      transition: { type: 'complete', note: '  Finished picnic  ' },
    });
    expect(completed.quest.status).toBe('completed');
    expect(completed.quest.completion).toEqual({
      completedByMemberId: 'member-rowan',
      completedAt: '2026-01-10T00:00:00.000Z',
      note: 'Finished picnic',
    });
    expect(completed.quest.completionHistory).toHaveLength(1);
    expect(completed.progressEvent).toMatchObject({
      type: 'completed',
      note: 'Finished picnic',
    });
    expect(completed.revision.action).toBe('completed');

    const disputed = await repository.transitionQuest(adminSage, {
      questId: picnicId,
      expectedRevision: 2,
      idempotencyKey: parseIdempotencyKey('dispute-picnic'),
      transition: { type: 'dispute', reason: '  Check details  ' },
    });
    expect(disputed.quest.status).toBe('disputed');
    expect(disputed.quest.completion).toEqual(completed.quest.completion);
    expect(disputed.quest.dispute).toEqual({
      disputedByMemberId: 'member-sage',
      disputedAt: '2026-01-10T00:01:00.000Z',
      reason: 'Check details',
      originalCompletion: completed.quest.completion,
    });
    expect(disputed.progressEvent).toMatchObject({
      type: 'disputed',
      note: 'Check details',
    });
    expect(disputed.revision.action).toBe('disputed');

    const reopened = await repository.transitionQuest(adminRobin, {
      questId: picnicId,
      expectedRevision: 3,
      idempotencyKey: parseIdempotencyKey('reopen-picnic'),
      transition: {
        type: 'resolve-dispute',
        reason: 'Reopen for context',
        outcome: 'reopened',
      },
    });
    expect(reopened.quest.status).toBe('open');
    expect(reopened.quest.completion).toBeNull();
    expect(reopened.quest.completionHistory).toEqual(
      completed.quest.completionHistory,
    );
    expect(reopened.quest.dispute).toEqual(disputed.quest.dispute);
    expect(reopened.quest.disputeResolution).toMatchObject({
      resolvedByMemberId: 'member-robin',
      reason: 'Reopen for context',
      outcome: 'reopened',
    });
    expect(reopened.progressEvent).toMatchObject({
      type: 'reopened',
      note: 'Reopen for context',
    });
    expect(reopened.revision.action).toBe('reopened');

    const revisions = await repository.listQuestRevisions(adminRobin, picnicId);
    expect(revisions.map((revision) => revision.action)).toEqual([
      'initial',
      'completed',
      'disputed',
      'reopened',
    ]);
    expect(revisions.map((revision) => revision.revision)).toEqual([
      1, 2, 3, 4,
    ]);
    expect(revisions[0].snapshot.status).toBe('in-progress');
    expect(revisions[3].snapshot).toEqual(reopened.quest);

    const events = await repository.listProgressEvents(adminRobin, picnicId);
    expect(events.map((event) => event.type)).toEqual([
      'started',
      'completed',
      'disputed',
      'reopened',
    ]);

    const upheldRepository = new SyntheticFamilyQuestRepository();
    const libraryDispute = await upheldRepository.transitionQuest(memberRowan, {
      questId: libraryId,
      expectedRevision: 1,
      idempotencyKey: parseIdempotencyKey('dispute-library'),
      transition: { type: 'dispute', reason: 'Review synthetic completion' },
    });
    expect(libraryDispute.quest.dispute?.originalCompletion).toEqual(
      SYNTHETIC_FAMILY_QUESTS[2].completion,
    );
    const upheld = await upheldRepository.transitionQuest(adminRobin, {
      questId: libraryId,
      expectedRevision: 2,
      idempotencyKey: parseIdempotencyKey('uphold-library'),
      transition: {
        type: 'resolve-dispute',
        reason: 'Upheld',
        outcome: 'upheld-completion',
      },
    });
    expect(upheld.quest.status).toBe('completed');
    expect(upheld.quest.completion).toEqual(
      SYNTHETIC_FAMILY_QUESTS[2].completion,
    );
    expect(upheld.quest.dispute).toEqual(libraryDispute.quest.dispute);
    expect(upheld.quest.disputeResolution).toMatchObject({
      outcome: 'upheld-completion',
      reason: 'Upheld',
    });
    expect(upheld.progressEvent.type).toBe('dispute-resolved');
    expect(upheld.revision.action).toBe('dispute-resolved');

    const noNoteRepository = new SyntheticFamilyQuestRepository();
    const withoutNote = await noNoteRepository.transitionQuest(memberRowan, {
      questId: picnicId,
      expectedRevision: 1,
      idempotencyKey: parseIdempotencyKey('complete-picnic-no-note'),
      transition: { type: 'complete' },
    });
    expect(withoutNote.quest.completion).toEqual({
      completedByMemberId: 'member-rowan',
      completedAt: '2026-01-10T00:00:00.000Z',
    });
    expect(withoutNote.progressEvent).not.toHaveProperty('note');
  });

  it('creates invitations with admin authorization, deterministic IDs and idempotency', async () => {
    const repository = new SyntheticFamilyQuestRepository();
    const input = {
      idempotencyKey: parseIdempotencyKey('invite-1'),
      recipientLabel: 'new-synthetic-member',
      role: 'member' as const,
      tokenHash: 'c'.repeat(64),
      expiresAt: parseIsoDateTime('2026-01-20T00:00:00.000Z', 'test'),
    };

    const created = await repository.createInvitation(adminSage, input);
    expect(created).toEqual({
      id: 'invitation-synthetic-2',
      recipientLabel: 'new-synthetic-member',
      role: 'member',
      tokenHash: 'c'.repeat(64),
      issuedByMemberId: 'member-sage',
      issuedAt: '2026-01-10T00:00:00.000Z',
      expiresAt: '2026-01-20T00:00:00.000Z',
      status: 'pending',
    });
    expect(await repository.createInvitation(adminSage, input)).toBe(created);
    expect(await repository.listInvitations(adminRobin)).toEqual([
      ...SYNTHETIC_INVITATIONS,
      created,
    ]);
    await expect(
      repository.createInvitation(adminSage, { ...input, role: 'admin' }),
    ).rejects.toThrow(IdempotencyConflictError);

    const second = await repository.createInvitation(adminSage, {
      ...input,
      idempotencyKey: parseIdempotencyKey('invite-2'),
    });
    expect(second.id).toBe('invitation-synthetic-3');
    await expect(
      repository.createInvitation(memberRowan, {
        ...input,
        idempotencyKey: parseIdempotencyKey('invite-3'),
      }),
    ).rejects.toThrow(AuthorizationError);
    await expect(
      repository.createInvitation(revokedCasey, {
        ...input,
        idempotencyKey: parseIdempotencyKey('invite-4'),
      }),
    ).rejects.toThrow(AuthorizationError);
    await expect(
      repository.createInvitation(unknownActor, {
        ...input,
        idempotencyKey: parseIdempotencyKey('invite-5'),
      }),
    ).rejects.toThrow(AuthenticationError);
    await expect(
      repository.createInvitation(adminRobin, {
        ...input,
        idempotencyKey: parseIdempotencyKey('invite-6'),
        recipientLabel: ' ',
      }),
    ).rejects.toThrow(DomainValidationError);
    await expect(
      repository.createInvitation(adminRobin, {
        ...input,
        idempotencyKey: parseIdempotencyKey('invite-7'),
        role: 'owner' as 'member',
      }),
    ).rejects.toThrow(DomainValidationError);
    await expect(
      repository.createInvitation(adminRobin, {
        ...input,
        idempotencyKey: parseIdempotencyKey('invite-8'),
        tokenHash: 'short',
      }),
    ).rejects.toThrow(DomainValidationError);
    await expect(
      repository.createInvitation(adminRobin, {
        ...input,
        idempotencyKey: parseIdempotencyKey('invite-9'),
        expiresAt: parseIsoDateTime('2026-01-05T00:00:00.000Z', 'test'),
      }),
    ).rejects.toThrow(DomainValidationError);

    const afterFailures = await repository.createInvitation(adminRobin, {
      ...input,
      idempotencyKey: parseIdempotencyKey('invite-10'),
      expiresAt: parseIsoDateTime('2026-01-21T00:00:00.000Z', 'test'),
    });
    expect(afterFailures.id).toBe('invitation-synthetic-4');
  });

  it('shares idempotency keys across operations and supports an injected deterministic clock', async () => {
    const sharedKey = parseIdempotencyKey('shared-operation-key');
    const repository = new SyntheticFamilyQuestRepository();
    await repository.transitionQuest(adminRobin, {
      questId: lanternId,
      expectedRevision: 1,
      idempotencyKey: sharedKey,
      transition: { type: 'start' },
    });
    await expect(
      repository.createInvitation(adminRobin, {
        idempotencyKey: sharedKey,
        recipientLabel: 'new-synthetic-member',
        role: 'member',
        tokenHash: 'd'.repeat(64),
        expiresAt: parseIsoDateTime('2026-01-20T00:00:00.000Z', 'test'),
      }),
    ).rejects.toThrow(IdempotencyConflictError);

    const clockRepository = new SyntheticFamilyQuestRepository({
      clock: createDeterministicClock('2026-05-01T00:00:00.000Z', 1000),
    });
    const result = await clockRepository.transitionQuest(memberRowan, {
      questId: lanternId,
      expectedRevision: 1,
      idempotencyKey: parseIdempotencyKey('custom-clock-start'),
      transition: { type: 'start' },
    });
    expect(result.quest.updatedAt).toBe('2026-05-01T00:00:00.000Z');
    expect(result.progressEvent.occurredAt).toBe('2026-05-01T00:00:00.000Z');
  });
});
