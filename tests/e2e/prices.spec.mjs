// Prices, quantities and rates are typed key by key, the way people type them.
import { expect, test } from '@playwright/test';
import { admin, api, signIn } from './helpers/app.mjs';

/** Clears a field and types a value, one key at a time. */
async function retype(field, text) {
  await field.press('ControlOrMeta+a');
  await field.press('Backspace');
  await field.pressSequentially(text);
  await expect(field, 'the field shows what was typed').toHaveValue(text);
}

test('a discount line and part quantities are saved as typed, on a new quote and a changed one', async ({ page }) => {
  await signIn(page, admin);
  const client = await api(page.context(), 'POST', '/clients', { firstName: 'Tom', lastName: 'Reed' });
  await page.goto(`/quotes?new=1&clientId=${client.id}`);
  const creator = page.getByRole('dialog');
  await creator.getByRole('textbox', { name: 'Quote title' }).fill('Hedge and paths');
  await creator.getByLabel('Line 1 description').fill('Hedge');
  await retype(creator.getByLabel('Line 1 quantity'), '1.125');
  await retype(creator.getByLabel('Line 1 unit price'), '100');
  await creator.getByRole('button', { name: 'Add line item' }).click();
  await creator.getByLabel('Line 2 description').fill('Loyalty');
  await retype(creator.getByLabel('Line 2 unit price'), '-20.05');
  await expect(creator.getByText('-$20.05')).toBeVisible();
  await retype(creator.getByLabel('Discount', { exact: true }), '1.05');
  await creator.getByLabel('Tax', { exact: true }).selectOption({ label: 'Custom rate…' });
  await retype(creator.getByLabel('Custom tax rate (%)'), '8.05');
  await creator.getByRole('button', { name: 'Create quote' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Hedge and paths' })).toBeVisible();
  const path = `/quotes/${new URL(page.url()).pathname.split('/')[2]}`;
  const lines = (quote) => quote.lineItems.map((line) => [Number(line.quantity), line.unitPriceCents]);
  const created = await api(page.context(), 'GET', path);
  expect(lines(created)).toEqual([
    [1.125, 10000],
    [1, -2005],
  ]);
  expect([created.discountCents, created.taxBps]).toEqual([105, 805]);

  await page.getByRole('button', { name: 'Edit quote' }).click();
  const editor = page.getByRole('dialog');
  const price = editor.getByLabel('Line 2 unit price');
  // An emptied price is asked for, not saved as nothing.
  await price.press('ControlOrMeta+a');
  await price.press('Backspace');
  await editor.getByRole('button', { name: 'Save changes' }).click();
  await expect(price).toBeFocused();
  await expect(price).toHaveValue('');
  await retype(price, '-0.5');
  await editor.getByRole('button', { name: 'Save changes' }).click();
  await expect(editor).toHaveCount(0);
  expect(lines(await api(page.context(), 'GET', path))).toEqual([
    [1.125, 10000],
    [1, -50],
  ]);
});
