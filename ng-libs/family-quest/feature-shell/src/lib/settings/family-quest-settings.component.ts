import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import {
  DisplayPreferencesService,
  THEME_PREFERENCES,
  type ArtStyle,
  type ThemePreference,
} from '../preferences/display-preferences.service';

interface ArtStyleOption {
  readonly value: ArtStyle;
  readonly label: string;
  readonly description: string;
}

@Component({
  selector: 'fq-settings',
  imports: [MatButtonModule, MatCardModule],
  template: `
    <section class="settings" aria-labelledby="settings-heading">
      <p class="eyebrow">Make it yours</p>
      <h1 id="settings-heading">Settings</h1>
      <p class="hint">
        Display preferences are stored only on this device. No private family
        data is cached or sent to a service.
      </p>

      <mat-card appearance="outlined">
        <mat-card-content>
          <fieldset>
            <legend>Theme</legend>
            <p class="field-hint">
              Follow your device or choose a light or dark appearance.
            </p>
            <div class="radio-grid">
              @for (theme of themeOptions; track theme) {
                <label class="option">
                  <input
                    type="radio"
                    name="theme"
                    [value]="theme"
                    [checked]="preferences.theme() === theme"
                    (change)="setTheme(theme)"
                  />
                  <span>{{ themeLabels[theme] }}</span>
                </label>
              }
            </div>
          </fieldset>

          <fieldset>
            <legend>Artwork style</legend>
            <p class="field-hint">
              Choose an artwork style independently from the light or dark
              theme.
            </p>
            <div class="radio-grid">
              @for (style of artStyles; track style.value) {
                <label class="option">
                  <input
                    type="radio"
                    name="artStyle"
                    [value]="style.value"
                    [checked]="preferences.artStyle() === style.value"
                    (change)="setArtStyle(style.value)"
                  />
                  <span>
                    <strong>{{ style.label }}</strong>
                    <small>{{ style.description }}</small>
                  </span>
                </label>
              }
            </div>
          </fieldset>

          <div
            class="preview"
            [attr.data-preview-theme]="preferences.resolvedTheme()"
            [attr.data-preview-style]="preferences.artStyle()"
          >
            <img
              class="preview-art"
              src="/art/hero-hearth.svg"
              alt="Live artwork style preview"
              width="72"
              height="54"
              loading="lazy"
            />
            <div>
              <h2>Preview</h2>
              <p>
                Theme: {{ preferences.resolvedTheme() }} · Artwork style:
                {{ preferences.artStyle() }}
              </p>
            </div>
          </div>
        </mat-card-content>
      </mat-card>
    </section>
  `,
  styles: `
    .settings {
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
    .field-hint,
    small {
      color: var(--mat-sys-on-surface-variant);
    }

    mat-card {
      min-width: 0;
      max-width: 100%;
      border-radius: var(--fq-radius, 12px);
      box-shadow: var(--fq-shadow-sm);
    }

    fieldset {
      margin: 0 0 1.25rem;
      padding: 0;
      border: 0;
    }

    legend {
      margin-bottom: 0.25rem;
      font-weight: 700;
    }

    .field-hint {
      margin-bottom: 0.5rem;
      font-size: 0.875rem;
    }

    .radio-grid {
      display: grid;
      gap: 0.6rem;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 10.5rem), 1fr));
    }

    .option {
      display: flex;
      align-items: start;
      gap: 0.5rem;
      min-height: 44px;
      padding: 0.65rem 0.75rem;
      border: var(--fq-border-width, 1px) var(--fq-border-style, solid)
        var(--mat-sys-outline-variant);
      border-radius: var(--fq-radius, 8px);
      background: var(--fq-surface-card, var(--mat-sys-surface));
      cursor: pointer;
    }

    .option:has(input:checked) {
      border-color: var(--mat-sys-primary);
      background: var(--mat-sys-secondary-container);
      color: var(--mat-sys-on-secondary-container);
    }

    .option input {
      width: 1.25rem;
      height: 1.25rem;
      flex-shrink: 0;
      margin: 0.1rem 0 0;
    }

    .option span {
      display: grid;
      gap: 0.15rem;
    }

    .preview {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.9rem;
      padding: 1rem;
      border: var(--fq-border-width, 1px) var(--fq-border-style, solid)
        var(--mat-sys-outline-variant);
      border-radius: var(--fq-radius, 12px);
      background: var(--mat-sys-surface-container-high);
    }

    .preview-art {
      width: 4.5rem;
      height: auto;
      flex-shrink: 0;
      border-radius: var(--fq-radius, 8px);
    }

    .preview p {
      margin-bottom: 0;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FamilyQuestSettingsComponent {
  protected readonly preferences = inject(DisplayPreferencesService);
  protected readonly themeOptions = THEME_PREFERENCES;
  protected readonly themeLabels: Readonly<Record<ThemePreference, string>> = {
    system: 'System',
    light: 'Light',
    dark: 'Dark',
  };
  protected readonly artStyles: readonly ArtStyleOption[] = [
    {
      value: 'rpg',
      label: 'RPG',
      description: 'Classic storybook borders and serif display type.',
    },
    {
      value: 'cartoon',
      label: 'Cartoon',
      description: 'Rounded shapes with playful, friendly spacing.',
    },
    {
      value: 'pixel',
      label: 'Pixel',
      description: 'Crisp corners and monospace retro-inspired type.',
    },
  ];

  setTheme(theme: ThemePreference): void {
    this.preferences.setTheme(theme);
  }

  setArtStyle(artStyle: ArtStyle): void {
    this.preferences.setArtStyle(artStyle);
  }
}
