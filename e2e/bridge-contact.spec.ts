import { expect, test } from '@playwright/test';
import opentype from 'opentype.js';
import * as fs from 'node:fs';
import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { getPositionTopologyReport, getTopologyReport, repairCollinearTriangles } from '../src/surgicalSlotRepair';

test('repairs collinear and coincident slot triangles without opening the solid', () => {
  const tetrahedron = (extra: number[], indices: number[]) => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([
      0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2, ...extra,
    ], 3));
    geometry.setIndex(indices);
    return geometry;
  };
  const cases = [
    { extra: [1, 0, 0], indices: [0, 2, 4, 4, 2, 1, 0, 1, 3, 1, 0, 4, 0, 3, 2, 1, 2, 3], repaired: 1 },
    { extra: [0, 0, 0], indices: [0, 2, 4, 4, 2, 1, 0, 4, 3, 4, 1, 3, 0, 3, 2, 1, 2, 3], repaired: 2 },
  ];
  for (const { extra, indices, repaired } of cases) {
    const input = tetrahedron(extra, indices);
    const result = repairCollinearTriangles(input);
    expect(result.repairedFaces).toBe(repaired);
    expect(getTopologyReport(result.geometry).isManifold).toBe(true);
    const position = result.geometry.getAttribute('position');
    const index = result.geometry.getIndex()!;
    const vertices = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    for (let i = 0; i < index.count; i += 3) {
      vertices.forEach((v, j) => v.fromBufferAttribute(position, index.getX(i + j)));
      const area = vertices[1].clone().sub(vertices[0]).cross(vertices[2].clone().sub(vertices[0]));
      expect(area.lengthSq()).toBeGreaterThan(0);
    }
    expect(Array.from(result.geometry.getAttribute('position').array)).toEqual(Array.from(input.getAttribute('position').array));
    input.dispose();
    result.geometry.dispose();
  }
});

test('rejects coincident edges without a safely collapsible neighborhood', () => {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0, 1, 0, 0], 3));
  geometry.setIndex([0, 1, 2]);
  expect(() => repairCollinearTriangles(geometry)).toThrow('Cannot safely collapse a coincident slot edge');
  geometry.dispose();
});

test('detects closed indexed shells that touch along a coincident edge', () => {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([
    0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1,
    0, 0, 0, 1, 0, 0, 0, -1, 0, 0, 0, -1,
  ], 3));
  geometry.setIndex([
    0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3,
    4, 6, 5, 4, 5, 7, 4, 7, 6, 5, 6, 7,
  ]);
  expect(getTopologyReport(geometry).isManifold).toBe(true);
  expect(getPositionTopologyReport(geometry).nonManifoldEdges).toBe(1);
  geometry.dispose();
});

test('midplane slice reflects an angled slot at the requested depth', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const manifoldPath = '/src/manifoldCSG.ts';
    const threePath = '/node_modules/three/build/three.module.js';
    const { manifoldSliceGeometry, manifoldSubtract } = await import(manifoldPath);
    const THREE = await import(threePath);
    const body = new THREE.BoxGeometry(20, 10, 4);
    const cutter = new THREE.BoxGeometry(10, 2, 20);
    cutter.rotateX(Math.PI / 6);
    cutter.translate(5, 0, 0);
    const cut = await manifoldSubtract(body, [cutter], { strict: true });
    const center = await manifoldSliceGeometry(cut, 0);
    const lower = await manifoldSliceGeometry(cut, -1.5);
    const inside = (contours: number[][][], x: number, y: number) => contours.reduce((filled, polygon) => {
      let hit = false;
      for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        const [xi, yi] = polygon[i], [xj, yj] = polygon[j];
        if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) hit = !hit;
      }
      return filled !== hit;
    }, false);
    const samples = {
      centerSlot: inside(center, 5, 0),
      centerEdge: inside(center, 5, 1.5),
      lowerEdge: inside(lower, 5, 1.5),
    };
    [body, cutter, cut].forEach(geometry => geometry.dispose());
    return samples;
  });
  expect(result).toEqual({ centerSlot: false, centerEdge: true, lowerEdge: false });
});

test('slot pre-union does not smooth or widen narrow arms when a fillet is enabled', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const manifoldPath = '/src/manifoldCSG.ts';
    const threePath = '/node_modules/three/build/three.module.js';
    const { manifoldUnionAndExtrudeShapeInstances, manifoldSubtract, manifoldSliceGeometry } = await import(manifoldPath);
    const THREE = await import(threePath);
    const shape = new THREE.Shape();
    shape.moveTo(-25, -1.25);
    shape.lineTo(25, -1.25);
    shape.lineTo(25, 1.25);
    shape.lineTo(-25, 1.25);
    shape.closePath();
    const profile = await manifoldUnionAndExtrudeShapeInstances([{ shape }], 3, 12, {
      bevelEnabled: true, bevelSize: 0.1, bevelThickness: 0.1, bevelSegments: 5, minRefineEdgeLength: 0.8,
    });
    const cutter = new THREE.BoxGeometry(3, 10, 5);
    cutter.translate(-20, 0, 0);
    const cut = await manifoldSubtract(profile, [cutter], { strict: true, baseIsManifold: true });
    const inside = (contours: number[][][], x: number, y: number) => contours.reduce((filled, polygon) => {
      let hit = false;
      for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        const [xi, yi] = polygon[i], [xj, yj] = polygon[j];
        if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) hit = !hit;
      }
      return filled !== hit;
    }, false);
    const slices = await Promise.all([0, 1.4].map(async height => {
      const contours = await manifoldSliceGeometry(cut, height);
      return {
        cut: inside(contours, -20, 0),
        armInside: inside(contours, 0, 1.24),
        armOutside: inside(contours, 0, 1.26),
      };
    }));
    [profile, cutter, cut].forEach(geometry => geometry.dispose());
    return slices;
  });
  expect(result).toEqual([
    { cut: false, armInside: true, armOutside: false },
    { cut: false, armInside: true, armOutside: false },
  ]);
});

test('local reinforcement strengthens surviving slot walls without filling the mating channel', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const manifoldPath = '/src/manifoldCSG.ts';
    const strengthPath = '/src/utils/slotStrength.ts';
    const reinforcementPath = '/src/utils/slotReinforcement.ts';
    const threePath = '/node_modules/three/build/three.module.js';
    const { manifoldSubtract, manifoldUnionGeometries } = await import(manifoldPath);
    const { sampleSlotStrength, analyzeSlotStrength } = await import(strengthPath);
    const { createSlotReinforcement } = await import(reinforcementPath);
    const THREE = await import(threePath);
    const source = new THREE.BoxGeometry(20, 4, 3);
    const cutter = new THREE.BoxGeometry(20, 2.4, 10);
    const profile = { length: 20, xOffset: -10, width: 2.4 };
    const first = await manifoldSubtract(source, [cutter], { strict: true });
    const samples = sampleSlotStrength('base', source, first, [profile]);
    const support = await createSlotReinforcement(samples, 3, 0, 4, false);
    if (!support) throw new Error('Expected reinforcement geometry');
    const reinforced = await manifoldUnionGeometries([source, support]);
    const result = await manifoldSubtract(reinforced, [cutter], { strict: true });
    const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(result, material);
    const hit = (x: number, y: number) => new THREE.Raycaster(
      new THREE.Vector3(x, y, 10), new THREE.Vector3(0, 0, -1),
    ).intersectObject(mesh).length > 0;
    const values = {
      hadWeakness: samples.some((sample: { cutThrough: boolean }) => !sample.cutThrough),
      remainingWarning: analyzeSlotStrength('base', source, result, [profile]),
      channelOpen: !hit(0, 0),
      reinforcedWall: hit(0, 3),
      cutThroughOnly: await createSlotReinforcement(
        [{ layerId: 'base', width: 0, cutThrough: true, x: 0, y: 0, z: 0, profileIndex: 0 }],
        3, 0, 4, false,
      ) === null,
    };
    [source, cutter, first, support, reinforced, result].forEach(geometry => geometry.dispose());
    material.dispose();
    return values;
  });
  expect(result).toEqual({ hadWeakness: true, remainingWarning: null, channelOpen: true, reinforcedWall: true, cutThroughOnly: true });
});

test('bridge follows contact contours and preserves only interior gaps', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const manifoldPath = '/src/manifoldCSG.ts';
    const threePath = '/node_modules/three/build/three.module.js';
    const utilsPath = '/node_modules/three/examples/jsm/utils/BufferGeometryUtils.js';
    const { createContactBridgeGeometry } = await import(manifoldPath);
    const THREE = await import(threePath);
    const { mergeGeometries } = await import(utilsPath);
    const makeShape = (points: number[][]) => {
      const shape = new THREE.Shape();
      points.forEach(([x, y], i) => i ? shape.lineTo(x, y) : shape.moveTo(x, y));
      shape.closePath();
      return new THREE.ExtrudeGeometry(shape, { depth: 2, bevelEnabled: false });
    };
    const a = makeShape([[0, -2], [2, -2], [6, 2], [4, 2]]);
    const b = makeShape([[10, -1], [12, -1], [12, 1], [10, 1]]);
    const source = mergeGeometries([a, b]);
    const bridge = await createContactBridgeGeometry(source, 0, -5, 20, 0, 4, 2);
    const clipped = await createContactBridgeGeometry(source, 0, 3, 11, 0, 4, 2);
    const noContact = await createContactBridgeGeometry(source, 0, -5, 20, 20, 2, 2);
    const rotatedSource = source.clone();
    rotatedSource.rotateZ(Math.PI / 2);
    const rotated = await createContactBridgeGeometry(rotatedSource, 90, -5, 20, 0, 4, 2);
    const hit = (geometry: any, x: number, y: number) => {
      if (!geometry) return false;
      const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
      const ray = new THREE.Raycaster(new THREE.Vector3(x, y, 5), new THREE.Vector3(0, 0, -1));
      const found = ray.intersectObject(mesh).length > 0;
      mesh.material.dispose();
      return found;
    };
    const checks = {
      inLeft: hit(source, 2.5, 0) || hit(bridge, 2.5, 0),
      inGap: hit(bridge, 7, 0),
      inRight: hit(source, 11, 0) || hit(bridge, 11, 0),
      beforeLeft: hit(bridge, 1.9, 0),
      afterRight: hit(bridge, 12.1, 0),
      slantedEndOutside: hit(bridge, 2.5, 1),
      slantedEndInside: hit(source, 3.1, 1) || hit(bridge, 3.1, 1),
      noOtherContact: hit(bridge, 8, 1.5),
      clippedGap: hit(clipped, 7, 0),
      clippedBefore: hit(clipped, 2.9, 0),
      clippedAfter: hit(clipped, 11.1, 0),
      noContact: noContact === null,
      rotatedGap: hit(rotated, 0, 7),
      rotatedBefore: hit(rotated, 0, 1.9),
    };
    [a, b, source, rotatedSource, bridge, clipped, rotated].forEach((geometry) => geometry?.dispose());
    return checks;
  });
  expect(result).toEqual({
    inLeft: true, inGap: true, inRight: true,
    beforeLeft: false, afterRight: false,
    slantedEndOutside: false, slantedEndInside: true, noOtherContact: true,
    clippedGap: true, clippedBefore: false, clippedAfter: false,
    noContact: true, rotatedGap: true, rotatedBefore: false,
  });
});

test('bridge edges match the requested bevel profile and full extrusion depth', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const manifoldPath = '/src/manifoldCSG.ts';
    const threePath = '/node_modules/three/build/three.module.js';
    const utilsPath = '/node_modules/three/examples/jsm/utils/BufferGeometryUtils.js';
    const { createContactBridgeGeometry } = await import(manifoldPath);
    const THREE = await import(threePath);
    const { mergeGeometries } = await import(utilsPath);
    const left = new THREE.BoxGeometry(2, 4, 3);
    const right = left.clone();
    right.translate(8, 0, 0);
    const source = mergeGeometries([left, right]);
    const flat = await createContactBridgeGeometry(source, 0, -5, 15, 0, 4, 3);
    const chamfer = await createContactBridgeGeometry(source, 0, -5, 15, 0, 4, 3, {
      size: 1, thickness: 0.6, segments: 1, chamfer: true,
    });
    const fillet = await createContactBridgeGeometry(source, 0, -5, 15, 0, 4, 3, {
      size: 1, thickness: 0.6, segments: 6, chamfer: false,
    });
    const surface = (geometry: any, y: number, fromTop: boolean) => {
      const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(geometry, material);
      const ray = new THREE.Raycaster(
        new THREE.Vector3(4, y, fromTop ? 5 : -5),
        new THREE.Vector3(0, 0, fromTop ? -1 : 1),
      );
      const z = ray.intersectObject(mesh)[0]?.point.z;
      material.dispose();
      return z;
    };
    const bounds = (geometry: any) => {
      geometry.computeBoundingBox();
      return { minX: geometry.boundingBox.min.x, maxX: geometry.boundingBox.max.x };
    };
    const samples = {
      flatTop: surface(flat, 1.5, true),
      chamferTop: surface(chamfer, 1.5, true),
      chamferBottom: surface(chamfer, 1.5, false),
      filletTop: surface(fillet, 1.5, true),
      filletBottom: surface(fillet, 1.5, false),
      chamferCenter: surface(chamfer, 0, true),
      filletCenter: surface(fillet, 0, true),
      bounds: bounds(fillet),
    };
    [left, right, source, flat, chamfer, fillet].forEach((geometry) => geometry?.dispose());
    return samples;
  });
  expect(result.flatTop).toBeCloseTo(1.5, 4);
  expect(result.chamferCenter).toBeCloseTo(1.5, 4);
  expect(result.filletCenter).toBeCloseTo(1.5, 4);
  expect(result.chamferTop).toBeCloseTo(1.2, 4);
  expect(result.chamferBottom).toBeCloseTo(-1.2, 4);
  expect(result.filletTop).toBeCloseTo(1.4196, 3);
  expect(result.filletBottom).toBeCloseTo(-1.4196, 3);
  expect(result.bounds.minX).toBeGreaterThan(-1);
  expect(result.bounds.maxX).toBeLessThan(9);
});

test('slotted STL bridges connect characters without extending beyond the mesh', async ({ page }) => {
    test.setTimeout(180_000);
    const path = new opentype.Path();
    path.moveTo(0, -250);
    path.lineTo(400, -250);
    path.lineTo(400, 250);
    path.lineTo(0, 250);
    path.close();
    const font = new opentype.Font({
      familyName: 'Bridge Test', styleName: 'Regular', unitsPerEm: 1000, ascender: 800, descender: -200,
      glyphs: [
        new opentype.Glyph({ name: '.notdef', advanceWidth: 400, path: new opentype.Path() }),
        new opentype.Glyph({ name: 'A', unicode: 65, advanceWidth: 400, path }),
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
        projectName: 'bridge-test', slotEnabled: true, slotMode: '2-plane',
        automaticSlotLength: false, slotLength: 200, slotWidth: 0, extrusionDepth: 2,
        bevelEnabled: false, freeFloatingCheck: false, slotBridgesEnabled: true, quality: 'low',
      });
      cfg.layers[1].enabled = true;
      cfg.layers.forEach((layer: any) => {
        Object.assign(layer.textGroups[0], {
          text: 'AA', arms: 1, fontSize: 20, textX: 10, letterSpacing: 8,
          rotationOffset: 0, mirrorEnabled: false, mirrorOffset: 0,
        });
        layer.primary = { ...layer.textGroups[0] };
      });
      return cfg;
    });
    let exportNumber = 0;
    const exportBase = async (bridges: boolean) => {
      config.slotBridgesEnabled = bridges;
      config.projectName = `${bridges ? 'bridges-on' : 'bridges-off'}-${++exportNumber}`;
      await page.locator('input[type="file"][accept=".json"]').setInputFiles({
        name: 'bridge-test.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(config)),
      });
      await expect(page.getByRole('textbox', { name: 'PROJECT NAME' })).toHaveValue(config.projectName);
      await page.locator('[data-tutorial-toggle="export"]').click();
      const menu = page.locator('[data-tutorial="export-menu"]');
      await expect(menu).toBeVisible();
      const base = menu.getByRole('button', { name: /Base Plane/i });
      if (!/Selected$/i.test(await base.innerText())) await base.click();
      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: 120_000 }),
        menu.getByRole('button', { name: /^Export Selected/i }).click(),
      ]);
      const bytes = fs.readFileSync((await download.path())!);
      await expect(menu).toBeHidden();
      return new STLLoader().parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    };
    const withBridge = await exportBase(true);
    const withoutBridge = await exportBase(false);
    const contains = (geometry: THREE.BufferGeometry, x: number, y: number) => {
      const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(geometry, material);
      const ray = new THREE.Raycaster(new THREE.Vector3(x, y, 100), new THREE.Vector3(0, 0, -1));
      const result = ray.intersectObject(mesh).length > 0;
      material.dispose();
      return result;
    };
    expect(contains(withBridge, 22, 1.5)).toBe(true);
    expect(contains(withoutBridge, 22, 1.5)).toBe(false);
    expect(contains(withBridge, 9.4, 1.5)).toBe(false);
    expect(contains(withBridge, 34.6, 1.5)).toBe(false);
    withBridge.dispose();
    withoutBridge.dispose();
    config.bevelEnabled = true;
    config.bevelAmount = 0.6;
    const beveledBridge = await exportBase(true);
    const beveledPlain = await exportBase(false);
    const surfaceAt = (geometry: THREE.BufferGeometry, x: number, y: number, top: boolean) => {
      const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(geometry, material);
      const ray = new THREE.Raycaster(
        new THREE.Vector3(x, y, top ? 100 : -100),
        new THREE.Vector3(0, 0, top ? -1 : 1),
      );
      const z = ray.intersectObject(mesh)[0]?.point.z;
      material.dispose();
      return z;
    };
    const topAt = (geometry: THREE.BufferGeometry, x: number, y: number) => surfaceAt(geometry, x, y, true);
    for (const x of [9.7, 9.8, 9.9]) {
      expect(topAt(beveledBridge, x, 1.5)).toBeCloseTo(topAt(beveledPlain, x, 1.5)!, 3);
    }
    expect(contains(beveledBridge, 22, 1.5)).toBe(true);
    expect(topAt(beveledBridge, 22, 1.5)).toBeCloseTo(topAt(beveledPlain, 13, 1.5)!, 3);
    expect(surfaceAt(beveledBridge, 22, 1.5, false)).toBeCloseTo(surfaceAt(beveledPlain, 13, 1.5, false)!, 3);
    const filletEdge = topAt(beveledBridge, 22, 2.2)!;
    expect(filletEdge).toBeLessThan(topAt(beveledBridge, 22, 1.5)! - 0.02);
    for (let x = 17; x <= 27; x += 0.2) {
      expect(topAt(beveledBridge, x, 2.2)).toBeDefined();
    }

    config.bevelType = 'chamfer';
    const chamferedBridge = await exportBase(true);
    const chamferEdge = topAt(chamferedBridge, 22, 2.2)!;
    expect(chamferEdge).toBeLessThan(filletEdge - 0.05);
    chamferedBridge.dispose();
    beveledBridge.dispose();
    beveledPlain.dispose();

    config.bevelType = 'fillet';
    config.globalStrokeWeight = 2;
    config.extrusionDepth = 4;
    config.inPlaneScale = 1.3;
    const boldBridge = await exportBase(true);
    const boldPlain = await exportBase(false);
    const bridgeTop = surfaceAt(boldBridge, 28.6, 2.5, true)!;
    const bridgeBottom = surfaceAt(boldBridge, 28.6, 2.5, false)!;
    expect(bridgeTop - bridgeBottom).toBeCloseTo(4, 3);
    expect(bridgeTop).toBeCloseTo(surfaceAt(boldPlain, 16.9, 2.5, true)!, 3);
    expect(bridgeBottom).toBeCloseTo(surfaceAt(boldPlain, 16.9, 2.5, false)!, 3);
    boldBridge.dispose();
    boldPlain.dispose();

    config.bevelEnabled = false;
    config.globalStrokeWeight = 0;
    config.extrusionDepth = 2;
    config.inPlaneScale = 1;
    config.slotMode = '3-plane';
    config.layers[2].enabled = true;
    config.layers.forEach((layer: any) => {
      layer.textGroups[0].textX = -34;
      layer.primary.textX = -34;
    });
    const threePlaneBridge = await exportBase(true);
    const threePlanePlain = await exportBase(false);
    expect(contains(threePlaneBridge, -22, 2)).toBe(true);
    expect(contains(threePlanePlain, -22, 2)).toBe(false);
    expect(contains(threePlaneBridge, -35, 2)).toBe(false);
    expect(contains(threePlaneBridge, -9, 2)).toBe(false);
    threePlaneBridge.dispose();
    threePlanePlain.dispose();

    config.bevelEnabled = true;
    config.bevelType = 'fillet';
    const threePlaneFillet = await exportBase(true);
    const threePlaneTop = surfaceAt(threePlaneFillet, -22, 2, true)!;
    expect(threePlaneTop - surfaceAt(threePlaneFillet, -22, 2, false)!).toBeCloseTo(2, 3);
    expect(surfaceAt(threePlaneFillet, -22, 2.5, true)!).toBeLessThan(threePlaneTop - 0.05);
    threePlaneFillet.dispose();
    config.bevelEnabled = false;
    config.layers.forEach((layer: any) => {
      Object.assign(layer.textGroups[0], { text: 'AAAAAA', arms: 6, textX: 20 });
      layer.primary = { ...layer.textGroups[0] };
    });
    const radialBridge = await exportBase(true);
    expect(radialBridge.getAttribute('position').count).toBeGreaterThan(0);
    radialBridge.dispose();
  });
