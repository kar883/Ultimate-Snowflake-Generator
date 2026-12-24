import { expect, test } from '@playwright/test';
import * as fs from 'node:fs';
import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';

test('crystal arm, branch and hollow center controls persist and export the same opening', async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('snowflake_tutorial_disabled', '1'));
  await page.goto('/');
  const config = await page.evaluate(async () => {
    const defaultsPath = '/src/defaults.ts';
    const crystalPath = '/src/utils/crystalGeometry.ts';
    const { createDefaultConfig } = await import(defaultsPath);
    const { createCrystalPreset } = await import(crystalPath);
    const value = createDefaultConfig();
    Object.assign(value, { projectName: 'Custom crystal center', bevelEnabled: false, quality: 'low', syncAllLayers: false });
    const layer = value.layers[0];
    layer.primary.enabled = false;
    layer.textGroups.forEach((group: { enabled: boolean }) => { group.enabled = false; });
    layer.crystals = [{ ...createCrystalPreset('stellar'), variation: 0, secondaryEnabled: false }];
    return value;
  });
  const load = async (value: typeof config) => {
    await page.locator('input[type="file"][accept=".json"]').setInputFiles({
      name: 'custom-crystal.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value)),
    });
    await expect(page.getByRole('textbox', { name: 'PROJECT NAME' })).toHaveValue(value.projectName);
  };
  await load(config);
  await page.locator('[data-tutorial="tab-crystal"]').click();
  const outline = page.locator('[data-crystal-outline]').first();
  const initial = await outline.getAttribute('d');
  await page.getByRole('slider', { name: 'Crystal Radius', exact: true }).fill('75');
  await page.getByRole('slider', { name: 'Arm Inner Radius', exact: true }).fill('30');
  await page.getByRole('slider', { name: 'Primary Branch Angle', exact: true }).fill('45');
  await page.getByRole('slider', { name: 'Primary Branch Length', exact: true }).fill('80');
  await expect(outline).not.toHaveAttribute('d', initial!);
  await page.getByRole('button', { name: 'star', exact: true }).click();
  await page.getByRole('slider', { name: 'Center Outer Radius', exact: true }).fill('20');
  await page.getByRole('checkbox', { name: 'Hollow Center' }).locator('..').click();
  await page.getByRole('slider', { name: 'Center Inner Radius', exact: true }).fill('5');
  await page.getByRole('checkbox', { name: 'Center Oscillation' }).locator('..').click();
  await page.getByRole('slider', { name: 'Center Oscillation Amplitude', exact: true }).fill('1');
  const extended = await outline.getAttribute('d');
  await page.getByRole('button', { name: 'Limit to center', exact: true }).click();
  await expect(outline).not.toHaveAttribute('d', extended!);
  await page.getByRole('button', { name: 'Extend to center', exact: true }).click();
  await expect(outline).toHaveAttribute('d', extended!);
  expect(await outline.evaluate((path: SVGPathElement) => ({
    center: path.isPointInFill(new DOMPoint(0, 0)),
    ring: path.isPointInFill(new DOMPoint(8, 0)),
  }))).toEqual({ center: false, ring: true });

  const [project] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('[data-tutorial="save"]').click(),
  ]);
  const saved = JSON.parse(fs.readFileSync((await project.path())!, 'utf8'));
  expect(saved.layers[0].crystals[0]).toMatchObject({
    radius: 75, armInnerRadius: 30, armConnection: 'stem', branchAngle: 45, branchLength: 80,
    center: { shape: 'star', outerRadius: 20, wallThickness: 15, hollow: true, oscillationEnabled: true, oscillationAmplitude: 1 },
  });
  await load(saved);
  await expect(outline).toHaveAttribute('d', extended!);
  await page.locator('[data-tutorial="tab-crystal"]').click();
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 120_000 }),
    page.keyboard.press('Control+e'),
  ]);
  const bytes = fs.readFileSync((await download.path())!);
  const geometry = new STLLoader().parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  const intersects = (x: number) => new THREE.Raycaster(
    new THREE.Vector3(x, 0, 100), new THREE.Vector3(0, 0, -1),
  ).intersectObject(mesh).length;
  expect(intersects(0)).toBe(0);
  expect(intersects(8)).toBeGreaterThan(0);
  const positions = geometry.getAttribute('position');
  const edges = new Map<string, number>();
  for (let i = 0; i < positions.count; i += 3) {
    const vertices = [0, 1, 2].map(offset =>
      [positions.getX(i + offset), positions.getY(i + offset), positions.getZ(i + offset)]
        .map(value => value.toFixed(5)).join(','));
    for (let edge = 0; edge < 3; edge++) {
      const key = [vertices[edge], vertices[(edge + 1) % 3]].sort().join('|');
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  expect([...edges.values()].filter(count => count !== 2)).toEqual([]);
  geometry.dispose();
  mesh.material.dispose();

  Object.assign(saved, { slotEnabled: true, slotMode: '2-plane', slotBridgesEnabled: false });
  saved.layers[1].enabled = true;
  saved.layers[1].crystals = structuredClone(saved.layers[0].crystals);
  await load(saved);
  await page.locator('[data-tutorial-toggle="export"]').click();
  const menu = page.locator('[data-tutorial="export-menu"]');
  await menu.getByRole('button', { name: 'STL', exact: true }).click();
  const base = menu.getByRole('button', { name: /Base Plane/i });
  if (!/Selected$/i.test(await base.innerText())) await base.click();
  const [slotted] = await Promise.all([
    page.waitForEvent('download', { timeout: 120_000 }),
    menu.getByRole('button', { name: /^Export Selected/i }).click(),
  ]);
  expect(fs.statSync((await slotted.path())!).size).toBeGreaterThan(84);
  config.projectName = 'Legacy crystal';
  config.layers[0].crystal = config.layers[0].crystals[0];
  delete config.layers[0].crystals;
  await load(config);
  await expect(outline).toHaveAttribute('d', initial!);
  await expect(page.getByRole('button', { name: 'Original', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect(errors).toEqual([]);
});

test('secondary offshoot toggles stay in place without scrolling the whole app', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('snowflake_tutorial_disabled', '1'));
  await page.goto('/');
  await page.locator('[data-tutorial="tab-crystal"]').click();
  await page.getByRole('button', { name: 'Add Crystal' }).click();

  const enable = page.getByRole('checkbox', { name: 'Enable Secondary Offshoots' });
  const header = page.getByText('Secondary Offshoots', { exact: true }).locator('..').locator('..');
  await expect(header.getByRole('checkbox', { name: 'Enable Secondary Offshoots' })).toHaveCount(1);

  for (const toggle of [enable, page.getByRole('checkbox', { name: 'Offshoots on Both Sides' })]) {
    const switchLabel = toggle.locator('..');
    await switchLabel.scrollIntoViewIfNeeded();
    const labelBounds = await switchLabel.boundingBox();
    const inputBounds = await toggle.boundingBox();
    expect(labelBounds).not.toBeNull();
    expect(inputBounds).not.toBeNull();
    expect(inputBounds!.x).toBeGreaterThanOrEqual(labelBounds!.x - 1);
    expect(inputBounds!.y).toBeGreaterThanOrEqual(labelBounds!.y - 1);
    expect(inputBounds!.x).toBeLessThan(labelBounds!.x + labelBounds!.width);
    expect(inputBounds!.y).toBeLessThan(labelBounds!.y + labelBounds!.height);
    await switchLabel.click();
    await expect(toggle).toBeChecked();
    expect(await page.locator('.app-root').evaluate(element => element.getBoundingClientRect().top)).toBeCloseTo(0);
    expect(await page.locator('.app-root').evaluate(element => element.scrollTop)).toBe(0);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  }
  await expect(page.getByRole('slider', { name: 'Secondary Length' })).toBeVisible();
});

test('Ctrl+Space searches settings and jumps to the matching control', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('snowflake_tutorial_disabled', '1'));
  await page.goto('/');
  await page.locator('[data-tutorial="tab-crystal"]').click();
  await page.getByRole('button', { name: 'Add Crystal' }).click();
  await page.locator('[data-tutorial="tab-global"]').click();

  await page.keyboard.press('Control+Space');
  const dialog = page.getByRole('dialog', { name: 'Search settings' });
  await expect(dialog).toBeVisible();
  const search = dialog.getByRole('combobox', { name: 'Search settings' });
  await search.fill('Growth Zone');
  await search.press('Enter');

  await expect(page.locator('[data-tutorial="tab-crystal"]')).toHaveClass(/bg-sky-600/);
  await expect(page.locator('[data-setting-search-target="Growth Zone"]')).toBeInViewport();

  await page.keyboard.press('Control+Space');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();

  await page.keyboard.press('Control+Space');
  await search.fill('Reinforce Crystal Slots');
  await search.press('Enter');
  await expect(page.locator('[data-tutorial="tab-crystal"]')).toHaveClass(/bg-sky-600/);
  await expect(page.locator('[data-setting-search-target="Reinforce Crystal Slots"]')).toBeInViewport();

  await page.keyboard.press('Control+Space');
  await search.fill('Font Family');
  await search.press('Enter');
  await expect(page.locator('[data-tutorial="tab-text"]')).toHaveClass(/bg-sky-600/);
  await expect(page.locator('[data-setting-search-target="Font Family"]')).toBeInViewport();
});

test('hanging rings render above all enabled plane geometry', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('snowflake_tutorial_disabled', '1'));
  await page.goto('/');
  await page.locator('[data-tutorial="tab-global"]').waitFor({ state: 'visible', timeout: 120_000 });
  const config = await page.evaluate(async () => {
    const defaultsPath = '/src/defaults.ts';
    const { createDefaultConfig } = await import(defaultsPath);
    const value = createDefaultConfig();
    value.projectName = 'hanging-ring-z-order';
    value.slotEnabled = true;
    value.layers.forEach(layer => {
      layer.enabled = true;
      layer.hangingRing = { enabled: true, x: 0, y: 0, innerDiameter: 9, outerDiameter: 12 };
    });
    return value;
  });
  await page.locator('input[type="file"][accept=".json"]').setInputFiles({
    name: 'hanging-ring.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(config)),
  });
  await expect(page.getByRole('textbox', { name: 'PROJECT NAME' })).toHaveValue('hanging-ring-z-order');
  const rings = page.locator('[aria-label$="hanging ring"]');
  await expect(rings).toHaveCount(3);
  await expect(rings.first()).toBeVisible();
  await expect(rings.first()).toHaveAttribute('stroke', '#ef4444');

  const overlaysGeometry = await page.evaluate(() => {
    const overlays = [...document.querySelectorAll('[data-hanging-ring-overlay]')];
    const geometries = [...document.querySelectorAll('[data-plane-geometry]')];
    return overlays.length === geometries.length && overlays.length > 0
      && overlays.every(overlay => geometries.every(geometry =>
        !!(geometry.compareDocumentPosition(overlay) & Node.DOCUMENT_POSITION_FOLLOWING)));
  });
  expect(overlaysGeometry).toBe(true);
});

test('crystal outlines are deterministic, six-sided, and do not self-intersect', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const modulePath = '/src/utils/crystalGeometry.ts';
    const { createCrystalOutline, createCrystalPreset } = await import(modulePath);
    type Point = [number, number];
    const cross = (a: Point, b: Point, c: Point) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    const intersects = (a: Point, b: Point, c: Point, d: Point) =>
      cross(a, b, c) * cross(a, b, d) < -1e-8 && cross(c, d, a) * cross(c, d, b) < -1e-8;
    const failures: string[] = [];
    for (const preset of ['stellar', 'fern', 'plate'] as const) {
      for (const radius of [40, 100]) for (const minWidth of [0.6, 3]) {
        for (const branchCount of [2, 5]) for (const growthZone of ['even', 'inner', 'outer'] as const) {
          for (const variation of [0, 50]) for (const boldness of [0, 3, 10]) {
            const config = { ...createCrystalPreset(preset), radius, minWidth, branchCount, growthZone, variation };
            const points = createCrystalOutline(config, boldness);
            for (let i = 0; i < points.length; i++) for (let j = i + 2; j < points.length; j++) {
              if (i === 0 && j === points.length - 1) continue;
              if (intersects(points[i], points[(i + 1) % points.length], points[j], points[(j + 1) % points.length])) {
                failures.push(JSON.stringify({ preset, radius, minWidth, branchCount, growthZone, variation, boldness, i, j }));
                break;
              }
            }
          }
        }
      }
    }
    const symmetric = createCrystalOutline({ ...createCrystalPreset('stellar'), variation: 0 });
    const perArm = symmetric.length / 6;
    const rotated = symmetric.slice(0, perArm).map(([x, y]: Point) => [x * 0.5 - y * Math.sqrt(3) / 2, x * Math.sqrt(3) / 2 + y * 0.5]);
    const maxSymmetryError = Math.max(...rotated.map(([x, y]: number[], i: number) => Math.hypot(x - symmetric[perArm + i][0], y - symmetric[perArm + i][1])));
    const config = { ...createCrystalPreset('fern'), variation: 20 };
    const a = JSON.stringify(createCrystalOutline(config));
    const b = JSON.stringify(createCrystalOutline(config));
    const c = JSON.stringify(createCrystalOutline({ ...config, seed: config.seed + 1 }));
    const adjacentSeedChanges = (['stellar', 'fern'] as const).map(preset => {
      const base = createCrystalPreset(preset);
      const first: Point[] = createCrystalOutline(base);
      const second: Point[] = createCrystalOutline({ ...base, seed: base.seed + 1 });
      return Math.max(...first.map(([x, y], i) => Math.hypot(x - second[i][0], y - second[i][1])));
    });
    const zeroVariationStable = JSON.stringify(symmetric) === JSON.stringify(
      createCrystalOutline({ ...createCrystalPreset('stellar'), variation: 0, seed: 4321 })
    );
    return { failures: failures.slice(0, 10), maxSymmetryError, stable: a === b, changed: a !== c, adjacentSeedChanges, zeroVariationStable };
  });
  expect(result.failures).toEqual([]);
  expect(result.maxSymmetryError).toBeLessThan(1e-9);
  expect(result.stable).toBe(true);
  expect(result.changed).toBe(true);
  expect(result.adjacentSeedChanges.every(change => change > 0.2)).toBe(true);
  expect(result.zeroVariationStable).toBe(true);
});

test('crystal seeds reproducibly randomize every setting without switching presets', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const modulePath = '/src/utils/crystalGeometry.ts';
    const { createCrystalPreset, createCrystalOutline, randomizeCrystalSettings, validateCrystalConfig } = await import(modulePath);
    const keys = ['radius', 'armCount', 'armWidth', 'branchWidth', 'minWidth', 'centerSize', 'branchCount', 'growthZone',
      'variation', 'roundedTips', 'secondaryCount', 'secondaryWidth', 'secondaryDensity', 'secondaryLength',
      'secondaryAngle', 'secondaryBothSides', 'sectorDepth', 'edgeNotches'] as const;
    const base = { ...createCrystalPreset('fern'), enabled: false };
    const first = randomizeCrystalSettings(base, 42);
    const repeat = randomizeCrystalSettings({ ...base, ...randomizeCrystalSettings(base, 123) }, 42);
    const values = keys.map(key => new Set(Array.from({ length: 100 }, (_, i) => randomizeCrystalSettings(base, i + 1)[key])).size);
    const presets = (['stellar', 'fern', 'plate'] as const).map(preset => {
      const settings = randomizeCrystalSettings({ ...base, preset }, 42);
      validateCrystalConfig(settings);
      return settings.preset === preset && settings.enabled === false && createCrystalOutline(settings).length >= 3;
    });
    const differentOutlines = createCrystalOutline(randomizeCrystalSettings(base, 42)).length
      !== createCrystalOutline(randomizeCrystalSettings(base, 43)).length;
    const rejected = [0, 10000, 1.5].every(seed => {
      try { randomizeCrystalSettings(base, seed); return false; } catch { return true; }
    });
    return { same: JSON.stringify(first) === JSON.stringify(repeat), values, presets, differentOutlines, rejected };
  });
  expect(result.same).toBe(true);
  expect(result.values.every(value => value > 1)).toBe(true);
  expect(result.presets.every(Boolean)).toBe(true);
  expect(result.differentOutlines).toBe(true);
  expect(result.rejected).toBe(true);
});

test('crystal dimensions and plate controls produce valid, adjustable outlines', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const modulePath = '/src/utils/crystalGeometry.ts';
    const { createCrystalOutline, createCrystalPreset } = await import(modulePath);
    type Point = [number, number];
    const cross = (a: Point, b: Point, c: Point) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    const failures: string[] = [];
    for (const preset of ['stellar', 'fern', 'plate'] as const) {
      for (const armCount of [3, 6, 12]) for (const radius of [40, 100]) {
        for (const armWidth of [0.6, 8]) for (const branchWidth of [0.6, 8]) {
          for (const centerSize of [1, 10, 45]) for (const boldness of [0, 10]) for (const secondaryAngle of preset === 'fern' ? [-60, 60] : [0]) for (const secondaryBothSides of preset === 'fern' ? [false, true] : [false]) {
            const config = { ...createCrystalPreset(preset), armCount, radius, armWidth, branchWidth, centerSize, branchCount: 5, sectorDepth: 85, edgeNotches: 60, variation: 50, secondaryCount: 5, secondaryDensity: 200, secondaryLength: 300, secondaryAngle, secondaryBothSides };
            const points: Point[] = createCrystalOutline(config, boldness);
            for (let i = 0; i < points.length; i++) for (let j = i + 2; j < points.length; j++) {
              if (i === 0 && j === points.length - 1) continue;
              const a = points[i], b = points[(i + 1) % points.length], c = points[j], d = points[(j + 1) % points.length];
              if (cross(a, b, c) * cross(a, b, d) < -1e-8 && cross(c, d, a) * cross(c, d, b) < -1e-8) {
                failures.push(JSON.stringify({ preset, armCount, radius, armWidth, branchWidth, centerSize, boldness, secondaryAngle, secondaryBothSides, i, j }));
              }
            }
          }
        }
      }
    }
    const changes: Record<string, number> = {};
    for (const preset of ['stellar', 'fern', 'plate'] as const) {
      const base = { ...createCrystalPreset(preset), variation: 0 };
      const points: Point[] = createCrystalOutline(base);
      for (const [key, value] of Object.entries({ armWidth: 7, branchWidth: 7, centerSize: 35, armCount: 8, ...(preset === 'plate' ? { sectorDepth: 70, edgeNotches: 50, branchCount: 4 } : {}) })) {
        const changed: Point[] = createCrystalOutline({ ...base, [key]: value });
        changes[`${preset}.${key}`] = points.length !== changed.length ? Infinity
          : Math.max(...points.map(([x, y], i) => Math.hypot(x - changed[i][0], y - changed[i][1])));
      }
    }
    const legacy = { ...createCrystalPreset('plate'), sectorDepth: undefined, edgeNotches: undefined, armCount: undefined, armWidth: undefined, branchWidth: undefined, centerSize: undefined };
    const legacyPoints: Point[] = createCrystalOutline(legacy);
    const apothem = legacy.radius * Math.cos(Math.PI / 6);
    const legacyDeviation = Math.max(...legacyPoints.map(([x, y]) => {
      const angle = Math.atan2(y, x);
      const normal = (Math.floor((angle + 2 * Math.PI) / (Math.PI / 3)) + 0.5) * Math.PI / 3;
      return Math.abs(x * Math.cos(normal) + y * Math.sin(normal) - apothem);
    }));
    return { failures: failures.slice(0, 10), changes, legacyDeviation };
  });
  expect(result.failures).toEqual([]);
  for (const [name, change] of Object.entries(result.changes)) expect(change, name).toBeGreaterThan(0.05);
  expect(result.legacyDeviation).toBeLessThan(1e-8);
});

test('fern has visible secondary branching without changing stellar', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const modulePath = '/src/utils/crystalGeometry.ts';
    const { createCrystalOutline, createCrystalPreset } = await import(modulePath);
    type Point = [number, number];
    const config = { ...createCrystalPreset('stellar'), branchCount: 3, variation: 0 };
    const stellar: Point[] = createCrystalOutline(config);
    const fern: Point[] = createCrystalOutline({ ...config, preset: 'fern' });
    const inside = (polygon: Point[], x: number, y: number) => {
      let hit = false;
      for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        const [xi, yi] = polygon[i], [xj, yj] = polygon[j];
        if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) hit = !hit;
      }
      return hit;
    };
    let stellarArea = 0, changedArea = 0;
    for (let x = -59.73; x < 60; x += 1) for (let y = -59.81; y < 60; y += 1) {
      const a = inside(stellar, x, y), b = inside(fern, x, y);
      if (a) stellarArea++;
      if (a !== b) changedArea++;
    }

    const cross = (a: Point, b: Point, c: Point) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    let state = 4813;
    const random = () => {
      state = (state * 16807) % 2147483647;
      return state / 2147483647;
    };
    const failures: string[] = [];
    for (let sample = 0; sample < 300; sample++) {
      const settings = {
        ...createCrystalPreset('fern'),
        armCount: 3 + Math.floor(random() * 10),
        radius: 40 + random() * 60,
        armWidth: 0.6 + random() * 7.4,
        branchWidth: 0.6 + random() * 7.4,
        minWidth: 0.6 + random() * 2.4,
        centerSize: 10 + random() * 35,
        branchCount: 2 + Math.floor(random() * 4),
        variation: random() * 50,
        seed: 1 + Math.floor(random() * 9999),
        secondaryCount: Math.floor(random() * 6),
        secondaryDensity: 50 + random() * 150,
        secondaryLength: random() * 300,
        secondaryAngle: [-60, 0, 60][sample % 3],
        secondaryBothSides: sample % 2 === 0,
      };
      const boldness = random() * 10;
      const points: Point[] = createCrystalOutline(settings, boldness);
      for (let i = 0; i < points.length; i++) for (let j = i + 2; j < points.length; j++) {
        if (i === 0 && j === points.length - 1) continue;
        const a = points[i], b = points[(i + 1) % points.length], c = points[j], d = points[(j + 1) % points.length];
        if (cross(a, b, c) * cross(a, b, d) < -1e-8 && cross(c, d, a) * cross(c, d, b) < -1e-8) {
          failures.push(JSON.stringify({ settings, boldness, i, j, a, b, c, d }));
        }
      }
    }
    return { stellarVertices: stellar.length, fernVertices: fern.length, changedArea, stellarArea, failures: failures.slice(0, 5) };
  });
  expect(result.fernVertices).toBeGreaterThan(result.stellarVertices * 2);
  expect(result.changedArea / result.stellarArea).toBeGreaterThan(0.2);
  expect(result.failures).toEqual([]);
});

test('fern secondary controls independently adjust offshoots and preserve legacy defaults', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const modulePath = '/src/utils/crystalGeometry.ts';
    const { createCrystalOutline, createCrystalPreset, validateCrystalConfig } = await import(modulePath);
    type Point = [number, number];
    const base = { ...createCrystalPreset('fern'), radius: 100, branchCount: 3, variation: 0 };
    const outline = (overrides: object): Point[] => createCrystalOutline({ ...base, ...overrides });
    const standard = outline({});
    const noOffshoots = outline({ secondaryCount: 0 });
    const moreOffshoots = outline({ secondaryCount: 4 });
    const zeroLength = outline({ secondaryLength: 0 });
    const short = outline({ secondaryLength: 50 });
    const long = outline({ secondaryLength: 125 });
    const sparse = outline({ secondaryDensity: 50 });
    const dense = outline({ secondaryDensity: 200 });
    const angled = outline({ secondaryAngle: 25 });
    const both = outline({ secondaryBothSides: true });
    const difference = (a: Point[], b: Point[]) => a.length !== b.length ? Infinity
      : Math.max(...a.map(([x, y], i) => Math.hypot(x - b[i][0], y - b[i][1])));
    const legacy = { ...base };
    delete legacy.secondaryCount;
    delete legacy.secondaryDensity;
    delete legacy.secondaryLength;
    delete legacy.secondaryAngle;
    delete legacy.secondaryBothSides;
    let invalidRejected = false;
    try { validateCrystalConfig({ ...base, variation: 50.1 }); } catch { invalidRejected = true; }
    validateCrystalConfig({ ...base, variation: 50 });
    return {
      standardCount: standard.length, noCount: noOffshoots.length, moreCount: moreOffshoots.length,
      zeroMatchesNoOffshoots: JSON.stringify(zeroLength) === JSON.stringify(noOffshoots),
      legacyMatchesDefault: JSON.stringify(createCrystalOutline(legacy)) === JSON.stringify(standard),
      densityDifference: difference(sparse, dense), lengthDifference: difference(short, long), invalidRejected,
      angleDifference: difference(standard, angled), bothCount: both.length,
      zeroBothMatchesNoOffshoots: JSON.stringify(outline({ secondaryBothSides: true, secondaryLength: 0 }))
        === JSON.stringify(outline({ secondaryBothSides: true, secondaryCount: 0 })),
    };
  });
  expect(result.standardCount).toBeGreaterThan(result.noCount);
  expect(result.moreCount).toBeGreaterThan(result.standardCount);
  expect(result.zeroMatchesNoOffshoots).toBe(true);
  expect(result.legacyMatchesDefault).toBe(true);
  expect(result.densityDifference).toBeGreaterThan(0.5);
  expect(result.lengthDifference).toBeGreaterThan(0.5);
  expect(result.angleDifference).toBeGreaterThan(0.5);
  expect(result.bothCount).toBeGreaterThan(result.standardCount);
  expect(result.zeroBothMatchesNoOffshoots).toBe(true);
  expect(result.invalidRejected).toBe(true);
});

test('paired offshoots extend along their mirrored angles and merge with other branches', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const modulePath = '/src/utils/crystalGeometry.ts';
    const { createCrystalContours, createCrystalPreset, validateCrystalConfig } = await import(modulePath);
    type Point = [number, number];
    const base = { ...createCrystalPreset('fern'), radius: 100, branchCount: 2, variation: 0, secondaryCount: 1, secondaryDensity: 50, secondaryWidth: 1.2, secondaryBothSides: true, secondaryLength: 30 };
    const width = Math.max(base.minWidth, base.branchWidth);
    const stemWidth = Math.max(base.minWidth, base.armWidth);
    const root = Math.max(base.radius * base.centerSize / 100, width * 2, stemWidth / (2 * Math.tan(Math.PI / base.armCount)) * 1.02);
    const tipWidth = Math.max(width, stemWidth * 0.6);
    const stemHalf = (x: number) => (stemWidth + (tipWidth - stemWidth) * Math.max(0, Math.min(1, (x - root) / (base.radius - root)))) / 2;
    const x = Math.max(root + width * 1.3, base.radius * 0.3);
    const half = stemHalf(x);
    const branchWidth = width * 1.1;
    const sectorSlope = 0.43;
    const maximum = Math.max(0, Math.min(
      (sectorSlope * x - half - branchWidth * 0.5) / (Math.sqrt(3) / 2 - sectorSlope / 2),
      (base.radius - x - branchWidth) * 2,
    ));
    const length = Math.min(maximum, base.radius * 0.35);
    const tipX = x + length / 2, tipY = half + length * Math.sqrt(3) / 2;
    const stemSlope = (tipWidth - stemWidth) / (2 * (base.radius - root));
    const axis: Point = [0.5, Math.sqrt(3) / 2], normal: Point = [axis[1], -axis[0]];
    const distanceToStem = (px: number, py: number) => (py - stemHalf(px)) / (axis[1] - stemSlope * axis[0]);
    const span = Math.min(
      distanceToStem(tipX - branchWidth * normal[0] / 2, tipY - branchWidth * normal[1] / 2),
      distanceToStem(tipX + branchWidth * normal[0] / 2, tipY + branchWidth * normal[1] / 2),
    );
    const inside = (contours: Point[][], x: number, y: number) => contours.reduce((filled, polygon) => {
      let hit = false;
      for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        const [xi, yi] = polygon[i], [xj, yj] = polygon[j];
        if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) hit = !hit;
      }
      return filled !== hit;
    }, false);
    const samples = [false, true].flatMap(roundedTips => [-60, -30, 0, 30, 60].flatMap(secondaryAngle => {
      const contours: Point[][] = createCrystalContours({ ...base, roundedTips, secondaryAngle });
      const radians = secondaryAngle * Math.PI / 180, travel = length * 0.38 * 0.3;
      return [-1, 1].map(side => {
        const dx = side * normal[0] * Math.cos(radians) + axis[0] * Math.sin(radians);
        const dy = side * normal[1] * Math.cos(radians) + axis[1] * Math.sin(radians);
        const point = (fraction: number): Point => [
          tipX - axis[0] * span / 2 + side * normal[0] * branchWidth / 2 + dx * travel * fraction,
          -(tipY - axis[1] * span / 2 + side * normal[1] * branchWidth / 2 + dy * travel * fraction),
        ];
        return inside(contours, ...point(0.5)) && !inside(contours, ...point(1.4));
      });
    }));
    const area = (contours: Point[][]) => contours.reduce((sum, polygon) => sum + polygon.reduce((value, point, index) => {
      const next = polygon[(index + 1) % polygon.length];
      return value + (point[0] * next[1] - point[1] * next[0]) / 2;
    }, 0), 0);
    const growth = [1.2, 3].map(secondaryWidth => {
      const values = [0, 10, 80, 100, 150, 300].map(secondaryLength =>
        area(createCrystalContours({ ...base, secondaryWidth, secondaryLength })));
      return values.slice(1).every((value, i) => value > values[i] + 1);
    });
    const thick = { ...base, radius: 40, secondaryWidth: 8, secondaryAngle: 60 };
    const thickGain = area(createCrystalContours({ ...thick, secondaryLength: 50 }))
      - area(createCrystalContours({ ...thick, secondaryLength: 0 }));
    const rejected = [
      { secondaryAngle: -60.1 }, { secondaryAngle: 60.1 }, { secondaryLength: 300.1 },
    ].every(change => {
      try { validateCrystalConfig({ ...base, ...change }); return false; } catch { return true; }
    });
    return { samples, growth, thickGain, rejected };
  });
  expect(result.samples.every(Boolean)).toBe(true);
  expect(result.growth.every(Boolean)).toBe(true);
  expect(result.thickGain).toBeGreaterThan(1);
  expect(result.rejected).toBe(true);
});

test('rounded tips, secondary thickness, and longer defaults affect crystal geometry', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const modulePath = '/src/utils/crystalGeometry.ts';
    const { createCrystalOutline, createCrystalPreset, validateCrystalConfig } = await import(modulePath);
    type Point = [number, number];
    const difference = (a: Point[], b: Point[]) => a.length !== b.length ? Infinity
      : Math.max(...a.map(([x, y], i) => Math.hypot(x - b[i][0], y - b[i][1])));
    const defaultLengths = [false, true].flatMap(secondaryBothSides => [0, 20, 45].map(secondaryAngle => {
      const base = { ...createCrystalPreset('fern'), secondaryBothSides, secondaryAngle };
      return difference(createCrystalOutline({ ...base, secondaryLength: 100 }), createCrystalOutline({ ...base, secondaryLength: 300 }));
    }));
    const roundedCounts = (['stellar', 'fern'] as const).map(preset => {
      const base = createCrystalPreset(preset);
      return [createCrystalOutline(base).length, createCrystalOutline({ ...base, roundedTips: true }).length];
    });
    const base = { ...createCrystalPreset('fern'), radius: 100, branchCount: 2, variation: 0, minWidth: 0.6, secondaryCount: 1, secondaryLength: 300 };
    const widths = [0, 30].flatMap(secondaryAngle => [0, 1].map(boldness => {
      const points: Point[] = createCrystalOutline({ ...base, secondaryWidth: 2, secondaryAngle }, boldness);
      return Math.abs(points[5][1] - points[6][1]) / Math.hypot(1, Math.tan(secondaryAngle * Math.PI / 180));
    }));
    const legacy = createCrystalOutline(base);
    const explicit = createCrystalOutline({ ...base, secondaryWidth: base.branchWidth, roundedTips: false });
    const minimum = createCrystalOutline({ ...base, minWidth: 3, secondaryWidth: 0.6 });
    const minimumReference = createCrystalOutline({ ...base, minWidth: 3, secondaryWidth: 3 });
    const shortBranches = {
      ...createCrystalPreset('fern'), radius: 92.20274826148653, branchCount: 3, variation: 39.09021147484435,
      minWidth: 1.0128672784254267, armCount: 11, armWidth: 2.2832193261399953,
      branchWidth: 7.667214434904612, centerSize: 13.106389096056292, secondaryCount: 4,
      secondaryDensity: 109.45794757430346, secondaryLength: 19.449762636539415,
      secondaryAngle: -2.5010528147691176, secondaryWidth: 5.339962263843026, roundedTips: true,
    };
    const contour: Point[] = createCrystalOutline(shortBranches, 2.0671118479534574);
    const cross = (a: Point, b: Point, c: Point) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    let crossings = 0;
    for (let i = 0; i < contour.length; i++) for (let j = i + 2; j < contour.length; j++) {
      if (i === 0 && j === contour.length - 1) continue;
      const a = contour[i], b = contour[(i + 1) % contour.length], c = contour[j], d = contour[(j + 1) % contour.length];
      if (cross(a, b, c) * cross(a, b, d) < -1e-8 && cross(c, d, a) * cross(c, d, b) < -1e-8) crossings++;
    }
    const rejected = [{ secondaryWidth: 0.5 }, { secondaryWidth: 8.1 }, { roundedTips: 1 }].every(change => {
      try { validateCrystalConfig({ ...base, ...change }); return false; } catch { return true; }
    });
    return { defaultLengths, roundedCounts, widths, crossings, legacyMatches: difference(legacy, explicit) === 0,
      minimumMatches: difference(minimum, minimumReference) === 0, rejected };
  });
  expect(result.defaultLengths.every(value => value > 0.1)).toBe(true);
  expect(result.roundedCounts.every(([square, rounded]) => rounded > square)).toBe(true);
  result.widths.forEach((value, i) => expect(value).toBeCloseTo(i % 2 === 0 ? 2 : 3, 8));
  expect(result.crossings).toBe(0);
  expect(result.legacyMatches).toBe(true);
  expect(result.minimumMatches).toBe(true);
  expect(result.rejected).toBe(true);
});

test('crystal caps remain closed across seeds and bevel settings', async ({ page }) => {
  await page.goto('/');
  const failures = await page.evaluate(async () => {
    const crystalPath = '/src/utils/crystalGeometry.ts';
    const manifoldPath = '/src/manifoldCSG.ts';
    const exporterPath = '/src/stlExporter.ts';
    const loaderPath = '/node_modules/three/examples/jsm/loaders/STLLoader.js';
    const { createCrystalPreset, createCrystalShape } = await import(crystalPath);
    const { manifoldFilletPrism } = await import(manifoldPath);
    const { STLExporter } = await import(exporterPath);
    const { STLLoader } = await import(loaderPath);
    const errors: string[] = [];
    for (const preset of ['stellar', 'fern']) for (const seed of [1, 42, 1234, 9999]) for (const bevel of [0, 0.5]) for (const secondaryAngle of [0, -60, 60]) {
      const secondaryBothSides = secondaryAngle !== 0;
      const config = { ...createCrystalPreset(preset), seed, variation: 50, secondaryCount: 3, secondaryDensity: 150, secondaryLength: 300, secondaryBothSides, secondaryAngle, secondaryWidth: 2, roundedTips: seed % 2 === 0 };
      const result = await manifoldFilletPrism(createCrystalShape(config), 3, bevel, 3, false, 12, true);
      const bytes = await new STLExporter().parse(result.geometry);
      const geometry = new STLLoader().parse(bytes);
      const positions = geometry.getAttribute('position');
      const edges = new Map<string, number>();
      for (let i = 0; i < positions.count; i += 3) {
        const vertices = [0, 1, 2].map(offset =>
          [positions.getX(i + offset), positions.getY(i + offset), positions.getZ(i + offset)].map(value => value.toFixed(5)).join(',')
        );
        for (let edge = 0; edge < 3; edge++) {
          const key = [vertices[edge], vertices[(edge + 1) % 3]].sort().join('|');
          edges.set(key, (edges.get(key) ?? 0) + 1);
        }
      }
      const invalid = [...edges.values()].filter(count => count !== 2).length;
      if (invalid) errors.push(`${preset} seed=${seed} bevel=${bevel} angle=${secondaryAngle}: ${invalid} edges`);
      geometry.dispose();
      result.geometry.dispose();
    }
    return errors;
  });
  expect(failures).toEqual([]);
});

test('paired crystal intersections remain closed for difficult seeds and thick rounded branches', async ({ page }) => {
  await page.goto('/');
  const failures = await page.evaluate(async () => {
    const crystalPath = '/src/utils/crystalGeometry.ts';
    const manifoldPath = '/src/manifoldCSG.ts';
    const { createCrystalPreset, createCrystalShape, randomizeCrystalSettings } = await import(crystalPath);
    const { manifoldFilletPrism } = await import(manifoldPath);
    const cases = [18, 24, 34, 36].map(seed => ({
      ...randomizeCrystalSettings(createCrystalPreset('fern'), seed),
      secondaryEnabled: true, secondaryBothSides: true, secondaryCount: 2, secondaryLength: 150,
    }));
    cases.push({
      ...createCrystalPreset('fern'), radius: 100, branchCount: 5, variation: 50, armWidth: 8,
      branchWidth: 0.6, centerSize: 1, secondaryCount: 5, secondaryDensity: 200,
      secondaryLength: 300, secondaryAngle: -60, secondaryWidth: 8,
      secondaryBothSides: true, roundedTips: true,
    });
    const errors: string[] = [];
    for (const [index, config] of cases.entries()) for (const bevel of [0, 0.5]) {
      const { geometry } = await manifoldFilletPrism(createCrystalShape(config), 3, bevel, 3, false, 12, true);
      const positions = geometry.getAttribute('position');
      const edges = new Map<string, number>();
      for (let i = 0; i < positions.count; i += 3) {
        const vertices = [0, 1, 2].map(offset =>
          [positions.getX(i + offset), positions.getY(i + offset), positions.getZ(i + offset)].join(','));
        for (let edge = 0; edge < 3; edge++) {
          const key = [vertices[edge], vertices[(edge + 1) % 3]].sort().join('|');
          edges.set(key, (edges.get(key) ?? 0) + 1);
        }
      }
      if ([...edges.values()].some(count => count !== 2)) errors.push(`case=${index} bevel=${bevel}`);
      geometry.dispose();
    }
    return errors;
  });
  expect(failures).toEqual([]);
});

test('slotted crystals can still be combined with text', async ({ page }) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => localStorage.setItem('snowflake_tutorial_disabled', '1'));
  await page.goto('/');
  const config = await page.evaluate(async () => {
    const defaultsPath = '/src/defaults.ts';
    const crystalPath = '/src/utils/crystalGeometry.ts';
    const { createDefaultConfig } = await import(defaultsPath);
    const { createCrystalPreset } = await import(crystalPath);
    const config = createDefaultConfig();
    Object.assign(config, { projectName: 'crystal-with-text', slotEnabled: true, slotMode: '2-plane', bevelEnabled: true, syncAllLayers: false });
    config.layers[0].crystal = { ...createCrystalPreset('fern'), secondaryBothSides: true, secondaryAngle: 15 };
    config.layers[1].enabled = true;
    config.layers[1].crystal = { ...config.layers[0].crystal };
    return config;
  });
  await page.locator('input[type="file"][accept=".json"]').setInputFiles({
    name: 'crystal-with-text.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(config)),
  });
  await expect(page.getByRole('textbox', { name: 'PROJECT NAME' })).toHaveValue('crystal-with-text');
  await page.locator('[data-tutorial-toggle="export"]').click();
  const menu = page.locator('[data-tutorial="export-menu"]');
  await menu.getByRole('button', { name: 'STL', exact: true }).click();
  const base = menu.getByRole('button', { name: /Base Plane/i });
  if (!/Selected$/i.test(await base.innerText())) await base.click();
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 120_000 }),
    menu.getByRole('button', { name: /^Export Selected/i }).click(),
  ]);
  expect(fs.statSync((await download.path())!).size).toBeGreaterThan(84);
});

test('slot strength warnings appear in the crystal and plane controls and mark the preview', async ({ page }) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => localStorage.setItem('snowflake_tutorial_disabled', '1'));
  await page.goto('/');
  const config = await page.evaluate(async () => {
    const defaultsPath = '/src/defaults.ts';
    const crystalPath = '/src/utils/crystalGeometry.ts';
    const { createDefaultConfig } = await import(defaultsPath);
    const { createCrystalPreset } = await import(crystalPath);
    const value = createDefaultConfig();
    Object.assign(value, { projectName: 'slot-strength-test', slotEnabled: true, slotMode: '2-plane', bevelEnabled: false, syncAllLayers: false });
    for (const layer of value.layers.slice(0, 2)) {
      layer.enabled = true;
      layer.primary.enabled = false;
      layer.secondary.enabled = false;
      layer.textGroups?.forEach((group: { enabled: boolean }) => { group.enabled = false; });
      layer.hubs.forEach((hub: { enabled: boolean }) => { hub.enabled = false; });
      layer.abstracts.forEach((item: { enabled: boolean }) => { item.enabled = false; });
      layer.crystals = [{ ...createCrystalPreset('stellar'), armWidth: 3, variation: 0 }];
    }
    return value;
  });
  await page.locator('input[type="file"][accept=".json"]').setInputFiles({
    name: 'slot-strength.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(config)),
  });
  await page.locator('[data-tutorial="tab-crystal"]').click();
  await expect(page.locator('[data-slot-strength-warning]')).toBeVisible({ timeout: 120_000 });
  await expect(page.locator('[data-slot-strength-highlight]').first()).toBeAttached();
  await page.locator('[data-tutorial="tab-planes"]').click();
  await expect(page.locator('[data-slot-strength-warning]')).toBeVisible();
});

for (const slotMode of ['2-plane', '3-plane'] as const) test(`reinforced ${slotMode} crystal preview and exports match the midplane`, async ({ page }) => {
  test.setTimeout(240_000);
  await page.addInitScript(() => localStorage.setItem('snowflake_tutorial_disabled', '1'));
  await page.goto('/');
  const config = await page.evaluate(async (mode) => {
    const defaultsPath = '/src/defaults.ts';
    const crystalPath = '/src/utils/crystalGeometry.ts';
    const { createDefaultConfig } = await import(defaultsPath);
    const { createCrystalPreset } = await import(crystalPath);
    const value = createDefaultConfig();
    Object.assign(value, {
      projectName: 'plain-crystal', slotEnabled: true, slotMode: mode,
      crystalSlotReinforcement: false, slotBridgesEnabled: false, bevelEnabled: mode === '3-plane',
      bevelAmount: 0.2, bevelSegments: 3,
      extrusionDepth: 2, slotWidth: 0.2, syncAllLayers: false, freeFloatingCheck: false, inPlaneScale: 1,
    });
    for (const layer of value.layers.slice(0, mode === '2-plane' ? 2 : 3)) {
      layer.enabled = true;
      layer.primary.enabled = false;
      layer.secondary.enabled = false;
      layer.textGroups?.forEach((group: { enabled: boolean }) => { group.enabled = false; });
      layer.hubs.forEach((hub: { enabled: boolean }) => { hub.enabled = false; });
      layer.abstracts.forEach((item: { enabled: boolean }) => { item.enabled = false; });
      layer.crystals = [{ ...createCrystalPreset('stellar'), armWidth: 3, variation: 0 }];
    }
    return value;
  }, slotMode);
  const load = async () => {
    await page.locator('input[type="file"][accept=".json"]').setInputFiles({
      name: 'crystal.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(config)),
    });
    await expect(page.getByRole('textbox', { name: 'PROJECT NAME' })).toHaveValue(config.projectName);
  };
  const exportBase = async (format: 'SVG' | 'DXF' | 'STL') => {
    await page.locator('[data-tutorial-toggle="export"]').click();
    const menu = page.locator('[data-tutorial="export-menu"]');
    await menu.getByRole('button', { name: format, exact: true }).click();
    for (const name of ['Cross Plane', 'Tilt Plane']) {
      const plane = menu.getByRole('button', { name: new RegExp(name, 'i') });
      if (await plane.count() && /Selected$/i.test(await plane.innerText())) await plane.click();
    }
    const base = menu.getByRole('button', { name: /Base Plane/i });
    if (!/Selected$/i.test(await base.innerText())) await base.click();
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 120_000 }),
      menu.getByRole('button', { name: /^Export Selected/i }).click(),
    ]);
    return fs.readFileSync((await download.path())!);
  };
  const parseStl = (bytes: Buffer) => new STLLoader().parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  await load();
  const plain = parseStl(await exportBase('STL'));
  config.projectName = 'reinforced-crystal';
  config.crystalSlotReinforcement = true;
  await load();
  await expect(page.locator('[data-crystal-midplane]').first()).toBeAttached({ timeout: 120_000 });
  const previewPath = (await page.locator('[data-crystal-midplane]').first().getAttribute('d'))!;
  const svg = (await exportBase('SVG')).toString('utf8');
  const dxf = (await exportBase('DXF')).toString('utf8');
  const reinforced = parseStl(await exportBase('STL'));
  const parseContours = (path: string) => path.split('Z').filter(Boolean).map(part =>
    [...part.matchAll(/[ML]\s*(-?[\d.]+),(-?[\d.]+)/g)].map(match => [Number(match[1]), Number(match[2])])
  );
  const preview = parseContours(previewPath);
  const svgContours = parseContours(svg.match(/<path d="([^"]+)"/)![1]);
  const dxfLines = [...dxf.matchAll(/0\r?\nLINE\r?\n8\r?\n0\r?\n10\r?\n([-\d.]+)\r?\n20\r?\n([-\d.]+)\r?\n30\r?\n0\.0\r?\n11\r?\n([-\d.]+)\r?\n21\r?\n([-\d.]+)/g)];
  expect(dxfLines).toHaveLength(svgContours.reduce((sum, contour) => sum + contour.length, 0));
  const inside = (contours: number[][][], x: number, y: number) => contours.reduce((filled, polygon) => {
    let hit = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      const [xi, yi] = polygon[i], [xj, yj] = polygon[j];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) hit = !hit;
    }
    return filled !== hit;
  }, false);
  const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  const plainMesh = new THREE.Mesh(plain, material);
  const reinforcedMesh = new THREE.Mesh(reinforced, material);
  const inMidplane = (mesh: THREE.Mesh, x: number, y: number) =>
    new THREE.Raycaster(new THREE.Vector3(x, y, 0), new THREE.Vector3(0, 0, 1)).intersectObject(mesh).length % 2 === 1;
  let added = 0;
  for (let x = -52.73; x < 53; x += 2.71) for (let y = -52.41; y < 53; y += 2.63) {
    const expected = inside(svgContours, x, y);
    expect(inside(preview, x, y), `preview at ${x}, ${y}`).toBe(expected);
    expect(inMidplane(reinforcedMesh, x, y), `STL at ${x}, ${y}`).toBe(expected);
    if (expected && !inMidplane(plainMesh, x, y)) added++;
  }
  expect(added).toBeGreaterThan(0);
  material.dispose();
  plain.dispose();
  reinforced.dispose();
});

  test('multiple crystals can be edited, synced, saved, and loaded with legacy projects', async ({ page }) => {
    test.setTimeout(120_000);
    await page.addInitScript(() => localStorage.setItem('snowflake_tutorial_disabled', '1'));
    await page.goto('/');
    await page.locator('[data-tutorial="tab-crystal"]').click();
    const config = await page.evaluate(async () => {
      const defaultsPath = '/src/defaults.ts';
      const { createDefaultConfig } = await import(defaultsPath);
      const value = createDefaultConfig();
      value.projectName = 'crystal-state-test';
      value.syncAllLayers = false;
      value.layers[1].enabled = true;
      value.layers[0].textGroups![0].text = 'Keep me';
      value.layers[0].primary.text = 'Keep me';
      return value;
    });
    const load = async (value: object) => page.locator('input[type="file"][accept=".json"]').setInputFiles({
      name: 'crystal.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value)),
    });
    const save = async () => {
      const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save', exact: true }).click()]);
      return JSON.parse(fs.readFileSync((await download.path())!, 'utf8'));
    };
    await load(config);
    await page.getByRole('button', { name: 'Add Crystal' }).click();
    await page.getByRole('button', { name: 'Add Crystal' }).click();
    await expect(page.locator('[data-crystal-outline]')).toHaveCount(2);
    await expect(page.getByText('Crystal Settings', { exact: true })).toBeVisible();
    await expect(page.getByText('Branching Structure', { exact: true })).toBeVisible();
    await expect(page.getByText('Crystal Variation', { exact: true })).toBeVisible();
    await expect(page.getByRole('slider', { name: 'Arm Width' })).toHaveAttribute('max', '15');
    await page.getByRole('slider', { name: 'Arm Width' }).fill('15');
    await page.getByRole('button', { name: 'Turn Off Crystal 2' }).click();
    await expect(page.locator('[data-crystal-outline]')).toHaveCount(1);
    const two = await save();
    expect(two.layers[0].crystals).toHaveLength(2);
    expect(two.layers[0].crystals[1].enabled).toBe(false);
    expect(two.layers[0].crystals[1].armWidth).toBe(15);
    expect(two.layers[0].primary.text).toBe('Keep me');
    await page.getByRole('button', { name: 'Turn On Crystal 2' }).click();
    await expect(page.locator('[data-crystal-outline]')).toHaveCount(2);
    await page.getByRole('button', { name: 'Remove Crystal 2' }).click();
    await expect(page.locator('[data-crystal-outline]')).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Stellar', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Fern', exact: true })).toHaveCount(0);
    await page.getByRole('checkbox', { name: 'Enable Secondary Offshoots' }).check();
    await expect(page.getByRole('slider', { name: 'Secondary Length' })).toBeVisible();
    await page.getByRole('slider', { name: 'Secondary Thickness' }).fill('2');
    await page.getByRole('checkbox', { name: 'Offshoots on Both Sides' }).check();
    const before = await page.locator('[data-crystal-outline]').getAttribute('d');
    await page.getByRole('slider', { name: 'Secondary Length' }).fill('300');
    await expect(page.locator('[data-crystal-outline]')).not.toHaveAttribute('d', before!);
    await page.locator('[data-tutorial="tab-planes"]').click();
    await page.getByText('Sync All Planes', { exact: true })
      .locator('xpath=ancestor::div[contains(@class,"justify-between")][1]').locator('label').click();
    await page.locator('[data-tutorial="tab-crystal"]').click();
    await page.getByRole('slider', { name: 'Random Seed' }).fill('43');
    const synced = await save();
    expect(synced.layers[0].crystals[0].seed).toBe(43);
    expect(synced.layers[0].crystals[0].secondaryEnabled).toBe(true);
    expect(synced.layers[1].crystals).toEqual(synced.layers[0].crystals);
    await load(synced);
    expect((await save()).layers[0].crystals).toEqual(synced.layers[0].crystals);

    const legacy = structuredClone(config);
    legacy.layers[0].crystal = { ...two.layers[0].crystals[0], preset: 'stellar', secondaryEnabled: undefined };
    delete legacy.layers[0].crystals;
    await load(legacy);
    await expect(page.locator('[data-crystal-outline]')).toHaveCount(1);
    await expect(page.getByRole('slider', { name: 'Secondary Length' })).toHaveCount(0);
    await page.getByRole('checkbox', { name: 'Enable Secondary Offshoots' }).check();
    const migrated = await save();
    expect(migrated.layers[0].crystal).toBeUndefined();
    expect(migrated.layers[0].crystals[0]).toMatchObject({ preset: 'stellar', secondaryEnabled: true });

    const plate = structuredClone(legacy);
    plate.layers[0].crystal.preset = 'plate';
    await load(plate);
    await expect(page.getByText('Legacy plate loaded. Remove it and add a crystal to replace it.')).toBeVisible();
    expect((await save()).layers[0].crystal.preset).toBe('plate');
    const invalid = structuredClone(synced);
    invalid.layers[0].crystals[0].seed = 0;
    const dialogPromise = page.waitForEvent('dialog');
    await load(invalid);
    const dialog = await dialogPromise;
    expect(dialog.message()).toContain('Failed to load project file');
    await dialog.accept();
  });

  test('crystal preview, SVG, DXF and STL share the same outline', async ({ page }) => {
    test.setTimeout(180_000);
    await page.addInitScript(() => localStorage.setItem('snowflake_tutorial_disabled', '1'));
    await page.goto('/');
    const config = await page.evaluate(async () => {
      const defaultsPath = '/src/defaults.ts';
      const crystalPath = '/src/utils/crystalGeometry.ts';
      const { createDefaultConfig } = await import(defaultsPath);
      const { createCrystalPreset } = await import(crystalPath);
      const config = createDefaultConfig();
      Object.assign(config, { projectName: 'crystal-export-test', bevelEnabled: false, freeFloatingCheck: false, syncAllLayers: false });
      config.layers[0].primary.enabled = false;
      config.layers[0].textGroups![0].enabled = false;
      config.layers[0].crystal = { ...createCrystalPreset('fern'), variation: 50, seed: 42, minWidth: 2, secondaryCount: 3, secondaryWidth: 2.5, roundedTips: true, secondaryDensity: 150, secondaryLength: 70, secondaryAngle: 20, secondaryBothSides: true };
      return config;
    });
    await page.locator('input[type="file"][accept=".json"]').setInputFiles({
      name: 'crystal.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(config)),
    });
    await expect(page.getByRole('textbox', { name: 'PROJECT NAME' })).toHaveValue('crystal-export-test');
    const parsePreview = (d: string) => d.split('Z').filter(part => part.trim()).map(part =>
      [...part.matchAll(/[ML]\s*([-+\d.eE]+),([-+\d.eE]+)/g)].map(match => [Number(match[1]), Number(match[2])])
    );
    const preview = parsePreview((await page.locator('[data-crystal-outline]').getAttribute('d'))!);
    const exportFile = async (format: 'SVG' | 'DXF' | 'STL') => {
      await page.locator('[data-tutorial-toggle="export"]').click();
      const menu = page.locator('[data-tutorial="export-menu"]');
      await expect(menu).toBeVisible();
      await menu.getByRole('button', { name: format, exact: true }).click();
      const base = menu.getByRole('button', { name: /Base Plane/i });
      if (!/Selected$/i.test(await base.innerText())) await base.click();
      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: 120_000 }),
        menu.getByRole('button', { name: /^Export Selected/i }).click(),
      ]);
      await expect(menu).toBeHidden();
      return fs.readFileSync((await download.path())!);
    };
    const svg = (await exportFile('SVG')).toString('utf8');
    const dxf = (await exportFile('DXF')).toString('utf8');
    const stl = await exportFile('STL');
    expect(svg).toContain('<path d="');
    expect(dxf).toContain('LINE');
    const d = svg.match(/<path d="([^"]+)"/)![1];
    const contours = d.split('Z').filter(Boolean).map(part =>
      [...part.matchAll(/[ML](-?[\d.]+),(-?[\d.]+)/g)].map(match => [Number(match[1]), Number(match[2])])
    );
    const inside = (polygon: number[][], x: number, y: number) => {
      let hit = false;
      for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        const [xi, yi] = polygon[i], [xj, yj] = polygon[j];
        if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) hit = !hit;
      }
      return hit;
    };
    const nearEdge = (polygon: number[][], x: number, y: number, tolerance: number) =>
      polygon.some(([ax, ay], index) => {
        const [bx, by] = polygon[(index + 1) % polygon.length];
        const dx = bx - ax, dy = by - ay;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
        return Math.hypot(x - ax - t * dx, y - ay - t * dy) < tolerance;
      });
    const geometry = new STLLoader().parse(stl.buffer.slice(stl.byteOffset, stl.byteOffset + stl.byteLength));
    const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(geometry, material);
    let testedInside = 0;
    for (let x = -59.37; x < 60; x += 2.71) for (let y = -59.13; y < 60; y += 2.63) {
      if (preview.some(contour => nearEdge(contour, x, y, 0.005))) continue;
      const inPreview = preview.reduce((hit, contour) => hit !== inside(contour, x, y), false);
      const inSvg = contours.reduce((hit, contour) => hit !== inside(contour, x, y), false);
      const inStl = new THREE.Raycaster(new THREE.Vector3(x, y, 100), new THREE.Vector3(0, 0, -1)).intersectObject(mesh).length > 0;
      expect(inSvg, `SVG at ${x}, ${y}`).toBe(inPreview);
      expect(inStl, `STL at ${x}, ${y}`).toBe(inPreview);
      if (inPreview) testedInside++;
    }
    expect(testedInside).toBeGreaterThan(30);
    const expectClosedMesh = (meshGeometry: THREE.BufferGeometry) => {
      const positions = meshGeometry.getAttribute('position');
      const edges = new Map<string, number>();
      const neighbors = new Map<string, Set<string>>();
      for (let i = 0; i < positions.count; i += 3) {
        const vertices = [0, 1, 2].map(offset =>
          [positions.getX(i + offset), positions.getY(i + offset), positions.getZ(i + offset)].map(value => value.toFixed(4)).join(',')
        );
        for (let j = 0; j < 3; j++) {
          const a = vertices[j], b = vertices[(j + 1) % 3];
          const edge = [a, b].sort().join('|');
          edges.set(edge, (edges.get(edge) ?? 0) + 1);
          if (!neighbors.has(a)) neighbors.set(a, new Set());
          if (!neighbors.has(b)) neighbors.set(b, new Set());
          neighbors.get(a)!.add(b);
          neighbors.get(b)!.add(a);
        }
      }
      expect([...edges.entries()].filter(([, count]) => count !== 2).slice(0, 10)).toEqual([]);
      const reached = new Set<string>();
      const pending = [neighbors.keys().next().value!];
      while (pending.length) {
        const vertex = pending.pop()!;
        if (reached.has(vertex)) continue;
        reached.add(vertex);
        pending.push(...neighbors.get(vertex)!);
      }
      expect(reached.size).toBe(neighbors.size);
    };
    expectClosedMesh(geometry);
    geometry.dispose();
    material.dispose();

    const originalCrystal = config.layers[0].crystal!;
    config.layers[0].crystal = {
      ...originalCrystal, preset: 'plate', armCount: 8, armWidth: 6, branchWidth: 4,
      centerSize: 30, sectorDepth: 70, edgeNotches: 40,
    };
    config.projectName = 'plate-export';
    await page.locator('input[type="file"][accept=".json"]').setInputFiles({
      name: 'plate.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(config)),
    });
    await expect(page.getByRole('textbox', { name: 'PROJECT NAME' })).toHaveValue('plate-export');
    const platePreview = parsePreview((await page.locator('[data-crystal-outline]').getAttribute('d'))!);
    const plateSvg = (await exportFile('SVG')).toString('utf8');
    const plateContours = plateSvg.match(/<path d="([^"]+)"/)![1].split('Z').filter(Boolean).map(part =>
      [...part.matchAll(/[ML](-?[\d.]+),(-?[\d.]+)/g)].map(match => [Number(match[1]), Number(match[2])])
    );
    const plateStl = await exportFile('STL');
    const plateGeometry = new STLLoader().parse(plateStl.buffer.slice(plateStl.byteOffset, plateStl.byteOffset + plateStl.byteLength));
    const plateMaterial = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    const plateMesh = new THREE.Mesh(plateGeometry, plateMaterial);
    for (let x = -59.37; x < 60; x += 2.71) for (let y = -59.13; y < 60; y += 2.63) {
      if (platePreview.some(contour => nearEdge(contour, x, y, 0.01))) continue;
      const expected = platePreview.reduce((hit, contour) => hit !== inside(contour, x, y), false);
      expect(plateContours.reduce((hit, contour) => hit !== inside(contour, x, y), false), `plate SVG at ${x}, ${y}`).toBe(expected);
      expect(new THREE.Raycaster(new THREE.Vector3(x, y, 100), new THREE.Vector3(0, 0, -1)).intersectObject(plateMesh).length > 0, `plate STL at ${x}, ${y}`).toBe(expected);
    }
    plateGeometry.dispose();
    plateMaterial.dispose();
    config.bevelEnabled = true;
    config.projectName = 'beveled-plate';
    await page.locator('input[type="file"][accept=".json"]').setInputFiles({
      name: 'beveled-plate.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(config)),
    });
    await expect(page.getByRole('textbox', { name: 'PROJECT NAME' })).toHaveValue('beveled-plate');
    const beveledPlate = await exportFile('STL');
    const beveledPlateGeometry = new STLLoader().parse(beveledPlate.buffer.slice(beveledPlate.byteOffset, beveledPlate.byteOffset + beveledPlate.byteLength));
    beveledPlateGeometry.computeBoundingBox();
    expect(beveledPlateGeometry.boundingBox!.max.z - beveledPlateGeometry.boundingBox!.min.z).toBeCloseTo(config.extrusionDepth, 3);
    beveledPlateGeometry.dispose();
    config.layers[0].crystal = originalCrystal;

    config.bevelEnabled = true;
    config.projectName = 'beveled-crystal';
    await page.locator('input[type="file"][accept=".json"]').setInputFiles({
      name: 'beveled-crystal.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(config)),
    });
    await expect(page.getByRole('textbox', { name: 'PROJECT NAME' })).toHaveValue('beveled-crystal');
    const beveledStl = await exportFile('STL');
    const beveledGeometry = new STLLoader().parse(beveledStl.buffer.slice(beveledStl.byteOffset, beveledStl.byteOffset + beveledStl.byteLength));
    beveledGeometry.computeBoundingBox();
    expect(beveledGeometry.boundingBox!.max.z - beveledGeometry.boundingBox!.min.z).toBeCloseTo(config.extrusionDepth, 3);
    expect(new Set(Array.from({ length: beveledGeometry.getAttribute('position').count }, (_, index) =>
      beveledGeometry.getAttribute('position').getZ(index).toFixed(4)
    )).size).toBeGreaterThan(2);
    expectClosedMesh(beveledGeometry);
    Object.assign(config, { projectName: 'beveled-slotted-crystal', slotEnabled: true, slotMode: '2-plane', slotBridgesEnabled: false });
    config.layers[1].enabled = true;
    config.layers[1].primary.enabled = false;
    config.layers[1].textGroups![0].enabled = false;
    config.layers[1].crystal = { ...originalCrystal };
    await page.locator('input[type="file"][accept=".json"]').setInputFiles({
      name: 'beveled-slotted-crystal.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(config)),
    });
    await expect(page.getByRole('textbox', { name: 'PROJECT NAME' })).toHaveValue('beveled-slotted-crystal');
    const beveledSlottedStl = await exportFile('STL');
    const beveledSlottedGeometry = new STLLoader().parse(beveledSlottedStl.buffer.slice(beveledSlottedStl.byteOffset, beveledSlottedStl.byteOffset + beveledSlottedStl.byteLength));
    const comparisonMaterial = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    const beforeSlot = new THREE.Mesh(beveledGeometry, comparisonMaterial);
    const afterSlot = new THREE.Mesh(beveledSlottedGeometry, comparisonMaterial);
    let testedMaterial = 0;
    for (let x = -58.73; x < 59; x += 2.71) for (let y = -58.91; y < 59; y += 2.63) {
      if (Math.abs(y) < 6 || preview.some(contour => nearEdge(contour, x, y, 0.05))) continue;
      for (const z of [-1.25, 0, 1.25]) {
        const ray = new THREE.Raycaster(new THREE.Vector3(x, y, z), new THREE.Vector3(0, 0, 1));
        const before = ray.intersectObject(beforeSlot).length % 2 === 1;
        const after = ray.intersectObject(afterSlot).length % 2 === 1;
        expect(after, `slotted bevel at ${x}, ${y}, ${z}`).toBe(before);
        if (before) testedMaterial++;
      }
    }
    expect(testedMaterial).toBeGreaterThan(50);
    beveledSlottedGeometry.dispose();
    comparisonMaterial.dispose();
    beveledGeometry.dispose();

    Object.assign(config, {
      projectName: 'slotted-crystal', slotEnabled: true, slotMode: '2-plane', slotBridgesEnabled: false,
      globalStrokeWeight: 1.5, inPlaneScale: 1.3, bevelEnabled: false,
    });
    config.layers[1].enabled = true;
    config.layers[1].primary.enabled = false;
    config.layers[1].textGroups![0].enabled = false;
    config.layers[1].crystal = { ...config.layers[0].crystal! };
    await page.locator('input[type="file"][accept=".json"]').setInputFiles({
      name: 'slotted-crystal.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(config)),
    });
    await expect(page.getByRole('textbox', { name: 'PROJECT NAME' })).toHaveValue('slotted-crystal');
    const slottedSvg = (await exportFile('SVG')).toString('utf8');
    const slottedDxf = (await exportFile('DXF')).toString('utf8');
    const slottedD = slottedSvg.match(/<path d="([^"]+)"/)![1];
    const slottedContours = slottedD.split('Z').filter(Boolean).map(part =>
      [...part.matchAll(/[ML](-?[\d.]+),(-?[\d.]+)/g)].map(match => [Number(match[1]), Number(match[2])])
    );
    const dxfLines = [...slottedDxf.matchAll(/0\r?\nLINE\r?\n8\r?\n0\r?\n10\r?\n([-\d.]+)\r?\n20\r?\n([-\d.]+)\r?\n30\r?\n0\.0\r?\n11\r?\n([-\d.]+)\r?\n21\r?\n([-\d.]+)/g)];
    const svgEdges = slottedContours.flatMap(contour => contour.map((point, index) => [...point, ...contour[(index + 1) % contour.length]]));
    expect(dxfLines).toHaveLength(svgEdges.length);
    dxfLines.forEach((line, index) => line.slice(1).forEach((value, coordinate) =>
      expect(Number(value)).toBeCloseTo(svgEdges[index][coordinate] * 1.3, 2)
    ));
    const slottedStl = await exportFile('STL');
    const slottedGeometry = new STLLoader().parse(slottedStl.buffer.slice(slottedStl.byteOffset, slottedStl.byteOffset + slottedStl.byteLength));
    const slottedMaterial = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    const slottedMesh = new THREE.Mesh(slottedGeometry, slottedMaterial);
    for (let x = -75.37; x < 75; x += 2.71) for (let y = -75.13; y < 75; y += 2.63) {
      if (slottedContours.some(contour => nearEdge(contour, x / 1.3, y / 1.3, 0.01))) continue;
      const inSvg = slottedContours.reduce((hit, contour) => hit !== inside(contour, x / 1.3, y / 1.3), false);
      const inStl = new THREE.Raycaster(new THREE.Vector3(x, y, 100), new THREE.Vector3(0, 0, -1)).intersectObject(slottedMesh).length > 0;
      expect(inStl, `slotted STL at ${x}, ${y}`).toBe(inSvg);
    }
    slottedGeometry.dispose();
    slottedMaterial.dispose();
  });
