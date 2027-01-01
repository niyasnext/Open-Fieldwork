// The menu, the tabs, "New" and the profile menu, for the roles and screens they are made for.
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { addFieldWorker, admin, api, signIn } from './helpers/app.mjs';

const phone = { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true };

test('an administrator reaches every page from the menu, the tabs and the profile menu', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await signIn(page, admin);
  const menu = page.getByRole('complementary', { name: 'Main navigation' });
  // The whole menu is on the screen of a small laptop.
  const last = await menu.getByRole('link', { name: 'Reports' }).boundingBox();
  expect(last.y + last.height).toBeLessThan(720);

  await menu.getByRole('link', { name: 'Invoices' }).click();
  const tabs = page.getByRole('navigation', { name: 'Invoices pages' });
  for (const [tab, address] of [
    ['To invoice', '/invoicing'],
    ['Payments', '/payments'],
    ['Invoices', '/invoices'],
  ]) {
    await tabs.getByRole('link', { name: tab }).click();
    await expect(page).toHaveURL(address);
    await expect(page.getByRole('heading', { level: 1, name: tab })).toBeAttached();
    await expect(tabs.getByRole('link', { name: tab })).toHaveAttribute('aria-current', 'page');
    await expect(menu.getByRole('link', { name: 'Invoices' })).toHaveAttribute('aria-current', 'page');
  }

  const profile = menu.getByRole('button', { name: /settings and account/ });
  await profile.click();
  for (const name of ['Settings', 'Activity log', 'Account security'])
    await expect(menu.getByRole('link', { name })).toBeVisible();
  await expect(menu.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu.getByRole('link', { name: 'Activity log' })).toHaveCount(0);
  await expect(profile).toBeFocused();
  await profile.click();
  await menu.getByRole('link', { name: 'Activity log' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Activity log' })).toBeVisible();
});

test('New opens a form from any page, also twice in a row', async ({ page }) => {
  await signIn(page, admin);
  await page.goto('/reports');
  const add = async (name) => {
    await page.getByRole('button', { name: 'New record' }).click();
    await page.locator('.create-menu').getByRole('link', { name }).click();
  };
  const dialog = page.getByRole('dialog');
  await add('Quote');
  await expect(dialog.getByLabel('Quote title')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL('/quotes');
  await add('Quote');
  await expect(dialog.getByLabel('Quote title')).toBeVisible();
  await page.keyboard.press('Escape');
  await add('Client');
  await expect(dialog.getByLabel('First name')).toBeVisible();
  await page.keyboard.press('Escape');
  await add('Expense');
  await expect(dialog).toBeVisible();
});

test('a folded menu stays folded and keeps its names for screen readers', async ({ page }) => {
  await signIn(page, admin);
  const menu = page.getByRole('complementary', { name: 'Main navigation' });
  await menu.getByRole('button', { name: 'Fold the menu' }).click();
  await expect.poll(async () => (await menu.boundingBox()).width).toBeLessThan(80);
  await page.reload();
  await expect(menu.getByRole('button', { name: 'Show the menu names' })).toBeVisible();
  await menu.getByRole('link', { name: 'Jobs' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Jobs' })).toBeVisible();
});

test('a field worker has every page in the bar of the phone, and nothing that would be refused', async ({
  page,
  browser,
}) => {
  await signIn(page, admin);
  const worker = await addFieldWorker(page.context(), 'Toni Lake');
  const context = await browser.newContext(phone);
  const screen = await context.newPage();
  await signIn(screen, worker);
  const bar = screen.getByRole('navigation', { name: 'Main navigation' });
  await expect(bar.getByRole('link')).toHaveText(['Home', 'Schedule', 'Jobs', 'Time', 'Expenses']);
  await expect(bar.getByRole('button')).toHaveCount(0);
  await bar.getByRole('link', { name: 'Time' }).click();
  await expect(screen.getByRole('heading', { level: 1, name: 'Time tracking' })).toBeVisible();
  await expect(screen.getByRole('button', { name: 'New record' })).toHaveCount(0);

  await screen.getByRole('button', { name: 'Toni Lake: your account' }).click();
  await expect(screen.getByRole('link', { name: 'Settings' })).toHaveCount(0);
  await screen.getByRole('link', { name: 'Account security' }).click();
  await expect(screen.getByRole('heading', { level: 1, name: 'Account security' })).toBeVisible();

  for (const path of ['/clients', '/invoices', '/reports', '/settings']) {
    await screen.goto(path);
    await expect(screen.getByRole('heading', { name: 'You do not have access to this page' })).toBeVisible();
  }
  // The link of a single record says the same, without asking the server.
  const asked = [];
  screen.on('request', (request) => asked.push(new URL(request.url()).pathname));
  for (const [path, name] of [
    ['/invoices/unknown', 'Invoices'],
    ['/clients/unknown', 'Clients'],
  ]) {
    await screen.goto(path);
    await expect(screen.getByRole('heading', { level: 1, name })).toBeVisible();
    await expect(screen.getByText('Your role does not include this page.')).toBeVisible();
  }
  expect(asked.filter((path) => /\/api\/v1\/(invoices|clients)\//.test(path))).toEqual([]);
  // A job that is not there, or not theirs, is "not found", and trying again would not help.
  await screen.goto('/jobs/unknown');
  await expect(screen.getByRole('heading', { level: 1, name: 'Job not found' })).toBeVisible();
  await expect(screen.getByRole('button', { name: 'Try again' })).toHaveCount(0);
  await screen.getByRole('link', { name: 'Go to Jobs' }).click();
  await expect(screen.getByRole('heading', { level: 1, name: 'Jobs' })).toBeVisible();
});

test('the phone of an administrator opens the rest of the menu with More', async ({ page, browser }) => {
  await signIn(page, admin);
  const context = await browser.newContext({ ...phone, storageState: await page.context().storageState() });
  const screen = await context.newPage();
  await screen.goto('/');
  await screen.getByRole('button', { name: 'More pages' }).click();
  const drawer = screen.getByRole('dialog', { name: 'Main navigation' });
  await drawer.getByRole('link', { name: 'Products & services' }).click();
  await expect(drawer).toBeHidden();
  await expect(screen.getByRole('heading', { level: 1, name: 'Products & services' })).toBeVisible();
});

test('an office user with few permissions gets a short menu', async ({ page, browser }) => {
  await signIn(page, admin);
  const viewer = { name: 'Uma Reed', email: `office-${randomUUID()}@example.invalid`, password: randomUUID() };
  const user = await api(page.context(), 'POST', '/users', { ...viewer, role: 'OFFICE' });
  await api(page.context(), 'PUT', `/users/${user.id}/permissions`, { preset: 'VIEWER' });
  const context = await browser.newContext();
  const screen = await context.newPage();
  await signIn(screen, viewer);
  const menu = screen.getByRole('complementary', { name: 'Main navigation' });
  await expect(menu.getByRole('link', { name: 'Quotes' })).toBeVisible();
  await expect(menu.getByRole('link', { name: 'Reports' })).toHaveCount(0);
  await menu.getByRole('button', { name: 'Uma Reed: your account' }).click();
  await expect(menu.getByRole('link', { name: 'Settings' })).toHaveCount(0);
  await screen.goto('/pipeline');
  await expect(screen.getByRole('heading', { name: 'You do not have access to this page' })).toBeVisible();
});
