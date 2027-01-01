// The screens of daily work: lists on a phone, filters, the actions of a record, Reports and Home.
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { addFieldWorker, admin, api, signIn } from './helpers/app.mjs';

const word = () => randomUUID().slice(0, 8);

test('a list on a phone shows the status and the amount of every record without scrolling sideways', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await signIn(page, admin);
  const client = await api(page.context(), 'POST', '/clients', { firstName: 'Mina', lastName: 'Lake' });
  const title = `Patio ${word()}`;
  await api(page.context(), 'POST', '/jobs', {
    clientId: client.id,
    title,
    lineItems: [{ name: 'Cleaning', quantity: 2, unitPriceCents: 4500 }],
  });
  await page.goto('/jobs');
  await page.getByPlaceholder('Search jobs…').fill(title);
  const row = page.getByRole('row').filter({ hasText: title });
  await expect(row).toHaveCount(1);
  for (const part of [row.getByText('Mina Lake'), row.locator('.badge'), row.locator('.cell-end')]) {
    await expect(part).toBeVisible();
    const box = await part.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(375);
  }
  // Buttons are high enough for a thumb.
  const button = await page.getByRole('button', { name: 'New job' }).boundingBox();
  expect(button.height).toBeGreaterThanOrEqual(44);
});

test('a tap anywhere on a card opens the record, and its controls are large enough for a thumb', async ({
  page,
  browser,
}) => {
  await signIn(page, admin);
  const lastName = word();
  const client = await api(page.context(), 'POST', '/clients', { firstName: 'Mina', lastName });
  const job = await api(page.context(), 'POST', '/jobs', {
    clientId: client.id,
    title: `Hedge ${word()}`,
    lineItems: [{ name: 'Cutting', quantity: 1, unitPriceCents: 4500 }],
  });
  const context = await browser.newContext({
    viewport: { width: 375, height: 812 },
    hasTouch: true,
    storageState: await page.context().storageState(),
  });
  const phone = await context.newPage();
  const card = phone.getByRole('row').filter({ hasText: lastName });
  const tap = async (x, y) => {
    await card.scrollIntoViewIfNeeded();
    const box = await card.boundingBox();
    await phone.touchscreen.tap(box.x + box.width * x, box.y + box.height * y);
  };
  // The amount, the client and the empty part beside the date.
  for (const [x, y] of [
    [0.92, 0.25],
    [0.12, 0.8],
    [0.95, 0.9],
  ]) {
    await phone.goto('/jobs');
    await phone.getByPlaceholder('Search jobs…').fill(job.title);
    await expect(phone.getByRole('row').filter({ hasText: 'Hedge' })).toHaveCount(1);
    await tap(x, y);
    await expect(phone).toHaveURL(new RegExp(`/jobs/${job.id}$`));
  }

  const find = async () => {
    await phone.goto('/clients');
    await phone.getByPlaceholder('Search names, emails, or phones…').fill(lastName);
    await expect(phone.getByRole('row').filter({ hasText: 'Mina' })).toHaveCount(1);
  };
  await find();
  const box = card.getByRole('checkbox');
  for (const control of [card.locator('.select-cell label'), card.locator('summary')]) {
    const size = await control.boundingBox();
    expect(size.width).toBeGreaterThanOrEqual(44);
    expect(size.height).toBeGreaterThanOrEqual(44);
  }
  // The controls do their own work and do not open the record.
  await card.locator('.select-cell label').tap();
  await expect(box).toBeChecked();
  await card.locator('summary').tap();
  await expect(card.getByRole('menuitem', { name: 'Archive' })).toBeVisible();
  await expect(phone).toHaveURL(/\/clients(\?.*)?$/);
  await find();
  await tap(0.9, 0.9);
  await expect(phone).toHaveURL(new RegExp(`/clients/${client.id}$`));
});

test('rarely used actions of a record are under More, and Escape gives the focus back', async ({ page }) => {
  await signIn(page, admin);
  const client = await api(page.context(), 'POST', '/clients', { firstName: 'Mina', lastName: word() });
  const job = await api(page.context(), 'POST', '/jobs', {
    clientId: client.id,
    title: `Fence ${word()}`,
    lineItems: [{ name: 'Repair', quantity: 1, unitPriceCents: 9000 }],
  });
  await page.goto(`/jobs/${job.id}`);
  const more = page.getByRole('button', { name: 'More', exact: true });
  await expect(page.getByRole('button', { name: 'Edit job' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete job' })).toHaveCount(0);
  await more.click();
  await expect(page.getByRole('button', { name: 'Create similar' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Create similar' })).toHaveCount(0);
  await expect(more).toBeFocused();
  await more.click();
  await page.getByRole('button', { name: /^Delete/ }).click();
  const question = page.getByRole('dialog');
  await expect(question).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(question).toHaveCount(0);
  await expect(more).toBeFocused();
  // The visits, which the crew comes for, are the first thing on the page.
  await expect(page.locator('.detail-main h2').first()).toHaveText('Visits');
});

test('a report is found by a word, has its own address and leads to the next one', async ({ page }) => {
  await signIn(page, admin);
  await page.goto('/reports');
  await page.getByPlaceholder('Search reports…').fill('payroll');
  await page.getByRole('link', { name: /^Timesheets/ }).click();
  await expect(page).toHaveURL(/\/reports\/timesheets$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Timesheets' })).toBeVisible();
  await page.getByLabel('Report', { exact: true }).selectOption({ label: 'Taxation' });
  await expect(page).toHaveURL(/\/reports\/taxation$/);
  await expect(page).toHaveTitle(/^Taxation/);
  await page.goto('/reports/nothing-here');
  await expect(page.getByRole('heading', { name: 'This report does not exist' })).toBeVisible();
  await page.getByRole('link', { name: 'All reports' }).click();
  await expect(page.getByPlaceholder('Search reports…')).toBeVisible();
});

test('expenses filter by date at once and say what is wrong with a period', async ({ page }) => {
  await signIn(page, admin);
  await page.goto('/expenses');
  const asked = page.waitForRequest((request) => /\/expenses\?.*from=2031-01-01/.test(request.url()));
  await page.getByLabel('Through').fill('2031-02-01');
  await page.getByLabel('From', { exact: true }).fill('2031-01-01');
  await asked;
  await page.getByLabel('From', { exact: true }).fill('2031-03-01');
  await expect(page.getByText('The last date must be on or after the first.')).toBeVisible();
  await page.getByRole('button', { name: 'All dates' }).click();
  await expect(page.getByText('The last date must be on or after the first.')).toHaveCount(0);
  await page.getByRole('button', { name: 'Filters' }).click();
  await page.getByLabel('Expense scope').selectOption('GENERAL');
  await expect(page.getByRole('button', { name: 'Filters (1)' })).toBeVisible();
});

test('Home starts with the visits of today and says what happened in plain words', async ({ page }) => {
  await signIn(page, admin);
  await api(page.context(), 'POST', '/clients', { firstName: 'Mina', lastName: word() });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 3, name: 'Today' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Client created' }).first()).toBeVisible();
  await expect(page.getByText('Signed in')).toHaveCount(0);
  await page.goto('/audit');
  await expect(page.getByText('Signed in').first()).toBeVisible();
});

test('in a long form on a phone the buttons and an error stay on the screen', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await signIn(page, admin);
  const worker = await addFieldWorker(page.context(), `Robin ${word()}`);
  const client = await api(page.context(), 'POST', '/clients', { firstName: 'Mina', lastName: word() });
  const job = await api(page.context(), 'POST', '/jobs', {
    clientId: client.id,
    title: `Hedge ${word()}`,
    lineItems: [{ name: 'Trimming', quantity: 1, unitPriceCents: 9000 }],
  });
  const times = { startAt: '2040-06-04T09:00:00Z', endAt: '2040-06-04T11:00:00Z' };
  await api(page.context(), 'POST', `/jobs/${job.id}/visits`, { ...times, assignedUserIds: [worker.id] });
  await page.goto(`/jobs/${job.id}`);
  await page.getByRole('button', { name: 'Schedule visit' }).first().click();
  const form = page.getByRole('dialog');
  const save = form.getByRole('button', { name: 'Schedule visit' });
  await expect(save).toBeInViewport({ ratio: 1 });
  await form.getByLabel('Start *').fill('2040-06-04T09:00');
  await form.getByLabel('End *').fill('2040-06-04T11:00');
  await form.getByRole('checkbox', { name: new RegExp(`^${worker.name}`) }).check();
  await save.click();
  const problem = form.getByRole('alert').filter({ hasText: 'already scheduled at this time' });
  await expect(problem).toBeVisible();
  // Not behind the buttons, also after the note about working hours has loaded above it.
  await expect
    .poll(async () => {
      const [text, button] = await Promise.all([problem.boundingBox(), save.boundingBox()]);
      return text.y > 0 && text.y + text.height <= button.y;
    })
    .toBe(true);
});

test('a client confirms a visit and reads a quote on a phone without scrolling sideways', async ({ page, browser }) => {
  await signIn(page, admin);
  const client = await api(page.context(), 'POST', '/clients', { firstName: 'Mina', lastName: word() });
  const lineItems = [{ name: 'Trim the long hedge behind the house', quantity: 12, unitPriceCents: 123450 }];
  const work = { clientId: client.id, title: `Hedge ${word()}`, lineItems };
  const job = await api(page.context(), 'POST', '/jobs', work);
  await api(page.context(), 'POST', `/jobs/${job.id}/visits`, {
    startAt: '2040-06-05T09:00:00Z',
    endAt: '2040-06-05T11:00:00Z',
    assignedUserIds: [],
  });
  const quote = await api(page.context(), 'POST', '/quotes', work);
  await api(page.context(), 'POST', `/quotes/${quote.id}/transition`, { action: 'send' });
  await page.goto(`/clients/${client.id}`);
  await page.getByRole('button', { name: 'Client portal' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Create' }).click();
  const link = await page.getByLabel('Private portal link').inputValue();

  const phone = await browser.newContext({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });
  const portal = await phone.newPage();
  await portal.goto(link);
  const onScreen = async (part) => {
    await expect(part).toBeVisible();
    const box = await part.boundingBox();
    expect(box.x + box.width).toBeLessThanOrEqual(375);
  };
  await onScreen(portal.getByRole('button', { name: 'Confirm appointment' }));
  await portal.getByRole('button', { name: /^Quotes/ }).click();
  await onScreen(portal.getByRole('button', { name: 'View details' }));
  await portal.getByRole('button', { name: 'View details' }).click();
  await onScreen(portal.getByRole('dialog').locator('td.cell-end'));
  expect(await portal.locator('html').evaluate((html) => html.scrollWidth)).toBe(375);
});
