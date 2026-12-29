import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import {
  FAMILY_QUEST_REPOSITORY,
  formatRecordedTimestamp,
  resolveQuestDescription,
  type QuestRepository,
  type QuestStatus,
  type QuestSummary,
  type RequestSummary,
  type RevisionSummary,
} from '@peterjokumsen/family-quest/data-access';

type ActionKind = 'complete' | 'dispute' | 'resolve' | 'edit' | 'revert';
type DisputeOutcome = 'upheld-completion' | 'reopened';

interface ActiveAction {
  readonly questId: string;
  readonly kind: ActionKind;
}

@Component({
  selector: 'fq-quests',
  imports: [MatButtonModule, MatCardModule],
  template: `
    <section class="quests" aria-labelledby="quests-heading">
      <header class="section-banner">
        <img
          class="banner-art"
          src="/art/quest-scroll.svg"
          alt="Quest scroll and compass emblem"
          width="72"
          height="72"
          loading="lazy"
        />
        <div class="banner-copy">
          <h1 id="quests-heading">Quests</h1>
          <p class="hint">
            Canonical quests are read-only. Every change is submitted as a
            request for manual processing by ChatGPT; canonical content changes
            only after processing and a refresh.
          </p>
        </div>
      </header>

      @if (submitMessage()) {
        <p class="state success" role="status" aria-live="polite">
          {{ submitMessage() }}
        </p>
      }
      @if (submitError()) {
        <p class="state error" role="alert">{{ submitError() }}</p>
      }

      <div class="toolbar">
        <button
          mat-stroked-button
          type="button"
          [disabled]="loading()"
          (click)="refresh()"
        >
          {{ loading() ? 'Refreshing...' : 'Refresh canonical content' }}
        </button>
      </div>

      <form
        class="panel"
        aria-label="Request a new quest"
        (submit)="submitNewQuest($event)"
      >
        <h2>Request a new quest</h2>
        <label for="new-quest-title">Quest title</label>
        <input
          id="new-quest-title"
          name="newQuestTitle"
          type="text"
          [maxLength]="120"
          required
          [value]="newQuestTitle()"
          (input)="newQuestTitle.set($any($event.target).value)"
        />
        <label for="new-quest-description">Quest description</label>
        <textarea
          id="new-quest-description"
          name="newQuestDescription"
          rows="2"
          [maxLength]="2000"
          required
          [value]="newQuestDescription()"
          (input)="newQuestDescription.set($any($event.target).value)"
        ></textarea>
        <div class="form-actions">
          <button
            mat-flat-button
            type="submit"
            [disabled]="
              submitting() ||
              newQuestTitle().trim().length === 0 ||
              newQuestDescription().trim().length === 0
            "
          >
            Request new quest
          </button>
        </div>
      </form>

      @if (loading()) {
        <p role="status">Loading quests...</p>
      } @else if (error()) {
        <p role="alert">Unable to load quests right now.</p>
      } @else if (quests().length === 0) {
        <p>No quests yet.</p>
      } @else {
        <ul class="quest-list">
          @for (quest of quests(); track quest.id) {
            <li>
              <mat-card appearance="outlined">
                <mat-card-content>
                  <div class="card-heading">
                    <h2>{{ quest.title }}</h2>
                    <span class="status" [attr.data-status]="quest.status">
                      {{ statusLabels[quest.status] }}
                    </span>
                  </div>
                  @if (questDescription(quest); as description) {
                    <p>{{ description }}</p>
                  }
                  @if (quest.dueDate || quest.reward || quest.updatedAt) {
                    <p class="meta">
                      @if (quest.dueDate) {
                        Due {{ quest.dueDate }}
                      }
                      @if (quest.reward) {
                        Reward: {{ quest.reward }}
                      }
                      @if (quest.updatedAt) {
                        Updated: {{ formatTimestamp(quest.updatedAt) }}
                      }
                    </p>
                  }
                  @if (pendingRequest(quest.id); as pending) {
                    <p class="pending" role="status">
                      Pending request: {{ pending.type }}
                    </p>
                  }
                  @if (failedRequest(quest.id); as failed) {
                    <p class="state error" role="alert">
                      Request failed:
                      {{ failed.errorSummary ?? 'unspecified error' }}
                    </p>
                  }

                  <div class="card-actions">
                    @if (quest.status === 'open') {
                      <button
                        mat-stroked-button
                        type="button"
                        [disabled]="
                          pendingRequest(quest.id) !== null || submitting()
                        "
                        (click)="submitStart(quest)"
                      >
                        Start
                      </button>
                    }
                    @if (quest.status === 'in-progress') {
                      <button
                        mat-stroked-button
                        type="button"
                        [disabled]="
                          pendingRequest(quest.id) !== null || submitting()
                        "
                        (click)="beginAction(quest, 'complete')"
                      >
                        Complete
                      </button>
                    }
                    @if (quest.status === 'completed') {
                      <button
                        mat-stroked-button
                        type="button"
                        [disabled]="
                          pendingRequest(quest.id) !== null || submitting()
                        "
                        (click)="beginAction(quest, 'dispute')"
                      >
                        Dispute
                      </button>
                    }
                    @if (quest.status === 'disputed') {
                      <button
                        mat-stroked-button
                        type="button"
                        [disabled]="
                          pendingRequest(quest.id) !== null || submitting()
                        "
                        (click)="beginAction(quest, 'resolve')"
                      >
                        Resolve dispute
                      </button>
                    }
                    <button
                      mat-stroked-button
                      type="button"
                      [disabled]="
                        pendingRequest(quest.id) !== null || submitting()
                      "
                      (click)="beginAction(quest, 'edit')"
                    >
                      Edit
                    </button>
                    <button
                      mat-stroked-button
                      type="button"
                      [disabled]="
                        pendingRequest(quest.id) !== null || submitting()
                      "
                      (click)="beginAction(quest, 'revert')"
                    >
                      Revert
                    </button>
                  </div>

                  @if (activeAction()?.questId === quest.id) {
                    <form
                      class="panel action-form"
                      [attr.aria-label]="actionLabel(activeAction()!.kind)"
                      (submit)="submitAction($event, quest)"
                    >
                      @switch (activeAction()!.kind) {
                        @case ('complete') {
                          <label [attr.for]="'quest-note-' + quest.id"
                            >Completion note (optional)</label
                          >
                          <input
                            [id]="'quest-note-' + quest.id"
                            type="text"
                            [maxLength]="2000"
                            [value]="draftNote()"
                            (input)="draftNote.set($any($event.target).value)"
                          />
                        }
                        @case ('dispute') {
                          <label [attr.for]="'quest-reason-' + quest.id"
                            >Dispute reason</label
                          >
                          <input
                            [id]="'quest-reason-' + quest.id"
                            type="text"
                            required
                            [maxLength]="1000"
                            [value]="draftReason()"
                            (input)="draftReason.set($any($event.target).value)"
                          />
                        }
                        @case ('resolve') {
                          <label [attr.for]="'quest-outcome-' + quest.id"
                            >Resolution</label
                          >
                          <select
                            [id]="'quest-outcome-' + quest.id"
                            [value]="draftOutcome()"
                            (change)="setOutcome($any($event.target).value)"
                          >
                            <option value="upheld-completion">
                              Uphold completion
                            </option>
                            <option value="reopened">Reopen quest</option>
                          </select>
                          <label [attr.for]="'quest-reason-' + quest.id"
                            >Resolution reason</label
                          >
                          <input
                            [id]="'quest-reason-' + quest.id"
                            type="text"
                            required
                            [maxLength]="1000"
                            [value]="draftReason()"
                            (input)="draftReason.set($any($event.target).value)"
                          />
                        }
                        @case ('edit') {
                          <label [attr.for]="'quest-edit-title-' + quest.id"
                            >Edit title</label
                          >
                          <input
                            [id]="'quest-edit-title-' + quest.id"
                            type="text"
                            required
                            [maxLength]="120"
                            [value]="draftTitle()"
                            (input)="draftTitle.set($any($event.target).value)"
                          />
                          <label
                            [attr.for]="'quest-edit-description-' + quest.id"
                            >Edit description</label
                          >
                          <textarea
                            [id]="'quest-edit-description-' + quest.id"
                            rows="2"
                            required
                            [maxLength]="2000"
                            [value]="draftDescription()"
                            (input)="
                              draftDescription.set($any($event.target).value)
                            "
                          ></textarea>
                        }
                        @case ('revert') {
                          <p class="meta">
                            Choose a revision with a restorable snapshot.
                          </p>
                          @if (revisions().length === 0) {
                            <p>Loading revision history...</p>
                          } @else {
                            <ul class="revision-list">
                              @for (
                                revision of revisions();
                                track revision.id
                              ) {
                                <li>
                                  <span>
                                    Revision {{ revision.revision }} ·
                                    {{ revision.operation }}
                                    @if (revision.reason) {
                                      · {{ revision.reason }}
                                    }
                                  </span>
                                  <button
                                    mat-stroked-button
                                    type="button"
                                    [disabled]="
                                      !revision.revertible || submitting()
                                    "
                                    (click)="submitRevert(quest, revision)"
                                  >
                                    {{
                                      revision.revertible
                                        ? 'Revert to this'
                                        : 'Not revertible'
                                    }}
                                  </button>
                                </li>
                              }
                            </ul>
                          }
                        }
                      }
                      @if (activeAction()!.kind !== 'revert') {
                        <div class="form-actions">
                          <button
                            mat-flat-button
                            type="submit"
                            [disabled]="submitting() || !actionReady()"
                          >
                            {{
                              submitting() ? 'Submitting...' : 'Submit request'
                            }}
                          </button>
                          <button
                            mat-stroked-button
                            type="button"
                            [disabled]="submitting()"
                            (click)="cancelAction()"
                          >
                            Cancel
                          </button>
                        </div>
                      } @else {
                        <div class="form-actions">
                          <button
                            mat-stroked-button
                            type="button"
                            [disabled]="submitting()"
                            (click)="cancelAction()"
                          >
                            Cancel
                          </button>
                        </div>
                      }
                    </form>
                  }
                </mat-card-content>
              </mat-card>
            </li>
          }
        </ul>
      }

      <section class="inbox" aria-labelledby="request-inbox-heading">
        <h2 id="request-inbox-heading">Request inbox</h2>
        @if (requests().length === 0) {
          <p>No requests submitted yet.</p>
        } @else {
          <ul class="request-list">
            @for (request of requests(); track request.id) {
              <li>
                <span class="request-type">{{ request.type }}</span>
                <span class="status" [attr.data-status]="request.status">
                  {{ request.status }}
                </span>
                @if (request.targetEntityId) {
                  <span class="meta">Target: {{ request.targetEntityId }}</span>
                }
                @if (request.errorSummary) {
                  <span class="state error">{{ request.errorSummary }}</span>
                }
              </li>
            }
          </ul>
        }
      </section>
    </section>
  `,
  styles: `
    .quests {
      display: grid;
      gap: var(--fq-space-4, 1rem);
    }

    .section-banner {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--fq-space-3, 0.75rem);
      padding: var(--fq-space-4, 1rem);
      border: var(--fq-border-width, 1px) var(--fq-border-style, solid)
        var(--mat-sys-outline-variant, #cac4d0);
      border-radius: var(--fq-radius, 12px);
      background: var(--fq-surface-card, var(--mat-sys-surface));
      box-shadow: var(--fq-shadow-sm);
    }

    .banner-art {
      width: 4.5rem;
      height: 4.5rem;
      flex-shrink: 0;
      border-radius: var(--fq-radius, 12px);
    }

    .banner-copy {
      flex: 1 1 14rem;
      min-width: 0;
    }

    h1,
    h2,
    p {
      margin-top: 0;
    }

    h1 {
      margin-bottom: 0.35rem;
      font-family: var(--fq-font-display, inherit);
      letter-spacing: var(--fq-title-spacing, normal);
    }

    .hint,
    .meta {
      color: var(--mat-sys-on-surface-variant, #49454f);
      margin-bottom: 0;
    }

    .toolbar,
    .card-actions,
    .form-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
    }

    .panel {
      display: grid;
      min-width: 0;
      max-width: 100%;
      gap: 0.45rem;
      padding: 0.9rem;
      border: var(--fq-border-width, 1px) var(--fq-border-style, solid)
        var(--mat-sys-outline-variant, #cac4d0);
      border-radius: var(--fq-radius, 12px);
      background: var(--fq-surface-card, var(--mat-sys-surface));
      box-shadow: var(--fq-shadow-sm);
    }

    .panel input,
    .panel textarea,
    .panel select {
      width: 100%;
      min-width: 0;
      max-width: 100%;
      min-height: 44px;
      box-sizing: border-box;
      padding: 0.45rem 0.65rem;
      border: 1px solid var(--mat-sys-outline, #79747e);
      border-radius: var(--fq-radius, 8px);
      background: var(--mat-sys-surface, #fff);
      color: var(--mat-sys-on-surface, #1d1b20);
      font: inherit;
    }

    .quest-list,
    .request-list,
    .revision-list {
      display: grid;
      gap: 0.75rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }

    .quest-list mat-card,
    .request-list mat-card,
    .revision-list mat-card {
      min-width: 0;
      max-width: 100%;
      border-radius: var(--fq-radius, 12px);
      box-shadow: var(--fq-shadow-sm);
    }

    .revision-list li {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
    }

    .card-heading {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
    }

    .status {
      display: inline-block;
      padding: 0.2rem 0.65rem;
      border-radius: 999px;
      background: var(--fq-status-open-bg, #e8eefc);
      color: var(--fq-status-open-ink, #173a82);
      font-size: 0.75rem;
      font-weight: 700;
      text-transform: capitalize;
    }

    .status[data-status='in-progress'],
    .status[data-status='pending'],
    .status[data-status='processing'] {
      background: var(--fq-status-progress-bg, #fef0d5);
      color: var(--fq-status-progress-ink, #6a3d00);
    }

    .status[data-status='completed'],
    .status[data-status='applied'] {
      background: var(--fq-status-done-bg, #dff4e7);
      color: var(--fq-status-done-ink, #13542d);
    }

    .status[data-status='disputed'],
    .status[data-status='failed'] {
      background: var(--fq-status-warn-bg, #fde8e8);
      color: var(--fq-status-warn-ink, #8b1e1e);
    }

    .pending {
      display: inline-block;
      padding: 0.35rem 0.65rem;
      border-radius: var(--fq-radius, 8px);
      background: var(--fq-status-progress-bg, #fef0d5);
      color: var(--fq-status-progress-ink, #6a3d00);
      font-weight: 700;
    }

    .state {
      margin: 0;
    }

    .success {
      color: var(--mat-sys-primary, #6750a4);
    }

    .error {
      color: var(--mat-sys-error, #b3261e);
    }

    button {
      min-height: 44px;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FamilyQuestQuestsComponent implements OnInit {
  private readonly repository = inject<QuestRepository>(
    FAMILY_QUEST_REPOSITORY,
  );
  private sequence = 0;

  readonly quests = signal<readonly QuestSummary[]>([]);
  readonly requests = signal<readonly RequestSummary[]>([]);
  readonly revisions = signal<readonly RevisionSummary[]>([]);
  readonly loading = signal(true);
  readonly error = signal(false);
  readonly submitting = signal(false);
  readonly submitMessage = signal<string | null>(null);
  readonly submitError = signal<string | null>(null);
  readonly activeAction = signal<ActiveAction | null>(null);
  readonly newQuestTitle = signal('');
  readonly newQuestDescription = signal('');
  readonly draftNote = signal('');
  readonly draftReason = signal('');
  readonly draftOutcome = signal<DisputeOutcome>('upheld-completion');
  readonly draftTitle = signal('');
  readonly draftDescription = signal('');

  readonly actionReady = computed(() => {
    const active = this.activeAction();
    if (active === null) {
      return false;
    }
    switch (active.kind) {
      case 'complete':
        return true;
      case 'dispute':
      case 'resolve':
        return this.draftReason().trim().length > 0;
      case 'edit':
        return (
          this.draftTitle().trim().length > 0 &&
          this.draftDescription().trim().length > 0
        );
      case 'revert':
        return false;
    }
  });

  protected readonly formatTimestamp = formatRecordedTimestamp;
  protected readonly questDescription = resolveQuestDescription;
  protected readonly statusLabels: Record<QuestStatus, string> = {
    open: 'Open',
    'in-progress': 'In progress',
    completed: 'Completed',
    disputed: 'Disputed',
  };

  ngOnInit(): void {
    void this.load();
  }

  refresh(): void {
    void this.load();
  }

  pendingRequest(targetId: string): RequestSummary | null {
    return (
      this.requests().find(
        (request) =>
          request.targetEntityId === targetId &&
          (request.status === 'pending' || request.status === 'processing'),
      ) ?? null
    );
  }

  failedRequest(targetId: string): RequestSummary | null {
    return (
      this.requests().find(
        (request) =>
          request.targetEntityId === targetId && request.status === 'failed',
      ) ?? null
    );
  }

  beginAction(quest: QuestSummary, kind: ActionKind): void {
    if (this.pendingRequest(quest.id) !== null) {
      return;
    }
    this.submitError.set(null);
    this.submitMessage.set(null);
    this.activeAction.set({ questId: quest.id, kind });
    this.draftNote.set('');
    this.draftReason.set('');
    this.draftOutcome.set('upheld-completion');
    this.draftTitle.set(quest.title);
    this.draftDescription.set(quest.description ?? '');
    this.revisions.set([]);
    if (kind === 'revert') {
      void this.loadRevisions(quest.id);
    }
  }

  cancelAction(): void {
    this.activeAction.set(null);
    this.revisions.set([]);
  }

  actionLabel(kind: ActionKind): string {
    switch (kind) {
      case 'complete':
        return 'Complete quest request';
      case 'dispute':
        return 'Dispute quest request';
      case 'resolve':
        return 'Resolve dispute request';
      case 'edit':
        return 'Edit quest request';
      case 'revert':
        return 'Revert quest request';
    }
  }

  setOutcome(value: string): void {
    this.draftOutcome.set(
      value === 'reopened' ? 'reopened' : 'upheld-completion',
    );
  }

  async submitNewQuest(event: Event): Promise<void> {
    event.preventDefault();
    const title = this.newQuestTitle().trim();
    const description = this.newQuestDescription().trim();
    if (title.length === 0 || description.length === 0 || this.submitting()) {
      return;
    }
    await this.submit({
      idempotencyKey: this.nextKey('quest-create'),
      type: 'quest.create',
      payload: { title, description },
    });
    if (this.submitError() === null) {
      this.newQuestTitle.set('');
      this.newQuestDescription.set('');
    }
  }

  async submitStart(quest: QuestSummary): Promise<void> {
    if (this.pendingRequest(quest.id) !== null || this.submitting()) {
      return;
    }
    await this.submit({
      idempotencyKey: this.nextKey('quest-start'),
      type: 'quest.start',
      targetEntityId: quest.id,
      ...(quest.revision === undefined
        ? {}
        : { targetVersion: quest.revision }),
      payload: {},
    });
  }

  async submitAction(event: Event, quest: QuestSummary): Promise<void> {
    event.preventDefault();
    const active = this.activeAction();
    if (
      active === null ||
      active.questId !== quest.id ||
      !this.actionReady() ||
      this.submitting()
    ) {
      return;
    }
    const targetVersion =
      quest.revision === undefined ? {} : { targetVersion: quest.revision };
    switch (active.kind) {
      case 'complete': {
        const note = this.draftNote().trim();
        await this.submit({
          idempotencyKey: this.nextKey('quest-complete'),
          type: 'quest.complete',
          targetEntityId: quest.id,
          ...targetVersion,
          payload: note.length === 0 ? {} : { note },
        });
        break;
      }
      case 'dispute':
        await this.submit({
          idempotencyKey: this.nextKey('quest-dispute'),
          type: 'quest.dispute',
          targetEntityId: quest.id,
          ...targetVersion,
          payload: { reason: this.draftReason().trim() },
        });
        break;
      case 'resolve':
        await this.submit({
          idempotencyKey: this.nextKey('quest-resolve'),
          type: 'quest.resolve-dispute',
          targetEntityId: quest.id,
          ...targetVersion,
          payload: {
            reason: this.draftReason().trim(),
            outcome: this.draftOutcome(),
          },
        });
        break;
      case 'edit':
        await this.submit({
          idempotencyKey: this.nextKey('quest-edit'),
          type: 'content.edit',
          targetEntityId: quest.id,
          ...targetVersion,
          payload: {
            entityType: 'quest',
            changes: {
              title: this.draftTitle().trim(),
              description: this.draftDescription().trim(),
            },
          },
        });
        break;
      case 'revert':
        return;
    }
    if (this.submitError() === null) {
      this.cancelAction();
    }
  }

  async submitRevert(
    quest: QuestSummary,
    revision: RevisionSummary,
  ): Promise<void> {
    if (!revision.revertible || this.submitting()) {
      return;
    }
    await this.submit({
      idempotencyKey: this.nextKey('quest-revert'),
      type: 'content.revert',
      targetEntityId: quest.id,
      ...(quest.revision === undefined
        ? {}
        : { targetVersion: quest.revision }),
      payload: { entityType: 'quest', revisionId: revision.id },
    });
    if (this.submitError() === null) {
      this.cancelAction();
    }
  }

  private nextKey(prefix: string): string {
    this.sequence += 1;
    return `${prefix}-${this.sequence}`;
  }

  private async submit(input: {
    readonly idempotencyKey: string;
    readonly type: string;
    readonly targetEntityId?: string;
    readonly targetVersion?: number;
    readonly payload: Record<string, unknown>;
  }): Promise<void> {
    this.submitting.set(true);
    this.submitError.set(null);
    this.submitMessage.set(null);
    try {
      await this.repository.submitRequest(input);
      this.submitMessage.set(
        'Request submitted (pending). Canonical quests stay unchanged until ChatGPT processes the request and you refresh.',
      );
      await this.load();
    } catch {
      this.submitError.set(
        'Unable to submit request right now. Review the fields and try again.',
      );
    } finally {
      this.submitting.set(false);
    }
  }

  private async loadRevisions(questId: string): Promise<void> {
    try {
      this.revisions.set(await this.repository.listQuestRevisions(questId));
    } catch {
      this.revisions.set([]);
      this.submitError.set('Unable to load revision history right now.');
    }
  }

  private async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(false);
    try {
      const [quests, requests] = await Promise.all([
        this.repository.listQuests(),
        this.repository.listRequests(),
      ]);
      this.quests.set(quests);
      this.requests.set(requests);
    } catch {
      this.error.set(true);
    } finally {
      this.loading.set(false);
    }
  }
}
