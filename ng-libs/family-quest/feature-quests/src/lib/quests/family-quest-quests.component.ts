import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  inject,
  signal,
} from '@angular/core';
import { MatCardModule } from '@angular/material/card';
import {
  FAMILY_QUEST_REPOSITORY,
  QuestRepository,
  QuestStatus,
  QuestSummary,
} from '@peterjokumsen/family-quest/data-access';

@Component({
  selector: 'fq-quests',
  imports: [MatCardModule],
  template: `
    <section class="quests" aria-labelledby="quests-heading">
      <h1 id="quests-heading">Sample quests</h1>
      <p class="hint">
        Synthetic preview data only. No private family records.
      </p>

      @if (loading()) {
        <p role="status">Loading synthetic quests...</p>
      } @else if (error()) {
        <p role="alert">Unable to load sample quests right now.</p>
      } @else if (quests().length === 0) {
        <p>No sample quests yet.</p>
      } @else {
        <ul class="quest-list">
          @for (quest of quests(); track quest.id) {
            <li>
              <mat-card appearance="outlined">
                <mat-card-content>
                  <h2>{{ quest.title }}</h2>
                  <p>{{ quest.description }}</p>
                  <span class="status" [attr.data-status]="quest.status">
                    {{ statusLabels[quest.status] }}
                  </span>
                </mat-card-content>
              </mat-card>
            </li>
          }
        </ul>
      }
    </section>
  `,
  styles: `
    .quests {
      display: grid;
      gap: 0.75rem;
    }

    h1,
    h2 {
      font-family: var(--fq-font-display, inherit);
      letter-spacing: var(--fq-title-spacing, normal);
    }

    mat-card {
      border-radius: var(--fq-radius, 12px);
    }

    h1,
    h2,
    p {
      margin-top: 0;
    }

    .hint {
      color: var(--mat-sys-on-surface-variant, #49454f);
    }

    .quest-list {
      display: grid;
      gap: 0.75rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }

    .status {
      display: inline-block;
      padding: 0.125rem 0.5rem;
      border-radius: 999px;
      background: var(--mat-sys-secondary-container, #e8def8);
      color: var(--mat-sys-on-secondary-container, #1d192b);
      font-size: 0.75rem;
      font-weight: 600;
      text-transform: capitalize;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FamilyQuestQuestsComponent implements OnInit {
  private readonly _repository: QuestRepository = inject(
    FAMILY_QUEST_REPOSITORY,
  );

  readonly quests = signal<readonly QuestSummary[]>([]);
  readonly loading = signal(true);
  readonly error = signal(false);
  protected readonly statusLabels: Record<QuestStatus, string> = {
    open: 'Open',
    'in-progress': 'In progress',
    completed: 'Completed',
    disputed: 'Disputed',
  };

  ngOnInit(): void {
    void this.loadQuests();
  }

  private async loadQuests(): Promise<void> {
    try {
      const quests = await this._repository.listQuests();
      this.quests.set(quests);
    } catch {
      this.error.set(true);
    } finally {
      this.loading.set(false);
    }
  }
}
