// Screens offer only what a person may do, answer the keyboard, fit their width and use the company's dates.
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { admin, api, signIn } from './helpers/app.mjs';

test('a person who may only look is not offered buttons that would be refused', async ({ page, browser }) => {
  await signIn(page, admin);
  const office = page.context();
  const client = await api(office, 'POST', '/clients', { firstName: 'Ida', lastName: 'Marsh' });
  await api(office, 'POST', `/clients/${client.id}/contacts`, { name: 'Leo Marsh' });
  const property = await api(office, 'POST', `/clients/${client.id}/properties`, {
    name: 'Mill House',
    address: '4 Mill Lane',
  });
  const viewer = { name: 'Vera Holt', email: `office-${randomUUID()}@example.invalid`, password: randomUUID() };
  const user = await api(office, 'POST', '/users', { ...viewer, role: 'OFFICE' });
  await api(office, 'PUT', `/users/${user.id}/permissions`, { preset: 'VIEWER' });

  const context = await browser.newContext();
  const screen = await context.newPage();
  await signIn(screen, viewer);
  await screen.goto(`/clients/${client.id}`);
  await expect(screen.getByText('Leo Marsh')).toBeVisible();
  for (const name of ['Add property', 'Add contact', 'Edit Leo Marsh'])
    await expect(screen.getByRole('button', { name })).toHaveCount(0);
  await screen.goto(`/properties/${property.id}`);
  await expect(screen.getByRole('heading', { level: 1, name: 'Mill House' })).toBeVisible();
  await expect(screen.getByRole('button', { name: 'Edit property' })).toHaveCount(0);
  await expect(screen.getByRole('link', { name: 'New quote' })).toHaveCount(0);

  // An address typed by hand opens no form either.
  await screen.goto(`/quotes?new=1&clientId=${client.id}`);
  await expect(screen.getByRole('heading', { level: 1, name: 'Quotes' })).toBeVisible();
  await expect(screen.locator('.loading')).toHaveCount(0);
  await expect(screen.getByRole('dialog')).toHaveCount(0);
  await screen.goto('/settings');
  await expect(screen.getByRole('heading', { name: 'You do not have access to this page' })).toBeVisible();
});

test('the opportunity panel keeps the keyboard and gives it back', async ({ page }) => {
  await signIn(page, admin);
  const client = await api(page.context(), 'POST', '/clients', { firstName: 'Nora', lastName: 'Field' });
  const title = `Hedge ${randomUUID().slice(0, 8)}`;
  await api(page.context(), 'POST', '/requests', { clientId: client.id, title });
  await page.goto('/pipeline');
  const card = page.getByRole('button', { name: new RegExp(title) });
  await card.focus();
  await page.keyboard.press('Enter');
  const panel = page.getByRole('dialog', { name: `Opportunity: ${title}` });
  await expect(panel.getByRole('button', { name: 'Close opportunity' })).toBeFocused();
  await expect(panel.getByRole('button', { name: 'Mark as lost' })).toBeVisible();
  await page.keyboard.press('Shift+Tab');
  await expect(panel.locator(':focus')).toHaveCount(1);
  await page.keyboard.press('Tab');
  await expect(panel.getByRole('button', { name: 'Close opportunity' })).toBeFocused();

  const note = panel.getByRole('textbox').first();
  await note.fill('Call after lunch');
  await page.keyboard.press('Escape');
  await expect(note).toHaveValue('Call after lunch');
  await note.fill('');
  await panel.getByRole('button', { name: 'Mark as lost' }).click();
  const question = page.locator('dialog[open]');
  await expect(question).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(question).toHaveCount(0);
  await expect(panel).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(card).toBeFocused();
});

test('long words and small screens do not push a page sideways', async ({ page }) => {
  await signIn(page, admin);
  const client = await api(page.context(), 'POST', '/clients', {
    companyName: 'Riverton Property Management',
    email: 'accounts.payable.department@riverton-property.example.invalid',
  });
  const quote = await api(page.context(), 'POST', '/quotes', {
    clientId: client.id,
    title: 'Grundstücksverkehrsgenehmigungsverfahren',
    lineItems: [{ name: 'Survey', quantity: 1, unitPriceCents: 9000 }],
  });
  for (const width of [375, 768]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [path, ready] of [
      [`/clients/${client.id}`, page.getByRole('heading', { level: 1, name: 'Riverton Property Management' })],
      [`/quotes/${quote.id}`, page.getByRole('heading', { name: 'Custom fields' })],
      ['/settings', page.getByRole('link', { name: /^Taxes/ })],
      ['/settings/region', page.getByLabel('Time zone')],
      ['/settings/appointment-reminders', page.getByText('Visit reminder 1')],
    ]) {
      await page.goto(path);
      await expect(ready.first()).toBeVisible();
      const scrolls = await page.locator('html').evaluate((html) => html.scrollWidth);
      expect(scrolls, `${path} at ${width} pixels`).toBe(width);
    }
  }
});

test.describe('in a browser far from the company', () => {
  test.use({ timezoneId: 'Pacific/Auckland', serviceWorkers: 'block' });
  test('a report shows the company’s time', async ({ page }) => {
    await signIn(page, admin);
    await page.route('**/api/v1/reports/client-communications?*', async (route) => {
      const response = await route.fetch();
      const report = await response.json();
      report.columns = [{ key: 'requestedAt', label: 'Requested' }];
      report.rows = [
        { id: 'row', clientId: 'client', clientName: 'Ida Marsh', to: [], requestedAt: '2031-03-04T13:05:00.000Z' },
      ];
      await route.fulfill({ response, json: report });
    });
    await page.addInitScript(() =>
      localStorage.setItem('open-fieldwork.clientCommunications.columns', JSON.stringify(['requestedAt'])),
    );
    await page.goto('/reports/client-communications');
    await expect(page.getByRole('cell', { name: 'Mar 4, 2031, 1:05 PM' })).toBeVisible();
  });
});
