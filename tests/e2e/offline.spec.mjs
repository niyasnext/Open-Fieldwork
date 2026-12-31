// Field workers lose their connection: what they saved meanwhile must reach the office once it is back.
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { addFieldWorker, admin, api, signIn } from './helpers/app.mjs';

test('answers saved offline can still be saved after someone else changed the checklist', async ({ page, browser }) => {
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

  const phone = await browser.newContext({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });
  const screen = await phone.newPage();
  await signIn(screen, worker);
  await screen.goto(`/jobs/${job.id}`);
  await screen.getByRole('button', { name: 'Open form' }).click();
  const form = screen.getByRole('dialog', { name: template.name });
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
