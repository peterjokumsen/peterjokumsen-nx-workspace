import { ChangeDetectionStrategy, Component } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { RouterLink } from '@angular/router';

@Component({
  selector: 'fq-home',
  imports: [MatButtonModule, MatCardModule, RouterLink],
  template: `
    <section class="home" aria-labelledby="home-heading">
      <p class="eyebrow">Family Quest</p>
      <h1 id="home-heading">Cozy adventures for the whole guild</h1>
      <p class="intro">
        Plan family quests, celebrate progress and keep every story together on
        a private, mobile-first board.
      </p>
      <mat-card appearance="outlined">
        <mat-card-content>
          <h2>Local preview shell</h2>
          <p>
            This preview runs on deterministic synthetic data. No private family
            records are loaded, saved or cached.
          </p>
        </mat-card-content>
      </mat-card>
      <a mat-flat-button routerLink="/quests">Browse sample quests</a>
    </section>
  `,
  styles: `
    .home {
      display: grid;
      gap: 1rem;
      justify-items: start;
    }

    .eyebrow {
      margin: 0;
      color: var(--mat-sys-primary, #4f378b);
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

    .intro {
      max-width: 36rem;
      line-height: 1.5;
    }

    mat-card {
      width: 100%;
      box-sizing: border-box;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FamilyQuestHomeComponent {}
