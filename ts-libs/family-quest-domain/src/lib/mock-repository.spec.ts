import type { AuthenticatedActor } from './authorization';
import { createDeterministicClock } from './clock';
import {
  AuthenticationError,
  AuthorizationError,
  DomainValidationError,
  IdempotencyConflictError,
  NotFoundError,
} from './errors';
import {
  SYNTHETIC_FAMILY_QUESTS,
  SYNTHETIC_IDENTITIES_BY_MEMBER,
  SYNTHETIC_MEMBERS,
} from './fixtures';
import {
  parseInvitationId,
  parseMemberId,
  parseQuestId,
  parseRequestId,
} from './ids';
import {
  createSyntheticFamilyQuestEnvironment,
  SyntheticFamilyQuestRepository,
  SyntheticFamilyQuestState,
} from './mock-repository';
import type { FamilyQuestRequest, Invitation } from './models';

const robinActor: AuthenticatedActor = {
  memberId: parseMemberId('member-robin'),
};
const sageActor: AuthenticatedActor = {
  memberId: parseMemberId('member-sage'),
};
const rowanActor: AuthenticatedActor = {
  memberId: parseMemberId('member-rowan'),
};
const caseyActor: AuthenticatedActor = {
  memberId: parseMemberId('member-casey'),
};
const unknownActor: AuthenticatedActor = {
  memberId: parseMemberId('member-unknown'),
};

describe('FamilyQuestRepository contract (deterministic synthetic mock)', () => {
  it('returns deterministic reads and enforces active-member authorization', async () => {
    const repository = new SyntheticFamilyQuestRepository();
    await expect(repository.listQuests(robinActor)).resolves.toEqual(
      SYNTHETIC_FAMILY_QUESTS,
    );
    await expect(
      repository.getQuest(robinActor, parseQuestId('quest-lantern-hollow')),
    ).resolves.toMatchObject({
      id: 'quest-lantern-hollow',
      status: 'open',
    });
    await expect(
      repository.listQuestRevisions(
        robinActor,
        parseQuestId('quest-library-map'),
      ),
    ).resolves.toHaveLength(2);
    await expect(
      repository.listProgressEvents(
        rowanActor,
        parseQuestId('quest-picnic-meadow'),
      ),
    ).resolves.toHaveLength(1);
    await expect(repository.listMembers(rowanActor)).resolves.toHaveLength(4);
    await expect(repository.listCharacters(rowanActor)).resolves.toHaveLength(
      3,
    );
    await expect(repository.listAssets(rowanActor)).resolves.toHaveLength(1);
    await expect(repository.listRequests(rowanActor)).resolves.toEqual([]);

    await expect(repository.listQuests(unknownActor)).rejects.toThrow(
      AuthenticationError,
    );
    await expect(repository.listQuests(caseyActor)).rejects.toThrow(
      AuthorizationError,
    );
    await expect(
      repository.getQuest(robinActor, parseQuestId('quest-missing')),
    ).rejects.toThrow(NotFoundError);
  });

  it('resolves only explicit verified identity bindings', async () => {
    const repository = new SyntheticFamilyQuestRepository();
    await expect(
      repository.resolveMemberByIdentity(
        SYNTHETIC_IDENTITIES_BY_MEMBER[parseMemberId('member-robin')],
      ),
    ).resolves.toMatchObject({ id: 'member-robin', role: 'admin' });
    await expect(
      repository.resolveMemberByIdentity({
        provider: 'github',
        subject: 'synthetic-unknown',
      }),
    ).resolves.toBeNull();

    const legacyRepository = new SyntheticFamilyQuestRepository({
      members: [
        {
          id: parseMemberId('member-legacy'),
          displayName: 'Legacy',
          role: 'admin',
          status: 'active',
          identityProviderSubject: 'github:synthetic-legacy',
        },
      ],
      characters: [],
      quests: [],
      revisions: [],
      progressEvents: [],
      invitations: [],
      assets: [],
    });
    await expect(
      legacyRepository.resolveMemberByIdentity({
        provider: 'github',
        subject: 'synthetic-legacy',
      }),
    ).resolves.toBeNull();
  });

  it('submits all supported request types idempotently without changing canonical content', async () => {
    const { repository, processor } = createSyntheticFamilyQuestEnvironment();
    const before = {
      quests: await repository.listQuests(robinActor),
      characters: await repository.listCharacters(robinActor),
      members: await repository.listMembers(robinActor),
      revisions: await repository.listQuestRevisions(
        robinActor,
        parseQuestId('quest-library-map'),
      ),
    };

    const inputs = [
      {
        idempotencyKey: 'create-1',
        type: 'quest.create',
        payload: {
          title: 'Bake bread',
          description: 'Bake a loaf together.',
          objective: 'Warm kitchen',
          dueDate: '2026-02-01',
          reward: 'Butter',
        },
      },
      {
        idempotencyKey: 'edit-1',
        type: 'content.edit',
        targetEntityId: 'quest-lantern-hollow',
        targetVersion: 1,
        payload: {
          entityType: 'quest',
          changes: { title: 'Lantern Updated', objective: null },
        },
      },
      {
        idempotencyKey: 'edit-char-1',
        type: 'content.edit',
        targetEntityId: 'character-luna',
        payload: {
          entityType: 'character',
          changes: { title: 'Story Keeper', memberId: null },
        },
      },
      {
        idempotencyKey: 'start-1',
        type: 'quest.start',
        targetEntityId: 'quest-lantern-hollow',
        targetVersion: 1,
        payload: {},
      },
      {
        idempotencyKey: 'complete-1',
        type: 'quest.complete',
        targetEntityId: 'quest-picnic-meadow',
        targetVersion: 1,
        payload: { note: 'Packed the basket' },
      },
      {
        idempotencyKey: 'dispute-1',
        type: 'quest.dispute',
        targetEntityId: 'quest-library-map',
        targetVersion: 1,
        payload: { reason: 'Needs another look' },
      },
      {
        idempotencyKey: 'resolve-1',
        type: 'quest.resolve-dispute',
        targetEntityId: 'quest-library-map',
        targetVersion: 1,
        payload: { reason: 'Checked', outcome: 'upheld-completion' },
      },
      {
        idempotencyKey: 'revert-1',
        type: 'content.revert',
        targetEntityId: 'quest-library-map',
        targetVersion: 1,
        payload: {
          entityType: 'quest',
          revisionId: 'revision-quest-library-map-1',
        },
      },
      {
        idempotencyKey: 'profile-1',
        type: 'profile.edit',
        targetEntityId: 'member-robin',
        payload: { displayName: 'Robin Updated', title: 'Story Guide' },
      },
    ] as const;

    const submitted = [];
    for (const input of inputs) {
      const request = await repository.submitRequest(robinActor, input);
      expect(request.status).toBe('pending');
      submitted.push(request);
      await expect(
        repository.submitRequest(robinActor, input),
      ).resolves.toEqual(request);
    }
    await expect(
      repository.submitRequest(robinActor, {
        ...inputs[0],
        payload: { ...inputs[0].payload, title: 'Different title' },
      }),
    ).rejects.toThrow(IdempotencyConflictError);
    await expect(repository.listRequests(rowanActor)).resolves.toHaveLength(
      inputs.length,
    );

    expect(await repository.listQuests(robinActor)).toEqual(before.quests);
    expect(await repository.listCharacters(robinActor)).toEqual(
      before.characters,
    );
    expect(await repository.listMembers(robinActor)).toEqual(before.members);
    expect(
      await repository.listQuestRevisions(
        robinActor,
        parseQuestId('quest-library-map'),
      ),
    ).toEqual(before.revisions);

    expect(processor).toBeDefined();
  });

  it('processes each request exactly once with verified actor attribution and history', async () => {
    const clock = createDeterministicClock('2026-02-01T00:00:00.000Z', 60_000);
    const { repository, processor } = createSyntheticFamilyQuestEnvironment({
      clock,
    });
    const process = async (actor: AuthenticatedActor, input: unknown) => {
      const submitted = await repository.submitRequest(actor, input);
      return processor.processRequest(submitted.id, 'chatgpt-manual');
    };

    const created = await process(robinActor, {
      idempotencyKey: 'create-2',
      type: 'quest.create',
      payload: { title: 'New Quest', description: 'Created via queue.' },
    });
    expect(created.status).toBe('completed');
    const newQuestId = String(
      (created.resultReferences?.[0] as { entityId?: string }).entityId,
    );
    await expect(repository.listQuests(robinActor)).resolves.toContainEqual(
      expect.objectContaining({
        id: newQuestId,
        title: 'New Quest',
        status: 'open',
        revision: 1,
      }),
    );

    const started = await process(robinActor, {
      idempotencyKey: 'start-2',
      type: 'quest.start',
      targetEntityId: 'quest-lantern-hollow',
      targetVersion: 1,
      payload: {},
    });
    expect(started.status).toBe('completed');
    expect(
      await repository.getQuest(
        robinActor,
        parseQuestId('quest-lantern-hollow'),
      ),
    ).toMatchObject({ status: 'in-progress', revision: 2 });

    const completed = await process(robinActor, {
      idempotencyKey: 'complete-2',
      type: 'quest.complete',
      targetEntityId: 'quest-picnic-meadow',
      targetVersion: 1,
      payload: { note: '  Finished  ' },
    });
    expect(completed.status).toBe('completed');
    const completedQuest = await repository.getQuest(
      robinActor,
      parseQuestId('quest-picnic-meadow'),
    );
    expect(completedQuest).toMatchObject({
      status: 'completed',
      revision: 2,
      completedByMemberId: 'member-robin',
      completedDate: '2026-02-01',
    });
    const progress = await repository.listProgressEvents(
      robinActor,
      parseQuestId('quest-picnic-meadow'),
    );
    expect(progress).toContainEqual(
      expect.objectContaining({
        type: 'completed',
        note: 'Finished',
        actorMemberId: 'member-robin',
        previousStatus: 'in-progress',
        newStatus: 'completed',
      }),
    );

    const disputed = await process(sageActor, {
      idempotencyKey: 'dispute-2',
      type: 'quest.dispute',
      targetEntityId: 'quest-library-map',
      targetVersion: 1,
      payload: { reason: 'Check the map' },
    });
    expect(disputed.status).toBe('completed');
    expect(
      await repository.getQuest(robinActor, parseQuestId('quest-library-map')),
    ).toMatchObject({
      status: 'disputed',
      revision: 2,
      completedByMemberId: 'member-sage',
    });

    const upheld = await process(sageActor, {
      idempotencyKey: 'resolve-upheld-2',
      type: 'quest.resolve-dispute',
      targetEntityId: 'quest-library-map',
      targetVersion: 2,
      payload: { reason: 'Valid', outcome: 'upheld-completion' },
    });
    expect(upheld.status).toBe('completed');
    expect(
      await repository.getQuest(robinActor, parseQuestId('quest-library-map')),
    ).toMatchObject({ status: 'completed', revision: 3 });

    const disputedAgain = await process(sageActor, {
      idempotencyKey: 'dispute-3',
      type: 'quest.dispute',
      targetEntityId: 'quest-library-map',
      targetVersion: 3,
      payload: { reason: 'Again' },
    });
    expect(disputedAgain.status).toBe('completed');
    const reopened = await process(sageActor, {
      idempotencyKey: 'resolve-reopened-2',
      type: 'quest.resolve-dispute',
      targetEntityId: 'quest-library-map',
      targetVersion: 4,
      payload: { reason: 'Reopen', outcome: 'reopened' },
    });
    expect(reopened.status).toBe('completed');
    const reopenedQuest = await repository.getQuest(
      robinActor,
      parseQuestId('quest-library-map'),
    );
    expect(reopenedQuest).toMatchObject({ status: 'open', revision: 5 });
    expect(reopenedQuest.completedByMemberId).toBeUndefined();
    expect(reopenedQuest.completedDate).toBeUndefined();

    const beforeRevisionCount = (
      await repository.listQuestRevisions(
        robinActor,
        parseQuestId('quest-lantern-hollow'),
      )
    ).length;
    const again = processor.processRequest(started.id, 'chatgpt-manual');
    expect(again).toEqual(started);
    expect(
      await repository.listQuestRevisions(
        robinActor,
        parseQuestId('quest-lantern-hollow'),
      ),
    ).toHaveLength(beforeRevisionCount);
  });

  it('edits and reverts quest and character content through the queue', async () => {
    const { repository, processor } = createSyntheticFamilyQuestEnvironment();
    const process = async (actor: AuthenticatedActor, input: unknown) => {
      const submitted = await repository.submitRequest(actor, input);
      return processor.processRequest(submitted.id, 'chatgpt-manual');
    };

    const editRequest = await process(robinActor, {
      idempotencyKey: 'edit-3',
      type: 'content.edit',
      targetEntityId: 'quest-lantern-hollow',
      targetVersion: 1,
      payload: {
        entityType: 'quest',
        changes: {
          title: 'Renamed Lantern',
          description: 'New description',
          objective: 'Find the orchard',
          dueDate: '2026-03-01',
        },
      },
    });
    expect(editRequest.status).toBe('completed');
    const edited = await repository.getQuest(
      robinActor,
      parseQuestId('quest-lantern-hollow'),
    );
    expect(edited).toMatchObject({
      title: 'Renamed Lantern',
      description: 'New description',
      objective: 'Find the orchard',
      dueDate: '2026-03-01',
      revision: 2,
    });
    const revertRequest = await process(sageActor, {
      idempotencyKey: 'revert-3',
      type: 'content.revert',
      targetEntityId: 'quest-lantern-hollow',
      targetVersion: 2,
      payload: {
        entityType: 'quest',
        revisionId: 'revision-quest-lantern-hollow-1',
      },
    });
    expect(revertRequest.status).toBe('completed');
    expect(
      await repository.getQuest(
        robinActor,
        parseQuestId('quest-lantern-hollow'),
      ),
    ).toMatchObject({
      title: 'The Lantern of Ember Hollow',
      revision: 3,
    });

    const profileEdit = await process(robinActor, {
      idempotencyKey: 'profile-2',
      type: 'profile.edit',
      targetEntityId: 'member-robin',
      payload: { displayName: 'Robin New', title: 'Story Guide' },
    });
    expect(profileEdit.status).toBe('completed');
    expect(await repository.listMembers(robinActor)).toContainEqual(
      expect.objectContaining({
        id: 'member-robin',
        displayName: 'Robin New',
      }),
    );
    expect(await repository.listCharacters(robinActor)).toContainEqual(
      expect.objectContaining({
        id: 'character-luna',
        title: 'Story Guide',
      }),
    );

    const characterEdit = await process(rowanActor, {
      idempotencyKey: 'edit-4',
      type: 'content.edit',
      targetEntityId: 'character-luna',
      targetVersion: 2,
      payload: {
        entityType: 'character',
        changes: {
          title: 'Story Keeper',
          class: 'Bard',
          memberId: null,
        },
      },
    });
    expect(characterEdit.status).toBe('completed');
    const characters = await repository.listCharacters(robinActor);
    expect(
      characters.find((character) => character.id === 'character-luna'),
    ).toMatchObject({
      title: 'Story Keeper',
      characterClass: 'Bard',
      memberId: null,
      revision: 3,
    });
  });

  it('records failures for stale targets, invalid transitions, legacy reverts and unsupported requests', async () => {
    const { repository, processor, state } =
      createSyntheticFamilyQuestEnvironment();
    const submitAndProcess = async (
      actor: AuthenticatedActor,
      input: unknown,
    ) => {
      const submitted = await repository.submitRequest(actor, input);
      return processor.processRequest(submitted.id, 'chatgpt-manual');
    };

    await expect(
      repository.submitRequest(robinActor, {
        idempotencyKey: 'legacy-revert',
        type: 'content.revert',
        targetEntityId: 'quest-library-map',
        payload: {
          entityType: 'quest',
          revisionId: 'revision-quest-library-map-legacy',
        },
      }),
    ).rejects.toThrow(DomainValidationError);

    const staleSeed = await submitAndProcess(robinActor, {
      idempotencyKey: 'edit-stale-1',
      type: 'content.edit',
      targetEntityId: 'quest-lantern-hollow',
      targetVersion: 1,
      payload: { entityType: 'quest', changes: { title: 'First' } },
    });
    expect(staleSeed.status).toBe('completed');
    const stale = await submitAndProcess(robinActor, {
      idempotencyKey: 'edit-stale-2',
      type: 'content.edit',
      targetEntityId: 'quest-lantern-hollow',
      targetVersion: 1,
      payload: { entityType: 'quest', changes: { title: 'Second' } },
    });
    expect(stale.status).toBe('failed');
    expect(stale.errorSummary).toContain('Stale target revision');

    const invalid = await submitAndProcess(robinActor, {
      idempotencyKey: 'start-completed',
      type: 'quest.start',
      targetEntityId: 'quest-library-map',
      payload: {},
    });
    expect(invalid.status).toBe('failed');
    expect(invalid.errorSummary).toContain("Cannot apply 'start'");

    await expect(
      repository.submitRequest(robinActor, {
        idempotencyKey: 'profile-wrong-target',
        type: 'profile.edit',
        targetEntityId: 'member-sage',
        payload: { displayName: 'Nope' },
      }),
    ).rejects.toThrow(DomainValidationError);

    const profileEnvironment = createSyntheticFamilyQuestEnvironment({
      members: [
        ...SYNTHETIC_MEMBERS,
        {
          id: parseMemberId('member-no-character'),
          displayName: 'No Character',
          role: 'member',
          status: 'active',
          createdAt: '2026-01-01T00:00:00.000Z' as never,
        },
      ],
      characters: [],
    });
    const noCharRequest = await profileEnvironment.repository.submitRequest(
      {
        memberId: parseMemberId('member-no-character'),
      },
      {
        idempotencyKey: 'profile-missing-char',
        type: 'profile.edit',
        targetEntityId: 'member-no-character',
        payload: { displayName: 'New Name', title: 'Title' },
      },
    );
    const profileWithoutCharacter = profileEnvironment.processor.processRequest(
      noCharRequest.id,
      'chatgpt-manual',
    );
    expect(profileWithoutCharacter.status).toBe('failed');

    const unsupported: FamilyQuestRequest = {
      ...(state.requests[0] as FamilyQuestRequest),
      id: parseRequestId('request-1234567890abcdef'),
      type: 'unsupported.action',
      status: 'pending',
      payload: {},
    };
    state.requests = [...state.requests, unsupported];
    const failedUnsupported = processor.processRequest(
      unsupported.id,
      'chatgpt-manual',
    );
    expect(failedUnsupported.status).toBe('failed');
    expect(failedUnsupported.errorSummary).toContain(
      'Unsupported request type',
    );
    expect(() =>
      processor.processRequest('request-missing-00000000', 'chatgpt-manual'),
    ).toThrow(NotFoundError);
    await expect(
      repository.submitRequest(robinActor, {
        idempotencyKey: 'edit-missing-quest',
        type: 'content.edit',
        targetEntityId: 'quest-missing',
        payload: { entityType: 'quest', changes: { title: 'Nope' } },
      }),
    ).rejects.toThrow(DomainValidationError);
    await expect(
      repository.submitRequest(robinActor, {
        idempotencyKey: 'edit-missing-char',
        type: 'content.edit',
        targetEntityId: 'character-missing',
        payload: {
          entityType: 'character',
          changes: { title: 'Nope' },
        },
      }),
    ).rejects.toThrow(DomainValidationError);
  });

  it('manages invitations with admin authorization, deterministic IDs and safe retries', async () => {
    const { repository } = createSyntheticFamilyQuestEnvironment();
    const createInput = {
      idempotencyKey: 'invite-key-1',
      recipientLabel: 'New Member',
      recipientIdentityProvider: 'github' as const,
      recipientIdentitySubject: 'synthetic-new-member',
      role: 'member' as const,
      tokenHash: 'b'.repeat(64),
      expiresAt: '2030-01-01T00:00:00.000Z' as const,
    };
    await expect(
      repository.createInvitation(rowanActor, createInput),
    ).rejects.toThrow(AuthorizationError);
    const created = await repository.createInvitation(robinActor, createInput);
    expect(created.id).toMatch(/^invitation-[a-f0-9]{16}$/);
    await expect(
      repository.createInvitation(robinActor, createInput),
    ).resolves.toEqual(created);
    await expect(
      repository.createInvitation(robinActor, {
        ...createInput,
        recipientLabel: 'Different',
      }),
    ).rejects.toThrow(IdempotencyConflictError);

    await expect(repository.listInvitations(robinActor)).resolves.toHaveLength(
      2,
    );
    await expect(repository.listInvitations(sageActor)).resolves.toHaveLength(
      2,
    );
    await expect(repository.listInvitations(rowanActor)).rejects.toThrow(
      AuthorizationError,
    );

    const revoked = await repository.revokeInvitation(robinActor, {
      invitationId: created.id,
      idempotencyKey: 'revoke-1',
    });
    expect(revoked.status).toBe('revoked');
    await expect(
      repository.revokeInvitation(robinActor, {
        invitationId: created.id,
        idempotencyKey: 'revoke-2',
      }),
    ).resolves.toEqual(revoked);
    await expect(
      repository.revokeInvitation(robinActor, {
        invitationId: parseInvitationId('invitation-missing'),
        idempotencyKey: 'revoke-missing',
      }),
    ).rejects.toThrow(NotFoundError);
  });

  it('claims recipient-bound invitations once and prevents duplicate bindings', async () => {
    const clock = createDeterministicClock('2026-01-10T00:00:00.000Z', 60_000);
    const { repository } = createSyntheticFamilyQuestEnvironment({ clock });
    const created = await repository.createInvitation(robinActor, {
      idempotencyKey: 'invite-claim-1',
      recipientLabel: 'New Member',
      recipientIdentityProvider: 'github',
      recipientIdentitySubject: 'synthetic-claim',
      role: 'member',
      tokenHash: 'c'.repeat(64),
      expiresAt: '2030-01-01T00:00:00.000Z',
    });
    const claimInput = {
      invitationId: created.id,
      idempotencyKey: 'claim-key-1',
      tokenHash: 'c'.repeat(64),
      memberId: parseMemberId('member-new-claim'),
      displayName: 'New Claim',
    };
    await expect(
      repository.claimInvitation(
        { provider: 'github', subject: 'synthetic-other' },
        claimInput,
      ),
    ).rejects.toThrow(AuthorizationError);
    await expect(
      repository.claimInvitation(
        { provider: 'github', subject: 'synthetic-claim' },
        { ...claimInput, tokenHash: 'd'.repeat(64) },
      ),
    ).rejects.toThrow(AuthenticationError);
    const claimed = await repository.claimInvitation(
      { provider: 'github', subject: 'synthetic-claim' },
      claimInput,
    );
    expect(claimed.member).toMatchObject({
      id: 'member-new-claim',
      role: 'member',
      status: 'active',
      identityProvider: 'github',
      identitySubject: 'synthetic-claim',
    });
    expect(claimed.invitation.status).toBe('accepted');
    await expect(
      repository.claimInvitation(
        { provider: 'github', subject: 'synthetic-claim' },
        claimInput,
      ),
    ).resolves.toEqual(claimed);
    await expect(
      repository.claimInvitation(
        { provider: 'github', subject: 'synthetic-claim' },
        {
          ...claimInput,
          idempotencyKey: 'claim-key-2',
          memberId: parseMemberId('member-other'),
        },
      ),
    ).rejects.toThrow(AuthorizationError);

    const revokedInvitation = await repository.createInvitation(robinActor, {
      idempotencyKey: 'invite-revoked',
      recipientLabel: 'Revoked',
      recipientIdentityProvider: 'github',
      recipientIdentitySubject: 'synthetic-revoked-new',
      role: 'member',
      tokenHash: 'e'.repeat(64),
      expiresAt: '2030-01-01T00:00:00.000Z',
    });
    await repository.revokeInvitation(robinActor, {
      invitationId: revokedInvitation.id,
      idempotencyKey: 'revoke-revoked',
    });
    await expect(
      repository.claimInvitation(
        { provider: 'github', subject: 'synthetic-revoked-new' },
        {
          invitationId: revokedInvitation.id,
          idempotencyKey: 'claim-revoked',
          tokenHash: 'e'.repeat(64),
          memberId: parseMemberId('member-revoked-new'),
          displayName: 'Revoked New',
        },
      ),
    ).rejects.toThrow(AuthorizationError);

    const expiredInvitation = await repository.createInvitation(robinActor, {
      idempotencyKey: 'invite-expired',
      recipientLabel: 'Expired',
      recipientIdentityProvider: 'github',
      recipientIdentitySubject: 'synthetic-expired-new',
      role: 'member',
      tokenHash: 'f'.repeat(64),
      expiresAt: '2026-01-10T00:10:00.000Z',
    });
    for (let index = 0; index < 3; index += 1) {
      await repository.createInvitation(robinActor, {
        idempotencyKey: `invite-advance-${index}`,
        recipientLabel: 'Advance',
        recipientIdentityProvider: 'github',
        recipientIdentitySubject: `synthetic-advance-${index}`,
        role: 'member',
        tokenHash: `${index}`.repeat(64),
        expiresAt: '2030-01-01T00:00:00.000Z',
      });
    }
    await expect(
      repository.claimInvitation(
        { provider: 'github', subject: 'synthetic-expired-new' },
        {
          invitationId: expiredInvitation.id,
          idempotencyKey: 'claim-expired',
          tokenHash: 'f'.repeat(64),
          memberId: parseMemberId('member-expired-new'),
          displayName: 'Expired New',
        },
      ),
    ).rejects.toThrow(AuthenticationError);

    await expect(
      repository.claimInvitation(
        { provider: 'github', subject: 'synthetic-claim' },
        {
          invitationId: parseInvitationId('invitation-missing'),
          idempotencyKey: 'claim-missing',
          tokenHash: 'c'.repeat(64),
          memberId: parseMemberId('member-missing'),
          displayName: 'Missing',
        },
      ),
    ).rejects.toThrow(NotFoundError);

    const duplicateInvitation = await repository.createInvitation(robinActor, {
      idempotencyKey: 'invite-dup-identity',
      recipientLabel: 'Duplicate',
      recipientIdentityProvider: 'github',
      recipientIdentitySubject: 'synthetic-claim',
      role: 'member',
      tokenHash: '1'.repeat(64),
      expiresAt: '2030-01-01T00:00:00.000Z',
    });
    await expect(
      repository.claimInvitation(
        { provider: 'github', subject: 'synthetic-claim' },
        {
          invitationId: duplicateInvitation.id,
          idempotencyKey: 'claim-dup-identity',
          tokenHash: '1'.repeat(64),
          memberId: parseMemberId('member-dup-identity'),
          displayName: 'Duplicate Identity',
        },
      ),
    ).rejects.toThrow(AuthorizationError);
  });

  it('rejects duplicate member IDs and expired invitations through deterministic state', async () => {
    const state = new SyntheticFamilyQuestState({
      members: SYNTHETIC_MEMBERS,
      invitations: [
        {
          id: parseInvitationId('invitation-expired'),
          recipientLabel: 'Expired',
          recipientIdentityProvider: 'github',
          recipientIdentitySubject: 'synthetic-expired',
          role: 'member',
          tokenHash: '2'.repeat(64),
          issuedByMemberId: parseMemberId('member-robin'),
          issuedAt: '2026-01-01T00:00:00.000Z',
          expiresAt: '2026-01-02T00:00:00.000Z',
          status: 'pending',
        } as Invitation,
      ],
    });
    const repository = new SyntheticFamilyQuestRepository(state);
    await expect(
      repository.claimInvitation(
        { provider: 'github', subject: 'synthetic-expired' },
        {
          invitationId: parseInvitationId('invitation-expired'),
          idempotencyKey: 'claim-expired-state',
          tokenHash: '2'.repeat(64),
          memberId: parseMemberId('member-expired-state'),
          displayName: 'Expired State',
        },
      ),
    ).rejects.toThrow(AuthenticationError);
  });
});
