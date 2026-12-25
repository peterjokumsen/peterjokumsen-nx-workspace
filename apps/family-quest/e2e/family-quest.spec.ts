import { expect, test } from '@playwright/test';

test.use({ viewport: { width: 390, height: 844 } });

test('mobile smoke: navigates between home and synthetic quests', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.goto('/');
  await expect(page).toHaveTitle('Family Quest');
  await expect(
    page.getByRole('heading', { name: 'Cozy adventures for the whole guild' }),
  ).toBeVisible();

  await page.getByRole('link', { name: 'Quests', exact: true }).click();
  await expect(page).toHaveURL(/\/quests$/);

  // Direct route reload exercises SPA fallback for the deployed static shell.
  await page.reload();
  await expect(page).toHaveURL(/\/quests$/);
  await expect(
    page.getByRole('heading', { name: 'Sample quests' }),
  ).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'The Lantern of Ember Hollow' }),
  ).toBeVisible();
  await expect(page.getByText('Available', { exact: true })).toBeVisible();

  await page.getByRole('link', { name: 'Home', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Cozy adventures for the whole guild' }),
  ).toBeVisible();
  expect(pageErrors).toEqual([]);
});
