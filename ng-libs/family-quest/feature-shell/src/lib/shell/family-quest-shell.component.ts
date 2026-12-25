import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatToolbarModule } from '@angular/material/toolbar';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { DisplayPreferencesService } from '../preferences/display-preferences.service';

@Component({
  selector: 'fq-shell',
  imports: [
    MatButtonModule,
    MatToolbarModule,
    RouterLink,
    RouterLinkActive,
    RouterOutlet,
  ],
  template: `
    <div
      class="shell"
      [attr.data-theme]="preferences.resolvedTheme()"
      [attr.data-art-style]="preferences.artStyle()"
    >
      <a class="skip-link" href="#main-content">Skip to main content</a>
      <mat-toolbar class="toolbar">
        <span class="brand">Family Quest</span>
        <nav aria-label="Primary" class="nav">
          <a
            mat-button
            routerLink="/home"
            routerLinkActive="active"
            ariaCurrentWhenActive="page"
            >Home</a
          >
          <a
            mat-button
            routerLink="/quests"
            routerLinkActive="active"
            ariaCurrentWhenActive="page"
            >Quests</a
          >
          <a
            mat-button
            routerLink="/guild"
            routerLinkActive="active"
            ariaCurrentWhenActive="page"
            >Guild</a
          >
          <a
            mat-button
            routerLink="/settings"
            routerLinkActive="active"
            ariaCurrentWhenActive="page"
            >Settings</a
          >
        </nav>
      </mat-toolbar>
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
      display: flex;
      min-height: 100dvh;
      flex-direction: column;
    }

    .skip-link {
      position: absolute;
      z-index: 10;
      top: -100%;
      left: 0.5rem;
      padding: 0.75rem 1rem;
      border-radius: 0 0 var(--fq-radius, 12px) var(--fq-radius, 12px);
      background: var(--mat-sys-primary);
      color: var(--mat-sys-on-primary);
    }

    .skip-link:focus {
      top: 0;
    }

    .toolbar {
      height: auto;
      min-height: 4rem;
      flex-wrap: wrap;
      gap: 0.5rem 1rem;
      padding: 0.5rem 1rem;
      background: var(--mat-sys-primary);
      color: var(--mat-sys-on-primary);
      border-bottom: var(--fq-border-width, 1px) var(--fq-border-style, solid)
        var(--mat-sys-outline-variant);
    }

    .brand {
      font-family: var(--fq-font-display, inherit);
      font-size: 1.25rem;
      font-weight: 700;
      letter-spacing: var(--fq-title-spacing, 0.02em);
    }

    .nav {
      display: grid;
      width: 100%;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 0.25rem;
      margin-top: 0.25rem;
    }

    .nav a {
      min-height: 44px;
      justify-content: center;
      padding: 0.5rem 0.25rem;
    }

    .nav a.active {
      text-decoration: underline;
      text-underline-offset: 0.25rem;
    }

    .content {
      box-sizing: border-box;
      width: min(100%, 52rem);
      flex: 1;
      margin: 0 auto;
      padding: 1rem;
    }

    @media (min-width: 40rem) {
      .toolbar {
        flex-wrap: nowrap;
      }

      .nav {
        width: auto;
        grid-template-columns: none;
        grid-auto-flow: column;
        margin-top: 0;
        margin-left: auto;
      }

      .nav a {
        padding: 0.5rem 0.75rem;
      }
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FamilyQuestShellComponent {
  protected readonly preferences = inject(DisplayPreferencesService);
}
