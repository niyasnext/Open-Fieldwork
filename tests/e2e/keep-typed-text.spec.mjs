// What somebody typed stays until they save it or say that it may go: in a dialog that closes, on a page that loads
// again and after the session has ended.
import { expect, test } from '@playwright/test';
import { admin, api, signIn } from './helpers/app.mjs';

test('typed text survives a closed dialog and an ended session', async ({ page }) => {
  await signIn(page, admin);
  const client = await api(page.context(), 'POST', '/clients', { firstName: 'Noor', lastName: 'Vale' });
  await page.goto(`/clients/${client.id}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Noor Vale' })).toBeVisible();
  await page.getByLabel('New note').fill('The gate code is');

  const contact = page.getByRole('dialog', { name: 'Add a client contact' });
  const name = contact.getByLabel('Full name');
  const discard = page.getByRole('dialog', { name: 'Discard changes?' });
  const keep = discard.getByRole('button', { name: 'Keep editing' });
  const open = () => page.getByRole('button', { name: 'Add contact' }).first().click();

  await test.step('an unchanged dialog closes at once', async () => {
    await open();
    await page.keyboard.press('Escape');
    await expect(contact).toBeHidden();
  });

  await test.step('a changed one asks, however it is closed', async () => {
    await open();
    await name.fill('Ira Stone');
    for (const close of [
      () => page.keyboard.press('Escape'),
      () => page.mouse.click(5, 5),
      () => contact.getByRole('button', { name: 'Close dialog' }).click(),
      () => contact.getByRole('button', { name: 'Cancel' }).click(),
    ]) {
      await close();
      await expect(discard).toBeVisible();
      await keep.click();
      await expect(discard).toBeHidden();
    }
    // Escape closes the question, not the dialog behind it, also when it is pressed again and again.
    for (let press = 0; press < 5; press++) await page.keyboard.press('Escape');
    await expect(discard).toBeVisible();
    await keep.click();
    await expect(name).toHaveValue('Ira Stone');
  });

  await test.step('selecting text that ends outside the dialog does not close it', async () => {
    const box = await name.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(5, box.y, { steps: 5 });
    await page.mouse.up();
    await expect(name).toBeVisible();
    await expect(discard).toBeHidden();
  });

  const save = contact.getByRole('button', { name: 'Add contact' });
  await test.step('an ended session asks to sign in, over the dialog', async () => {
    await page.context().clearCookies();
    await save.click();
    const ended = page.getByRole('dialog', { name: 'Your session has ended' });
    await ended.getByLabel('Password').fill(admin.password);
    await ended.getByRole('button', { name: 'Sign in' }).click();
    await expect(ended).toBeHidden();
    await expect(name).toHaveValue('Ira Stone');
    await save.click();
    await expect(contact).toBeHidden();
    await expect(page.getByText('Ira Stone')).toBeVisible();
  });

  await expect(page.getByLabel('New note')).toHaveValue('The gate code is');

  await test.step('discarding closes the dialog', async () => {
    await open();
    await name.fill('Somebody else');
    await page.keyboard.press('Escape');
    await discard.getByRole('button', { name: 'Discard changes' }).click();
    await expect(contact).toBeHidden();
  });
});
