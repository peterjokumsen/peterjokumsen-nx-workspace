import { TestBed } from '@angular/core/testing';
import {
  FAMILY_QUEST_REPOSITORY,
  RevisionConflictError,
  type GuildProfile,
  type QuestRepository,
} from '@peterjokumsen/family-quest/data-access';
import { FamilyQuestGuildComponent } from './family-quest-guild.component';

function createProfile(overrides: Partial<GuildProfile> = {}): GuildProfile {
  return {
    member: {
      id: 'member-robin' as GuildProfile['member']['id'],
      displayName: 'Robin',
      role: 'admin',
      status: 'active',
      createdAt:
        '2026-01-01T00:00:00.000Z' as GuildProfile['member']['createdAt'],
    },
    title: 'Lantern Keeper',
    revision: 1,
    character: {
      id: 'character-luna' as NonNullable<GuildProfile['character']>['id'],
      memberId: 'member-robin' as NonNullable<
        GuildProfile['character']
      >['memberId'],
      name: 'Luna',
      title: 'Lantern Keeper',
    },
    ...overrides,
  };
}

describe('FamilyQuestGuildComponent', () => {
  let repository: jest.Mocked<QuestRepository>;

  beforeEach(async () => {
    repository = {
      listQuests: jest.fn(),
      listGuildProfiles: jest.fn(),
      updateProfile: jest.fn(),
    };
    await TestBed.configureTestingModule({
      imports: [FamilyQuestGuildComponent],
      providers: [{ provide: FAMILY_QUEST_REPOSITORY, useValue: repository }],
    }).compileComponents();
  });

  it('loads guild profiles and supports successful profile editing', async () => {
    const profile = createProfile();
    const otherProfile = createProfile({
      member: {
        ...profile.member,
        id: 'member-sage' as GuildProfile['member']['id'],
        displayName: 'Sage',
      },
      character: null,
    });
    repository.listGuildProfiles.mockResolvedValue([profile, otherProfile]);
    repository.updateProfile.mockResolvedValue(
      createProfile({
        member: { ...profile.member, displayName: 'Robin Updated' },
        title: 'Guild Storyteller',
        revision: 2,
      }),
    );
    const fixture = TestBed.createComponent(FamilyQuestGuildComponent);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain(
      'Loading guild profiles...',
    );
    await fixture.whenStable();
    fixture.detectChanges();

    let element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('h2')?.textContent).toContain('Robin');
    expect(element.textContent).toContain('Character: Luna (Lantern Keeper)');
    expect(element.textContent).toContain('Revision 1');

    (element.querySelector('button') as HTMLButtonElement).click();
    fixture.detectChanges();
    const nameInput = element.querySelector(
      '#profile-display-name',
    ) as HTMLInputElement;
    const titleInput = element.querySelector(
      '#profile-title',
    ) as HTMLInputElement;
    expect(nameInput.value).toBe('Robin');
    expect(titleInput.value).toBe('Lantern Keeper');
    expect(fixture.componentInstance.isEditing('member-robin')).toBe(true);

    nameInput.value = 'Robin Updated';
    nameInput.dispatchEvent(new Event('input'));
    titleInput.value = 'Guild Storyteller';
    titleInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    const form = element.querySelector('form') as HTMLFormElement;
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await fixture.whenStable();
    fixture.detectChanges();

    element = fixture.nativeElement as HTMLElement;
    expect(repository.updateProfile).toHaveBeenCalledWith({
      displayName: 'Robin Updated',
      title: 'Guild Storyteller',
      expectedRevision: 1,
      idempotencyKey: 'profile-update-1-1',
    });
    expect(element.textContent).toContain('Profile saved.');
    expect(element.textContent).toContain('Robin Updated');
    expect(element.textContent).toContain('Guild Storyteller');
    expect(fixture.componentInstance.isEditing('member-robin')).toBe(false);
  });

  it('handles cancel, no-op save and generic save errors', async () => {
    const profile = createProfile({ character: null });
    repository.listGuildProfiles.mockResolvedValue([profile]);
    const fixture = TestBed.createComponent(FamilyQuestGuildComponent);
    await fixture.componentInstance.saveProfile();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    fixture.componentInstance.startEdit(profile);
    fixture.componentInstance.cancelEdit();
    expect(fixture.componentInstance.editingProfile()).toBeNull();

    fixture.componentInstance.startEdit(profile);
    repository.updateProfile.mockRejectedValueOnce(new Error('synthetic'));
    await fixture.componentInstance.saveProfile();
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    expect(element.textContent).toContain('No character linked yet.');
    expect(element.textContent).toContain(
      'Unable to save profile right now. Please try again.',
    );
  });

  it('reloads on revision conflicts and handles load/empty/retry states', async () => {
    const profile = createProfile();
    repository.listGuildProfiles
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([profile]);
    const fixture = TestBed.createComponent(FamilyQuestGuildComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    let element = fixture.nativeElement as HTMLElement;
    expect(element.textContent).toContain(
      'Unable to load guild profiles right now.',
    );

    (element.querySelector('button') as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();
    element = fixture.nativeElement as HTMLElement;
    expect(element.textContent).toContain('No guild members yet.');

    await fixture.componentInstance.saveProfile();
    repository.listGuildProfiles.mockResolvedValueOnce([profile]);
    fixture.componentInstance.startEdit(profile);
    repository.updateProfile.mockRejectedValueOnce(
      new RevisionConflictError(profile.member.id, 1, 2),
    );
    await fixture.componentInstance.saveProfile();
    fixture.detectChanges();
    element = fixture.nativeElement as HTMLElement;
    expect(element.textContent).toContain(
      'Profile changed in another session. Latest guild profiles reloaded.',
    );
    expect(fixture.componentInstance.editingProfile()).toBeNull();
  });

  it('renders saved state when edit message exists', async () => {
    const profile = createProfile();
    const otherProfile = createProfile({
      member: {
        ...profile.member,
        id: 'member-sage' as GuildProfile['member']['id'],
        displayName: 'Sage',
      },
      character: null,
    });
    repository.listGuildProfiles.mockResolvedValue([profile, otherProfile]);
    repository.updateProfile.mockResolvedValue(createProfile({ revision: 2 }));
    const fixture = TestBed.createComponent(FamilyQuestGuildComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    fixture.componentInstance.startEdit(profile);
    await fixture.componentInstance.saveProfile();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Profile saved.');
    expect(fixture.nativeElement.textContent).toContain('Sage');
  });
});
