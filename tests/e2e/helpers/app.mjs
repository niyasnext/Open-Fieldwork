// Shared by the browser tests: accounts, sign-in and records they need.
import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';

export const admin = {
  email: process.env.BOOTSTRAP_ADMIN_EMAIL.trim().toLowerCase(),
  password: process.env.BOOTSTRAP_ADMIN_PASSWORD,
};

/** Calls the API as the signed-in user of a browser context, for records that a test needs but does not check. */
export async function api(context, method, path, data) {
  const response = await context.request.fetch(`/api/v1${path}`, {
    method,
    data,
    headers: { Origin: 'http://localhost:3100' },
  });
  expect(response.ok(), `${method} ${path}: ${response.status()} ${await response.text()}`).toBe(true);
  return response.json();
}

/** Signs in on the sign-in page. */
export async function signIn(page, { email, password }) {
  await page.goto('/');
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Your business, at a glance' })).toBeVisible();
}

/** Signs an administrator in and adds a field worker with a name and address of its own. */
export async function addFieldWorker(adminContext, name) {
  const worker = { name, email: `field-${randomUUID()}@example.invalid`, password: randomUUID() };
  const user = await api(adminContext, 'POST', '/users', { ...worker, role: 'FIELD' });
  return { ...worker, id: user.id };
}
