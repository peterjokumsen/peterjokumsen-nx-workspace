import { ChangeDetectionStrategy, Component } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatToolbarModule } from '@angular/material/toolbar';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';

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
    <div class="shell">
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
        </nav>
      </mat-toolbar>
      <main class="content">
        <router-outlet />
      </main>
    </div>
  `,
  styles: `
    :host {
      display: block;
      min-height: 100dvh;
      background: var(--mat-sys-surface-container-low, #fef7ff);
      color: var(--mat-sys-on-surface, #1d1b20);
    }

    .shell {
      display: flex;
      min-height: 100dvh;
      flex-direction: column;
    }

    .toolbar {
      height: auto;
      min-height: 4rem;
      flex-wrap: wrap;
      gap: 0.5rem 1rem;
      padding: 0.5rem 1rem;
      background: var(--mat-sys-primary, #4f378b);
      color: var(--mat-sys-on-primary, #ffffff);
    }

    .brand {
      font-size: 1.25rem;
      font-weight: 700;
      letter-spacing: 0.02em;
    }

    .nav {
      display: flex;
      gap: 0.25rem;
      margin-left: auto;
    }

    .active {
      text-decoration: underline;
      text-underline-offset: 0.25rem;
    }

    .content {
      box-sizing: border-box;
      width: min(100%, 48rem);
      flex: 1;
      margin: 0 auto;
      padding: 1rem;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FamilyQuestShellComponent {}
