// Runs in Firefox, Safari's engine, an Android phone and an iPhone.
import { expect, test } from '@playwright/test';
import { busyStudent, openAs, pagesOf, request, settled } from './helpers';

test('every page opens without errors and fits the screen', async ({ browser }) => {
  test.slow();
  const data = await busyStudent();
  const page = await openAs(browser, data.student, '/');
  const errors: string[] = [];
  // Safari reports requests that were still running when the next page was opened; those are not mistakes.
  page.on('pageerror', error => { if (!error.message.includes('due to access control checks')) errors.push(error.message); });
  for (const [name, path] of pagesOf(data)) {
    await page.goto(path);
    await settled(page);
    const tooWide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect.soft(tooWide, `${name}: pixels wider than the screen`).toBeLessThanOrEqual(1);
    expect.soft(errors.splice(0), `${name}: errors in the page`).toEqual([]);
  }
});

test('the menu works, a message can be sent and a task can be added', async ({ browser }) => {
  const { student, friend } = await busyStudent();
  const page = await openAs(browser, student, '/');
  await settled(page);
  const menu = page.getByRole('button', { name: 'Open menu' });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole('complementary', { name: 'Main menu' }).getByRole('link', { name: /^Notes/ }).click();
  await expect(page).toHaveURL(/\/notes$/);

  await page.goto(`/messages/${friend.id}`);
  await page.getByPlaceholder('Aa').fill('Sent from this device');
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect.poll(async () => (await request('GET', `/messages/${student.id}`, { token: friend.token })).at(-1).body).toBe('Sent from this device');

  await page.goto('/todos');
  await page.getByRole('button', { name: 'Create A New Schedule' }).first().click();
  await page.getByRole('dialog').locator('#td-title').fill('Added on this device');
  await page.getByRole('dialog').getByRole('button', { name: /^Personal/ }).click();
  await page.getByRole('dialog').locator('button[type=submit]').click();
  await expect(page.getByText('Added on this device').first()).toBeVisible();
});
