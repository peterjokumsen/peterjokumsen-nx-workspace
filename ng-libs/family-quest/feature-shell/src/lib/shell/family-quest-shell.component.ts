import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { DisplayPreferencesService } from '../preferences/display-preferences.service';

@Component({
  selector: 'fq-shell',
  imports: [RouterLink, RouterLinkActive, RouterOutlet],
  template: `
    <div
      class="shell"
      [attr.data-theme]="preferences.resolvedTheme()"
      [attr.data-art-style]="preferences.artStyle()"
    >
      <a class="skip-link" href="#main-content">Skip to main content</a>

      <header class="mobile-header">
        <span class="brand">Family Quest</span>
        <span class="style-chip">{{ preferences.artStyle() }}</span>
      </header>

      <aside class="sidebar" aria-label="Workspace navigation">
        <div class="sidebar-brand">
          <span class="brand">Family Quest</span>
          <p class="brand-subtitle">Cozy Guild Board</p>
        </div>

        <nav aria-label="Primary" class="nav">
          <a
            class="nav-link"
            routerLink="/home"
            routerLinkActive="active"
            ariaCurrentWhenActive="page"
          >
            <svg
              class="nav-icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              aria-hidden="true"
            >
              <path
                d="M3 10.5L12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"
              />
            </svg>
            <span>Home</span>
          </a>
          <a
            class="nav-link"
            routerLink="/quests"
            routerLinkActive="active"
            ariaCurrentWhenActive="page"
          >
            <svg
              class="nav-icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              aria-hidden="true"
            >
              <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />
            </svg>
            <span>Quests</span>
          </a>
          <a
            class="nav-link"
            routerLink="/guild"
            routerLinkActive="active"
            ariaCurrentWhenActive="page"
          >
            <svg
              class="nav-icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              aria-hidden="true"
            >
              <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
              <circle cx="9" cy="7" r="4" />
              <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
              <path d="M16 3.13a4 4 0 0 1 0 7.75" />
            </svg>
            <span>Guild</span>
          </a>
          <a
            class="nav-link"
            routerLink="/settings"
            routerLinkActive="active"
            ariaCurrentWhenActive="page"
          >
            <svg
              class="nav-icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="3" />
              <path
                d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.77 1.02 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"
              />
            </svg>
            <span>Settings</span>
          </a>
        </nav>
      </aside>

      <main id="main-content" class="content" tabindex="-1">
        <router-outlet />
      </main>
    </div>
  `,
  styles: `
    :host {
      display: block;
      min-height: 100dvh;
      background: var(--mat-sys-surface-container-low);
      color: var(--mat-sys-on-surface);
    }

    .shell {
      display: grid;
      min-height: 100dvh;
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: auto minmax(0, 1fr);
    }

    .skip-link {
      position: fixed;
      z-index: 40;
      top: -100%;
      left: 0.75rem;
      padding: 0.75rem 1rem;
      border-radius: 0 0 var(--fq-radius, 12px) var(--fq-radius, 12px);
      background: var(--fq-nav-active-bg, #4f378b);
      color: var(--fq-nav-active-ink, #ffffff);
      font-weight: 700;
      text-decoration: none;
    }

    .skip-link:focus {
      top: 0;
    }

    .mobile-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      padding: 0.85rem 1rem;
      background: var(--fq-surface-nav, #f7f2fb);
      color: var(--fq-nav-ink, #2b2140);
      border-bottom: var(--fq-border-width, 1px) var(--fq-border-style, solid)
        var(--mat-sys-outline-variant);
    }

    .brand {
      font-family: var(--fq-font-display, inherit);
      font-size: 1.25rem;
      font-weight: 800;
      letter-spacing: var(--fq-title-spacing, 0.02em);
    }

    .style-chip {
      padding: 0.2rem 0.65rem;
      border-radius: 999px;
      background: var(--mat-sys-secondary-container);
      color: var(--mat-sys-on-secondary-container);
      font-size: 0.75rem;
      font-weight: 700;
      text-transform: uppercase;
    }

    .sidebar-brand {
      display: none;
    }

    .brand-subtitle {
      margin: 0.25rem 0 0;
      color: var(--mat-sys-on-surface-variant);
      font-size: 0.875rem;
    }

    .sidebar {
      position: fixed;
      z-index: 30;
      right: 0;
      bottom: 0;
      left: 0;
      background: var(--fq-surface-nav, #f7f2fb);
      color: var(--fq-nav-ink, #2b2140);
      border-top: var(--fq-border-width, 1px) var(--fq-border-style, solid)
        var(--mat-sys-outline-variant);
      padding: 0.35rem 0.5rem calc(0.35rem + env(safe-area-inset-bottom, 0px));
      box-shadow: var(--fq-shadow-md);
    }

    .nav {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 0.25rem;
    }

    .nav-link {
      display: flex;
      min-height: 48px;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 0.2rem;
      padding: 0.35rem 0.25rem;
      border-radius: var(--fq-radius, 12px);
      color: var(--fq-nav-ink, #2b2140);
      font-size: 0.75rem;
      font-weight: 600;
      text-decoration: none;
    }

    .nav-link:hover {
      background: var(--mat-sys-surface-container-high);
    }

    .nav-link.active {
      background: var(--fq-nav-active-bg, #4f378b);
      color: var(--fq-nav-active-ink, #ffffff);
      font-weight: 700;
    }

    .nav-icon {
      width: 1.25rem;
      height: 1.25rem;
      flex-shrink: 0;
    }

    .content {
      box-sizing: border-box;
      width: min(100%, 60rem);
      min-width: 0;
      margin: 0 auto;
      padding: 1rem 1rem calc(5.75rem + env(safe-area-inset-bottom, 0px));
    }

    @media (min-width: 48rem) {
      .shell {
        grid-template-columns: 15rem minmax(0, 1fr);
        grid-template-rows: minmax(0, 1fr);
      }

      .mobile-header {
        display: none;
      }

      .sidebar {
        position: sticky;
        top: 0;
        align-self: start;
        height: 100dvh;
        display: flex;
        flex-direction: column;
        gap: 1.5rem;
        padding: 1.5rem 1rem;
        border-top: none;
        border-right: var(--fq-border-width, 1px) var(--fq-border-style, solid)
          var(--mat-sys-outline-variant);
        box-shadow: none;
      }

      .sidebar-brand {
        display: block;
        padding: 0 0.5rem;
      }

      .nav {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
      }

      .nav-link {
        flex-direction: row;
        justify-content: flex-start;
        gap: 0.75rem;
        padding: 0.75rem 1rem;
        font-size: 0.95rem;
      }

      .content {
        padding: 1.75rem 2rem;
      }
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FamilyQuestShellComponent {
  protected readonly preferences = inject(DisplayPreferencesService);
}
