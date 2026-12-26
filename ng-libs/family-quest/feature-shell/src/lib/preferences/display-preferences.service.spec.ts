import { TestBed } from '@angular/core/testing';
import {
  ART_STYLES,
  DISPLAY_PREFERENCES_STORAGE_KEY,
  DisplayPreferencesService,
  THEME_PREFERENCES,
  isArtStyle,
  isThemePreference,
  parseDisplayPreferences,
  type ThemePreference,
} from './display-preferences.service';

function resetDom() {
  window.localStorage.clear();
  const root = document.documentElement;
  root.removeAttribute('data-theme');
  root.removeAttribute('data-art-style');
  root.style.colorScheme = '';
}

describe('display preferences parsing', () => {
  it('parses valid values and falls back safely for invalid payloads', () => {
    expect(parseDisplayPreferences(null)).toEqual({
      theme: 'system',
      artStyle: 'rpg',
    });
    expect(parseDisplayPreferences('{broken')).toEqual({
      theme: 'system',
      artStyle: 'rpg',
    });
    for (const invalid of ['null', '[]', '"text"']) {
      expect(parseDisplayPreferences(invalid)).toEqual({
        theme: 'system',
        artStyle: 'rpg',
      });
    }
    expect(
      parseDisplayPreferences('{"theme":"dark","artStyle":"pixel"}'),
    ).toEqual({
      theme: 'dark',
      artStyle: 'pixel',
    });
    expect(
      parseDisplayPreferences('{"theme":"other","artStyle":"other"}'),
    ).toEqual({
      theme: 'system',
      artStyle: 'rpg',
    });
    expect(THEME_PREFERENCES).toEqual(['system', 'light', 'dark']);
    expect(ART_STYLES).toEqual(['rpg', 'cartoon', 'pixel']);
    expect(isThemePreference('dark')).toBe(true);
    expect(isThemePreference(42)).toBe(false);
    expect(isArtStyle('cartoon')).toBe(true);
    expect(isArtStyle(undefined)).toBe(false);
  });
});

describe('DisplayPreferencesService', () => {
  const originalMatchMedia = window.matchMedia;

  beforeEach(() => {
    resetDom();
    TestBed.configureTestingModule({});
  });

  afterEach(() => {
    window.matchMedia = originalMatchMedia;
    resetDom();
  });

  it('loads persisted preferences and applies theme/style attributes', () => {
    window.localStorage.setItem(
      DISPLAY_PREFERENCES_STORAGE_KEY,
      JSON.stringify({ theme: 'dark', artStyle: 'pixel' }),
    );
    const service = TestBed.inject(DisplayPreferencesService);
    expect(service.theme()).toBe('dark');
    expect(service.artStyle()).toBe('pixel');
    expect(service.resolvedTheme()).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.documentElement.getAttribute('data-art-style')).toBe(
      'pixel',
    );
    expect(document.documentElement.style.colorScheme).toBe('dark');

    service.setTheme('light');
    expect(service.resolvedTheme()).toBe('light');
    expect(document.documentElement.style.colorScheme).toBe('light');
    expect(
      JSON.parse(
        window.localStorage.getItem(DISPLAY_PREFERENCES_STORAGE_KEY) as string,
      ),
    ).toEqual({
      theme: 'light',
      artStyle: 'pixel',
    });

    service.setArtStyle('cartoon');
    expect(document.documentElement.getAttribute('data-art-style')).toBe(
      'cartoon',
    );
    expect(service.artStyle()).toBe('cartoon');
    expect(
      JSON.parse(
        window.localStorage.getItem(DISPLAY_PREFERENCES_STORAGE_KEY) as string,
      ),
    ).toEqual({
      theme: 'light',
      artStyle: 'cartoon',
    });

    service.setTheme('system');
    expect(service.resolvedTheme()).toBe('light');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
  });

  it('applies and reacts to system color-scheme preferences independently', () => {
    let listener: ((event: MediaQueryListEvent) => void) | undefined;
    const mediaQuery = {
      matches: true,
      addEventListener: jest.fn(
        (_event: string, callback: (event: MediaQueryListEvent) => void) => {
          listener = callback;
        },
      ),
    } as unknown as MediaQueryList;
    window.matchMedia = jest.fn().mockReturnValue(mediaQuery);

    const service = TestBed.inject(DisplayPreferencesService);
    expect(service.resolvedTheme()).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.documentElement.getAttribute('data-art-style')).toBe('rpg');

    service.setTheme('light');
    expect(service.resolvedTheme()).toBe('light');
    listener?.({ matches: false } as MediaQueryListEvent);
    expect(service.theme()).toBe('light');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');

    service.setTheme('system' as ThemePreference);
    listener?.({ matches: true } as MediaQueryListEvent);
    expect(service.resolvedTheme()).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });

  it('works when matchMedia is unavailable', () => {
    window.matchMedia = undefined as unknown as typeof window.matchMedia;
    const service = TestBed.inject(DisplayPreferencesService);
    expect(service.theme()).toBe('system');
    expect(service.resolvedTheme()).toBe('light');
  });
});
