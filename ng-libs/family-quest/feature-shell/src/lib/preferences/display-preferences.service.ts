import { DOCUMENT } from '@angular/common';
import { Injectable, computed, inject, signal } from '@angular/core';

export const THEME_PREFERENCES = ['system', 'light', 'dark'] as const;
export type ThemePreference = (typeof THEME_PREFERENCES)[number];
export const ART_STYLES = ['rpg', 'cartoon', 'pixel'] as const;
export type ArtStyle = (typeof ART_STYLES)[number];
export type ResolvedTheme = 'light' | 'dark';

export interface DisplayPreferencesState {
  readonly theme: ThemePreference;
  readonly artStyle: ArtStyle;
}

export const DISPLAY_PREFERENCES_STORAGE_KEY =
  'family-quest.display-preferences';

export function isThemePreference(value: unknown): value is ThemePreference {
  return (
    typeof value === 'string' &&
    THEME_PREFERENCES.includes(value as ThemePreference)
  );
}

export function isArtStyle(value: unknown): value is ArtStyle {
  return typeof value === 'string' && ART_STYLES.includes(value as ArtStyle);
}

export function parseDisplayPreferences(
  raw: string | null,
): DisplayPreferencesState {
  if (raw === null) {
    return { theme: 'system', artStyle: 'rpg' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return { theme: 'system', artStyle: 'rpg' };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { theme: 'system', artStyle: 'rpg' };
  }
  const record = parsed as Record<string, unknown>;
  return {
    theme: isThemePreference(record['theme']) ? record['theme'] : 'system',
    artStyle: isArtStyle(record['artStyle']) ? record['artStyle'] : 'rpg',
  };
}

@Injectable({ providedIn: 'root' })
export class DisplayPreferencesService {
  private readonly document = inject(DOCUMENT);
  private readonly systemDark = signal(false);
  private readonly mediaQuery: MediaQueryList | null;

  readonly theme = signal<ThemePreference>('system');
  readonly artStyle = signal<ArtStyle>('rpg');
  readonly resolvedTheme = computed<ResolvedTheme>(() => {
    const theme = this.theme();
    if (theme === 'system') {
      return this.systemDark() ? 'dark' : 'light';
    }
    return theme;
  });

  constructor() {
    const stored = parseDisplayPreferences(
      window.localStorage.getItem(DISPLAY_PREFERENCES_STORAGE_KEY),
    );
    this.theme.set(stored.theme);
    this.artStyle.set(stored.artStyle);
    this.mediaQuery =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)')
        : null;
    if (this.mediaQuery !== null) {
      this.systemDark.set(this.mediaQuery.matches);
      this.mediaQuery.addEventListener('change', (event) => {
        this.systemDark.set(event.matches);
        this.applyToDocument();
      });
    }
    this.applyToDocument();
  }

  setTheme(theme: ThemePreference): void {
    this.theme.set(theme);
    this.persist();
    this.applyToDocument();
  }

  setArtStyle(artStyle: ArtStyle): void {
    this.artStyle.set(artStyle);
    this.persist();
    this.applyToDocument();
  }

  private persist(): void {
    window.localStorage.setItem(
      DISPLAY_PREFERENCES_STORAGE_KEY,
      JSON.stringify({ theme: this.theme(), artStyle: this.artStyle() }),
    );
  }

  private applyToDocument(): void {
    const root = this.document.documentElement;
    const resolved = this.resolvedTheme();
    root.dataset['theme'] = resolved;
    root.dataset['artStyle'] = this.artStyle();
    root.style.colorScheme = resolved;
  }
}
