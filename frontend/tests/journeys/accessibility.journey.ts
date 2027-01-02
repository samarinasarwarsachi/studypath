// Can people who use a screen reader, or only a keyboard, use the website?
// Automatic checks find roughly a third of such problems, so a pass does not replace trying it by hand.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { busyStudent, homeSearch, newUser, openAs, pagesOf, settled, stayLocal } from './helpers';

// Known problems on 2 January 2027: page -> rule -> how many places. They still have to be fixed in the website.
// The test fails when a page gets a new or extra problem. Lower or remove a number after fixing something.
const contrast = 'color-contrast', badge = 'label-content-name-mismatch';
const KNOWN: Record<string, Record<string, number>> = {
  'landing page': { [contrast]: 1 }, // the see-through button; it is also behind the sign-in window
  'sign-in window': { [contrast]: 2 },
  home: { [contrast]: 3, [badge]: 1 },
  courses: { 'aria-allowed-attr': 1, [badge]: 1 },
  lecture: { [badge]: 1 },
  notes: { [contrast]: 2, [badge]: 2 },
  'note editor': { 'aria-input-field-name': 1 },
  books: { [contrast]: 2, [badge]: 2 },
  research: { [contrast]: 2, [badge]: 2 },
  'to-do': { [contrast]: 2, [badge]: 1 },
  messages: { [badge]: 1 },
  chat: { [contrast]: 2, [badge]: 1 },
  assistant: { [contrast]: 11, [badge]: 1 },
  profile: { [contrast]: 10 },
  'public profile': { [contrast]: 1 },
};

/** New problems that stop or seriously hinder people, one line each. */
async function problems(page: Page, name: string) {
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  return violations.filter(v => v.impact === 'critical' || v.impact === 'serious')
    .filter(v => v.nodes.length > (KNOWN[name]?.[v.id] ?? 0))
    .map(v => `${v.id} (${v.impact}, ${v.nodes.length}x): ${v.help}. For example ${v.nodes[0].target.join(' ')}`);
}

test('accessibility: the page for guests', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' }); // without the moving light, every run measures the same colours
  await stayLocal(page);
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sign In', exact: true }).first()).toBeVisible();
  expect.soft(await problems(page, 'landing page'), 'landing page').toEqual([]);
  await page.getByRole('button', { name: 'Sign In', exact: true }).first().click();
  await expect(page.getByLabel('E-mail')).toBeVisible();
  expect.soft(await problems(page, 'sign-in window'), 'sign-in window').toEqual([]);
});

test('accessibility: every page for students', async ({ browser }) => {
  test.slow();
  const data = await busyStudent();
  const page = await openAs(browser, data.student, '/');
  for (const [name, path] of pagesOf(data)) {
    await page.goto(path);
    await settled(page);
    expect.soft(await problems(page, name), name).toEqual([]);
  }
});

test('keyboard: sign in without a mouse', async ({ page }) => {
  const user = await newUser('keyboard');
  await stayLocal(page);
  await page.goto('/');
  const open = page.getByRole('button', { name: 'Sign In', exact: true }).first();
  await expect(open).toBeVisible();
  for (let i = 0; i < 40 && !(await open.evaluate(el => el === document.activeElement)); i++) await page.keyboard.press('Tab');
  await expect(open).toBeFocused();
  await page.keyboard.press('Enter');
  await page.getByLabel('E-mail').focus();
  await page.keyboard.type(`${user.username}@test.dev`);
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Password', { exact: true })).toBeFocused();
  await page.keyboard.type('Valid123!');
  await page.keyboard.press('Enter');
  await expect(page.getByLabel(homeSearch)).toBeVisible();
});

test('keyboard: a window takes the focus and closes with Escape', async ({ browser }) => {
  const page = await openAs(browser, await newUser('escape'), '/notes');
  await page.getByRole('button', { name: 'Create New Folder' }).first().focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate(el => el.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});
