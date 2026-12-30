// The public request form when something goes wrong: a visitor must see what happened, and lose nothing they typed.
import { expect, test } from '@playwright/test';
import { admin, api, signIn } from './helpers/app.mjs';

const question = (id, type, label) => ({ id, type, label, required: false });

test('a visitor sends a request in spite of a wrong answer and a lost connection', async ({ page, browser }) => {
  await signIn(page, admin);
  const form = await api(page.context(), 'POST', '/request-forms', {
    title: 'Garden work',
    sections: [
      {
        id: 'garden',
        title: 'Your garden',
        questions: [question('lawn', 'AREA', 'Lawn size'), question('photos', 'IMAGE', 'Photos')],
      },
      { id: 'other', title: 'Anything else', questions: [question('notes', 'SHORT', 'Notes')] },
    ],
    pages: true,
    active: true,
    isDefault: false,
    serviceAreaOnly: false,
    booking: null,
  });

  const visitor = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
  const next = visitor.getByRole('button', { name: 'Next' });
  const send = visitor.getByRole('button', { name: 'Send request' });
  await visitor.goto(`/request/${form.slug}`);
  await visitor.getByLabel('First name').fill('Kim');
  await visitor.getByLabel('Last name').fill('Lake');
  await visitor.getByRole('textbox', { name: 'Email' }).fill('kim@example.invalid');
  await visitor.getByLabel('Service address').fill('1 Example Street');
  await next.click();

  await test.step('an answer the server refuses is shown on its own step', async () => {
    await visitor.getByLabel('Lawn size length').fill('-5');
    await visitor.getByLabel('Lawn size width').fill('10');
    await next.click();
    await visitor.getByLabel('Notes').fill('Ring the bell');
    await send.click();
    await expect(visitor.getByText('Enter a length and width above zero')).toBeVisible();
    await visitor.getByLabel('Lawn size length').fill('5');
    await next.click();
  });

  await test.step('a lost connection is told, and the answers stay', async () => {
    await visitor.route('**/submissions', (route) => route.abort('internetdisconnected'));
    await send.click();
    await expect(visitor.getByText('Check your connection and try again')).toBeVisible();
    await expect(visitor.getByLabel('Notes')).toHaveValue('Ring the bell');
    await visitor.unroute('**/submissions');
    await send.click();
    await expect(visitor.getByText('has your request')).toBeVisible();
  });
});

test('images added or removed while others upload are neither lost nor brought back', async ({ page, browser }) => {
  await signIn(page, admin);
  const form = await api(page.context(), 'POST', '/request-forms', {
    title: 'Photos only',
    sections: [{ id: 'garden', title: 'Your garden', questions: [question('photos', 'IMAGE', 'Photos')] }],
    pages: false,
    active: true,
    isDefault: false,
    serviceAreaOnly: false,
    booking: null,
  });
  const visitor = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
  // The uploads are answered here, each when the test says so: this is about the page, not the storage.
  const waiting = [];
  let count = 0;
  await visitor.route('**/request-forms/*/images', (route) => {
    const id = `image${++count}`;
    return route.fulfill({ json: { id, token: 'x', uploadUrl: `/upload/${id}`, expiresInSeconds: 300 } });
  });
  await visitor.route('**/upload/*', (route) => route.fulfill({ status: 200 }));
  await visitor.route('**/images/*/complete', (route) => waiting.push(() => route.fulfill({ json: {} })));
  const finishOne = async () => {
    await expect.poll(() => waiting.length).toBeGreaterThan(0);
    await waiting.shift()();
  };

  await visitor.goto(`/request/${form.slug}`);
  const input = visitor.getByLabel('Photos: add images');
  const file = (name) => ({ name, mimeType: 'image/png', buffer: Buffer.from('image') });
  const added = visitor.getByRole('button', { name: /^Remove / });
  await input.setInputFiles([file('first.png')]);
  await expect(visitor.getByText('Uploading first.png')).toBeVisible();
  await input.setInputFiles([file('second.png')]);
  await finishOne();
  await finishOne();
  await expect(added).toHaveCount(2);

  await input.setInputFiles([file('third.png')]);
  await expect(visitor.getByText('Uploading third.png')).toBeVisible();
  await visitor.getByRole('button', { name: 'Remove first.png' }).click();
  await finishOne();
  await expect(visitor.getByRole('button', { name: 'Remove third.png' })).toBeVisible();
  await expect(added).toHaveCount(2);
  await expect(visitor.getByRole('button', { name: 'Remove first.png' })).toBeHidden();
});
