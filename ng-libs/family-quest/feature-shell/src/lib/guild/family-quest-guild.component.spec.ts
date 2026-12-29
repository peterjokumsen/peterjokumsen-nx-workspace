import { TestBed } from '@angular/core/testing';
import {
  FAMILY_QUEST_REPOSITORY,
  type GuildProfile,
  type QuestRepository,
  type RequestSummary,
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
    character: {
      id: 'character-luna' as NonNullable<GuildProfile['character']>['id'],
      memberId: 'member-robin' as NonNullable<
        GuildProfile['character']
      >['memberId'],
      name: 'Luna',
      title: 'Lantern Keeper',
      updatedAt: '2025-11-02' as NonNullable<
        GuildProfile['character']
      >['updatedAt'],
    },
    ...overrides,
  };
}

function pendingRequest(
  overrides: Partial<RequestSummary> = {},
): RequestSummary {
  return {
    id: 'request-1234',
    type: 'profile.edit',
    payload: { displayName: 'Robin Updated', title: 'Story Guide' },
    requesterId: 'member-robin',
    requestedAt: '2026-01-01T00:00:00.000Z',
    targetEntityId: 'member-robin',
    status: 'pending',
    resultReferences: null,
    ...overrides,
  };
}

describe('FamilyQuestGuildComponent', () => {
  let repository: jest.Mocked<QuestRepository>;

  beforeEach(async () => {
    repository = {
      listQuests: jest.fn(),
      listQuestRevisions: jest.fn(),
      listGuildProfiles: jest.fn(),
      listRequests: jest.fn(),
      submitRequest: jest.fn(),
    };
    await TestBed.configureTestingModule({
      imports: [FamilyQuestGuildComponent],
      providers: [{ provide: FAMILY_QUEST_REPOSITORY, useValue: repository }],
    }).compileComponents();
  });

  it('loads guild profiles and submits a profile edit request without changing canonical content', async () => {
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
    repository.listRequests
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([pendingRequest()]);
    repository.submitRequest.mockResolvedValue(pendingRequest());
    const fixture = TestBed.createComponent(FamilyQuestGuildComponent);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain(
      'Loading guild profiles...',
    );
    await fixture.whenStable();
    fixture.detectChanges();

    let element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('h2')?.textContent).toContain('Robin');
    expect(element.querySelector('.avatar-badge')?.getAttribute('src')).toBe(
      '/art/guild-banner.svg',
    );
    expect(
      element.querySelector('.status[data-status="active"]')?.textContent,
    ).toContain('active');
    expect(element.textContent).toContain('Character: Luna (Lantern Keeper)');
    expect(element.textContent).toContain(
      'Character updated: 2025-11-02 (date only)',
    );
    expect(element.textContent).toContain(
      'Canonical guild profiles are read-only',
    );

    const editButton = [...element.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Edit profile'),
    ) as HTMLButtonElement;
    editButton.click();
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
    titleInput.value = 'Story Guide';
    titleInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    const form = element.querySelector('form') as HTMLFormElement;
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await fixture.whenStable();
    fixture.detectChanges();

    element = fixture.nativeElement as HTMLElement;
    expect(repository.submitRequest).toHaveBeenCalledWith({
      idempotencyKey: 'profile-update-member-robin-1',
      type: 'profile.edit',
      targetEntityId: 'member-robin',
      payload: { displayName: 'Robin Updated', title: 'Story Guide' },
    });
    expect(element.textContent).toContain(
      'Profile request submitted (pending).',
    );
    expect(element.textContent).toContain('Pending request: profile.edit');
    expect(element.querySelector('h2')?.textContent).toContain('Robin');
    expect(fixture.componentInstance.isEditing('member-robin')).toBe(false);
  });

  it('handles cancel, no-op save, pending lock, failures and refresh', async () => {
    const profile = createProfile({ character: null });
    repository.listGuildProfiles.mockResolvedValue([profile]);
    repository.listRequests.mockResolvedValue([pendingRequest()]);
    const fixture = TestBed.createComponent(FamilyQuestGuildComponent);
    await fixture.componentInstance.saveProfile();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain(
      'Pending request: profile.edit',
    );
    expect(fixture.nativeElement.textContent).toContain(
      'No character linked yet.',
    );
    fixture.componentInstance.startEdit(profile);
    expect(fixture.componentInstance.editingProfile()).toBeNull();
    await fixture.componentInstance.saveProfile();
    expect(repository.submitRequest).not.toHaveBeenCalled();

    repository.listRequests.mockResolvedValueOnce([]);
    fixture.componentInstance.retry();
    await fixture.whenStable();
    fixture.detectChanges();
    fixture.componentInstance.startEdit(profile);
    fixture.componentInstance.cancelEdit();
    expect(fixture.componentInstance.editingProfile()).toBeNull();
    fixture.componentInstance.startEdit(profile);
    repository.submitRequest.mockRejectedValueOnce(new Error('offline'));
    await fixture.componentInstance.saveProfile();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain(
      'Unable to submit profile request right now. Please try again.',
    );
  });

  it('renders failed request details, error, empty and retry states', async () => {
    const profile = createProfile();
    repository.listGuildProfiles
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([profile]);
    repository.listRequests
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        pendingRequest({
          id: 'request-failed',
          status: 'failed',
          errorSummary: 'Stale target',
        }),
      ]);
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

    fixture.componentInstance.retry();
    await fixture.whenStable();
    fixture.detectChanges();
    element = fixture.nativeElement as HTMLElement;
    expect(element.textContent).toContain('Request failed: Stale target');
  });
});
