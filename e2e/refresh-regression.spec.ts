import { expect, test, type Page } from '@playwright/test';
import type { SnowflakeConfig } from '../src/types';
import { createDefaultConfig, createDefaultHub } from '../src/defaults';

test.setTimeout(240_000);

async function settled(page: Page) {
  await page.waitForTimeout(500);
  await expect(page.getByText('Generating…', { exact: true })).toBeHidden({ timeout: 120_000 });
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.waitForTimeout(500);
}

test('2D preview returns to the base plane when slots are off', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('snowflake_tutorial_disabled', '1'));
  await page.goto('/');
  const config = createDefaultConfig();
  Object.assign(config, { projectName: '2D slot view', slotEnabled: false, syncAllLayers: false });
  config.layers.forEach((layer, index) => {
    layer.enabled = true;
    layer.primary.enabled = false;
    layer.textGroups?.forEach(group => { group.enabled = false; });
    layer.hubs = [{ ...createDefaultHub(`view-hub-${index}`), enabled: true }];
    layer.hangingRing = { enabled: true, x: index * 10, y: 0, innerDiameter: 9, outerDiameter: 12 };
  });
  await page.locator('input[type="file"][accept=".json"]').setInputFiles({
    name: '2d-slot-view.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(config)),
  });
  await expect(page.getByRole('textbox', { name: 'PROJECT NAME' })).toHaveValue('2D slot view');
  const preview = page.locator('[data-tutorial="preview"]');
  const planes = preview.locator('[data-plane-geometry]');
  const rings = preview.locator('[data-hanging-ring-overlay]');
  const world = preview.locator('svg.cursor-move > g');
  await expect(planes).toHaveCount(1);
  await expect(planes.first()).toHaveAttribute('data-plane-geometry', config.layers[0].id);
  await expect(rings).toHaveCount(1);
  await expect(rings.first()).toHaveAttribute('data-hanging-ring-overlay', config.layers[0].id);
  await expect(preview.locator('[data-slot-preview]')).toHaveCount(0);
  const initialTransform = await world.getAttribute('transform');

  const slots = page.locator('[data-tutorial="slots"] button').first();
  const slotMenu = page.locator('[data-tutorial="slots"] button').nth(1);
  await slots.click();
  await expect(planes).toHaveCount(3);
  await expect(rings).toHaveCount(3);
  await expect(preview.locator('[data-slot-preview]')).toHaveCount(3);
  await slotMenu.click();
  await page.locator('[data-tutorial="slots-menu"] button', { hasText: /^2-plane$/i }).click();
  await expect(planes).toHaveCount(2);
  await expect(rings).toHaveCount(2);
  await slots.click();
  await expect(planes).toHaveCount(1);
  await expect(rings).toHaveCount(1);
  await slots.click();
  await expect(planes).toHaveCount(2);
  if (!await page.locator('[data-tutorial="slots-menu"]').isVisible()) await slotMenu.click();
  await page.locator('[data-tutorial="slots-menu"] button', { hasText: /^3-plane$/i }).click();
  await expect(planes).toHaveCount(3);
  await expect(rings).toHaveCount(3);

  const saveConfig = async () => {
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('[data-tutorial="save"]').click(),
    ]);
    const stream = await download.createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as SnowflakeConfig;
  };
  const before = await saveConfig();
  await preview.locator('svg.cursor-move').hover();
  await page.mouse.wheel(0, -600);
  await expect(world).not.toHaveAttribute('transform', initialTransform!);
  await slots.click();
  await expect(planes).toHaveCount(1);
  await expect(rings).toHaveCount(1);
  await expect(preview.locator('[data-slot-preview]')).toHaveCount(0);
  await expect(world).toHaveAttribute('transform', initialTransform!);
  const after = await saveConfig();
  expect(after.slotEnabled).toBe(false);
  expect(after.layers).toEqual(before.layers);
});

test('2D preview indicates when the base plane is disabled with slots off', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('snowflake_tutorial_disabled', '1'));
  await page.goto('/');
  const config = createDefaultConfig();
  config.projectName = 'Disabled 2D base';
  config.layers[0].enabled = false;
  config.layers[1].enabled = true;
  await page.locator('input[type="file"][accept=".json"]').setInputFiles({
    name: 'disabled-2d-base.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(config)),
  });
  await expect(page.getByRole('textbox', { name: 'PROJECT NAME' })).toHaveValue('Disabled 2D base');
  const preview = page.locator('[data-tutorial="preview"]');
  await expect(preview.locator('[data-plane-geometry]')).toHaveCount(0);
  await expect(preview.getByText('Base plane is disabled (enable it to show the 2D preview)')).toBeVisible();
  await page.locator('[data-tutorial="settings"]').click();
  await page.locator('[data-shortcuts-modal]').getByRole('button', { name: 'Español' }).click();
  await expect(preview.getByText('El plano base está desactivado (actívalo para ver la vista previa 2D)')).toBeVisible();
});

test('refresh rebuilds the latest loaded and edited slot configuration', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('snowflake_tutorial_disabled', '1'));
  await page.goto('/');
  await page.locator('[data-tutorial="tab-global"]').waitFor({ timeout: 120_000 });

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('[data-tutorial="save"]').click(),
  ]);
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  const config: SnowflakeConfig = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  Object.assign(config, {
    projectName: 'Refresh regression', slotEnabled: false, slotMode: '3-plane',
    slotBridgesEnabled: false, quality: 'low', bevelEnabled: false, extrusionDepth: 3,
  });
  config.layers.forEach((layer, index) => {
    layer.enabled = index === 0;
    layer.primary.enabled = false;
    layer.secondary.enabled = false;
    layer.secondaryEnabled = false;
    layer.textGroups?.forEach(group => { group.enabled = false; });
    layer.abstracts = [];
    layer.images = [];
    layer.hubs = [{
      id: `refresh-hub-${index}`, enabled: true, shape: 'circle', sides: 6,
      outerRadius: 35, hollow: false, wallThickness: 5, starRatio: 0.5,
      rotationOffset: 0, oscillationEnabled: false, oscillationAmplitude: 0, oscillationFrequency: 6,
    }];
  });
  await page.locator('input[type="file"][accept=".json"]').setInputFiles({
    name: 'refresh.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(config)),
  });
  await expect(page.getByRole('textbox', { name: 'PROJECT NAME' })).toHaveValue('Refresh regression');
  await page.locator('[data-tutorial="view-3d"]').click();
  await settled(page);
  const rows = page.locator('[data-tutorial="planes-panel"] > div:nth-child(2) > div');
  await expect(rows).toHaveCount(1);

  const slots = page.locator('[data-tutorial="slots"] button').first();
  await slots.click();
  await expect(slots).toContainText('ON');
  await expect(rows).toHaveCount(1); // Auto regeneration is off.
  await page.getByTitle('Force refresh 3D model').click();
  const meshStatus = page.getByRole('status').filter({ hasText: 'Generating 3D mesh...' });
  await expect(meshStatus).toBeVisible();
  const placement = await meshStatus.evaluate(status => {
    const toggle = document.querySelector('[data-tutorial="view-3d"]')?.parentElement;
    const autoRegen = document.querySelector('[data-tutorial="auto-regen"]');
    if (!toggle || !autoRegen) throw new Error('Preview controls not found');
    const notification = status.getBoundingClientRect();
    const toggleRect = toggle.getBoundingClientRect();
    const autoRect = autoRegen.getBoundingClientRect();
    return {
      belowToggle: notification.top >= toggleRect.bottom,
      aboveAutoRegen: notification.bottom <= autoRect.top,
      alignedRight: Math.abs(notification.right - toggleRect.right) < 1,
    };
  });
  expect(placement).toEqual({ belowToggle: true, aboveAutoRegen: true, alignedRight: true });
  await settled(page);
  await expect(rows).toHaveCount(3);

  // Loading a slotted preview must not immediately build the unused bridge variant.
  await page.waitForTimeout(2000);
  const slottedBridgeVariants = await page.evaluate(async () => {
    const modulePath = performance.getEntriesByType('resource')
      .map(entry => entry.name).find(name => name.includes('/src/geometryCache.ts'));
    if (!modulePath) throw new Error('Geometry cache module was not loaded');
    const { modelCache3D } = await import(/* @vite-ignore */ modulePath);
    return [...modelCache3D.keys()].filter(key => key.includes('"slotEnabled":true'))
      .map(key => key.includes('"slotBridgesEnabled":true'));
  });
  expect(slottedBridgeVariants).toContain(false);
  expect(slottedBridgeVariants).not.toContain(true);

  const canvas = page.locator('[data-tutorial="preview"] canvas').first();
  const miniCanvas = page.locator('[data-tutorial="camera-controls"] canvas');
  const beforeOrbit = await canvas.screenshot();
  const miniBeforeOrbit = await miniCanvas.screenshot();
  const bounds = await canvas.boundingBox();
  if (!bounds) throw new Error('3D preview canvas is not visible');
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width / 2 + 120, bounds.y + bounds.height / 2 + 40, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(500);
  expect((await canvas.screenshot()).equals(beforeOrbit), 'orbit must update the 3D view').toBe(false);
  expect((await miniCanvas.screenshot()).equals(miniBeforeOrbit), 'orbit must update the orientation preview').toBe(false);
  await page.getByTitle('Reset camera').click();
  await page.waitForTimeout(500);

  for (const index of [1, 2]) await rows.nth(index).locator('button').first().click();
  const slotted = await canvas.screenshot();
  await slots.click();
  await page.getByTitle('Force refresh 3D model').click();
  await settled(page);
  const uncut = await canvas.screenshot();
  expect(slotted.equals(uncut), 'slot cutting must change the base plane rendering').toBe(false);
  await page.getByTitle('Force refresh 3D model').click();
  await settled(page);
  await expect(rows).toHaveCount(3);
  expect(errors).toEqual([]);
});

test('edge profile failure is reported instead of displaying a flat hub', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('snowflake_tutorial_disabled', '1'));
  await page.goto('/');
  await page.locator('[data-tutorial="tab-global"]').waitFor();
  await page.route(/manifold\.wasm/, route => route.fulfill({ status: 503, body: 'Unavailable' }));
  const config = await page.evaluate(async () => {
    const defaultsPath = '/src/defaults.ts';
    const { createDefaultConfig, createDefaultHub } = await import(/* @vite-ignore */ defaultsPath);
    const result: SnowflakeConfig = createDefaultConfig();
    result.projectName = 'Edge profile failure';
    result.layers[0].primary.enabled = false;
    result.layers[0].textGroups?.forEach(group => { group.enabled = false; });
    result.layers[0].hubs = [{ ...createDefaultHub('test-hub'), enabled: true }];
    return result;
  });
  await page.locator('input[type="file"][accept=".json"]').setInputFiles({
    name: 'profile-failure.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(config)),
  });
  await page.locator('[data-tutorial="view-3d"]').click();
  await expect(page.getByRole('alert')).toContainText('Could not create the edge profile for Base Plane', { timeout: 120_000 });
});

test('slot-cut failure is reported instead of displaying an uncut plane', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('snowflake_tutorial_disabled', '1'));
  await page.goto('/');
  await page.locator('[data-tutorial="tab-global"]').waitFor();
  await page.route(/manifold\.wasm/, route => route.fulfill({ status: 503, body: 'Unavailable' }));
  const config = await page.evaluate(async () => {
    const defaultsPath = '/src/defaults.ts';
    const { createDefaultConfig, createDefaultAbstract } = await import(/* @vite-ignore */ defaultsPath);
    const result: SnowflakeConfig = createDefaultConfig();
    result.projectName = 'Slot failure';
    result.slotEnabled = true;
    result.slotMode = '2-plane';
    result.layers[1].enabled = true;
    result.layers.forEach((layer, index) => {
      layer.primary.enabled = false;
      layer.textGroups?.forEach(group => { group.enabled = false; });
      layer.abstracts = [{ ...createDefaultAbstract(`test-${index}`, 'line'), enabled: true }];
    });
    return result;
  });
  await page.locator('input[type="file"][accept=".json"]').setInputFiles({
    name: 'slot-failure.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(config)),
  });
  await page.locator('[data-tutorial="view-3d"]').click();
  await expect(page.getByRole('alert')).toContainText('Could not cut slots for Base Plane', { timeout: 120_000 });
});

for (const failure of ['coincident edges', 'unsafe triangle repair'] as const) {
test(`a generated slot mesh with ${failure} displays and can be exported with a warning`, async ({ page }) => {
  await page.route(/\/src\/manifoldCSG\.ts(?:\?.*)?$/, async route => {
    const response = await route.fetch();
    const source = await response.text();
    const marker = 'export async function manifoldUnionAndExtrudeShapeInstances(instances, extrusionDepth, curveSegments = 24, options) {';
    if (!source.includes(marker)) throw new Error('Could not delay the next generation stage');
    await route.fulfill({
      response,
      body: source.replace(marker, `${marker}
        window.__testUnionCalls = (window.__testUnionCalls || 0) + 1;
        if (window.__testUnionCalls === 2) await new Promise(resolve => setTimeout(resolve, 3000));
      `),
    });
  });
  await page.route(/\/src\/surgicalSlotRepair\.ts(?:\?.*)?$/, async route => {
    const response = await route.fetch();
    const source = await response.text();
    const marker = failure === 'coincident edges'
      ? 'export function getPositionTopologyReport(geometry) {'
      : 'export function repairCollinearTriangles(geometry) {';
    if (!source.includes(marker)) throw new Error('Could not simulate slot topology defects');
    const injected = failure === 'coincident edges'
      ? 'return { vertices: 0, faces: 0, boundaryEdges: 0, interiorEdges: 0, nonManifoldEdges: 1, isManifold: false };'
      : 'throw new UnsafeSlotTriangleRepairError("Cannot safely repair a collinear slot triangle");';
    await route.fulfill({
      response,
      body: source.replace(marker, `${marker}\n${injected}`),
    });
  });
  await page.addInitScript(() => localStorage.setItem('snowflake_tutorial_disabled', '1'));
  await page.goto('/');
  await page.locator('[data-tutorial="tab-global"]').waitFor({ timeout: 120_000 });
  const config = await page.evaluate(async () => {
    const defaultsPath = '/src/defaults.ts';
    const { createDefaultConfig, createDefaultHub } = await import(/* @vite-ignore */ defaultsPath);
    const result: SnowflakeConfig = createDefaultConfig();
    Object.assign(result, {
      projectName: 'Topology warning', slotEnabled: true, slotMode: '2-plane',
      manifoldExact: true, slotBridgesEnabled: false, freeFloatingCheck: false, quality: 'low',
    });
    result.layers.forEach((layer, index) => {
      layer.enabled = index < 2;
      layer.primary.enabled = false;
      layer.secondary.enabled = false;
      layer.secondaryEnabled = false;
      layer.textGroups?.forEach(group => { group.enabled = false; });
      layer.abstracts = [];
      layer.images = [];
      layer.hubs = [{ ...createDefaultHub(`warning-hub-${index}`), enabled: true }];
    });
    return result;
  });
  await page.locator('input[type="file"][accept=".json"]').setInputFiles({
    name: 'topology-warning.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(config)),
  });
  await page.locator('[data-tutorial="view-3d"]').click();
  const warning = failure === 'coincident edges'
    ? /Base Plane slot result has coincident or open edges/
    : /Base Plane: Cannot safely repair a collinear slot triangle/;
  const baseWarning = page.getByText(warning).first();
  await expect(baseWarning).toBeVisible({ timeout: 120_000 });
  const generationStatus = page.getByRole('status').filter({ hasText: 'Generating 3D mesh...' });
  await expect(generationStatus).toBeVisible();
  await baseWarning.locator('..').getByRole('button', { name: 'Dismiss warning' }).click();
  await expect(baseWarning).toBeHidden();
  await expect(generationStatus).toBeVisible();
  await expect(page.locator('[data-tutorial="planes-panel"] > div:nth-child(2) > div')).toHaveCount(2, { timeout: 120_000 });
  await expect(page.getByRole('alert')).toHaveCount(0);
  const crossWarning = page.getByText(failure === 'coincident edges'
    ? /Cross Plane slot result has coincident or open edges/
    : /Cross Plane: Cannot safely repair a collinear slot triangle/).first();
  await expect(crossWarning).toBeVisible();

  await page.locator('[data-tutorial-toggle="export"]').click();
  const menu = page.locator('[data-tutorial="export-menu"]');
  await expect(menu).toBeVisible();
  const base = menu.getByRole('button', { name: /Base Plane/i });
  if (!/Selected$/i.test(await base.innerText())) await base.click();
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 120_000 }),
    menu.getByRole('button', { name: /^Export Selected/i }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/\.stl$/i);
  const exportWarning = page.getByText(/exported slot mesh may need repair in your slicer/);
  await expect(exportWarning).toBeVisible();
  await exportWarning.locator('..').getByRole('button', { name: 'Dismiss warning' }).click();
  await expect(exportWarning).toBeHidden();
});
}
