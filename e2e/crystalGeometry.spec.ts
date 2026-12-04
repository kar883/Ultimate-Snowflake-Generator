import { expect, test } from '@playwright/test';
import { createCrystalContours, createCrystalPreset, createCrystalShape, randomizeCrystalSettings, validateCrystalConfig } from '../src/utils/crystalGeometry';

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
