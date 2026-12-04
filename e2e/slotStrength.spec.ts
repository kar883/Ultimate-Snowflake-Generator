import { expect, test } from '@playwright/test';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Brush, Evaluator, SUBTRACTION } from 'three-bvh-csg';
import { analyzeSlotStrength, sampleSlotStrength } from '../src/utils/slotStrength';

const box = (width: number, y: number) => {
  const geometry = new THREE.BoxGeometry(20, width, 3);
  geometry.translate(0, y, 0);
  return geometry;
};

test('slot analysis measures remaining material rather than the configured arm width', () => {
  const original = box(10, 0);
  const lower = box(1.5, -4.25);
  const upper = box(3, 3.5);
  const slotted = mergeGeometries([lower, upper]);
  const profile = { xOffset: -10, length: 20, width: 5.5 };
  const warning = analyzeSlotStrength('base', original, slotted, [profile]);
  expect(warning?.cutThrough).toBe(false);
  expect(warning?.width).toBeCloseTo(1.5);
  expect(warning?.y).toBeCloseTo(-4.25);

  const reinforced = mergeGeometries([box(2, -4), upper]);
  expect(analyzeSlotStrength('base', original, reinforced, [profile])).toBeNull();
  expect(analyzeSlotStrength('base', original, original, [profile])).toBeNull();
  [original, lower, upper, slotted, reinforced].forEach(geometry => geometry.dispose());
});

test('slot analysis finds weak sections and counts reinforcement outside the original outline', () => {
  const original = box(4, 0);
  const weak = box(1, -1.5);
  const reinforced = box(2.5, -2.25);
  const profile = { xOffset: -10, length: 20, width: 3 };
  const samples = sampleSlotStrength('base', original, weak, [profile]);
  expect(samples.length).toBeGreaterThan(3);
  expect(samples.some(sample => !sample.cutThrough && sample.width < 2)).toBe(true);
  expect(analyzeSlotStrength('base', original, reinforced, [profile])).toBeNull();
  original.dispose();
  weak.dispose();
  reinforced.dispose();
});

test('slot analysis distinguishes a completely cut section and respects slot rotation', () => {
  const original = box(4, 0);
  const remainder = new THREE.BoxGeometry(5, 4, 3);
  remainder.translate(-7.5, 0, 0);
  const angle = Math.PI / 3;
  original.rotateZ(angle);
  remainder.rotateZ(angle);
  const warning = analyzeSlotStrength('cross', original, remainder, [
    { length: 10, width: 6, rotationDeg: angle * 180 / Math.PI },
  ]);
  expect(warning?.cutThrough).toBe(true);
  expect(warning?.width).toBe(0);
  expect(warning?.x).toBeCloseTo(0.25 * Math.cos(angle));
  expect(warning?.y).toBeCloseTo(0.25 * Math.sin(angle));
  original.dispose();
  remainder.dispose();
});

test('slot analysis samples angled cuts through the real beveled mesh', () => {
  const shape = new THREE.Shape();
  shape.moveTo(-10, -5);
  shape.lineTo(10, -5);
  shape.lineTo(10, 5);
  shape.lineTo(-10, 5);
  shape.closePath();
  const original = Reflect.construct(Brush, [new THREE.ExtrudeGeometry(shape, {
    depth: 2, bevelEnabled: true, bevelSize: 0.5, bevelThickness: 0.5, bevelSegments: 2,
  })]);
  const cutter = Reflect.construct(Brush, [new THREE.BoxGeometry(10, 6, 10)]);
  cutter.position.set(5, 0, 1);
  cutter.rotation.x = Math.PI / 6;
  original.updateMatrixWorld();
  cutter.updateMatrixWorld();
  const slotted = new Evaluator().evaluate(original, cutter, SUBTRACTION);
  const slottedGeometry = Reflect.get(slotted, 'geometry');
  if (!slottedGeometry || slottedGeometry.isBufferGeometry !== true) throw new Error('Expected CSG geometry');
  const warning = analyzeSlotStrength('base', original.geometry, slottedGeometry, [{ length: 10, width: 6 }]);
  expect(warning).not.toBeNull();
  expect(warning!.width).toBeLessThan(2);
  original.geometry.dispose();
  cutter.geometry.dispose();
  slottedGeometry.dispose();
});
