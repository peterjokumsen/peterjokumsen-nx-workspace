import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { DisplayPreferencesService } from '../preferences/display-preferences.service';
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
    expect(
      element.querySelector('aside.sidebar')?.getAttribute('aria-label'),
    ).toBe('Workspace navigation');
    expect(
      element.querySelector('.mobile-header .style-chip')?.textContent,
    ).toBe('rpg');
    const icons = [...element.querySelectorAll('nav .nav-icon')];
    expect(icons).toHaveLength(4);
    expect(
      icons.every((icon) => icon.getAttribute('aria-hidden') === 'true'),
    ).toBe(true);
    expect(element.querySelector('router-outlet')).toBeTruthy();
  });

  it('applies display preferences to the shell and document root', () => {
    const fixture = TestBed.createComponent(FamilyQuestShellComponent);
    const preferences = TestBed.inject(DisplayPreferencesService);
    fixture.detectChanges();
    preferences.setTheme('dark');
    preferences.setArtStyle('pixel');
    fixture.detectChanges();

    const shell = fixture.nativeElement.querySelector('.shell') as HTMLElement;
    expect(shell.getAttribute('data-theme')).toBe('dark');
    expect(shell.getAttribute('data-art-style')).toBe('pixel');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.documentElement.getAttribute('data-art-style')).toBe(
      'pixel',
    );
  });
});
