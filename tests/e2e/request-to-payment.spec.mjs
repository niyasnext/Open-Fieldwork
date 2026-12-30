// The main path of the product, through the screens: a client approves a quote in the client portal,
// a field worker does the visit, and the office invoices it and records the payment.
import { expect, test } from '@playwright/test';
import { addFieldWorker, admin, signIn } from './helpers/app.mjs';

test('from a new client to a recorded payment', async ({ page, browser }) => {
  await signIn(page, admin);
  const worker = await addFieldWorker(page.context(), 'Robin Field');
  const menu = page.getByRole('complementary', { name: 'Main navigation' });
  const dialog = page.getByRole('dialog');
  const clientEmail = `client-${Date.now()}@example.invalid`;

  await test.step('create a client', async () => {
    await menu.getByRole('link', { name: 'Clients' }).click();
    await page.getByRole('button', { name: 'New client' }).first().click();
    await dialog.getByLabel('First name').fill('Alex');
    await dialog.getByLabel('Last name').fill('Morgan');
    await dialog.getByLabel('Email address 1', { exact: true }).fill(clientEmail);
    // The form asks for patience when somebody saves before its tags and lead sources have loaded.
    await expect(dialog.getByText('Loading tags…')).toBeHidden();
    await expect(dialog.getByLabel('Lead source')).toBeEnabled();
    await dialog.getByRole('button', { name: 'Create client' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('heading', { level: 1, name: 'Alex Morgan' })).toBeVisible();
  });

  await test.step('send a quote', async () => {
    await menu.getByRole('link', { name: 'Quotes' }).click();
    await page.getByRole('button', { name: 'New quote' }).first().click();
    await dialog.getByLabel('Quote title').fill('Hedge trimming');
    await dialog.getByLabel('Client *').selectOption({ label: 'Alex Morgan' });
    await dialog.getByLabel('Line 1 description').fill('Trim both hedges');
    await dialog.getByLabel('Line 1 quantity').fill('2');
    await dialog.getByLabel('Line 1 unit price').fill('90');
    await dialog.getByRole('button', { name: 'Create quote' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Hedge trimming' })).toBeVisible();
    await page.getByRole('button', { name: 'Mark as sent' }).click();
    await dialog.getByRole('button', { name: 'Mark as sent' }).click();
    await expect(page.getByText('Awaiting response').first()).toBeVisible();
  });

  // The client and the field worker have browsers of their own.
  const clientContext = await browser.newContext();
  await test.step('approve it in the client portal', async () => {
    await page.getByRole('link', { name: 'Alex Morgan' }).click();
    await page.getByRole('button', { name: 'Client portal' }).click();
    await dialog.getByRole('button', { name: 'Create' }).click();
    const link = await dialog.getByLabel('Private portal link').inputValue();
    const portal = await clientContext.newPage();
    await portal.goto(link);
    await portal.getByRole('button', { name: /^Quotes/ }).click();
    await portal.getByRole('button', { name: 'View details' }).click();
    await portal.getByRole('dialog').getByRole('button', { name: 'Approve quote' }).click();
    await portal.getByRole('button', { name: 'Confirm approval' }).click();
    await expect(portal.getByText('Your quote has been approved.')).toBeVisible();
  });

  await test.step('schedule the visit', async () => {
    await page.keyboard.press('Escape');
    await menu.getByRole('link', { name: 'Quotes' }).click();
    await page.getByRole('link', { name: /^Hedge trimming/ }).click();
    await page.getByRole('button', { name: 'Create job' }).click();
    await dialog.getByRole('button', { name: 'Convert to job' }).click();
    await page.getByRole('button', { name: 'Schedule visit' }).first().click();
    await dialog.getByLabel('Start *').fill('2040-06-04T09:00');
    await dialog.getByLabel('End *').fill('2040-06-04T11:00');
    await dialog.getByLabel(/Robin Field/).check();
    await dialog.getByRole('button', { name: 'Schedule visit' }).click();
    await expect(dialog).toBeHidden();
  });

  const jobPath = new URL(page.url()).pathname;
  const workerContext = await browser.newContext();
  await test.step('complete it as the field worker', async () => {
    const own = await workerContext.newPage();
    await signIn(own, worker);
    await own.goto(jobPath);
    await own.getByRole('button', { name: 'Complete', exact: true }).click();
    await own.getByRole('dialog').getByRole('button', { name: 'Complete appointment' }).click();
    await expect(own.getByRole('button', { name: 'Complete', exact: true })).toBeHidden();
    await expect(own.getByText(/^Completed [A-Z]/)).toBeVisible();
  });

  await test.step('invoice it', async () => {
    await page.reload();
    await page.getByRole('button', { name: 'Create invoice' }).click();
    await dialog.getByRole('button', { name: 'Create invoice' }).click();
    await expect(page.getByText(/^Invoice #\d+$/i)).toBeVisible();
    await page.getByRole('button', { name: 'Issue invoice' }).click();
    await dialog.getByRole('button', { name: 'Issue invoice' }).click();
    await expect(dialog).toBeHidden();
  });

  await test.step('record the payment', async () => {
    await page.getByRole('button', { name: 'Record payment' }).click();
    await expect(dialog.getByLabel('Amount received *')).toHaveValue('180');
    await dialog.getByLabel('Payment method *').selectOption({ label: 'Cash' });
    await dialog.getByRole('button', { name: 'Record payment' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText('Paid', { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Record payment' })).toBeHidden();
    await expect(page.getByRole('button', { name: 'Record refund' })).toBeVisible();
  });
});
