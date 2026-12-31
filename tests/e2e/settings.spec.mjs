// Settings: finding a topic, saving one form without touching the others, and text that would be lost.
import { expect, test } from '@playwright/test';
import { admin, api, signIn } from './helpers/app.mjs';

test('a setting is found by another word for it, and every topic opens', async ({ page }) => {
  await signIn(page, admin);
  await page.goto('/settings');
  await page.getByPlaceholder('Search settings…').fill('logo');
  await page
    .getByRole('main')
    .getByRole('link', { name: /^Branding/ })
    .click();
  await expect(page).toHaveURL('/settings/branding');
  await expect(page.getByRole('heading', { level: 1, name: 'Branding' })).toBeVisible();

  const menu = page.getByRole('navigation', { name: 'Settings' });
  const links = await menu.getByRole('link').all();
  expect(links.length).toBeGreaterThan(15);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('response', (response) => response.status() >= 400 && errors.push(`${response.status()} ${response.url()}`));
  for (const link of links) {
    const name = (await link.textContent()).trim();
    const address = await link.getAttribute('href');
    await link.click();
    await expect(page).toHaveURL(address);
    await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
    await expect(page.locator('.settings-content .card').first()).toBeVisible();
    await expect(page.locator('.settings-content .loading')).toHaveCount(0);
    await expect(page.locator('.settings-content .error-box')).toHaveCount(0);
  }
  expect(errors).toEqual([]);

  await page.goto('/settings/not-a-topic');
  await expect(page.getByRole('heading', { name: 'This page does not exist' })).toBeVisible();
});

test('each form saves its own fields only', async ({ page }) => {
  await signIn(page, admin);
  const before = await api(page.context(), 'GET', '/settings');
  await page.goto('/settings/company');
  await page.getByLabel('Website').fill('https://garden.example.test');
  const saved = page.waitForRequest((request) => request.method() === 'PATCH');
  await page.getByRole('button', { name: 'Save company details' }).click();
  expect((await saved).postDataJSON()).toEqual({ website: 'https://garden.example.test' });
  await expect(page.getByText('Company details saved.')).toBeVisible();

  const after = await api(page.context(), 'GET', '/settings');
  expect(after).toMatchObject({ name: before.name, timeZone: before.timeZone, website: 'https://garden.example.test' });
  await api(page.context(), 'PATCH', '/settings', { website: before.website ?? null });

  // Other tests run at the same time and read dates and taxes, so these requests are answered here.
  const sent = [];
  await page.route(/\/api\/v1\/(time-)?settings$/, async (route) => {
    if (route.request().method() !== 'PATCH') return route.continue();
    sent.push(route.request().postDataJSON());
    return route.fulfill({ json: {} });
  });
  await page.goto('/settings/region');
  await page.getByLabel('Date format').selectOption({ index: 1 });
  await page.getByLabel('First day of the week').selectOption('0');
  await page.getByRole('button', { name: 'Save region and hours' }).click();
  await expect(page.getByText('Region and hours saved.')).toBeVisible();
  expect(sent).toEqual([{ dateFormat: expect.any(String) }, { version: expect.any(Number), weekStartsOn: 0 }]);

  await page.goto('/settings/taxes');
  await page.getByLabel('Default tax rate (%)').fill('7.25');
  await page.getByRole('button', { name: 'Save default tax' }).click();
  await expect(page.getByText('Default tax saved.')).toBeVisible();
  expect(sent[2]).toEqual({ taxBps: 725 });
});

test('leaving a topic asks before typed text is lost', async ({ page }) => {
  await signIn(page, admin);
  await page.goto('/settings/company');
  await page.getByLabel('Phone').fill('555-0199');
  const menu = page.getByRole('navigation', { name: 'Settings' });
  await menu.getByRole('link', { name: 'Taxes' }).click();
  await page.getByRole('button', { name: 'Keep editing' }).click();
  await expect(page.getByLabel('Phone')).toHaveValue('555-0199');
  await menu.getByRole('link', { name: 'Taxes' }).click();
  await page.getByRole('button', { name: 'Discard changes' }).click();
  await expect(page).toHaveURL('/settings/taxes');
  await menu.getByRole('link', { name: 'Branding' }).click();
  await expect(page).toHaveURL('/settings/branding');
});
