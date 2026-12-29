import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import {
  FAMILY_QUEST_DATA_MODE,
  FAMILY_QUEST_REPOSITORY,
  type GuildProfile,
  type QuestRepository,
  type QuestSummary,
  type RequestSummary,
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

const requests: readonly RequestSummary[] = [
  {
    id: 'request-pending',
    type: 'profile.edit',
    payload: {},
    requesterId: 'member-a',
    requestedAt: '2026-01-01T00:00:00.000Z',
    status: 'pending',
    resultReferences: null,
  },
  {
    id: 'request-failed',
    type: 'quest.edit',
    payload: {},
    requesterId: 'member-a',
    requestedAt: '2026-01-01T00:00:00.000Z',
    status: 'failed',
    resultReferences: null,
    errorSummary: 'Stale',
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
    character: null,
  },
];

describe('FamilyQuestHomeComponent', () => {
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
    repository.listRequests.mockResolvedValue(requests);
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
    expect(element.textContent).toContain('1Pending requests');
  });

  it('renders the artwork safely and explains the empty quest state', async () => {
    repository.listQuests.mockResolvedValue([]);
    repository.listGuildProfiles.mockResolvedValue(profiles);
    repository.listRequests.mockResolvedValue([]);
    const fixture = TestBed.createComponent(FamilyQuestHomeComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const element = fixture.nativeElement as HTMLElement;
    const artwork = element.querySelector('.hero-art') as HTMLImageElement;
    expect(artwork.getAttribute('src')).toBe('/art/hero-hearth.svg');
    expect(artwork.getAttribute('alt')).toContain('Cozy lantern hearth');
    expect(element.textContent).toContain('No quests on the board yet.');
    expect(element.textContent).toContain('0Active quests');
  });

  it('renders an error state and retries loading', async () => {
    repository.listQuests.mockRejectedValueOnce(new Error('offline'));
    repository.listGuildProfiles.mockResolvedValueOnce(profiles);
    repository.listRequests.mockResolvedValueOnce(requests);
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
    repository.listRequests.mockResolvedValueOnce(requests);
    element.querySelector('button')?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    element = fixture.nativeElement as HTMLElement;
    expect(element.textContent).toContain('2Active quests');
  });

  it('shows live request-only mode note when configured for http data mode', async () => {
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [FamilyQuestHomeComponent],
      providers: [
        provideRouter([]),
        { provide: FAMILY_QUEST_DATA_MODE, useValue: 'http' },
        { provide: FAMILY_QUEST_REPOSITORY, useValue: repository },
      ],
    }).compileComponents();
    repository.listQuests.mockResolvedValueOnce(quests);
    repository.listGuildProfiles.mockResolvedValueOnce(profiles);
    repository.listRequests.mockResolvedValueOnce(requests);
    const fixture = TestBed.createComponent(FamilyQuestHomeComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    expect(element.textContent).not.toContain('deterministic synthetic data');
    expect(element.textContent).toContain('Connected via same-origin API');
  });
});
