import { expect, test } from '@playwright/test';
import opentype from 'opentype.js';

test('slot subtraction preserves closed contours, holes, rotations and chamfers', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const manifoldPath = '/src/manifoldCSG.ts';
    const threePath = '/node_modules/three/build/three.module.js';
    const { manifoldUnionShapeInstances2D, manifoldUnionAndExtrudeShapeInstances } = await import(manifoldPath);
    const THREE = await import(threePath);
    const shape = new THREE.Shape();
    shape.moveTo(0, -5);
    shape.lineTo(10, -5);
    shape.lineTo(10, 5);
    shape.lineTo(0, 5);
    shape.closePath();
    const hole = new THREE.Path();
    hole.moveTo(7, 2);
    hole.lineTo(7, 4);
    hole.lineTo(9, 4);
    hole.lineTo(9, 2);
    hole.closePath();
    shape.holes.push(hole);
    const instances = [{ shape }];
    const slot = { xOffset: -2, length: 14, width: 2 };
    const uncut = await manifoldUnionShapeInstances2D(instances);
    const cut = await manifoldUnionShapeInstances2D(instances, 24, [slot]);
    const overlapping = await manifoldUnionShapeInstances2D(instances, 24, [
      slot, { xOffset: 3, length: 4, width: 2 },
    ]);
    const rotated = await manifoldUnionShapeInstances2D(instances, 24, [
      { xOffset: -5, yOffset: -5, length: 10, width: 2, rotationDeg: 90, chamferEnd: 1 },
    ]);
    const completelyCut = await manifoldUnionShapeInstances2D(instances, 24, [
      { xOffset: -1, length: 12, width: 12 },
    ]);
    const outside = await manifoldUnionShapeInstances2D(instances, 24, [
      { xOffset: 20, length: 5, width: 2 },
    ]);
    const area = (polygons: number[][][]) => Math.abs(polygons.reduce((sum, polygon) =>
      sum + polygon.reduce((a, point, index) => {
        const next = polygon[(index + 1) % polygon.length];
        return a + point[0] * next[1] - next[0] * point[1];
      }, 0) / 2, 0));
    const geometry = await manifoldUnionAndExtrudeShapeInstances(instances, 2, 24, { slotProfiles: [slot] });
    const position = geometry.getAttribute('position');
    const index = geometry.getIndex();
    let volume = 0;
    for (let i = 0; i < (index ? index.count : position.count); i += 3) {
      const a = new THREE.Vector3().fromBufferAttribute(position, index ? index.getX(i) : i);
      const b = new THREE.Vector3().fromBufferAttribute(position, index ? index.getX(i + 1) : i + 1);
      const c = new THREE.Vector3().fromBufferAttribute(position, index ? index.getX(i + 2) : i + 2);
      volume += a.dot(b.cross(c)) / 6;
    }
    geometry.dispose();
    return {
      uncut, cut, overlapping, outside, completelyCut,
      uncutArea: area(uncut), cutArea: area(cut), rotatedArea: area(rotated), volume: Math.abs(volume),
    };
  });
  expect(result.uncutArea).toBeCloseTo(96);
  expect(result.cutArea).toBeCloseTo(76);
  expect(result.volume).toBeCloseTo(152);
  expect(result.cut).toHaveLength(3);
  expect(result.overlapping).toEqual(result.cut);
  expect(result.outside).toEqual(result.uncut);
  expect(result.completelyCut).toEqual([]);
  expect(result.rotatedArea).toBeCloseTo(77);
  expect(result.cut.flat().every(([x]) => x >= 0 && x <= 10)).toBe(true);
});

test('SVG and DXF export the same closed text boundaries without slot rectangles', async ({ page }) => {
  const path = new opentype.Path();
  path.moveTo(0, -500);
  path.lineTo(1000, -500);
  path.lineTo(1000, 500);
  path.lineTo(0, 500);
  path.close();
  const font = new opentype.Font({
    familyName: 'Slot Test', styleName: 'Regular', unitsPerEm: 1000, ascender: 800, descender: -200,
    glyphs: [
      new opentype.Glyph({ name: '.notdef', advanceWidth: 1000, path: new opentype.Path() }),
      new opentype.Glyph({ name: 'A', unicode: 65, advanceWidth: 1000, path }),
    ],
  });
  const fontBytes = Buffer.from(font.toArrayBuffer());
  await page.route('https://cdn.jsdelivr.net/**', (route) =>
    route.fulfill({ status: 200, contentType: 'font/ttf', body: fontBytes }));
  await page.addInitScript(() => localStorage.setItem('snowflake_tutorial_disabled', '1'));
  await page.goto('/');
  await page.locator('[data-tutorial="tab-global"]').waitFor({ state: 'visible', timeout: 120_000 });
  const config = await page.evaluate(async () => {
    const defaultsPath = '/src/defaults.ts';
    const { createDefaultConfig } = await import(defaultsPath);
    const cfg = createDefaultConfig();
    Object.assign(cfg, {
      projectName: 'vector-slot-test', slotEnabled: true, slotMode: '2-plane',
      automaticSlotLength: false, slotLength: 60, slotWidth: 0, extrusionDepth: 2,
      bevelEnabled: false, freeFloatingCheck: false, slotBridgesEnabled: false,
    });
    cfg.layers[1].enabled = true;
    cfg.layers.forEach((layer: any) => {
      Object.assign(layer.textGroups[0], {
        text: 'A', arms: 1, fontSize: 20, textX: 10, rotationOffset: 0,
        mirrorEnabled: false, mirrorOffset: 0,
      });
      layer.primary = { ...layer.textGroups[0] };
    });
    return cfg;
  });
  await page.locator('input[type="file"][accept=".json"]').setInputFiles({
    name: 'vector-slot-test.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(config)),
  });
  await expect(page.getByRole('textbox', { name: 'PROJECT NAME' })).toHaveValue('vector-slot-test');

  const download = async (format: 'SVG' | 'DXF') => {
    await page.locator('[data-tutorial-toggle="export"]').click();
    const menu = page.locator('[data-tutorial="export-menu"]');
    await menu.getByRole('button', { name: format, exact: true }).click();
    const [file] = await Promise.all([
      page.waitForEvent('download', { timeout: 120_000 }),
      menu.getByRole('button', { name: `Export ${format}`, exact: true }).click(),
    ]);
    return (await file.createReadStream())!.toArray().then((chunks) => Buffer.concat(chunks).toString('utf8'));
  };
  const svg = await download('SVG');
  const dxf = await download('DXF');
  const paths = [...svg.matchAll(/<path d="([^"]+)"/g)];
  expect(paths).toHaveLength(1);
  const svgSegments: string[] = [];
  for (const contour of paths[0][1].split(' Z').filter(Boolean)) {
    const points = [...contour.matchAll(/[ML](-?[\d.]+),(-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
    for (let i = 0; i < points.length; i++) {
      svgSegments.push([...points[i], ...points[(i + 1) % points.length]].map((n) => n.toFixed(3)).join(','));
    }
  }
  const dxfSegments = [...dxf.matchAll(/0\r?\nLINE\r?\n8\r?\n0\r?\n10\r?\n([-\d.]+)\r?\n20\r?\n([-\d.]+)\r?\n30\r?\n0.0\r?\n11\r?\n([-\d.]+)\r?\n21\r?\n([-\d.]+)/g)]
    .map((m) => m.slice(1).map((n) => Number(n).toFixed(3)).join(','));
  expect(svgSegments.length).toBeGreaterThan(0);
  expect(dxfSegments.sort()).toEqual(svgSegments.sort());
  const segments = svgSegments.map((s) => s.split(',').map(Number));
  expect(segments.some(([x1, y1, x2, y2]) => x1 !== x2 && y1 === 1 && y2 === 1)).toBe(true);
  expect(segments.some(([x1, y1, x2, y2]) => x1 !== x2 && y1 === -1 && y2 === -1)).toBe(true);
  expect(segments.every(([x1, , x2]) => x1 >= 10 && x1 <= 30 && x2 >= 10 && x2 <= 30)).toBe(true);
});
