import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import {
  FAMILY_QUEST_REPOSITORY,
  type GuildProfile,
  type QuestRepository,
  type QuestSummary,
} from '@peterjokumsen/family-quest/data-access';
import { FamilyQuestHomeComponent } from './family-quest-home.component';

const quests: readonly QuestSummary[] = [
  {
    id: 'quest-open',
    title: 'Open Quest',
    description: 'Synthetic open quest.',
    status: 'open',
  },
  {
    id: 'quest-progress',
    title: 'Progress Quest',
    description: 'Synthetic in-progress quest.',
    status: 'in-progress',
  },
  {
    id: 'quest-completed',
    title: 'Completed Quest',
    description: 'Synthetic completed quest.',
    status: 'completed',
  },
  {
    id: 'quest-disputed',
    title: 'Disputed Quest',
    description: 'Synthetic disputed quest.',
    status: 'disputed',
  },
];

const profiles: readonly GuildProfile[] = [
  {
    member: {
      id: 'member-a' as GuildProfile['member']['id'],
      displayName: 'Member A',
      role: 'member',
      status: 'active',
      createdAt:
        '2026-01-01T00:00:00.000Z' as GuildProfile['member']['createdAt'],
    },
    title: 'Member',
    revision: 1,
    character: null,
  },
  {
    member: {
      id: 'member-b' as GuildProfile['member']['id'],
      displayName: 'Member B',
      role: 'member',
      status: 'revoked',
      createdAt:
        '2026-01-01T00:00:00.000Z' as GuildProfile['member']['createdAt'],
    },
    title: 'Member',
    revision: 1,
    character: null,
  },
];

describe('FamilyQuestHomeComponent', () => {
  let repository: jest.Mocked<QuestRepository>;

  beforeEach(async () => {
    repository = {
      listQuests: jest.fn(),
      listGuildProfiles: jest.fn(),
      updateProfile: jest.fn(),
    };
    await TestBed.configureTestingModule({
      imports: [FamilyQuestHomeComponent],
      providers: [
        provideRouter([]),
        { provide: FAMILY_QUEST_REPOSITORY, useValue: repository },
      ],
    }).compileComponents();
  });

  it('shows loading then renders the synthetic overview and navigation', async () => {
    repository.listQuests.mockResolvedValue(quests);
    repository.listGuildProfiles.mockResolvedValue(profiles);
    const fixture = TestBed.createComponent(FamilyQuestHomeComponent);
    fixture.detectChanges();

    let element = fixture.nativeElement as HTMLElement;
    expect(element.textContent).toContain('Loading your guild overview...');

    await fixture.whenStable();
    fixture.detectChanges();
    element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('h1')?.textContent).toContain(
      'Cozy adventures for the whole guild',
    );
    expect(element.textContent).toContain('deterministic synthetic data');
    expect(element.querySelector('a')?.getAttribute('href')).toBe('/quests');
    expect(element.querySelectorAll('a')).toHaveLength(3);
    expect(element.textContent).toContain('2Active quests');
    expect(element.textContent).toContain('1Completed');
    expect(element.textContent).toContain('1Active members');
  });

  it('renders an error state and retries loading', async () => {
    repository.listQuests.mockRejectedValueOnce(new Error('offline'));
    repository.listGuildProfiles.mockResolvedValueOnce(profiles);
    const fixture = TestBed.createComponent(FamilyQuestHomeComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    let element = fixture.nativeElement as HTMLElement;
    expect(element.textContent).toContain(
      'Unable to load your guild overview right now.',
    );
    repository.listQuests.mockResolvedValueOnce(quests);
    repository.listGuildProfiles.mockResolvedValueOnce(profiles);
    element.querySelector('button')?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    element = fixture.nativeElement as HTMLElement;
    expect(element.textContent).toContain('2Active quests');
  });
});
