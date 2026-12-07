import { expect, test, type Page } from '@playwright/test';

const draftPrefix = 'snowflake-recovery-draft-v1:';

async function openApp(page: Page) {
  await page.addInitScript(() => localStorage.setItem('snowflake_tutorial_disabled', '1'));
  await page.goto('/');
  await page.locator('[data-tutorial="tab-global"]').waitFor({ timeout: 120_000 });
}

async function renameProject(page: Page, name: string) {
  const projectName = page.getByRole('textbox', { name: 'PROJECT NAME' });
  await projectName.fill(name);
  await projectName.blur();
  await expect(projectName).toHaveValue(name);
  await page.waitForFunction(({ prefix, expected }) => {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(prefix) && JSON.parse(localStorage.getItem(key)!).config.projectName === expected) return true;
    }
    return false;
  }, { prefix: draftPrefix, expected: name });
}

test('offers to recover edits after reload and preserves them until a choice', async ({ page }) => {
  await openApp(page);
  await renameProject(page, 'Recovered design');
  await page.reload();
  const dialog = page.getByRole('dialog', { name: 'Recover previous project?' });
  await expect(dialog).toContainText('Recovered design');
  await page.reload();
  await expect(dialog).toContainText('Recovered design');
  await dialog.getByRole('button', { name: 'Restore' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('textbox', { name: 'PROJECT NAME' })).toHaveValue('Recovered design');

  await page.reload();
  await expect(dialog).toContainText('Recovered design');
  await dialog.getByRole('button', { name: 'Start fresh' }).click();
  await expect(page.getByRole('textbox', { name: 'PROJECT NAME' })).not.toHaveValue('Recovered design');
  await page.reload();
  await expect(dialog).toHaveCount(0);
});

test('keeps tab drafts separate and offers the latest draft in a new browser session', async ({ page, browser }) => {
  await openApp(page);
  await renameProject(page, 'First tab');
  const second = await page.context().newPage();
  await openApp(second);
  await second.getByRole('dialog', { name: 'Recover previous project?' }).getByRole('button', { name: 'Start fresh' }).click();
  await renameProject(second, 'Second tab');
  await page.reload();
  const dialog = page.getByRole('dialog', { name: 'Recover previous project?' });
  await expect(dialog).toContainText('First tab');

  const storageState = await page.context().storageState();
  const restarted = await browser.newContext({ storageState });
  try {
    const restoredPage = await restarted.newPage();
    await openApp(restoredPage);
    await expect(restoredPage.getByRole('dialog', { name: 'Recover previous project?' })).toContainText('Second tab');
  } finally {
    await restarted.close();
  }
});

test('warns when browser storage cannot save a recovery copy', async ({ page }) => {
  await page.addInitScript(prefix => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key.startsWith(prefix)) throw new DOMException('Storage full', 'QuotaExceededError');
      return original.call(this, key, value);
    };
  }, draftPrefix);
  await openApp(page);
  await page.getByRole('textbox', { name: 'PROJECT NAME' }).fill('Cannot autosave');
  await page.getByRole('textbox', { name: 'PROJECT NAME' }).blur();
  await expect(page.getByText('Could not save a recovery copy. Save your project to a file to avoid losing changes.')).toBeVisible();
});

test('flushes changed state when the page is hidden', async ({ page }) => {
  await openApp(page);
  await page.locator('[data-tutorial="tab-global"]').click();
  await page.getByRole('slider', { name: 'Extrusion Depth' }).fill('5');
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
  await page.reload();
  await page.getByRole('dialog', { name: 'Recover previous project?' }).getByRole('button', { name: 'Restore' }).click();
  await page.locator('[data-tutorial="tab-global"]').click();
  await expect(page.getByRole('slider', { name: 'Extrusion Depth' })).toHaveValue('5');
});

test('preserves and reports a malformed recovery copy', async ({ page }) => {
  const corrupt = JSON.stringify({ savedAt: 1, config: { projectName: 'Broken', layers: [null] } });
  await page.addInitScript(({ prefix, raw }) => localStorage.setItem(prefix + 'broken', raw), { prefix: draftPrefix, raw: corrupt });
  await openApp(page);
  await expect(page.getByText('A recovery copy could not be read. It has not been deleted.')).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Recover previous project?' })).toHaveCount(0);
  expect(await page.evaluate(prefix => localStorage.getItem(prefix + 'broken'), draftPrefix)).toBe(corrupt);
});
