import { ComponentFixture, TestBed } from '@angular/core/testing';
import {
  FAMILY_QUEST_REPOSITORY,
  QuestRepository,
  QuestSummary,
} from '@peterjokumsen/family-quest/data-access';
import { FamilyQuestQuestsComponent } from './family-quest-quests.component';

describe('FamilyQuestQuestsComponent', () => {
  let repository: jest.Mocked<QuestRepository>;
  let fixture: ComponentFixture<FamilyQuestQuestsComponent>;

  beforeEach(async () => {
    repository = {
      listQuests: jest.fn(),
    };

    await TestBed.configureTestingModule({
      imports: [FamilyQuestQuestsComponent],
      providers: [
        {
          provide: FAMILY_QUEST_REPOSITORY,
          useValue: repository,
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(FamilyQuestQuestsComponent);
  });

  it('shows a loading state while quests are pending', async () => {
    let resolveQuests!: (quests: readonly QuestSummary[]) => void;
    repository.listQuests.mockReturnValue(
      new Promise((resolve) => {
        resolveQuests = resolve;
      }),
    );

    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain(
      'Loading synthetic quests...',
    );

    resolveQuests([]);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain(
      'No sample quests yet.',
    );
  });

  it('renders deterministic synthetic quests and statuses', async () => {
    repository.listQuests.mockResolvedValue([
      {
        id: 'quest-1',
        title: 'Lantern Walk',
        description: 'Walk the orchard path.',
        status: 'open',
      },
      {
        id: 'quest-2',
        title: 'Picnic Prep',
        description: 'Pack the basket.',
        status: 'in-progress',
      },
      {
        id: 'quest-3',
        title: 'Bookshelf Map',
        description: 'Sort the stories.',
        status: 'completed',
      },
      {
        id: 'quest-4',
        title: 'Disputed Recipe',
        description: 'Confirm the shared completion.',
        status: 'disputed',
      },
    ]);

    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelectorAll('h2')).toHaveLength(4);
    expect(element.textContent).toContain('Lantern Walk');
    expect(element.textContent).toContain('Open');
    expect(element.textContent).toContain('In progress');
    expect(element.textContent).toContain('Completed');
    expect(element.textContent).toContain('Disputed');
  });

  it('renders an error state when quests fail to load', async () => {
    repository.listQuests.mockRejectedValue(new Error('offline'));

    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain(
      'Unable to load sample quests right now.',
    );
  });
});
