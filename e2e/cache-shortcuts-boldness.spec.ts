import { expect, test } from '@playwright/test';
import * as THREE from 'three';
import { offsetBoldShapes } from '../src/utils/boldShapes';

test('boldness expands the outline and contracts holes without adding an edge profile', () => {
  const shape = new THREE.Shape([
    new THREE.Vector2(0, 0), new THREE.Vector2(10, 0),
    new THREE.Vector2(10, 10), new THREE.Vector2(0, 10),
  ]);
  shape.holes.push(new THREE.Path([
    new THREE.Vector2(3, 3), new THREE.Vector2(3, 7),
    new THREE.Vector2(7, 7), new THREE.Vector2(7, 3),
  ]));
  const [bold] = offsetBoldShapes([shape], 2, 24);
  const bounds = new THREE.Box2().setFromPoints(bold.getPoints());
  expect(bounds.min.x).toBeCloseTo(-1, 3);
  expect(bounds.max.x).toBeCloseTo(11, 3);
  const hole = new THREE.Box2().setFromPoints(bold.holes[0].getPoints());
  expect(hole.min.x).toBeCloseTo(4, 3);
  expect(hole.max.x).toBeCloseTo(6, 3);
  const geometry = new THREE.ExtrudeGeometry(bold, { depth: 3, bevelEnabled: false });
  const heights = new Set(Array.from(geometry.attributes.position.array).filter((_, i) => i % 3 === 2));
  expect([...heights].sort()).toEqual([0, 3]);
  geometry.dispose();
});

test('factory values can be saved again after changing defaults', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('snowflake_tutorial_disabled', '1'));
  await page.goto('/');
  await page.locator('[data-tutorial="tab-global"]').click();
  const depth = page.getByRole('slider', { name: 'Extrusion Depth' });
  const saveDepth = page.getByRole('button', { name: 'Save Default Extrusion Depth' });
  await expect(depth).toHaveValue('3');
  await depth.fill('5');
  await saveDepth.click();
  await page.reload();
  await page.locator('[data-tutorial="tab-global"]').click();
  await expect(depth).toHaveValue('5');
  await depth.fill('3');
  await expect(saveDepth).toBeVisible();
  await saveDepth.click();
  await page.reload();
  await page.locator('[data-tutorial="tab-global"]').click();
  await expect(depth).toHaveValue('3');

  await page.locator('[data-tutorial="settings"]').click();
  const modal = page.locator('[data-shortcuts-modal]');
  await modal.getByRole('button', { name: /Appearance/ }).click();
  const color = modal.getByLabel('Measurement Color', { exact: true });
  const saveColor = modal.getByRole('button', { name: 'Save Default Measurement Color' });
  await color.fill('#123456');
  await saveColor.click();
  await page.reload();
  await page.locator('[data-tutorial="settings"]').click();
  await modal.getByRole('button', { name: /Appearance/ }).click();
  await expect(color).toHaveValue('#123456');
  await color.fill('#38bdf8');
  await expect(saveColor).toBeVisible();
  await expect(modal.getByRole('button', { name: 'Reset Measurement Color' })).toHaveCount(0);
  await saveColor.click();
  await page.reload();
  await page.locator('[data-tutorial="settings"]').click();
  await modal.getByRole('button', { name: /Appearance/ }).click();
  await expect(color).toHaveValue('#38bdf8');
});

test('shortcuts switch planes, record without triggering actions, and persist', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('snowflake_tutorial_disabled', '1'));
  await page.goto('/');
  await page.locator('[data-tutorial="tab-global"]').waitFor();
  await page.keyboard.press('Alt+6');
  await expect(page.getByText('Sync All Planes', { exact: true }).first()).toBeVisible();
  await page.locator('[data-tutorial="settings"]').click();
  const modal = page.locator('[data-shortcuts-modal]');
  const row = modal.locator('div').filter({ hasText: /^Switch to Planes Tab/ }).last();
  await row.locator('button').click();
  await page.keyboard.press('Alt+7');
  await modal.getByRole('button', { name: 'Save Changes' }).click();
  await page.reload();
  await page.locator('[data-tutorial="tab-global"]').waitFor();
  await page.keyboard.press('Alt+1');
  await page.keyboard.press('Alt+7');
  await expect(page.getByText('Sync All Planes', { exact: true }).first()).toBeVisible();
  await page.locator('[data-tutorial="settings"]').click();
  await modal.locator('[data-tutorial="settings-tab-settings"]').click();
  await modal.getByRole('button', { name: 'Clear design cache' }).click();
  await expect(page.getByText('Design caches cleared and model refreshed.')).toBeVisible();
});

test('loading, force refresh, and manual clearing discard cached models', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('snowflake_tutorial_disabled', '1'));
  await page.goto('/');
  await page.locator('[data-tutorial="tab-global"]').waitFor();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('[data-tutorial="save"]').click(),
  ]);
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  const cache = async (operation: 'set' | 'has') => page.evaluate(async op => {
    const modulePath = '/src/geometryCache.ts';
    const { modelCache2D } = await import(/* @vite-ignore */ modulePath);
    if (op === 'set') modelCache2D.set('test-cache-marker', 'marker');
    return modelCache2D.has('test-cache-marker');
  }, operation);
  await cache('set');
  await page.locator('input[type="file"][accept=".json"]').setInputFiles({
    name: 'project.json', mimeType: 'application/json', buffer: Buffer.concat(chunks),
  });
  await expect(page.getByText('Project loaded successfully!')).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'Generating 3D mesh...' })).toBeVisible();
  expect(await cache('has')).toBe(false);
  await cache('set');
  await page.locator('[data-tutorial="tab-global"]').click();
  await page.keyboard.press('Control+r');
  expect(await cache('has')).toBe(false);
  await cache('set');
  await page.locator('[data-tutorial="settings"]').click();
  const modal = page.locator('[data-shortcuts-modal]');
  await modal.locator('[data-tutorial="settings-tab-settings"]').click();
  await modal.getByRole('button', { name: 'Clear design cache' }).click();
  expect(await cache('has')).toBe(false);
});
