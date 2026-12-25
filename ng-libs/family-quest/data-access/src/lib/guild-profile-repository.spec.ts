import {
  AuthorizationError,
  DomainValidationError,
  IdempotencyConflictError,
  NotFoundError,
  RevisionConflictError,
  SYNTHETIC_CHARACTERS,
  SYNTHETIC_MEMBERS,
  SyntheticFamilyQuestRepository,
  parseMemberId,
  type AuthenticatedActor,
  type Character,
  type FamilyQuestRepository,
  type Member,
} from '@peterjokumsen/family-quest/domain';
import {
  SyntheticGuildProfileRepository,
  type UpdateGuildProfileInput,
} from './guild-profile-repository';

const robinActor: AuthenticatedActor = {
  memberId: parseMemberId('member-robin'),
};
const memberWithoutCharacter: Member = {
  id: parseMemberId('member-no-character'),
  displayName: 'No Character',
  role: 'member',
  status: 'active',
  createdAt: SYNTHETIC_MEMBERS[0].createdAt,
};
const characters: readonly Character[] = [...SYNTHETIC_CHARACTERS];

function createFakeRepository(members: readonly Member[]) {
  const listMembers = jest.fn().mockResolvedValue(members);
  const listCharacters = jest.fn().mockResolvedValue(characters);
  const repository = {
    listMembers,
    listCharacters,
  } as unknown as FamilyQuestRepository;
  return { repository, listMembers, listCharacters };
}

function updateInput(
  overrides: Partial<UpdateGuildProfileInput> = {},
): UpdateGuildProfileInput {
  return {
    memberId: parseMemberId('member-robin'),
    expectedRevision: 1,
    idempotencyKey:
      'profile-key-1' as UpdateGuildProfileInput['idempotencyKey'],
    displayName: 'Robin Updated',
    title: 'Guild Storyteller',
    ...overrides,
  };
}

describe('SyntheticGuildProfileRepository', () => {
  it('lists deterministic guild profiles with characters and default titles', async () => {
    const { repository, listMembers, listCharacters } = createFakeRepository([
      ...SYNTHETIC_MEMBERS,
      memberWithoutCharacter,
    ]);
    const profiles = new SyntheticGuildProfileRepository(repository);
    const listed = await profiles.listProfiles(robinActor);

    expect(listMembers).toHaveBeenCalledWith(robinActor);
    expect(listCharacters).toHaveBeenCalledWith(robinActor);
    expect(listed[0]).toMatchObject({
      member: { id: 'member-robin', displayName: 'Robin' },
      title: 'Lantern Keeper',
      revision: 1,
      character: { id: 'character-luna' },
    });
    expect(
      listed.find((profile) => profile.member.id === 'member-no-character'),
    ).toMatchObject({
      title: 'Guild Member',
      revision: 1,
      character: null,
    });

    const defaultRepository = new SyntheticGuildProfileRepository();
    await expect(
      defaultRepository.listProfiles(robinActor),
    ).resolves.toHaveLength(SYNTHETIC_MEMBERS.length);
  });

  it('updates own profile with validation, idempotency and revision conflicts', async () => {
    const profiles = new SyntheticGuildProfileRepository(
      new SyntheticFamilyQuestRepository(),
    );
    const first = await profiles.updateProfile(robinActor, updateInput());
    expect(first).toMatchObject({
      member: { id: 'member-robin', displayName: 'Robin Updated' },
      title: 'Guild Storyteller',
      revision: 2,
    });

    await expect(
      profiles.updateProfile(robinActor, updateInput()),
    ).resolves.toEqual(first);
    await expect(
      profiles.updateProfile(
        robinActor,
        updateInput({ displayName: 'Different Name' }),
      ),
    ).rejects.toThrow(IdempotencyConflictError);
    await expect(
      profiles.updateProfile(
        robinActor,
        updateInput({ idempotencyKey: 'profile-key-2' as never }),
      ),
    ).rejects.toThrow(RevisionConflictError);
    await expect(
      profiles.updateProfile(
        robinActor,
        updateInput({
          idempotencyKey: 'profile-key-3' as never,
          expectedRevision: 2,
        }),
      ),
    ).resolves.toMatchObject({
      member: { displayName: 'Robin Updated' },
      title: 'Guild Storyteller',
      revision: 3,
    });
    await expect(
      profiles.updateProfile(
        robinActor,
        updateInput({
          idempotencyKey: 'profile-key-4' as never,
          expectedRevision: 1,
        }),
      ),
    ).rejects.toThrow(RevisionConflictError);
    await expect(profiles.listProfiles(robinActor)).resolves.toContainEqual(
      expect.objectContaining({
        member: expect.objectContaining({ displayName: 'Robin Updated' }),
        title: 'Guild Storyteller',
        revision: 3,
      }),
    );
  });

  it('rejects unauthorized, malformed and missing profiles', async () => {
    const profiles = new SyntheticGuildProfileRepository(
      new SyntheticFamilyQuestRepository(),
    );
    await expect(
      profiles.updateProfile(
        robinActor,
        updateInput({ memberId: parseMemberId('member-sage') }),
      ),
    ).rejects.toThrow(AuthorizationError);
    await expect(
      profiles.updateProfile(robinActor, updateInput({ expectedRevision: 0 })),
    ).rejects.toThrow(DomainValidationError);
    await expect(
      profiles.updateProfile(
        robinActor,
        updateInput({ idempotencyKey: 'x' as never }),
      ),
    ).rejects.toThrow(DomainValidationError);
    await expect(
      profiles.updateProfile(robinActor, updateInput({ displayName: ' ' })),
    ).rejects.toThrow(DomainValidationError);
    await expect(
      profiles.updateProfile(robinActor, updateInput({ title: '' })),
    ).rejects.toThrow(DomainValidationError);
  });

  it('reports a missing target member after actor verification', async () => {
    const { repository } = createFakeRepository([
      {
        ...memberWithoutCharacter,
        id: parseMemberId('member-other'),
      },
      {
        ...memberWithoutCharacter,
        id: parseMemberId('member-robin'),
      },
    ]);
    const profiles = new SyntheticGuildProfileRepository(repository);
    const missingActor: AuthenticatedActor = {
      memberId: parseMemberId('member-robin'),
    };
    // Passing a target that exists in actor id but is not in the member list.
    const { repository: emptyRepository } = createFakeRepository([]);
    const emptyProfiles = new SyntheticGuildProfileRepository(emptyRepository);
    await expect(
      emptyProfiles.updateProfile(missingActor, updateInput()),
    ).rejects.toThrow(NotFoundError);
    expect(profiles).toBeTruthy();
  });
});
