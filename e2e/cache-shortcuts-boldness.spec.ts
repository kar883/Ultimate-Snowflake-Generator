import { expect, test, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as THREE from 'three';
import { STLExporter } from 'three/examples/jsm/exporters/STLExporter.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import opentype from 'opentype.js';
import { CURSIVE_FONTS, FONT_TTF_URLS } from '../src/constants';
import { offsetBoldShapes } from '../src/utils/boldShapes';
import { BoundedResourceCache, geometryByteSize, makeUnderlineKey, modelCache3D } from '../src/geometryCache';
import { ImprovedSlotCutCache } from '../src/improvedSlotCache';
import { createDefaultAbstract, createDefaultConfig, createDefaultTextGroup } from '../src/defaults';
import { createCappedUnderline } from '../src/utils/underlineGeometry';
import { getAbstractPreviewOutline } from '../src/utils/abstractPreview';
import { getPositionTopologyReport } from '../src/surgicalSlotRepair';

async function exportStlBounds(page: Page, shortcut: string) {
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 120_000 }),
    page.keyboard.press(shortcut),
  ]);
  const stream = await download.createReadStream();
  const parts: Buffer[] = [];
  for await (const chunk of stream) parts.push(Buffer.from(chunk));
  const stl = Buffer.concat(parts);
  expect(stl.readUInt32LE(80)).toBeGreaterThan(0);
  let minX = Infinity, maxX = -Infinity;
  for (let offset = 84; offset + 50 <= stl.length; offset += 50) {
    for (let vertex = 0; vertex < 3; vertex++) {
      const x = stl.readFloatLE(offset + 12 + vertex * 12);
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
    }
  }
  return { minX, maxX };
}

test('bundled cursive fonts are selectable and load with their embedded family names', () => {
  const families = ['Ballet', 'Hurricane', 'Italianno', 'Mea Culpa', 'MonteCarlo', 'Stalemate'];
  for (const family of families) {
    expect(CURSIVE_FONTS).toContainEqual({ name: family, family });
    const url = FONT_TTF_URLS[family];
    expect(url).toMatch(/^\.\/fonts\//);
    const fontPath = path.resolve(process.cwd(), 'public', url.replace(/^\.\//, ''));
    const font = opentype.loadSync(fontPath);
    expect(font.names.fontFamily.en).toBe(family);
    expect(fs.existsSync(path.join(path.dirname(fontPath), 'OFL.txt'))).toBe(true);
  }
});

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

test('abstract preview outline matches the bolded profile while keeping bevel inside its outline', () => {
  const config = createDefaultConfig();
  config.globalStrokeWeight = 2;
  config.bevelEnabled = true;
  config.bevelAmount = 0.4;
  config.extrusionDepth = 3;

  expect(getAbstractPreviewOutline(1, config)).toEqual({
    profileThickness: 3,
    outlineStrokeWidth: 2,
  });

  const [boldProfile] = offsetBoldShapes([
    new THREE.Shape([
      new THREE.Vector2(0, -1.5),
      new THREE.Vector2(10, -1.5),
      new THREE.Vector2(10, 1.5),
      new THREE.Vector2(0, 1.5),
    ]),
  ], config.globalStrokeWeight, 24);
  const bounds = new THREE.Box2().setFromPoints(boldProfile.getPoints());
  expect(bounds.min.x).toBeCloseTo(-getAbstractPreviewOutline(1, config).outlineStrokeWidth / 2, 3);
  expect(bounds.max.x).toBeCloseTo(10 + getAbstractPreviewOutline(1, config).outlineStrokeWidth / 2, 3);

  config.bevelEnabled = false;
  expect(getAbstractPreviewOutline(1, config)).toEqual({
    profileThickness: 3,
    outlineStrokeWidth: 2,
  });
});

test('beveled abstract intersections produce one clean extruded outline', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const manifoldPath = '/src/manifoldCSG.ts';
    const threePath = '/node_modules/three/build/three.module.js';
    const { manifoldUnionAndExtrudeShapeInstances, manifoldSliceGeometry } = await import(manifoldPath);
    const THREE = await import(threePath);
    const horizontal = new THREE.Shape([
      new THREE.Vector2(0, -1.5),
      new THREE.Vector2(10, -1.5),
      new THREE.Vector2(10, 1.5),
      new THREE.Vector2(0, 1.5),
    ]);
    const vertical = new THREE.Shape([
      new THREE.Vector2(3.5, -5),
      new THREE.Vector2(6.5, -5),
      new THREE.Vector2(6.5, 5),
      new THREE.Vector2(3.5, 5),
    ]);
    const geometry = await manifoldUnionAndExtrudeShapeInstances(
      [{ shape: horizontal }, { shape: vertical }],
      3,
      12,
      { bevelEnabled: true, bevelSize: 0.4, bevelSegments: 3 },
    );
    geometry.computeBoundingBox();
    const sections = await manifoldSliceGeometry(geometry, 0);
    const bounds = geometry.boundingBox!;
    geometry.dispose();
    return {
      sectionCount: sections.length,
      minX: bounds.min.x,
      maxX: bounds.max.x,
      minY: bounds.min.y,
      maxY: bounds.max.y,
    };
  });
  expect(result.sectionCount).toBe(1);
  expect(result.minX).toBeCloseTo(0, 3);
  expect(result.maxX).toBeCloseTo(10, 3);
  expect(result.minY).toBeCloseTo(-5, 3);
  expect(result.maxY).toBeCloseTo(5, 3);
});

for (const bevelEnabled of [false, true]) {
  test(`abstracts and underlines export together with bevel ${bevelEnabled ? 'on' : 'off'}`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.addInitScript(() => localStorage.setItem('snowflake_tutorial_disabled', '1'));
    await page.goto('/');
    const config = createDefaultConfig();
    Object.assign(config, { slotEnabled: false, bevelEnabled, quality: 'low', syncAllLayers: false });
    config.layers.forEach((layer, index) => { layer.enabled = index === 0; });
    const group = createDefaultTextGroup('', 0, 20, 40);
    Object.assign(group, { arms: 1, fontFamily: 'Unavailable test font' });
    group.underline = { ...group.underline, enabled: true, length: 10, yOffset: -5 };
    const layer = config.layers[0];
    layer.primary = group;
    layer.textGroups = [group];
    layer.abstracts = [{
      ...createDefaultAbstract('line-test', 'line'),
      enabled: true, arms: 1, innerRadius: 5, outerRadius: 15,
    }];
    await page.locator('input[type="file"][accept=".json"]').setInputFiles({
      name: 'abstract-and-underline.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(config)),
    });
    await expect(page.getByText('Project loaded successfully!')).toBeVisible();
    const { minX, maxX } = await exportStlBounds(page, 'Control+e');
    expect(minX).toBeGreaterThan(3);
    expect(minX).toBeLessThan(6);
    expect(maxX).toBeGreaterThan(49);
    expect(maxX).toBeLessThan(52);
  });
}

test('capped underlines form closed solids with adjustable arms and collapsed gaps', () => {
  const group = createDefaultTextGroup('Test', 0, 20, 10);
  group.mirrorEnabled = true;
  group.mirrorOffset = -8.4;
  group.underline = { ...group.underline, enabled: true, yOffset: 1.5, length: 50, capWidth: 10 };
  for (const capType of ['round', 'square', 'chevron'] as const) {
    group.underline.capType = capType;
    for (const [length, offset] of [[50, 1.5], [0, 1.5], [50, 4.2]] as const) {
      group.underline.length = length;
      group.underline.yOffset = offset;
      for (const bevel of [0, 0.1]) {
        const shape = createCappedUnderline(group, 0.75 - bevel, 1.5);
        expect(shape.holes).toHaveLength(0);
        const bounds = new THREE.Box2().setFromPoints(shape.getPoints(32));
        expect(bounds.min.x).toBeCloseTo(10, 4);
        expect(bounds.max.x).toBeCloseTo(10 + length + 10, 4);
        const geometry = new THREE.ExtrudeGeometry(shape, {
          depth: 3, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 2, curveSegments: 24,
        });
        geometry.setIndex(Array.from({ length: geometry.getAttribute('position').count }, (_, index) => index));
        const report = getPositionTopologyReport(geometry);
        expect(report.boundaryEdges, `${capType}, length=${length}, offset=${offset}, bevel=${bevel}`).toBe(0);
        expect(report.nonManifoldEdges, `${capType}, length=${length}, offset=${offset}, bevel=${bevel}`).toBe(0);
        geometry.dispose();
      }
    }
  }
});

test('Newton-sized capped underlines retain open arms in serialized STL', () => {
  const group = createDefaultTextGroup('Newton', 0, 20, 10);
  group.mirrorEnabled = true;
  group.mirrorOffset = -8.4;
  group.underline = { ...group.underline, enabled: true, yOffset: 1.5, length: 50, capWidth: 10 };
  for (const capType of ['round', 'square', 'chevron'] as const) {
    group.underline.capType = capType;
    const shape = createCappedUnderline(group, 1.25, 2.5);
    const points = shape.getPoints(32);
    const contains = (x: number, y: number) => {
      let inside = false;
      for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
        const a = points[i], b = points[j];
        if ((a.y > y) !== (b.y > y) && x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) inside = !inside;
      }
      return inside;
    };
    expect(contains(30, 0), capType).toBe(false);
    expect(contains(30, 2.7), capType).toBe(true);
    const mesh = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: 3, bevelEnabled: false, curveSegments: 32 }));
    const binary = new STLExporter().parse(mesh, { binary: true });
    const geometry = new STLLoader().parse(binary.buffer);
    geometry.setIndex(Array.from({ length: geometry.getAttribute('position').count }, (_, index) => index));
    const report = getPositionTopologyReport(geometry);
    expect(report.boundaryEdges, capType).toBe(0);
    expect(report.nonManifoldEdges, capType).toBe(0);
    mesh.geometry.dispose();
    geometry.dispose();
  }
});

test('underline cache separates changed positioning and extrusion resolution', () => {
  const group = createDefaultTextGroup('Test', 0, 20, 10);
  const key = () => makeUnderlineKey('layer', group, 3, true, 0.2, 0, 3, 12);
  const original = key();
  group.mirrorOffset = 5;
  expect(key()).not.toBe(original);
  group.mirrorOffset = 0;
  group.textX = 12;
  expect(key()).not.toBe(original);
  group.textX = 10;
  group.mirrorEnabled = true;
  expect(key()).not.toBe(original);
  expect(makeUnderlineKey('layer', group, 3, true, 0.2, 0, 1, 24)).not.toBe(key());
});

test('capped underline preview responds to arm length and cap style', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('snowflake_tutorial_disabled', '1'));
  await page.goto('/');
  const config = createDefaultConfig();
  config.slotEnabled = false;
  config.bevelEnabled = false;
  config.quality = 'low';
  config.layers.forEach((layer, index) => { layer.enabled = index === 0; });
  const group = config.layers[0].primary;
  group.arms = 1;
  group.text = 'A';
  group.mirrorEnabled = true;
  group.mirrorOffset = -8.4;
  group.underline = { ...group.underline, enabled: true, capType: 'round', yOffset: 1.5, length: 50 };
  config.layers[0].textGroups = [group];
  await page.locator('input[type="file"][accept=".json"]').setInputFiles({
    name: 'underline.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(config)),
  });
  const preview = page.locator('[data-tutorial="preview"]');
  const round = preview.locator('[data-underline-cap="round"]').first();
  await expect(round).toBeAttached();
  const before = await round.getAttribute('d');
  await page.getByRole('slider', { name: 'Underline Length' }).fill('80');
  await expect(round).not.toHaveAttribute('d', before!);
  for (const style of ['Square', 'Chevron', 'Round']) {
    await page.getByRole('button', { name: style, exact: true }).click();
    await expect(preview.locator(`[data-underline-cap="${style.toLowerCase()}"]`).first()).toBeAttached();
    await expect(page.getByRole('slider', { name: 'Underline Length' })).toHaveValue('80');
  }
});

test('empty text groups retain enabled underlines in 3D and STL exports', async ({ page }) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => localStorage.setItem('snowflake_tutorial_disabled', '1'));
  await page.goto('/');
  const config = createDefaultConfig();
  Object.assign(config, { slotEnabled: false, bevelEnabled: false, quality: 'low', syncAllLayers: false });
  config.layers.forEach((layer, index) => { layer.enabled = index === 0; });
  const first = createDefaultTextGroup('', 0, 20, 10);
  Object.assign(first, { arms: 1, fontFamily: 'Unavailable test font' });
  first.underline = { ...first.underline, enabled: true, length: 20, yOffset: -5 };
  const second = createDefaultTextGroup('   ', 0, 20, 60);
  Object.assign(second, { arms: 1, mirrorEnabled: true, fontFamily: 'Unavailable test font' });
  second.underline = { ...second.underline, enabled: true, length: 20, yOffset: -5, capType: 'round', capWidth: 8 };
  const disabled = createDefaultTextGroup('', 0, 20, 140);
  Object.assign(disabled, { arms: 1, enabled: false });
  disabled.underline = { ...disabled.underline, enabled: true };
  const layer = config.layers[0];
  Object.assign(layer, { primary: first, secondary: second, secondaryEnabled: true, textGroups: [first, second, disabled] });
  await page.locator('input[type="file"][accept=".json"]').setInputFiles({
    name: 'empty-underlines.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(config)),
  });
  const preview = page.locator('[data-tutorial="preview"]');
  await expect(preview.locator('[data-underline-cap="round"]')).toHaveCount(1);
  await expect(page.getByText('Project loaded successfully!')).toBeVisible();

  const exportBounds = async () => {
    const { minX, maxX } = await exportStlBounds(page, 'Control+e');
    expect(minX).toBeCloseTo(9.25, 1);
    expect(maxX).toBeCloseTo(88, 1);
  };
  await exportBounds();
  await page.locator('[data-tutorial="view-3d"]').click();
  await expect(page.getByText('Generating…', { exact: true })).toBeHidden({ timeout: 120_000 });
  await page.getByRole('button', { name: 'ID Bodies' }).click();
  await expect(page.getByText('1 disconnected body highlighted.')).toBeVisible({ timeout: 120_000 });
  await page.getByRole('button', { name: 'Bodies: Alert' }).click();
  await exportBounds();
  const diameter = page.getByText('Diameter', { exact: true }).locator('..');
  await expect(diameter).toContainText('176.0');
  await page.locator('div.group').filter({ hasText: /^Text\s*2\s*ON\s*X$/ }).click();
  await page.getByRole('slider', { name: 'Underline Length' }).fill('40');
  await expect(diameter).toContainText('216.0');
});

test('empty-text underlines survive slot-enabled STL export', async ({ page }) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => localStorage.setItem('snowflake_tutorial_disabled', '1'));
  await page.goto('/');
  const config = createDefaultConfig();
  Object.assign(config, {
    projectName: 'Empty underline slots', slotEnabled: true, slotMode: '2-plane',
    automaticSlotLength: false, slotLength: 10, slotWidth: 0,
    slotBridgesEnabled: false, bevelEnabled: false, quality: 'low', syncAllLayers: false,
  });
  config.layers.forEach((layer, index) => {
    layer.enabled = index < 2;
    const group = createDefaultTextGroup('', 0, 20, 10);
    Object.assign(group, { arms: 1, fontFamily: 'Unavailable test font' });
    group.underline = { ...group.underline, enabled: true, length: 20, thickness: 4, yOffset: -10 };
    layer.primary = group;
    layer.textGroups = [group];
  });
  await page.locator('input[type="file"][accept=".json"]').setInputFiles({
    name: 'empty-underlines-slots.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(config)),
  });
  await expect(page.getByRole('textbox', { name: 'PROJECT NAME' })).toHaveValue('Empty underline slots');
  await expect(page.getByText('Project loaded successfully!')).toBeVisible();
  const { minX, maxX } = await exportStlBounds(page, 'Control+a');
  expect(minX).toBeCloseTo(8, 1);
  expect(maxX).toBeCloseTo(32, 1);
});

test('sine frequency fine control adjusts and preserves thousandths', async ({ page }) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => localStorage.setItem('snowflake_tutorial_disabled', '1'));
  await page.goto('/');
  const config = createDefaultConfig();
  Object.assign(config, { projectName: 'Fine sine frequency', bevelEnabled: false, quality: 'low' });
  const layer = config.layers[0];
  layer.primary.enabled = false;
  layer.textGroups?.forEach(group => { group.enabled = false; });
  layer.abstracts = [{ ...createDefaultAbstract('sine-test', 'sine'), enabled: true, frequency: 0.02 }];
  await page.locator('input[type="file"][accept=".json"]').setInputFiles({
    name: 'fine-sine.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(config)),
  });
  await expect(page.getByRole('textbox', { name: 'PROJECT NAME' })).toHaveValue('Fine sine frequency');
  await page.locator('[data-tutorial="tab-abstract"]').click();
  const slider = page.getByRole('slider', { name: 'Frequency' });
  const row = slider.locator('..');
  const fine = row.getByRole('checkbox', { name: 'Fine control' });
  const input = row.locator('input[type="number"]');
  const increment = input.locator('..').locator('..').locator('button').nth(2);
  const path = page.locator('[data-plane-geometry] path').first();
  const beforePath = await path.getAttribute('d');
  await expect(fine).not.toBeChecked();
  await expect(slider).toHaveAttribute('step', '0.01');
  await expect(input).toHaveValue('0.02');

  const exportStl = async () => {
    await page.locator('[data-tutorial="tab-abstract"]').click();
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 120_000 }),
      page.keyboard.press('Control+e'),
    ]);
    const stream = await download.createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    const stl = Buffer.concat(chunks);
    expect(stl.readUInt32LE(80)).toBeGreaterThan(0);
    return stl;
  };
  const beforeStl = await exportStl();
  await fine.check();
  await expect(slider).toHaveAttribute('step', '0.001');
  await expect(input).toHaveValue('0.020');
  await slider.focus();
  await slider.press('ArrowRight');
  await expect(input).toHaveValue('0.021');
  await expect(path).not.toHaveAttribute('d', beforePath!);
  const afterStl = await exportStl();
  const maxY = (stl: Buffer) => {
    const geometry = new STLLoader().parse(Uint8Array.from(stl).buffer);
    geometry.computeBoundingBox();
    const result = geometry.boundingBox!.max.y;
    geometry.dispose();
    return result;
  };
  expect(Math.abs(maxY(afterStl) - maxY(beforeStl))).toBeGreaterThan(0.0001);

  await fine.uncheck();
  await expect(slider).toHaveValue('0.021');
  await expect(input).toHaveValue('0.021');
  await slider.focus();
  await slider.press('ArrowRight');
  await expect(slider).toHaveValue('0.031');
  await expect(input).toHaveValue('0.031');
  await increment.click();
  await expect(input).toHaveValue('0.041');
  const [project] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('[data-tutorial="save"]').click(),
  ]);
  const projectStream = await project.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of projectStream) chunks.push(Buffer.from(chunk));
  expect(JSON.parse(Buffer.concat(chunks).toString('utf8')).layers[0].abstracts[0].frequency).toBeCloseTo(0.041, 5);

  await fine.check();
  await increment.click();
  await expect(input).toHaveValue('0.042');
  await input.fill('0.401');
  await input.press('Enter');
  await expect(row.getByTitle('Reset to Default')).toBeVisible();
  await row.getByTitle('Reset to Default').click();
  await expect(input).toHaveValue('0.400');
  await slider.fill('0.01');
  await slider.press('ArrowLeft');
  await expect(input).toHaveValue('0.010');
  await slider.fill('1');
  await slider.press('ArrowRight');
  await expect(input).toHaveValue('1.000');
  await page.getByRole('button', { name: 'zigzag', exact: true }).click();
  await expect(row.getByRole('checkbox', { name: 'Fine control' })).toHaveCount(0);
  await expect(slider).toHaveAttribute('step', '0.01');
  await page.getByRole('button', { name: 'sine', exact: true }).click();
  await expect(fine).toBeChecked();
  await expect(slider).toHaveAttribute('step', '0.001');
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
