import { ComponentFixture, TestBed } from '@angular/core/testing';
import {
  FAMILY_QUEST_REPOSITORY,
  type QuestRepository,
  type QuestSummary,
  type RequestSummary,
} from '@peterjokumsen/family-quest/data-access';
import { FamilyQuestQuestsComponent } from './family-quest-quests.component';

const openQuest: QuestSummary = {
  id: 'quest-lantern-hollow',
  title: 'Lantern Walk',
  description: 'Walk the orchard path.',
  status: 'open',
  revision: 2,
  dueDate: '2026-02-01',
  reward: 'Sticker',
};
const inProgressQuest: QuestSummary = {
  id: 'quest-picnic-meadow',
  title: 'Picnic Prep',
  description: 'Pack the basket.',
  status: 'in-progress',
  revision: 1,
};
const completedQuest: QuestSummary = {
  id: 'quest-library-map',
  title: 'Bookshelf Map',
  description: 'Sort the stories.',
  status: 'completed',
  revision: 3,
};
const disputedQuest: QuestSummary = {
  id: 'quest-disputed',
  title: 'Disputed Recipe',
  description: 'Confirm the shared completion.',
  status: 'disputed',
  revision: 4,
};

function requestSummary(
  overrides: Partial<RequestSummary> = {},
): RequestSummary {
  return {
    id: 'request-1',
    type: 'quest.start',
    payload: {},
    requesterId: 'member-robin',
    requestedAt: '2026-01-01T00:00:00.000Z',
    status: 'pending',
    resultReferences: null,
    ...overrides,
  };
}

function buttonByText(element: HTMLElement, label: string): HTMLButtonElement {
  const button = [...element.querySelectorAll('button')].find((candidate) =>
    candidate.textContent?.trim().includes(label),
  );
  if (button === undefined) {
    throw new Error(`Button ${label} not found`);
  }
  return button as HTMLButtonElement;
}

describe('FamilyQuestQuestsComponent', () => {
  let repository: jest.Mocked<QuestRepository>;
  let fixture: ComponentFixture<FamilyQuestQuestsComponent>;

  beforeEach(async () => {
    repository = {
      listQuests: jest.fn(),
      listQuestRevisions: jest.fn(),
      listGuildProfiles: jest.fn(),
      listRequests: jest.fn(),
      submitRequest: jest.fn(),
    };
    await TestBed.configureTestingModule({
      imports: [FamilyQuestQuestsComponent],
      providers: [{ provide: FAMILY_QUEST_REPOSITORY, useValue: repository }],
    }).compileComponents();
    fixture = TestBed.createComponent(FamilyQuestQuestsComponent);
  });

  async function settle(): Promise<HTMLElement> {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('shows loading, empty, error and retry states', async () => {
    let resolveQuests!: (quests: readonly QuestSummary[]) => void;
    repository.listQuests.mockReturnValue(
      new Promise((resolve) => {
        resolveQuests = resolve;
      }),
    );
    repository.listRequests.mockResolvedValue([]);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Loading quests...');
    resolveQuests([]);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('No quests yet.');

    repository.listQuests.mockRejectedValueOnce(new Error('offline'));
    fixture.componentInstance.refresh();
    await settle();
    expect(fixture.nativeElement.textContent).toContain(
      'Unable to load quests right now.',
    );

    repository.listQuests.mockResolvedValueOnce([openQuest]);
    repository.listRequests.mockResolvedValueOnce([]);
    fixture.componentInstance.refresh();
    const element = await settle();
    expect(element.textContent).toContain('Lantern Walk');
    expect(element.textContent).toContain('Due 2026-02-01');
    expect(element.textContent).toContain('Reward: Sticker');
  });

  it('renders quest statuses, pending/failed indicators and the request inbox', async () => {
    repository.listQuests.mockResolvedValue([
      openQuest,
      inProgressQuest,
      completedQuest,
      disputedQuest,
    ]);
    repository.listRequests.mockResolvedValue([
      requestSummary({
        id: 'pending',
        targetEntityId: 'quest-lantern-hollow',
        status: 'pending',
      }),
      requestSummary({
        id: 'failed',
        type: 'quest.dispute',
        targetEntityId: 'quest-library-map',
        status: 'failed',
        errorSummary: 'Stale target',
      }),
    ]);
    const element = await settle();
    expect(element.querySelectorAll('h2').length).toBeGreaterThanOrEqual(4);
    expect(element.textContent).toContain('Open');
    expect(element.textContent).toContain('In progress');
    expect(element.textContent).toContain('Completed');
    expect(element.textContent).toContain('Disputed');
    expect(element.querySelector('.status[data-status="open"]')).toBeTruthy();
    expect(
      element.querySelector('.status[data-status="in-progress"]'),
    ).toBeTruthy();
    expect(
      element.querySelector('.status[data-status="completed"]'),
    ).toBeTruthy();
    expect(
      element.querySelector('.status[data-status="disputed"]'),
    ).toBeTruthy();
    expect(
      element.querySelector('.status[data-status="pending"]'),
    ).toBeTruthy();
    expect(element.querySelector('.status[data-status="failed"]')).toBeTruthy();
    expect(element.textContent).toContain('Pending request: quest.start');
    expect(element.textContent).toContain('Request failed: Stale target');
    expect(element.textContent).toContain('Request inbox');
    expect(element.textContent).toContain('Target: quest-lantern-hollow');
    expect(buttonByText(element, 'Start').disabled).toBe(true);
  });

  it('submits create, start, complete, dispute, resolve, edit and revert requests', async () => {
    repository.listQuests.mockResolvedValue([
      openQuest,
      inProgressQuest,
      completedQuest,
      disputedQuest,
    ]);
    repository.listRequests.mockResolvedValue([]);
    repository.submitRequest.mockResolvedValue(
      requestSummary({ id: 'created-request' }),
    );
    repository.listQuestRevisions.mockResolvedValue([
      {
        id: 'revision-1',
        revision: 1,
        operation: 'created',
        revertible: true,
      },
      {
        id: 'revision-legacy',
        revision: 1,
        operation: 'legacy',
        revertible: false,
      },
    ]);
    let element = await settle();

    const titleInput = element.querySelector(
      '#new-quest-title',
    ) as HTMLInputElement;
    const descriptionInput = element.querySelector(
      '#new-quest-description',
    ) as HTMLTextAreaElement;
    titleInput.value = 'New Quest';
    titleInput.dispatchEvent(new Event('input'));
    descriptionInput.value = 'New description';
    descriptionInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    element
      .querySelector('form')
      ?.dispatchEvent(new Event('submit', { cancelable: true }));
    await settle();
    expect(repository.submitRequest).toHaveBeenLastCalledWith({
      idempotencyKey: 'quest-create-1',
      type: 'quest.create',
      payload: { title: 'New Quest', description: 'New description' },
    });
    expect(fixture.nativeElement.textContent).toContain(
      'Request submitted (pending).',
    );

    repository.listRequests.mockResolvedValue([]);
    buttonByText(element, 'Start').click();
    await settle();
    expect(repository.submitRequest).toHaveBeenLastCalledWith({
      idempotencyKey: 'quest-start-2',
      type: 'quest.start',
      targetEntityId: 'quest-lantern-hollow',
      targetVersion: 2,
      payload: {},
    });

    element = await settle();
    buttonByText(element, 'Complete').click();
    fixture.detectChanges();
    const noteInput = element.querySelector(
      '#quest-note-quest-picnic-meadow',
    ) as HTMLInputElement;
    noteInput.value = ' All done ';
    noteInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    element
      .querySelector('form.action-form')
      ?.dispatchEvent(new Event('submit', { cancelable: true }));
    await settle();
    expect(repository.submitRequest).toHaveBeenLastCalledWith({
      idempotencyKey: 'quest-complete-3',
      type: 'quest.complete',
      targetEntityId: 'quest-picnic-meadow',
      targetVersion: 1,
      payload: { note: 'All done' },
    });

    element = await settle();
    buttonByText(element, 'Dispute').click();
    fixture.detectChanges();
    const disputeReason = element.querySelector(
      '#quest-reason-quest-library-map',
    ) as HTMLInputElement;
    disputeReason.value = 'Needs check';
    disputeReason.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    element
      .querySelector('form.action-form')
      ?.dispatchEvent(new Event('submit', { cancelable: true }));
    await settle();
    expect(repository.submitRequest).toHaveBeenLastCalledWith({
      idempotencyKey: 'quest-dispute-4',
      type: 'quest.dispute',
      targetEntityId: 'quest-library-map',
      targetVersion: 3,
      payload: { reason: 'Needs check' },
    });

    element = await settle();
    buttonByText(element, 'Resolve dispute').click();
    fixture.detectChanges();
    const outcome = element.querySelector(
      '#quest-outcome-quest-disputed',
    ) as HTMLSelectElement;
    outcome.value = 'reopened';
    outcome.dispatchEvent(new Event('change'));
    const resolveReason = element.querySelector(
      '#quest-reason-quest-disputed',
    ) as HTMLInputElement;
    resolveReason.value = 'Reopen it';
    resolveReason.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    element
      .querySelector('form.action-form')
      ?.dispatchEvent(new Event('submit', { cancelable: true }));
    await settle();
    expect(repository.submitRequest).toHaveBeenLastCalledWith({
      idempotencyKey: 'quest-resolve-5',
      type: 'quest.resolve-dispute',
      targetEntityId: 'quest-disputed',
      targetVersion: 4,
      payload: { reason: 'Reopen it', outcome: 'reopened' },
    });

    element = await settle();
    const editButtons = [...element.querySelectorAll('button')].filter(
      (button) => button.textContent?.trim() === 'Edit',
    );
    (editButtons[0] as HTMLButtonElement).click();
    fixture.detectChanges();
    const editTitle = element.querySelector(
      '#quest-edit-title-quest-lantern-hollow',
    ) as HTMLInputElement;
    const editDescription = element.querySelector(
      '#quest-edit-description-quest-lantern-hollow',
    ) as HTMLTextAreaElement;
    editTitle.value = 'Edited title';
    editTitle.dispatchEvent(new Event('input'));
    editDescription.value = 'Edited description';
    editDescription.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    element
      .querySelector('form.action-form')
      ?.dispatchEvent(new Event('submit', { cancelable: true }));
    await settle();
    expect(repository.submitRequest).toHaveBeenLastCalledWith({
      idempotencyKey: 'quest-edit-6',
      type: 'content.edit',
      targetEntityId: 'quest-lantern-hollow',
      targetVersion: 2,
      payload: {
        entityType: 'quest',
        changes: {
          title: 'Edited title',
          description: 'Edited description',
        },
      },
    });

    element = await settle();
    buttonByText(element, 'Revert').click();
    await settle();
    expect(repository.listQuestRevisions).toHaveBeenCalledWith(
      'quest-lantern-hollow',
    );
    expect(fixture.nativeElement.textContent).toContain('Not revertible');
    expect(buttonByText(element, 'Not revertible').disabled).toBe(true);
    buttonByText(element, 'Revert to this').click();
    await settle();
    expect(repository.submitRequest).toHaveBeenLastCalledWith({
      idempotencyKey: 'quest-revert-7',
      type: 'content.revert',
      targetEntityId: 'quest-lantern-hollow',
      targetVersion: 2,
      payload: { entityType: 'quest', revisionId: 'revision-1' },
    });
  });

  it('handles validation, submit failures, revision load failures and cancellation', async () => {
    repository.listQuests.mockResolvedValue([openQuest]);
    repository.listRequests.mockResolvedValue([]);
    const element = await settle();
    fixture.componentInstance.beginAction(openQuest, 'edit');
    fixture.detectChanges();
    fixture.componentInstance.draftTitle.set(' ');
    expect(fixture.componentInstance.actionReady()).toBe(false);
    fixture.componentInstance.cancelAction();
    expect(fixture.componentInstance.activeAction()).toBeNull();

    repository.submitRequest.mockRejectedValueOnce(new Error('offline'));
    fixture.componentInstance.beginAction(openQuest, 'complete');
    fixture.detectChanges();
    await fixture.componentInstance.submitAction(
      new Event('submit'),
      openQuest,
    );
    fixture.detectChanges();
    expect(element.textContent).toContain(
      'Unable to submit request right now.',
    );
    expect(fixture.componentInstance.activeAction()).not.toBeNull();

    fixture.componentInstance.cancelAction();
    repository.listQuestRevisions.mockRejectedValueOnce(new Error('offline'));
    fixture.componentInstance.beginAction(openQuest, 'revert');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(element.textContent).toContain(
      'Unable to load revision history right now.',
    );

    await fixture.componentInstance.submitNewQuest(new Event('cancelable'));
    expect(repository.submitRequest).toHaveBeenCalledTimes(1);
    await fixture.componentInstance.submitStart(openQuest);
    expect(repository.submitRequest).toHaveBeenCalledTimes(2);
    await fixture.componentInstance.submitRevert(openQuest, {
      id: 'legacy',
      revision: 1,
      operation: 'legacy',
      revertible: false,
    });
    expect(repository.submitRequest).toHaveBeenCalledTimes(2);
  });

  it('guards pending/disabled actions and helper branches', async () => {
    repository.listQuests.mockResolvedValue([openQuest, inProgressQuest]);
    repository.listRequests.mockResolvedValue([
      requestSummary({
        id: 'processing',
        targetEntityId: openQuest.id,
        status: 'processing',
      }),
    ]);
    const element = await settle();
    const component = fixture.componentInstance;
    expect(component.actionReady()).toBe(false);
    component.beginAction(openQuest, 'edit');
    expect(component.activeAction()).toBeNull();
    await component.submitStart(openQuest);
    expect(repository.submitRequest).not.toHaveBeenCalled();

    component.beginAction(inProgressQuest, 'revert');
    fixture.detectChanges();
    expect(component.actionReady()).toBe(false);
    expect(component.actionLabel('complete')).toContain('Complete');
    expect(component.actionLabel('dispute')).toContain('Dispute');
    expect(component.actionLabel('resolve')).toContain('Resolve');
    expect(component.actionLabel('edit')).toContain('Edit');
    expect(component.actionLabel('revert')).toContain('Revert');
    component.setOutcome('unexpected');
    expect(component.draftOutcome()).toBe('upheld-completion');
    component.setOutcome('reopened');
    expect(component.draftOutcome()).toBe('reopened');
    await component.submitAction(new Event('submit'), inProgressQuest);
    expect(repository.submitRequest).not.toHaveBeenCalled();

    component.beginAction(inProgressQuest, 'complete');
    component.submitting.set(true);
    await component.submitAction(new Event('submit'), inProgressQuest);
    component.submitting.set(false);
    component.beginAction(inProgressQuest, 'complete');
    await component.submitAction(new Event('submit'), openQuest);
    expect(repository.submitRequest).not.toHaveBeenCalled();

    repository.submitRequest.mockResolvedValueOnce(
      requestSummary({ id: 'no-version' }),
    );
    repository.listRequests.mockResolvedValue([]);
    await component.submitAction(new Event('submit'), {
      ...inProgressQuest,
      revision: undefined,
    });
    expect(repository.submitRequest).toHaveBeenLastCalledWith({
      idempotencyKey: 'quest-complete-1',
      type: 'quest.complete',
      targetEntityId: inProgressQuest.id,
      payload: {},
    });
    expect(element.textContent).toContain('Pending request');
    fixture.componentInstance.newQuestTitle.set('Only title');
    repository.submitRequest.mockRejectedValueOnce(new Error('offline'));
    await fixture.componentInstance.submitNewQuest(new Event('submit'));
    expect(repository.submitRequest).toHaveBeenCalled();
  });

  it('renders historical date-only timestamps explicitly and submits requests for unprefixed content IDs', async () => {
    const productionQuest: QuestSummary = {
      id: 'lantern-hollow',
      title: 'The Lantern of Ember Hollow',
      description: 'Gather stories.',
      status: 'open',
      revision: 2,
      updatedAt: '2025-11-03' as QuestSummary['updatedAt'],
    };
    repository.listQuests.mockResolvedValue([productionQuest]);
    repository.listRequests.mockResolvedValue([]);
    repository.submitRequest.mockResolvedValue(
      requestSummary({ id: 'created-request' }),
    );
    const element = await settle();
    expect(element.textContent).toContain('Updated: 2025-11-03 (date only)');
    expect(element.textContent).not.toContain('2025-11-03T');
    buttonByText(element, 'Start').click();
    await settle();
    expect(repository.submitRequest).toHaveBeenLastCalledWith({
      idempotencyKey: 'quest-start-1',
      type: 'quest.start',
      targetEntityId: 'lantern-hollow',
      targetVersion: 2,
      payload: {},
    });
  });

  it('renders the objective as a fallback description for historical quests', async () => {
    const historicalQuest: QuestSummary = {
      id: 'picnic-2',
      title: 'Picnic in Clover Meadow',
      objective: 'Pack a basket and share memories.',
      status: 'in-progress',
      revision: 1,
    };
    repository.listQuests.mockResolvedValue([historicalQuest]);
    repository.listRequests.mockResolvedValue([]);
    const element = await settle();
    expect(element.textContent).toContain('Picnic in Clover Meadow');
    expect(element.textContent).toContain('Pack a basket and share memories.');
    expect(element.textContent).not.toContain('undefined');
  });
});
