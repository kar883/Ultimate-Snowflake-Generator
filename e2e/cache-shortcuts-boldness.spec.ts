import { expect, test } from '@playwright/test';
import * as THREE from 'three';
import { offsetBoldShapes } from '../src/utils/boldShapes';
import { BoundedResourceCache, geometryByteSize, modelCache3D } from '../src/geometryCache';
import { ImprovedSlotCutCache } from '../src/improvedSlotCache';

test('geometry caches evict least-recently-used entries and dispose cleared models', () => {
  const disposed: string[] = [];
  const cache = new BoundedResourceCache<THREE.BufferGeometry>(28, geometryByteSize, geometry => {
    disposed.push(geometry.name);
    geometry.dispose();
  });
  const geometry = (name: string, count = 3) => {
    const result = new THREE.BufferGeometry();
    result.name = name;
    result.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count), 3));
    return result;
  };
  cache.set('a', geometry('a'));
  cache.set('b', geometry('b'));
  cache.get('a');
  cache.set('c', geometry('c'));
  expect([...cache.keys()]).toEqual(['a', 'c']);
  expect(disposed).toEqual(['b']);
  const large = geometry('large', 9);
  cache.set('large', large);
  expect(cache.has('large')).toBe(false);
  expect(disposed).toEqual(['b']);
  cache.clear();
  expect(disposed).toEqual(['b', 'a', 'c']);
  large.dispose();

  const group = new THREE.Group();
  const mesh = new THREE.Mesh(geometry('model'), new THREE.MeshBasicMaterial());
  let geometryDisposed = false;
  let materialDisposed = false;
  mesh.geometry.addEventListener('dispose', () => { geometryDisposed = true; });
  mesh.material.addEventListener('dispose', () => { materialDisposed = true; });
  group.add(mesh);
  modelCache3D.set('model', group);
  modelCache3D.clear();
  expect(geometryDisposed).toBe(true);
  expect(materialDisposed).toBe(true);
});

test('clearing an in-flight slot cache prevents stale results from being retained', async () => {
  const cache = new ImprovedSlotCutCache();
  let finish!: (geometry: THREE.BufferGeometry) => void;
  const pending = cache.getOrCreateBaseGeometry('old', () => new Promise(resolve => { finish = resolve; }));
  cache.clear();
  const geometry = new THREE.BoxGeometry();
  finish(geometry);
  expect(await pending).toBe(geometry);
  expect(cache.getStats().sizes.baseGeometries).toBe(0);
  geometry.dispose();
});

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
  await page.getByRole('dialog', { name: 'Recover previous project?' }).getByRole('button', { name: 'Restore' }).click();
  await page.locator('[data-tutorial="tab-global"]').click();
  await expect(depth).toHaveValue('5');
  await depth.fill('3');
  await expect(saveDepth).toBeVisible();
  await saveDepth.click();
  await page.reload();
  await page.getByRole('dialog', { name: 'Recover previous project?' }).getByRole('button', { name: 'Restore' }).click();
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
  await page.getByRole('dialog', { name: 'Recover previous project?' }).getByRole('button', { name: 'Restore' }).click();
  await page.locator('[data-tutorial="settings"]').click();
  await modal.getByRole('button', { name: /Appearance/ }).click();
  await expect(color).toHaveValue('#123456');
  await color.fill('#38bdf8');
  await expect(saveColor).toBeVisible();
  await expect(modal.getByRole('button', { name: 'Reset Measurement Color' })).toHaveCount(0);
  await saveColor.click();
  await page.reload();
  await page.getByRole('dialog', { name: 'Recover previous project?' }).getByRole('button', { name: 'Restore' }).click();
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
    const modulePath = performance.getEntriesByType('resource')
      .map(entry => entry.name).find(name => name.includes('/src/geometryCache.ts'));
    if (!modulePath) throw new Error('Geometry cache module was not loaded');
    const { modelCache2D, geometryCache } = await import(/* @vite-ignore */ modulePath);
    const manifoldPath = performance.getEntriesByType('resource')
      .map(entry => entry.name).find(name => name.includes('/src/manifoldCSG.ts'));
    if (!manifoldPath) throw new Error('Manifold module was not loaded');
    const { initManifold } = await import(/* @vite-ignore */ manifoldPath);
    const state = window as Window & { cacheMarkerDisposed?: boolean; oldManifold?: object };
    if (op === 'set') {
      const threePath = '/node_modules/three/build/three.module.js';
      const { BoxGeometry } = await import(/* @vite-ignore */ threePath);
      const geometry = new BoxGeometry();
      state.cacheMarkerDisposed = false;
      geometry.addEventListener('dispose', () => { state.cacheMarkerDisposed = true; });
      geometryCache.hubs.set('test-cache-marker', geometry);
      modelCache2D.set('test-cache-marker', 'marker');
      state.oldManifold = await initManifold();
    }
    return {
      present: modelCache2D.has('test-cache-marker') || geometryCache.hubs.has('test-cache-marker'),
      disposed: state.cacheMarkerDisposed,
      manifoldReleased: op === 'has' ? state.oldManifold !== await initManifold() : false,
    };
  }, operation);
  await cache('set');
  await page.locator('input[type="file"][accept=".json"]').setInputFiles({
    name: 'project.json', mimeType: 'application/json', buffer: Buffer.concat(chunks),
  });
  await expect(page.getByText('Project loaded successfully!')).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'Generating 3D mesh...' })).toBeVisible();
  expect(await cache('has')).toEqual({ present: false, disposed: true, manifoldReleased: true });
  await cache('set');
  await page.locator('[data-tutorial="tab-global"]').click();
  await page.keyboard.press('Control+r');
  expect(await cache('has')).toEqual({ present: false, disposed: true, manifoldReleased: true });
  await cache('set');
  await page.locator('[data-tutorial="settings"]').click();
  const modal = page.locator('[data-shortcuts-modal]');
  await modal.locator('[data-tutorial="settings-tab-settings"]').click();
  await modal.getByRole('button', { name: 'Clear design cache' }).click();
  expect(await cache('has')).toEqual({ present: false, disposed: true, manifoldReleased: true });
});

test('Manifold initialization is shared and can be released without reviving an old instance', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('snowflake_tutorial_disabled', '1'));
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const modulePath = performance.getEntriesByType('resource')
      .map(entry => entry.name).find(name => name.includes('/src/manifoldCSG.ts'));
    if (!modulePath) throw new Error('Manifold module was not loaded');
    const { initManifold, releaseManifoldInstance } = await import(/* @vite-ignore */ modulePath);
    releaseManifoldInstance();
    const first = initManifold();
    const shared = initManifold();
    releaseManifoldInstance();
    const current = initManifold();
    const [oldModule, sharedModule, currentModule] = await Promise.all([first, shared, current]);
    return {
      shared: oldModule === sharedModule,
      replaced: oldModule !== currentModule,
      retained: await initManifold() === currentModule,
    };
  });
  expect(result).toEqual({ shared: true, replaced: true, retained: true });
});
