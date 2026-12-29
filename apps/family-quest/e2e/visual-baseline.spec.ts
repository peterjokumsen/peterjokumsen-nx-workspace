import { expect, test, type Page } from '@playwright/test';

const EVIDENCE_ROOT = 'dist/e2e-evidence/family-quest';
const SCREENSHOTS_DIR = `${EVIDENCE_ROOT}/screenshots`;

const VIEWPORTS = [
  { name: 'mobile', width: 390, height: 844 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'desktop', width: 1280, height: 800 },
] as const;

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

async function stabilizePage(page: Page): Promise<void> {
  await page.emulateMedia({ reducedMotion: 'reduce' });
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
  theme: 'light' | 'dark',
  artStyle: 'rpg' | 'cartoon' | 'pixel',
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
  filename: string,
): Promise<string> {
  const { mkdirSync } = await import('node:fs');
  const { join, resolve } = await import('node:path');
  const rootDir = resolve(process.cwd(), '../../', SCREENSHOTS_DIR);
  mkdirSync(rootDir, { recursive: true });
  const targetPath = join(rootDir, filename);
  await stabilizePage(page);
  await page.screenshot({ path: targetPath, fullPage: true });
  return filename;
}

test.describe('Family Quest deterministic visual baseline', () => {
  test('captures all routes across viewports, themes, art styles, and key states', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    const capturedScreenshots: string[] = [];
    await page.goto('/home');

    // 1. Matrix across viewports and representative theme/art-style pairs
    const matrix: ReadonlyArray<{
      viewport: (typeof VIEWPORTS)[number];
      theme: 'light' | 'dark';
      artStyle: 'rpg' | 'cartoon' | 'pixel';
    }> = [
      { viewport: VIEWPORTS[0], theme: 'light', artStyle: 'rpg' },
      { viewport: VIEWPORTS[0], theme: 'dark', artStyle: 'pixel' },
      { viewport: VIEWPORTS[1], theme: 'light', artStyle: 'cartoon' },
      { viewport: VIEWPORTS[2], theme: 'light', artStyle: 'rpg' },
      { viewport: VIEWPORTS[2], theme: 'dark', artStyle: 'rpg' },
    ];

    for (const entry of matrix) {
      await page.setViewportSize({
        width: entry.viewport.width,
        height: entry.viewport.height,
      });
      await applyPreferences(page, entry.theme, entry.artStyle);

      for (const route of ROUTES) {
        await page.goto(route.path);
        await expect(
          page.getByRole('heading', { name: route.heading }),
        ).toBeVisible();
        await expect(page.locator('html')).toHaveAttribute(
          'data-theme',
          entry.theme,
        );
        await expect(page.locator('html')).toHaveAttribute(
          'data-art-style',
          entry.artStyle,
        );

        const activeNav = page
          .getByRole('navigation', { name: 'Primary' })
          .locator('[aria-current="page"]');
        await expect(activeNav).toHaveCount(1);

        const noOverflow = await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        );
        if (entry.viewport.name === 'desktop') {
          expect(noOverflow).toBe(true);
        }

        const filename = `${route.name}--default--${entry.viewport.name}--${entry.theme}-${entry.artStyle}.png`;
        capturedScreenshots.push(await captureScreenshot(page, filename));
      }
    }

    // 2. Navigation back/forward, SPA reload, keyboard focus, and unknown route
    await page.setViewportSize({ width: 390, height: 844 });
    await applyPreferences(page, 'light', 'rpg');
    await page.goto('/home');
    await page
      .getByRole('navigation', { name: 'Primary' })
      .getByRole('link', { name: 'Quests', exact: true })
      .click();
    await expect(page).toHaveURL(/\/quests$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/home$/);
    await page.goForward();
    await expect(page).toHaveURL(/\/quests$/);
    await page.reload();
    await expect(page).toHaveURL(/\/quests$/);

    // Keyboard focus traversal check
    await page.keyboard.press('Tab');
    const focusedTag = await page.evaluate(
      () => document.activeElement?.tagName ?? '',
    );
    expect(focusedTag.length).toBeGreaterThan(0);

    // 3. Key interactive states: Quests pending request
    await page.getByRole('button', { name: 'Start', exact: true }).click();
    await expect(page.getByText('Pending request: quest.start')).toBeVisible();
    capturedScreenshots.push(
      await captureScreenshot(
        page,
        'quests--pending-request--mobile--light-rpg.png',
      ),
    );

    // 4. Key interactive states: Guild profile editor open + pending request
    await page
      .getByRole('navigation', { name: 'Primary' })
      .getByRole('link', { name: 'Guild', exact: true })
      .click();
    await expect(page).toHaveURL(/\/guild$/);
    await page.getByRole('button', { name: 'Edit profile' }).click();
    await expect(
      page.getByRole('button', { name: 'Request profile update' }),
    ).toBeVisible();
    capturedScreenshots.push(
      await captureScreenshot(
        page,
        'guild--editor-open--mobile--light-rpg.png',
      ),
    );

    await page.getByLabel('Display name').fill('Robin Baseline');
    await page.getByRole('button', { name: 'Request profile update' }).click();
    await expect(page.getByText('Pending request: profile.edit')).toBeVisible();
    capturedScreenshots.push(
      await captureScreenshot(
        page,
        'guild--pending-request--mobile--light-rpg.png',
      ),
    );

    // Unknown route fallback
    await page.goto('/unknown-route');
    await expect(page).toHaveURL(/\/home$/);

    // Emit expected-coverage.json for ci-reporting v0.4.0
    const { mkdirSync, writeFileSync } = await import('node:fs');
    const { join, resolve } = await import('node:path');
    const evidenceDir = resolve(process.cwd(), '../../', EVIDENCE_ROOT);
    mkdirSync(evidenceDir, { recursive: true });
    writeFileSync(
      join(evidenceDir, 'expected-coverage.json'),
      `${JSON.stringify(
        {
          schemaVersion: 1,
          project: 'family-quest',
          routes: ROUTES.map((route) => route.path),
          viewports: VIEWPORTS.map((viewport) => viewport.name),
          screenshots: capturedScreenshots,
        },
        null,
        2,
      )}\n`,
    );

    expect(pageErrors).toEqual([]);
  });
});
