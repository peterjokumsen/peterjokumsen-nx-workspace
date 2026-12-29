import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  inject,
  signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import {
  FAMILY_QUEST_REPOSITORY,
  SYNTHETIC_PREVIEW_ACTOR,
  formatRecordedTimestamp,
  type GuildProfile,
  type QuestRepository,
  type RequestSummary,
} from '@peterjokumsen/family-quest/data-access';

@Component({
  selector: 'fq-guild',
  imports: [MatButtonModule, MatCardModule],
  template: `
    <section class="guild" aria-labelledby="guild-heading">
      <header class="section-banner fq-section-banner">
        <img
          class="banner-art fq-banner-art"
          src="/art/guild-banner.svg"
          alt="Guild shield and stars emblem"
          width="72"
          height="72"
          loading="lazy"
        />
        <div class="banner-copy fq-banner-copy">
          <p class="eyebrow fq-eyebrow">Your company</p>
          <h1 id="guild-heading">Guild</h1>
          <p class="hint fq-hint">
            Canonical guild profiles are read-only. Profile changes are
            submitted as requests for manual processing by ChatGPT and update
            after a refresh.
          </p>
        </div>
      </header>

      <div class="toolbar">
        <button
          mat-stroked-button
          type="button"
          [disabled]="loading()"
          (click)="retry()"
        >
          {{ loading() ? 'Refreshing...' : 'Refresh guild' }}
        </button>
      </div>

      @if (loading()) {
        <p class="fq-state" role="status">Loading guild profiles...</p>
      } @else if (error()) {
        <p class="fq-state error" role="alert">
          Unable to load guild profiles right now.
        </p>
        <button mat-stroked-button type="button" (click)="retry()">
          Try again
        </button>
      } @else {
        @if (saveMessage()) {
          <p class="fq-state success" role="status" aria-live="polite">
            {{ saveMessage() }}
          </p>
        }
        @if (saveError()) {
          <p class="fq-state error" role="alert">{{ saveError() }}</p>
        }
        @if (profiles().length === 0) {
          <p class="fq-state">No guild members yet.</p>
        } @else {
          <ul class="profile-list" aria-label="Guild members">
            @for (profile of profiles(); track profile.member.id) {
              <li>
                <mat-card appearance="outlined" class="fq-card">
                  <mat-card-content>
                    <div class="profile-heading">
                      <div class="profile-identity">
                        <img
                          class="avatar-badge"
                          src="/art/guild-banner.svg"
                          alt=""
                          width="40"
                          height="40"
                          aria-hidden="true"
                          loading="lazy"
                        />
                        <div>
                          <h2>{{ profile.member.displayName }}</h2>
                          <p class="profile-title">{{ profile.title }}</p>
                        </div>
                      </div>
                      <span class="role">{{ profile.member.role }}</span>
                    </div>
                    <p class="meta">
                      Status:
                      <span
                        class="status"
                        [attr.data-status]="profile.member.status"
                        >{{ profile.member.status }}</span
                      >
                    </p>
                    @if (profile.character) {
                      <p>
                        Character: {{ profile.character.name }} ({{
                          profile.character.title ?? 'Guild Member'
                        }})
                      </p>
                      @if (profile.character.updatedAt) {
                        <p class="meta">
                          Character updated:
                          {{ formatTimestamp(profile.character.updatedAt) }}
                        </p>
                      }
                    } @else {
                      <p>No character linked yet.</p>
                    }
                    @if (pendingRequest(profile.member.id); as pending) {
                      <p class="pending" role="status">
                        Pending request: {{ pending.type }}
                      </p>
                    }
                    @if (failedRequest(profile.member.id); as failed) {
                      <p class="fq-state error" role="alert">
                        Request failed:
                        {{ failed.errorSummary ?? 'unspecified error' }}
                      </p>
                    }
                    @if (profile.member.id === previewMemberId) {
                      @if (isEditing(profile.member.id)) {
                        <form
                          class="profile-form"
                          aria-label="Request guild profile update"
                          (submit)="onSubmit($event)"
                        >
                          <label for="profile-display-name">Display name</label>
                          <input
                            id="profile-display-name"
                            name="displayName"
                            type="text"
                            autocomplete="nickname"
                            [maxLength]="80"
                            required
                            [disabled]="
                              pendingRequest(profile.member.id) !== null
                            "
                            [value]="draftDisplayName()"
                            (input)="onDisplayNameInput($event)"
                          />
                          <label for="profile-title">Guild title</label>
                          <input
                            id="profile-title"
                            name="title"
                            type="text"
                            [maxLength]="60"
                            required
                            [disabled]="
                              pendingRequest(profile.member.id) !== null
                            "
                            [value]="draftTitle()"
                            (input)="onTitleInput($event)"
                          />
                          <div class="form-actions">
                            <button
                              mat-flat-button
                              type="submit"
                              [disabled]="
                                saving() ||
                                pendingRequest(profile.member.id) !== null ||
                                draftDisplayName().trim().length === 0 ||
                                draftTitle().trim().length === 0
                              "
                            >
                              {{
                                saving()
                                  ? 'Submitting...'
                                  : 'Request profile update'
                              }}
                            </button>
                            <button
                              mat-stroked-button
                              type="button"
                              [disabled]="saving()"
                              (click)="cancelEdit()"
                            >
                              Cancel
                            </button>
                          </div>
                        </form>
                      } @else {
                        <button
                          mat-stroked-button
                          type="button"
                          [disabled]="
                            saving() ||
                            pendingRequest(profile.member.id) !== null
                          "
                          (click)="startEdit(profile)"
                        >
                          Edit profile
                        </button>
                      }
                    }
                  </mat-card-content>
                </mat-card>
              </li>
            }
          </ul>
        }
      }
    </section>
  `,
  styles: `
    .guild {
      display: grid;
      gap: var(--fq-space-4, 1rem);
    }

    h1,
    h2,
    p {
      margin-top: 0;
    }

    h1,
    h2 {
      font-family: var(--fq-font-display, inherit);
      letter-spacing: var(--fq-title-spacing, normal);
    }

    .meta,
    .profile-title {
      color: var(--mat-sys-on-surface-variant);
    }

    .toolbar,
    .form-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
    }

    .profile-list {
      display: grid;
      gap: 0.75rem;
      margin: 0;
      padding: 0;
      list-style: none;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
    }

    .profile-heading {
      display: flex;
      align-items: start;
      justify-content: space-between;
      gap: 0.75rem;
    }

    .profile-identity {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      min-width: 0;
    }

    .profile-identity > div {
      min-width: 0;
    }

    .avatar-badge {
      width: 2.5rem;
      height: 2.5rem;
      flex-shrink: 0;
      border-radius: 50%;
      border: var(--fq-border-width, 1px) var(--fq-border-style, solid)
        var(--mat-sys-outline-variant);
    }

    .role,
    .status {
      display: inline-block;
      padding: 0.125rem 0.5rem;
      border-radius: 999px;
      font-size: 0.75rem;
      font-weight: 700;
      text-transform: uppercase;
    }

    .role {
      background: var(--mat-sys-secondary-container);
      color: var(--mat-sys-on-secondary-container);
    }

    .status {
      background: var(--fq-status-done-bg, #dff4e7);
      color: var(--fq-status-done-ink, #13542d);
    }

    .status[data-status='revoked'] {
      background: var(--fq-status-warn-bg, #fde8e8);
      color: var(--fq-status-warn-ink, #8b1e1e);
    }

    mat-card {
      height: 100%;
      border-color: var(--mat-sys-outline-variant);
    }

    .profile-form {
      display: grid;
      min-width: 0;
      max-width: 100%;
      gap: 0.4rem;
      margin-top: 0.75rem;
    }

    .profile-form input {
      width: 100%;
      min-width: 0;
      max-width: 100%;
      min-height: 44px;
      box-sizing: border-box;
      padding: 0.5rem 0.75rem;
      border: 1px solid var(--mat-sys-outline);
      border-radius: var(--fq-radius, 8px);
      background: var(--mat-sys-surface);
      color: var(--mat-sys-on-surface);
      font: inherit;
    }

    button {
      min-height: 44px;
    }

    .pending {
      display: inline-block;
      padding: 0.35rem 0.65rem;
      border-radius: var(--fq-radius, 8px);
      background: var(--fq-status-progress-bg, #fef0d5);
      color: var(--fq-status-progress-ink, #6a3d00);
      font-weight: 700;
    }

    .success {
      color: var(--mat-sys-primary);
    }

    .error {
      color: var(--mat-sys-error);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FamilyQuestGuildComponent implements OnInit {
  private readonly repository = inject<QuestRepository>(
    FAMILY_QUEST_REPOSITORY,
  );
  private updateSequence = 0;

  protected readonly previewMemberId = SYNTHETIC_PREVIEW_ACTOR.memberId;
  protected readonly formatTimestamp = formatRecordedTimestamp;
  readonly profiles = signal<readonly GuildProfile[]>([]);
  readonly requests = signal<readonly RequestSummary[]>([]);
  readonly loading = signal(true);
  readonly error = signal(false);
  readonly editingProfile = signal<GuildProfile | null>(null);
  readonly draftDisplayName = signal('');
  readonly draftTitle = signal('');
  readonly saving = signal(false);
  readonly saveMessage = signal<string | null>(null);
  readonly saveError = signal<string | null>(null);

  ngOnInit(): void {
    void this.loadProfiles();
  }

  retry(): void {
    void this.loadProfiles();
  }

  pendingRequest(memberId: string): RequestSummary | null {
    return (
      this.requests().find(
        (request) =>
          request.targetEntityId === memberId &&
          (request.status === 'pending' || request.status === 'processing'),
      ) ?? null
    );
  }

  failedRequest(memberId: string): RequestSummary | null {
    return (
      this.requests().find(
        (request) =>
          request.targetEntityId === memberId && request.status === 'failed',
      ) ?? null
    );
  }

  startEdit(profile: GuildProfile): void {
    if (this.pendingRequest(profile.member.id) !== null) {
      return;
    }
    this.editingProfile.set(profile);
    this.draftDisplayName.set(profile.member.displayName);
    this.draftTitle.set(profile.title);
    this.saveError.set(null);
    this.saveMessage.set(null);
  }

  cancelEdit(): void {
    this.editingProfile.set(null);
    this.saveError.set(null);
  }

  isEditing(memberId: string): boolean {
    return this.editingProfile()?.member.id === memberId;
  }

  onDisplayNameInput(event: Event): void {
    this.draftDisplayName.set((event.target as HTMLInputElement).value);
  }

  onTitleInput(event: Event): void {
    this.draftTitle.set((event.target as HTMLInputElement).value);
  }

  onSubmit(event: Event): void {
    event.preventDefault();
    void this.saveProfile();
  }

  async saveProfile(): Promise<void> {
    const profile = this.editingProfile();
    if (profile === null || this.saving()) {
      return;
    }
    if (this.pendingRequest(profile.member.id) !== null) {
      return;
    }
    this.saving.set(true);
    this.saveError.set(null);
    this.saveMessage.set(null);
    this.updateSequence += 1;
    const idempotencyKey = `profile-update-${profile.member.id}-${this.updateSequence}`;
    try {
      await this.repository.submitRequest({
        idempotencyKey,
        type: 'profile.edit',
        targetEntityId: profile.member.id,
        payload: {
          displayName: this.draftDisplayName(),
          title: this.draftTitle(),
        },
      });
      this.editingProfile.set(null);
      this.saveMessage.set(
        'Profile request submitted (pending). Canonical profiles stay unchanged until ChatGPT processes it and you refresh.',
      );
      await this.loadProfiles();
    } catch {
      this.saveError.set(
        'Unable to submit profile request right now. Please try again.',
      );
    } finally {
      this.saving.set(false);
    }
  }

  private async loadProfiles(): Promise<void> {
    this.loading.set(true);
    this.error.set(false);
    try {
      const [profiles, requests] = await Promise.all([
        this.repository.listGuildProfiles(),
        this.repository.listRequests(),
      ]);
      this.profiles.set(profiles);
      this.requests.set(requests);
    } catch {
      this.error.set(true);
    } finally {
      this.loading.set(false);
    }
  }
}
