import { expect, test } from '@playwright/test';
import { createCrystalContours, createCrystalPreset, createCrystalShape, getDefaultCrystalCenter, randomizeCrystalSettings, validateCrystalConfig } from '../src/utils/crystalGeometry';

test('crystal arm widths support 15 mm in geometry, validation, and seed randomization', () => {
  const crystal = { ...createCrystalPreset('fern'), armWidth: 15 };
  expect(() => validateCrystalConfig(crystal)).not.toThrow();
  expect(createCrystalShape(crystal).getPoints().length).toBeGreaterThan(3);
  expect(() => validateCrystalConfig({ ...crystal, armWidth: 15.1 })).toThrow();
  const randomizedWidths = Array.from({ length: 100 }, (_, index) =>
    randomizeCrystalSettings(crystal, index + 1).armWidth ?? 0);
  expect(Math.max(...randomizedWidths)).toBeGreaterThan(14);
});

test('outer growth visibly reduces inner branches while inner growth reduces outer branches', () => {
  const base = { ...createCrystalPreset('fern'), variation: 0, secondaryEnabled: false };
  const inside = (contours: [number, number][][], x: number, y: number) => contours.reduce((filled, polygon) => {
    let hit = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      const [xi, yi] = polygon[i], [xj, yj] = polygon[j];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) hit = !hit;
    }
    return filled !== hit;
  }, false);
  const branchArea = (growthZone: 'even' | 'inner' | 'outer') => {
    const contours = createCrystalContours({ ...base, growthZone });
    let inner = 0, outer = 0;
    for (let x = 18.125; x < 50; x += 0.25) for (let y = 2.125; y < x * 0.43; y += 0.25) {
      if (inside(contours, x, y)) {
        if (x < 34) inner++;
        else outer++;
      }
    }
    return { inner, outer };
  };
  const even = branchArea('even');
  const inner = branchArea('inner');
  const outer = branchArea('outer');
  expect(outer.inner).toBeLessThan(even.inner * 0.6);
  expect(outer.outer).toBeGreaterThan(even.outer * 0.95);
  expect(inner.outer).toBeLessThan(even.outer * 0.9);
});

test('primary branch angle and length change crystal contours without changing legacy defaults', () => {
  const crystal = { ...createCrystalPreset('fern'), variation: 0, secondaryEnabled: false };
  const original = createCrystalContours(crystal);
  expect(createCrystalContours({ ...crystal, branchAngle: 60, branchLength: 100 })).toEqual(original);
  expect(createCrystalContours({ ...crystal, branchAngle: 30 })).not.toEqual(original);
  expect(createCrystalContours({ ...crystal, branchLength: 40 })).not.toEqual(original);
  expect(createCrystalContours({ ...crystal, branchLength: 0 })[0].length).toBeLessThan(original[0].length);
});

test('custom hollow centers and both arm connection modes form connected shapes', () => {
  const crystal = { ...createCrystalPreset('fern'), variation: 0, secondaryEnabled: false, armInnerRadius: 35 };
  const center = { ...getDefaultCrystalCenter(crystal), outerRadius: 12, hollow: true, wallThickness: 2 };
  for (const shape of ['circle', 'polygon', 'star'] as const) {
    const config = { ...crystal, center: { ...center, shape }, armConnection: 'stem' as const };
    const contours = createCrystalContours(config);
    expect(contours).toHaveLength(2);
    expect(createCrystalShape(config).holes).toHaveLength(1);
    const limited = createCrystalContours({ ...config, armConnection: 'limit' });
    expect(limited).toHaveLength(2);
    expect(limited).not.toEqual(contours);
  }
});

test('adjustable branches remain connected across center shapes and offshoot modes', () => {
  const crystal = { ...createCrystalPreset('fern'), variation: 0, armInnerRadius: 28 };
  const center = { ...getDefaultCrystalCenter(crystal), outerRadius: 14, hollow: true, wallThickness: 3 };
  for (const shape of ['circle', 'polygon', 'star'] as const) {
    for (const branchAngle of [20, 45, 85]) {
      for (const secondaryBothSides of [false, true]) {
        const config = {
          ...crystal, branchAngle, branchLength: 150, secondaryEnabled: true, secondaryBothSides,
          center: { ...center, shape },
        };
        expect(() => createCrystalShape(config), `${shape}, ${branchAngle}, both=${secondaryBothSides}`).not.toThrow();
      }
    }
  }
});

test('extreme adjustable centers and arms remain connected', () => {
  const crystal = { ...createCrystalPreset('fern'), variation: 0, secondaryEnabled: true, secondaryBothSides: true };
  for (const shape of ['circle', 'polygon', 'star'] as const) {
    for (const armConnection of ['stem', 'limit'] as const) {
      for (const [outerRadius, wallThickness, oscillationAmplitude, armWidth, armInnerRadius] of [
        [1, 0.1, 100, 15, 59.9],
        [12, 0.1, 20, 15, 35],
        [14, 3, 10, 0.6, 0],
        [200, 1, 100, 3, 50],
      ]) {
        const center = {
          ...getDefaultCrystalCenter(crystal), shape, outerRadius, wallThickness, hollow: true,
          oscillationEnabled: true, oscillationAmplitude, oscillationFrequency: 5.5, starRatio: 0.1,
        };
        expect(() => createCrystalShape({ ...crystal, center, armConnection, armWidth, armInnerRadius, branchAngle: 20, branchLength: 300 }),
          `${shape}, ${armConnection}, center=${outerRadius}, wall=${wallThickness}, amplitude=${oscillationAmplitude}`).not.toThrow();
      }
    }
  }
});
