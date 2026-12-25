import { Route } from '@angular/router';

export const appRoutes: Route[] = [
  {
    path: '',
    loadComponent: () =>
      import('@peterjokumsen/family-quest/feature-shell').then(
        (m) => m.FamilyQuestShellComponent,
      ),
    children: [
      {
        path: '',
        pathMatch: 'full',
        redirectTo: 'home',
      },
      {
        path: 'home',
        loadComponent: () =>
          import('@peterjokumsen/family-quest/feature-shell').then(
            (m) => m.FamilyQuestHomeComponent,
          ),
      },
      {
        path: 'quests',
        loadComponent: () =>
          import('@peterjokumsen/family-quest/feature-quests').then(
            (m) => m.FamilyQuestQuestsComponent,
          ),
      },
    ],
  },
  {
    path: '**',
    redirectTo: '',
  },
];
