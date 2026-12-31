// Field workers lose their connection: what they saved meanwhile must reach the office once it is back.
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { addFieldWorker, admin, api, signIn } from './helpers/app.mjs';

const phoneSize = { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true };

/** A field worker's visit tomorrow with a checklist to fill in. */
async function roofCheck(page) {
  await signIn(page, admin);
  const office = page.context();
  const worker = await addFieldWorker(office, 'Robin Hill');
  const client = await api(office, 'POST', '/clients', { firstName: 'Ida', lastName: 'Stone' });
  const job = await api(office, 'POST', '/jobs', {
    clientId: client.id,
    title: 'Roof check',
    lineItems: [{ name: 'Inspection', quantity: 1, unitPriceCents: 5000 }],
  });
  const start = Date.now() + 24 * 3_600_000;
  const visit = await api(office, 'POST', `/jobs/${job.id}/visits`, {
    startAt: new Date(start).toISOString(),
    endAt: new Date(start + 3_600_000).toISOString(),
    assignedUserIds: [worker.id],
  });
  const template = await api(office, 'POST', '/checklist-templates', {
    name: `Roof ${randomUUID()}`,
    autoAttachJobs: false,
    autoAttachAssessments: false,
    sections: [
      {
        id: 'roof',
        title: 'Roof',
        fields: [{ id: 'condition', type: 'SHORT_TEXT', label: 'Condition', required: true }],
      },
    ],
  });
  await api(office, 'POST', `/visits/${visit.id}/checklists`, { templateId: template.id });
  const [instance] = await api(office, 'GET', `/visits/${visit.id}/checklists`);
  return { office, worker, job, template, instance };
}
async function openForm(screen, { worker, job, template }) {
  await signIn(screen, worker);
  await screen.goto(`/jobs/${job.id}`);
  await screen.getByRole('button', { name: 'Open form' }).click();
  return screen.getByRole('dialog', { name: template.name });
}

test('answers saved offline can still be saved after someone else changed the checklist', async ({ page, browser }) => {
  const check = await roofCheck(page);
  const { office, instance } = check;
  const phone = await browser.newContext(phoneSize);
  const screen = await phone.newPage();
  const form = await openForm(screen, check);
  const condition = form.getByLabel(/Condition/);
  await phone.setOffline(true);
  await condition.fill('Two tiles are loose');
  await form.getByRole('button', { name: 'Save responses' }).click();
  await expect(form.getByText('Saved on this device.')).toBeVisible();

  await api(office, 'POST', `/checklist-instances/${instance.id}/save`, {
    version: instance.version,
    idempotencyKey: randomUUID(),
    answers: { condition: 'Not looked at yet' },
  });
  await phone.setOffline(false);
  await expect(form.getByText('Their answers are shown below')).toBeVisible();
  await expect(condition).toHaveValue('Not looked at yet');
  await form.getByRole('button', { name: 'Review my answers' }).click();
  await expect(condition).toHaveValue('Two tiles are loose');
  await form.getByRole('button', { name: 'Save responses' }).click();
  await expect(form.getByText('Responses saved.')).toBeVisible();
  const saved = await api(office, 'GET', `/checklist-instances/${instance.id}`);
  expect(saved.answers.condition).toBe('Two tiles are loose');
});

// The first page somebody opens has no copy on the device yet, so nothing answers when it loads again offline.
test('an open form stays when the connection is lost before the device has a copy of the page', async ({
  page,
  browser,
}) => {
  const check = await roofCheck(page);
  const phone = await browser.newContext({ ...phoneSize, serviceWorkers: 'block' });
  const screen = await phone.newPage();
  const form = await openForm(screen, check);
  await phone.setOffline(true);
  await form.getByLabel(/Condition/).fill('Moss on the north side');
  const refresh = screen.waitForEvent('requestfailed', (request) => request.url().endsWith(`/jobs/${check.job.id}`));
  await form.getByRole('button', { name: 'Save responses' }).click();
  await refresh;
  await expect(form.getByText('Saved on this device.')).toBeVisible();
  await expect(screen.getByText('1 change waiting to sync')).toBeVisible();

  await phone.setOffline(false);
  await expect(form.getByText('1 of 1 required answers saved')).toBeVisible();
  await expect(form.getByLabel(/Condition/)).toHaveValue('Moss on the north side');
  const saved = await api(check.office, 'GET', `/checklist-instances/${check.instance.id}`);
  expect(saved.answers.condition).toBe('Moss on the north side');
});

test('a session that ended while offline is renewed over the page, and what waited is sent', async ({
  page,
  browser,
}) => {
  const check = await roofCheck(page);
  const phone = await browser.newContext(phoneSize);
  const screen = await phone.newPage();
  const form = await openForm(screen, check);
  await phone.setOffline(true);
  await form.getByLabel(/Condition/).fill('Gutter is blocked');
  await form.getByRole('button', { name: 'Save responses' }).click();
  await expect(form.getByText('Saved on this device.')).toBeVisible();
  await form.getByRole('button', { name: 'Close dialog' }).click();

  await phone.clearCookies();
  await phone.setOffline(false);
  const banner = screen.getByRole('button', { name: 'Sign in to sync 1 change kept on this device.' });
  await expect(banner).toBeVisible();
  const ended = screen.getByRole('dialog', { name: 'Your session has ended' });
  // The page looks for news by itself, so it may have asked already.
  if (!(await ended.isVisible())) await banner.click();
  await expect(screen.getByRole('heading', { level: 1, name: 'Roof check' })).toBeVisible();
  await ended.getByLabel('Password').fill(check.worker.password);
  await ended.getByRole('button', { name: 'Sign in' }).click();
  await expect(ended).toBeHidden();
  await expect(banner).toBeHidden();
  await expect
    .poll(async () => (await api(check.office, 'GET', `/checklist-instances/${check.instance.id}`)).answers.condition)
    .toBe('Gutter is blocked');
});
