import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const APP_NAME = 'family-quest';
const EVIDENCE_ROOT = 'dist/e2e-evidence/family-quest';
const SCREENSHOTS_ROOT = `${EVIDENCE_ROOT}/screenshots`;
const REQUEST_STORAGE_KEY = 'family-quest.synthetic.requests';

type ResolvedTheme = 'light' | 'dark';
type ThemePreference = ResolvedTheme | 'system';
type ArtStyle = 'rpg' | 'cartoon' | 'pixel';

interface MatrixEntry {
  readonly viewport: {
    readonly name: string;
    readonly width: number;
    readonly height: number;
  };
  readonly device: string;
  readonly theme: ThemePreference;
  readonly artStyle: ArtStyle;
  readonly resolvedTheme: ResolvedTheme;
}

interface CoverageEntry {
  readonly platform: 'web';
  readonly app: string;
  readonly device: string;
  readonly state: string;
  readonly theme: ResolvedTheme;
}

const VIEWPORTS = {
  mobile: { name: 'mobile', width: 390, height: 844 },
  tablet: { name: 'tablet', width: 768, height: 1024 },
  desktop: { name: 'desktop', width: 1280, height: 800 },
  narrow: { name: 'narrow', width: 320, height: 720 },
} as const;

const MATRIX: readonly MatrixEntry[] = [
  {
    viewport: VIEWPORTS.mobile,
    device: 'mobile-chrome',
    theme: 'light',
    artStyle: 'rpg',
    resolvedTheme: 'light',
  },
  {
    viewport: VIEWPORTS.mobile,
    device: 'mobile-chrome',
    theme: 'dark',
    artStyle: 'pixel',
    resolvedTheme: 'dark',
  },
  {
    viewport: VIEWPORTS.mobile,
    device: 'mobile-chrome',
    theme: 'system',
    artStyle: 'cartoon',
    resolvedTheme: 'dark',
  },
  {
    viewport: VIEWPORTS.tablet,
    device: 'tablet-chrome',
    theme: 'light',
    artStyle: 'cartoon',
    resolvedTheme: 'light',
  },
  {
    viewport: VIEWPORTS.desktop,
    device: 'desktop-chrome',
    theme: 'light',
    artStyle: 'rpg',
    resolvedTheme: 'light',
  },
  {
    viewport: VIEWPORTS.desktop,
    device: 'desktop-chrome',
    theme: 'dark',
    artStyle: 'rpg',
    resolvedTheme: 'dark',
  },
  {
    viewport: VIEWPORTS.narrow,
    device: 'narrow-chrome',
    theme: 'light',
    artStyle: 'rpg',
    resolvedTheme: 'light',
  },
];

const ROUTES = [
  {
    path: '/home',
    name: 'home',
    heading: 'Cozy adventures for the whole guild',
  },
  { path: '/quests', name: 'quests', heading: 'Quests' },
  { path: '/guild', name: 'guild', heading: 'Guild' },
  { path: '/settings', name: 'settings', heading: 'Settings' },
] as const;

const SEEDED_REQUESTS = [
  {
    id: 'request-baseline-failed',
    type: 'quest.dispute',
    payload: {},
    requesterId: 'member-robin',
    requestedAt: '2026-01-01T00:00:00.000Z',
    targetEntityId: 'quest-library-map',
    status: 'failed',
    resultReferences: null,
    errorSummary: 'Stale target',
    idempotencyKey: 'baseline-failed',
  },
  {
    id: 'request-baseline-processing',
    type: 'quest.complete',
    payload: {},
    requesterId: 'member-robin',
    requestedAt: '2026-01-01T00:00:00.000Z',
    targetEntityId: 'quest-picnic-meadow',
    status: 'processing',
    resultReferences: null,
    idempotencyKey: 'baseline-processing',
  },
  {
    id: 'request-baseline-pending',
    type: 'quest.start',
    payload: {},
    requesterId: 'member-robin',
    requestedAt: '2026-01-01T00:00:00.000Z',
    targetEntityId: 'quest-lantern-hollow',
    status: 'pending',
    resultReferences: null,
    idempotencyKey: 'baseline-pending',
  },
] as const;

const evidenceDir = resolve(process.cwd(), '../../', EVIDENCE_ROOT);
const expectedCoverage: CoverageEntry[] = [];

async function stabilizePage(
  page: Page,
  colorScheme: ResolvedTheme = 'light',
): Promise<void> {
  await page.emulateMedia({
    reducedMotion: 'reduce',
    colorScheme,
  });
  await page.addStyleTag({
    content: `
      *, *::before, *::after {
        animation-duration: 0s !important;
        animation-delay: 0s !important;
        transition-duration: 0s !important;
        transition-delay: 0s !important;
        caret-color: transparent !important;
      }
    `,
  });
}

async function applyPreferences(
  page: Page,
  theme: ThemePreference,
  artStyle: ArtStyle,
): Promise<void> {
  await page.evaluate(
    ({ selectedTheme, selectedArtStyle }) => {
      window.localStorage.setItem(
        'family-quest.display-preferences',
        JSON.stringify({ theme: selectedTheme, artStyle: selectedArtStyle }),
      );
    },
    { selectedTheme: theme, selectedArtStyle: artStyle },
  );
}

async function captureScreenshot(
  page: Page,
  device: string,
  state: string,
  theme: ResolvedTheme = 'light',
): Promise<string> {
  await stabilizePage(page, theme);
  const targetPath = join(
    evidenceDir,
    'screenshots',
    APP_NAME,
    device,
    `${state}.png`,
  );
  mkdirSync(dirname(targetPath), { recursive: true });
  await page.screenshot({ path: targetPath, fullPage: true });
  expectedCoverage.push({
    platform: 'web',
    app: APP_NAME,
    device,
    state,
    theme,
  });
  return `${APP_NAME}/${device}/${state}.png`;
}

async function expectNoPageOverflow(page: Page): Promise<void> {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
}

async function expectAccessibleTouchTargets(page: Page): Promise<void> {
  const targets = page.locator('nav a, main button, main a[href]');
  const count = await targets.count();
  for (let index = 0; index < count; index += 1) {
    const target = targets.nth(index);
    if (!(await target.isVisible())) {
      continue;
    }
    const box = await target.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  }
}

test.describe('Family Quest deterministic visual baseline', () => {
  test('captures all routes across viewports, themes, art styles, and key states', async ({
    page,
  }) => {
    rmSync(join(evidenceDir, 'screenshots'), { recursive: true, force: true });
    mkdirSync(evidenceDir, { recursive: true });
    expectedCoverage.length = 0;

    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await page.goto('/home');

    // 1. Bounded viewport/theme/art-style matrix across every implemented route.
    for (const entry of MATRIX) {
      await page.setViewportSize({
        width: entry.viewport.width,
        height: entry.viewport.height,
      });
      await page.emulateMedia({ colorScheme: entry.resolvedTheme });
      await applyPreferences(page, entry.theme, entry.artStyle);

      for (const route of ROUTES) {
        await page.goto(route.path);
        await expect(
          page.getByRole('heading', { name: route.heading }),
        ).toBeVisible();
        await expect(page.locator('html')).toHaveAttribute(
          'data-theme',
          entry.resolvedTheme,
        );
        await expect(page.locator('html')).toHaveAttribute(
          'data-art-style',
          entry.artStyle,
        );

        const primaryNav = page.getByRole('navigation', { name: 'Primary' });
        await expect(primaryNav.locator('[aria-current="page"]')).toHaveCount(
          1,
        );
        await expectNoPageOverflow(page);
        await expectAccessibleTouchTargets(page);

        const state = `${route.name}-${entry.theme}-${entry.artStyle}`;
        await captureScreenshot(page, entry.device, state, entry.resolvedTheme);
      }
    }

    // 2. Navigation, SPA reload/direct links, skip link and unknown route.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: 'light' });
    await applyPreferences(page, 'light', 'rpg');
    await page.goto('/home');
    const skipLink = page.getByRole('link', { name: 'Skip to main content' });
    await expect(skipLink).toHaveAttribute('href', '#main-content');
    await page.keyboard.press('Tab');
    await expect(skipLink).toBeFocused();

    const primaryNav = page.getByRole('navigation', { name: 'Primary' });
    await primaryNav.getByRole('link', { name: 'Quests', exact: true }).click();
    await expect(page).toHaveURL(/\/quests$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/home$/);
    await page.goForward();
    await expect(page).toHaveURL(/\/quests$/);
    await page.reload();
    await expect(page).toHaveURL(/\/quests$/);
    await expect(page.getByRole('heading', { name: 'Quests' })).toBeVisible();

    await page.evaluate(
      (key) => window.localStorage.removeItem(key),
      REQUEST_STORAGE_KEY,
    );
    await page.reload();

    // 3. Quests request state with canonical data unchanged.
    await page.getByRole('button', { name: 'Start', exact: true }).click();
    await expect(page.getByText('Pending request: quest.start')).toBeVisible();
    await expect(page.getByText('Open', { exact: true })).toBeVisible();
    await captureScreenshot(page, 'mobile-chrome', 'quests-pending-request');

    await page.evaluate(
      ({ key, requests }) => {
        window.localStorage.setItem(key, JSON.stringify(requests));
      },
      { key: REQUEST_STORAGE_KEY, requests: SEEDED_REQUESTS },
    );
    await page.goto('/quests');
    await expect(
      page.getByText('Pending request: quest.complete'),
    ).toBeVisible();
    await expect(page.getByText('Request failed: Stale target')).toBeVisible();
    await expect(page.getByText('Request inbox')).toBeVisible();
    await captureScreenshot(page, 'mobile-chrome', 'quests-request-states');

    // 4. Guild profile editor, pending and failed request states.
    await primaryNav.getByRole('link', { name: 'Guild', exact: true }).click();
    await expect(page).toHaveURL(/\/guild$/);
    await page.getByRole('button', { name: 'Edit profile' }).click();
    await expect(
      page.getByRole('button', { name: 'Request profile update' }),
    ).toBeVisible();
    await captureScreenshot(page, 'mobile-chrome', 'guild-editor-open');

    await page.getByLabel('Display name').fill('Robin Baseline');
    await page.getByLabel('Guild title').fill('Story Guide');
    await page.getByRole('button', { name: 'Request profile update' }).click();
    await expect(page.getByText('Pending request: profile.edit')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Robin' })).toBeVisible();
    await captureScreenshot(page, 'mobile-chrome', 'guild-pending-request');

    await page.evaluate(
      ({ key, errorSummary }) => {
        window.localStorage.setItem(
          key,
          JSON.stringify([
            {
              id: 'request-baseline-profile-failed',
              type: 'profile.edit',
              payload: { displayName: 'Robin Baseline', title: 'Story Guide' },
              requesterId: 'member-robin',
              requestedAt: '2026-01-01T00:00:00.000Z',
              targetEntityId: 'member-robin',
              status: 'failed',
              resultReferences: null,
              errorSummary,
              idempotencyKey: 'baseline-profile-failed',
            },
          ]),
        );
      },
      { key: REQUEST_STORAGE_KEY, errorSummary: 'Profile stale' },
    );
    await page.goto('/guild');
    await expect(page.getByText('Request failed: Profile stale')).toBeVisible();
    await captureScreenshot(page, 'mobile-chrome', 'guild-failed-request');

    // 5. Settings preserve independent theme and artwork style selection.
    await page.goto('/settings');
    await page.getByRole('radio', { name: 'Dark', exact: true }).check();
    await page.getByRole('radio', { name: /Pixel/ }).check();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(page.locator('html')).toHaveAttribute(
      'data-art-style',
      'pixel',
    );
    await expect(page.locator('.preview')).toHaveAttribute(
      'data-preview-theme',
      'dark',
    );
    await expect(page.locator('.preview')).toHaveAttribute(
      'data-preview-style',
      'pixel',
    );

    // Unknown route fallback keeps the SPA navigation deterministic.
    await page.goto('/unknown-route');
    await expect(page).toHaveURL(/\/home$/);
    await expect(
      page.getByRole('heading', {
        name: 'Cozy adventures for the whole guild',
      }),
    ).toBeVisible();

    // Expected coverage for ci-reporting v0.4.1 uses the documented scenario shape.
    const keys = expectedCoverage.map(
      (entry) =>
        `${entry.platform}/${entry.app}/${entry.device}/${entry.state}`,
    );
    expect(new Set(keys).size).toBe(keys.length);
    writeFileSync(
      join(evidenceDir, 'expected-coverage.json'),
      `${JSON.stringify({ expected: expectedCoverage }, null, 2)}\n`,
    );

    expect(pageErrors).toEqual([]);
  });
});
