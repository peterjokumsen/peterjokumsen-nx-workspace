import { expect, test } from '@playwright/test';

test.use({ viewport: { width: 390, height: 844 } });

test('mobile journey: responsive navigation, guild profile edit and accessible preferences', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.goto('/');
  await expect(page).toHaveTitle('Family Quest');
  await expect(
    page.getByRole('heading', { name: 'Cozy adventures for the whole guild' }),
  ).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Active quests' }),
  ).toBeVisible();

  const primaryNav = page.getByRole('navigation', { name: 'Primary' });
  for (const label of ['Home', 'Quests', 'Guild', 'Settings']) {
    await expect(
      primaryNav.getByRole('link', { name: label, exact: true }),
    ).toBeVisible();
  }
  await expect(page.getByRole('link', { name: /journal/i })).toHaveCount(0);

  // Mobile touch targets meet the 44px minimum.
  const navLink = primaryNav.getByRole('link', { name: 'Quests', exact: true });
  const navBox = await navLink.boundingBox();
  expect(navBox?.height ?? 0).toBeGreaterThanOrEqual(44);

  await navLink.click();
  await expect(page).toHaveURL(/\/quests$/);
  // Direct route reload exercises SPA fallback for the deployed static shell.
  await page.reload();
  await expect(page).toHaveURL(/\/quests$/);
  await expect(page.getByRole('heading', { name: 'Quests' })).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'The Lantern of Ember Hollow' }),
  ).toBeVisible();
  await expect(page.getByText('Open', { exact: true })).toBeVisible();
  await expect(
    page.getByText('Updated: 2026-01-03 (date only)').first(),
  ).toBeVisible();

  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page.getByText('Pending request: quest.start')).toBeVisible();
  await expect(page.getByText('Request submitted (pending).')).toBeVisible();
  await expect(page.getByText('Open', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText('Pending request: quest.start')).toBeVisible();
  await expect(page.getByText('Request inbox')).toBeVisible();

  await primaryNav.getByRole('link', { name: 'Guild', exact: true }).click();
  await expect(page).toHaveURL(/\/guild$/);
  await expect(
    page.getByRole('heading', { name: 'Guild', exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Robin' })).toBeVisible();
  await expect(
    page.getByText('Character: Luna (Lantern Keeper)'),
  ).toBeVisible();

  await page.getByRole('button', { name: 'Edit profile' }).click();
  await page.getByLabel('Display name').fill('Robin E2E');
  await page.getByLabel('Guild title').fill('Story Guide');
  await page.getByRole('button', { name: 'Request profile update' }).click();
  await expect(
    page.getByText('Profile request submitted (pending).'),
  ).toBeVisible();
  await expect(page.getByText('Pending request: profile.edit')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Robin' })).toBeVisible();
  await page.reload();
  await expect(page.getByText('Pending request: profile.edit')).toBeVisible();

  await primaryNav.getByRole('link', { name: 'Settings', exact: true }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(
    page.getByRole('heading', { name: 'Settings', exact: true }),
  ).toBeVisible();

  const themeRadios = page.getByRole('radio', { name: 'Dark' });
  await page.getByRole('radio', { name: 'Dark', exact: true }).check();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('radio', { name: 'Light', exact: true }).check();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

  // Artwork style changes independently from the selected theme.
  for (const [label, value] of [
    ['RPG', 'rpg'],
    ['Cartoon', 'cartoon'],
    ['Pixel', 'pixel'],
  ] as const) {
    await page.getByRole('radio', { name: new RegExp(label) }).check();
    await expect(page.locator('html')).toHaveAttribute('data-art-style', value);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  }
  expect(themeRadios).toBeDefined();

  // Preferences persist locally across reloads; no private data involved.
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('html')).toHaveAttribute('data-art-style', 'pixel');
  await expect(
    page.getByRole('radio', { name: 'Light', exact: true }),
  ).toBeChecked();
  await expect(page.getByRole('radio', { name: /Pixel/ })).toBeChecked();

  // No dead Journal route: unknown paths resolve back to the home view.
  await page.goto('/journal');
  await expect(page).toHaveURL(/\/home$/);
  await expect(
    page.getByRole('heading', { name: 'Cozy adventures for the whole guild' }),
  ).toBeVisible();

  expect(pageErrors).toEqual([]);
});

test.describe('desktop responsiveness', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('desktop layout keeps navigation and views within the viewport', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    for (const [path, heading] of [
      ['/home', 'Cozy adventures for the whole guild'],
      ['/quests', 'Quests'],
      ['/guild', 'Guild'],
      ['/settings', 'Settings'],
    ] as const) {
      await page.goto(path);
      await expect(page.getByRole('heading', { name: heading })).toBeVisible();
      const viewportFits = await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      );
      expect(viewportFits).toBe(true);
    }
    expect(pageErrors).toEqual([]);
  });
});
