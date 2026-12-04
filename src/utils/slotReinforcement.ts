import * as THREE from 'three';
import { manifoldFilletPrism, manifoldUnionGeometries, manifoldUnionShapeInstances2D } from '../manifoldCSG';
import type { SlotStrengthSample } from './slotStrength';

const SUPPORT_RADIUS = 2;
const SAMPLE_SPACING = 1;

export async function createSlotReinforcement(
  samples: SlotStrengthSample[],
  depth: number,
  bevel: number,
  bevelSegments: number,
  chamfer: boolean,
): Promise<THREE.BufferGeometry | null> {
  const centers: Array<[number, number]> = [];
  for (const sample of samples) {
    if (sample.cutThrough) continue;
    if (centers.some(([x, y]) => Math.hypot(x - sample.x, y - sample.y) < SAMPLE_SPACING)) continue;
    centers.push([sample.x, sample.y]);
  }
  if (!centers.length) return null;

  const shapes = centers.map(([x, y]) => {
    const shape = new THREE.Shape();
    shape.absarc(x, y, SUPPORT_RADIUS, 0, Math.PI * 2, false);
    shape.closePath();
    return { shape };
  });
  const polygons = await manifoldUnionShapeInstances2D(shapes, 12);
  const shapePath = new THREE.ShapePath();
  for (const polygon of polygons) {
    polygon.forEach(([x, y], index) => {
      if (index === 0) shapePath.moveTo(x, y);
      else shapePath.lineTo(x, y);
    });
    shapePath.currentPath?.closePath();
  }
  const supports = shapePath.toShapes(true);
  if (!supports.length) throw new Error('Could not construct crystal slot reinforcement');

  const geometries: THREE.BufferGeometry[] = [];
  try {
    for (const shape of supports) {
      const { geometry } = await manifoldFilletPrism(shape, depth, bevel, bevelSegments, chamfer, 12, true);
      geometry.translate(0, 0, -depth / 2);
      geometries.push(geometry);
    }
    return await manifoldUnionGeometries(geometries);
  } finally {
    geometries.forEach(geometry => geometry.dispose());
  }
}
