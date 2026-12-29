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
import { RouterLink } from '@angular/router';
import {
  FAMILY_QUEST_DATA_MODE,
  FAMILY_QUEST_REPOSITORY,
  type GuildProfile,
  type QuestRepository,
  type QuestSummary,
  type RequestSummary,
} from '@peterjokumsen/family-quest/data-access';

@Component({
  selector: 'fq-home',
  imports: [MatButtonModule, MatCardModule, RouterLink],
  template: `
    <section class="home" aria-labelledby="home-heading">
      <div class="hero">
        <div class="hero-copy">
          <p class="eyebrow">Family Quest</p>
          <h1 id="home-heading">Cozy adventures for the whole guild</h1>
          <p class="intro">
            Plan family quests, celebrate progress and keep every story together
            on a private, mobile-first board.
          </p>
          @if (dataMode === 'synthetic') {
            <p class="synthetic-note">
              Preview mode uses deterministic synthetic data. No private family
              records are loaded, saved or cached.
            </p>
          } @else {
            <p class="synthetic-note live-mode-note">
              Connected via same-origin API. Canonical reads and request-only
              submissions are queued for manual processing.
            </p>
          }
        </div>
        <div class="hero-art-frame">
          <img
            class="hero-art"
            src="/art/hero-hearth.svg"
            alt="Cozy lantern hearth illustration for Family Quest"
            width="160"
            height="120"
            loading="lazy"
          />
        </div>
      </div>

      @if (loading()) {
        <p class="state" role="status">Loading your guild overview...</p>
      } @else if (error()) {
        <p class="state error" role="alert">
          Unable to load your guild overview right now.
        </p>
        <button mat-stroked-button type="button" (click)="retry()">
          Try again
        </button>
      } @else {
        @if (quests().length === 0) {
          <p class="state empty-note" role="status">
            No quests on the board yet. Visit Quests to propose a new adventure.
          </p>
        }
        <div class="stats" aria-label="Guild summary">
          <mat-card appearance="outlined" class="stat-card">
            <mat-card-content>
              <p class="stat-value">{{ activeCount() }}</p>
              <h2>Active quests</h2>
              <p>Open and in-progress adventures.</p>
            </mat-card-content>
          </mat-card>
          <mat-card appearance="outlined" class="stat-card">
            <mat-card-content>
              <p class="stat-value">{{ completedCount() }}</p>
              <h2>Completed</h2>
              <p>Stories finished by the guild.</p>
            </mat-card-content>
          </mat-card>
          <mat-card appearance="outlined" class="stat-card">
            <mat-card-content>
              <p class="stat-value">{{ activeGuildCount() }}</p>
              <h2>Active members</h2>
              <p>Guild profiles ready to adventure.</p>
            </mat-card-content>
          </mat-card>
          <mat-card appearance="outlined" class="stat-card">
            <mat-card-content>
              <p class="stat-value">{{ pendingRequestCount() }}</p>
              <h2>Pending requests</h2>
              <p>Waiting for manual ChatGPT processing.</p>
            </mat-card-content>
          </mat-card>
        </div>
        <div class="actions">
          <a mat-flat-button routerLink="/quests">Browse sample quests</a>
          <a mat-stroked-button routerLink="/guild">Meet the guild</a>
          <a mat-button routerLink="/settings">Display settings</a>
        </div>
      }
    </section>
  `,
  styles: `
    .home {
      display: grid;
      gap: var(--fq-space-4, 1rem);
    }

    .hero {
      display: grid;
      gap: var(--fq-space-4, 1rem);
      padding: var(--fq-space-4, 1rem);
      border: var(--fq-border-width, 1px) var(--fq-border-style, solid)
        var(--mat-sys-outline-variant);
      border-radius: var(--fq-radius, 16px);
      background: var(--fq-surface-card, var(--mat-sys-surface));
      box-shadow: var(--fq-shadow-sm);
      align-items: center;
    }

    .hero-copy {
      display: grid;
      gap: 0.5rem;
      min-width: 0;
    }

    .hero-art-frame {
      display: flex;
      justify-content: center;
    }

    .hero-art {
      width: 10rem;
      height: auto;
      border-radius: var(--fq-radius, 12px);
      border: var(--fq-border-width, 1px) var(--fq-border-style, solid)
        var(--mat-sys-outline-variant);
    }

    .eyebrow {
      margin: 0;
      color: var(--mat-sys-primary);
      font-size: 0.8rem;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
    }

    h1 {
      margin: 0;
      font-family: var(--fq-font-display, inherit);
      letter-spacing: var(--fq-title-spacing, normal);
      font-size: clamp(1.45rem, 2.5vw, 2rem);
      line-height: 1.2;
    }

    .intro {
      max-width: 36rem;
      margin: 0;
      line-height: 1.5;
    }

    .synthetic-note,
    .empty-note {
      max-width: 36rem;
      margin: 0;
      padding: 0.75rem;
      border: var(--fq-border-width, 1px) var(--fq-border-style, solid)
        var(--mat-sys-outline-variant);
      border-radius: var(--fq-radius, 12px);
      background: var(--mat-sys-surface-container-low);
      color: var(--mat-sys-on-surface-variant);
      line-height: 1.45;
    }

    .stats {
      display: grid;
      gap: 0.75rem;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 11.5rem), 1fr));
    }

    .stat-card {
      border-radius: var(--fq-radius, 12px);
      border-color: var(--mat-sys-outline-variant);
      box-shadow: var(--fq-shadow-sm);
    }

    .stats mat-card,
    .stats mat-card-content {
      height: 100%;
    }

    .stat-value {
      margin: 0 0 0.25rem;
      color: var(--mat-sys-primary);
      font-size: 2rem;
      font-weight: 800;
      line-height: 1;
    }

    h2 {
      margin: 0 0 0.25rem;
      font-size: 1.05rem;
    }

    .stats p:last-child {
      margin: 0;
      color: var(--mat-sys-on-surface-variant);
    }

    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 0.75rem;
    }

    .actions a,
    button {
      min-height: 44px;
    }

    .state {
      margin: 0;
    }

    .error {
      color: var(--mat-sys-error);
    }

    @media (min-width: 40rem) {
      .hero {
        grid-template-columns: minmax(0, 1fr) auto;
        padding: var(--fq-space-5, 1.5rem);
      }
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FamilyQuestHomeComponent implements OnInit {
  private readonly repository = inject<QuestRepository>(
    FAMILY_QUEST_REPOSITORY,
  );
  protected readonly dataMode = inject(FAMILY_QUEST_DATA_MODE);

  readonly quests = signal<readonly QuestSummary[]>([]);
  readonly profiles = signal<readonly GuildProfile[]>([]);
  readonly requests = signal<readonly RequestSummary[]>([]);
  readonly loading = signal(true);
  readonly error = signal(false);
  readonly activeCount = computed(
    () =>
      this.quests().filter(
        (quest) => quest.status === 'open' || quest.status === 'in-progress',
      ).length,
  );
  readonly completedCount = computed(
    () => this.quests().filter((quest) => quest.status === 'completed').length,
  );
  readonly activeGuildCount = computed(
    () =>
      this.profiles().filter((profile) => profile.member.status === 'active')
        .length,
  );
  readonly pendingRequestCount = computed(
    () =>
      this.requests().filter(
        (request) =>
          request.status === 'pending' || request.status === 'processing',
      ).length,
  );

  ngOnInit(): void {
    void this.loadOverview();
  }

  retry(): void {
    void this.loadOverview();
  }

  private async loadOverview(): Promise<void> {
    this.loading.set(true);
    this.error.set(false);
    try {
      const [quests, profiles, requests] = await Promise.all([
        this.repository.listQuests(),
        this.repository.listGuildProfiles(),
        this.repository.listRequests(),
      ]);
      this.quests.set(quests);
      this.profiles.set(profiles);
      this.requests.set(requests);
    } catch {
      this.error.set(true);
    } finally {
      this.loading.set(false);
    }
  }
}
