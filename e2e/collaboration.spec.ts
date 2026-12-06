import { expect, test, type Browser, type Page } from '@playwright/test';

const openEditor = async (browser: Browser, room: string): Promise<Page> => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`/?room=${room}`);
  await expect(page.getByTestId('status')).toHaveText('Live');
  return page;
};

/** Unique per test run; parallel workers must never share a room. */
const uniqueRoom = (label: string): string =>
  `e2e-${label}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

const editor = (page: Page) => page.getByTestId('editor');
const offlineSwitch = (page: Page) => page.getByTestId('offline-toggle');

test.describe('two browsers editing one document', () => {
  test('edits and cursors appear live in the other browser', async ({ browser }) => {
    const room = uniqueRoom('live');
    const alice = await openEditor(browser, room);
    const bob = await openEditor(browser, room);

    await expect(alice.getByTestId('peer-avatar')).toHaveCount(1);
    await editor(alice).click();
    await editor(alice).pressSequentially('Hello from Alice');
    await expect(editor(bob)).toHaveValue('Hello from Alice');

    await editor(bob).click();
    await editor(bob).press('End');
    await editor(bob).pressSequentially(' and Bob');
    await expect(editor(alice)).toHaveValue('Hello from Alice and Bob');

    // Bob's caret is rendered in Alice's editor.
    await expect(alice.getByTestId('peer-caret')).toHaveCount(1);
  });

  test('concurrent typing in both browsers converges', async ({ browser }) => {
    const room = uniqueRoom('concurrent');
    const alice = await openEditor(browser, room);
    const bob = await openEditor(browser, room);
    await editor(alice).click();
    await editor(alice).pressSequentially('|');
    await expect(editor(bob)).toHaveValue('|');

    await editor(bob).click();
    await editor(bob).press('End');
    await Promise.all([
      editor(alice).pressSequentially('aaaaaaaaaa', { delay: 15 }),
      editor(bob).pressSequentially('bbbbbbbbbb', { delay: 15 }),
    ]);

    await expect
      .poll(async () => [await editor(alice).inputValue(), await editor(bob).inputValue()])
      .toEqual([expect.stringMatching(/^.{21}$/), expect.stringMatching(/^.{21}$/)]);
    const [a, b] = [await editor(alice).inputValue(), await editor(bob).inputValue()];
    expect(a).toBe(b);
    expect(a.replace(/[^a]/g, '')).toHaveLength(10);
    expect(a.replace(/[^b]/g, '')).toHaveLength(10);
  });

  test('offline edits on both sides merge after reconnecting', async ({ browser }) => {
    const room = uniqueRoom('offline');
    const alice = await openEditor(browser, room);
    const bob = await openEditor(browser, room);
    await editor(alice).click();
    await editor(alice).pressSequentially('shared line');
    await expect(editor(bob)).toHaveValue('shared line');

    await offlineSwitch(bob).click();
    await expect(bob.getByTestId('status')).toHaveText('Offline');

    await editor(alice).press('Home');
    await editor(alice).pressSequentially('A: ');
    await editor(bob).click();
    await editor(bob).press('End');
    await editor(bob).pressSequentially(' :B');
    await expect(editor(alice)).toHaveValue('A: shared line');
    await expect(editor(bob)).toHaveValue('shared line :B');

    await offlineSwitch(bob).click();
    await expect(bob.getByTestId('status')).toHaveText('Live');
    await expect(editor(alice)).toHaveValue('A: shared line :B');
    await expect(editor(bob)).toHaveValue('A: shared line :B');
  });
});
