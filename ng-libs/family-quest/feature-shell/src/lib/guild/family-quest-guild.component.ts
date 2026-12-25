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
  RevisionConflictError,
  SYNTHETIC_PREVIEW_ACTOR,
  type GuildProfile,
  type QuestRepository,
} from '@peterjokumsen/family-quest/data-access';

@Component({
  selector: 'fq-guild',
  imports: [MatButtonModule, MatCardModule],
  template: `
    <section class="guild" aria-labelledby="guild-heading">
      <p class="eyebrow">Your company</p>
      <h1 id="guild-heading">Guild</h1>
      <p class="hint">
        Synthetic guild profiles only. Edit your own display name and guild
        title; no private family accounts are connected.
      </p>

      @if (loading()) {
        <p class="state" role="status">Loading guild profiles...</p>
      } @else if (error()) {
        <p class="state error" role="alert">
          Unable to load guild profiles right now.
        </p>
        <button mat-stroked-button type="button" (click)="retry()">
          Try again
        </button>
      } @else {
        @if (saveMessage()) {
          <p class="state success" role="status" aria-live="polite">
            {{ saveMessage() }}
          </p>
        }
        @if (saveError()) {
          <p class="state error" role="alert">{{ saveError() }}</p>
        }
        @if (profiles().length === 0) {
          <p class="state">No guild members yet.</p>
        } @else {
          <ul class="profile-list" aria-label="Guild members">
            @for (profile of profiles(); track profile.member.id) {
              <li>
                <mat-card appearance="outlined">
                  <mat-card-content>
                    <div class="profile-heading">
                      <div>
                        <h2>{{ profile.member.displayName }}</h2>
                        <p class="profile-title">{{ profile.title }}</p>
                      </div>
                      <span class="role">{{ profile.member.role }}</span>
                    </div>
                    <p class="meta">
                      Status: {{ profile.member.status }} · Revision
                      {{ profile.revision }}
                    </p>
                    @if (profile.character) {
                      <p>
                        Character: {{ profile.character.name }} ({{
                          profile.character.title
                        }})
                      </p>
                    } @else {
                      <p>No character linked yet.</p>
                    }
                    @if (profile.member.id === previewMemberId) {
                      @if (isEditing(profile.member.id)) {
                        <form
                          class="profile-form"
                          aria-label="Edit guild profile"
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
                            [value]="draftTitle()"
                            (input)="onTitleInput($event)"
                          />
                          <div class="form-actions">
                            <button
                              mat-flat-button
                              type="submit"
                              [disabled]="
                                saving() ||
                                draftDisplayName().trim().length === 0 ||
                                draftTitle().trim().length === 0
                              "
                            >
                              {{ saving() ? 'Saving...' : 'Save profile' }}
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
      gap: 1rem;
    }

    .eyebrow {
      margin: 0;
      color: var(--mat-sys-primary);
      font-size: 0.875rem;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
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

    .hint,
    .meta,
    .profile-title {
      color: var(--mat-sys-on-surface-variant);
    }

    .profile-list {
      display: grid;
      gap: 0.75rem;
      margin: 0;
      padding: 0;
      list-style: none;
      grid-template-columns: repeat(auto-fit, minmax(16rem, 1fr));
    }

    .profile-heading {
      display: flex;
      align-items: start;
      justify-content: space-between;
      gap: 0.75rem;
    }

    .role {
      padding: 0.125rem 0.5rem;
      border-radius: 999px;
      background: var(--mat-sys-secondary-container);
      color: var(--mat-sys-on-secondary-container);
      font-size: 0.75rem;
      font-weight: 700;
      text-transform: uppercase;
    }

    mat-card {
      border-radius: var(--fq-radius, 12px);
      border-color: var(--mat-sys-outline-variant);
    }

    .profile-form {
      display: grid;
      gap: 0.4rem;
      margin-top: 0.75rem;
    }

    .profile-form input {
      min-height: 44px;
      box-sizing: border-box;
      padding: 0.5rem 0.75rem;
      border: 1px solid var(--mat-sys-outline);
      border-radius: var(--fq-radius, 8px);
      background: var(--mat-sys-surface);
      color: var(--mat-sys-on-surface);
      font: inherit;
    }

    .form-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
      margin-top: 0.4rem;
    }

    button {
      min-height: 44px;
    }

    .state {
      margin: 0;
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
  readonly profiles = signal<readonly GuildProfile[]>([]);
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

  startEdit(profile: GuildProfile): void {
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
    if (profile === null) {
      return;
    }
    this.saving.set(true);
    this.saveError.set(null);
    this.saveMessage.set(null);
    this.updateSequence += 1;
    const idempotencyKey = `profile-update-${profile.revision}-${this.updateSequence}`;
    try {
      const updated = await this.repository.updateProfile({
        displayName: this.draftDisplayName(),
        title: this.draftTitle(),
        expectedRevision: profile.revision,
        idempotencyKey,
      });
      this.profiles.update((profiles) =>
        profiles.map((candidate) =>
          candidate.member.id === updated.member.id ? updated : candidate,
        ),
      );
      this.editingProfile.set(null);
      this.saveMessage.set('Profile saved.');
    } catch (error) {
      if (error instanceof RevisionConflictError) {
        this.saveError.set(
          'Profile changed in another session. Latest guild profiles reloaded.',
        );
        this.editingProfile.set(null);
        await this.loadProfiles();
      } else {
        this.saveError.set(
          'Unable to save profile right now. Please try again.',
        );
      }
    } finally {
      this.saving.set(false);
    }
  }

  private async loadProfiles(): Promise<void> {
    this.loading.set(true);
    this.error.set(false);
    try {
      this.profiles.set(await this.repository.listGuildProfiles());
    } catch {
      this.error.set(true);
    } finally {
      this.loading.set(false);
    }
  }
}
