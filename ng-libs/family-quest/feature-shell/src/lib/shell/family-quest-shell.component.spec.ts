import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { FamilyQuestShellComponent } from './family-quest-shell.component';

describe('FamilyQuestShellComponent', () => {
  beforeEach(async () => {
    window.localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [FamilyQuestShellComponent],
      providers: [provideRouter([])],
    }).compileComponents();
  });

  it('renders responsive primary navigation for Home, Quests, Guild and Settings', () => {
    const fixture = TestBed.createComponent(FamilyQuestShellComponent);
    fixture.detectChanges();

    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('.brand')?.textContent).toContain(
      'Family Quest',
    );
    expect(element.querySelector('nav')?.getAttribute('aria-label')).toBe(
      'Primary',
    );
    const links = [...element.querySelectorAll('nav a')];
    expect(links).toHaveLength(4);
    expect(links.map((link) => link.textContent?.trim())).toEqual([
      'Home',
      'Quests',
      'Guild',
      'Settings',
    ]);
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/home',
      '/quests',
      '/guild',
      '/settings',
    ]);
    expect(element.querySelector('.skip-link')?.getAttribute('href')).toBe(
      '#main-content',
    );
    expect(element.querySelector('router-outlet')).toBeTruthy();
  });
});
