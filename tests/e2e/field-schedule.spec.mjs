// Field workers use the app on a phone: today's work must open, and nothing may hang over the edge of the screen.
import { expect, test } from '@playwright/test';
import { addFieldWorker, admin, api, signIn } from './helpers/app.mjs';

test('a field worker sees their visit on a phone', async ({ page, browser }) => {
  await signIn(page, admin);
  const office = page.context();
  const worker = await addFieldWorker(office, 'Sam Rivers');
  const client = await api(office, 'POST', '/clients', { firstName: 'Kim', lastName: 'Lake' });
  const title = 'Clean the gutters behind the house and the garage';
  const job = await api(office, 'POST', '/jobs', {
    clientId: client.id,
    title,
    lineItems: [{ name: 'Gutter cleaning', quantity: 1, unitPriceCents: 9000 }],
  });
  const day = new Date();
  const at = (hour) =>
    new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), hour)).toISOString();
  await api(office, 'POST', `/jobs/${job.id}/visits`, { startAt: at(9), endAt: at(11), assignedUserIds: [worker.id] });

  const phone = await browser.newContext({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });
  const screen = await phone.newPage();
  await signIn(screen, worker);
  await screen.goto('/schedule');
  await expect(screen.getByRole('heading', { level: 1, name: 'Schedule' })).toBeVisible();
  const visit = screen.getByText(title).first();
  await expect(visit).toBeVisible();
  await fitsTheScreen(screen);

  await visit.click();
  await expect(screen.getByRole('heading', { level: 1, name: title })).toBeVisible();
  await expect(screen.getByRole('button', { name: 'Complete', exact: true })).toBeVisible();
  await fitsTheScreen(screen);

  // The week is wider than the phone. Late in the week, here on a Friday, it still opens with today in view.
  await screen.clock.setFixedTime(new Date('2040-06-08T12:00:00Z'));
  await screen.goto('/schedule');
  const today = screen.locator('.tg-day-head.is-today');
  await expect(today).toContainText('Fri');
  await expect.poll(async () => (await today.boundingBox())?.x ?? 375, 'today is on the screen').toBeLessThan(200);
  await fitsTheScreen(screen);
});

async function fitsTheScreen(page) {
  const width = await page.locator('html').evaluate((html) => html.scrollWidth);
  expect(width, 'the page does not scroll sideways').toBe(375);
}
