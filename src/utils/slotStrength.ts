import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import type { SlotProfile2D } from '../manifoldCSG';

export interface SlotStrengthWarning {
  layerId: string;
  width: number;
  cutThrough: boolean;
  x: number;
  y: number;
}

type Interval = [number, number];

const TOLERANCE = 0.0001;
const WARNING_WIDTH = 2;

function intervalsAt(tree: MeshBVH, origin: THREE.Vector3, direction: THREE.Vector3): Interval[] | null {
  const hits = tree.raycast(new THREE.Ray(origin, direction), THREE.DoubleSide)
    .filter(hit => hit.face && Math.abs(hit.face.normal.dot(direction)) > 1e-8)
    .sort((a, b) => a.distance - b.distance);
  const intervals: Interval[] = [];
  let winding = 0;
  let start = 0;
  for (let i = 0; i < hits.length;) {
    const distance = hits[i].distance;
    let delta = 0;
    while (i < hits.length && Math.abs(hits[i].distance - distance) < TOLERANCE) {
      delta += hits[i].face!.normal.dot(direction) < 0 ? 1 : -1;
      i++;
    }
    const before = winding;
    winding += delta;
    if (before === 0 && winding !== 0) start = distance;
    if (before !== 0 && winding === 0 && distance - start > TOLERANCE) intervals.push([start, distance]);
  }
  return winding === 0 ? intervals : null;
}

/**
 * Samples real pre-cut and post-cut solids, including edge profiles and other
 * plane geometry. It is an advisory check, not a proof of print strength.
 */
export function analyzeSlotStrength(
  layerId: string,
  before: THREE.BufferGeometry,
  after: THREE.BufferGeometry,
  profiles: SlotProfile2D[],
): SlotStrengthWarning | null {
  if (!profiles.length || !before.getAttribute('position')?.count) return null;
  if (!after.getAttribute('position')) throw new Error('Cannot analyze a mesh without positions');
  const source = before.clone();
  const result = after.clone();
  try {
    source.computeBoundingBox();
    result.computeBoundingBox();
    const bounds = source.boundingBox;
    if (!bounds || bounds.isEmpty()) return null;
    const sourceTree = new MeshBVH(source);
    const resultTree = result.getAttribute('position').count ? new MeshBVH(result) : null;
    const reach = 2 * Math.max(Math.abs(bounds.min.x), Math.abs(bounds.max.x),
      Math.abs(bounds.min.y), Math.abs(bounds.max.y)) + 10;
    const depth = bounds.max.z - bounds.min.z;
    const edgeInset = Math.min(0.02, depth / 10);
    const heights = [bounds.min.z + edgeInset, (bounds.min.z + bounds.max.z) / 2, bounds.max.z - edgeInset];
    let warning: SlotStrengthWarning | null = null;
    for (const profile of profiles) {
      const angle = (profile.rotationDeg ?? 0) * Math.PI / 180;
      const along = new THREE.Vector3(Math.cos(angle), Math.sin(angle), 0);
      const across = new THREE.Vector3(-along.y, along.x, 0);
      const yOffset = profile.yOffset ?? 0;
      const samples = Math.max(1, Math.ceil(profile.length / 0.5));
      for (let i = 0; i < samples; i++) {
        const x = (profile.xOffset ?? 0) + profile.length * (i + 0.5) / samples;
        const center = along.clone().multiplyScalar(x).addScaledVector(across, yOffset);
        for (const z of heights) {
          const origin = center.clone().addScaledVector(across, -reach);
          origin.z = z;
          let original = intervalsAt(sourceTree, origin, across);
          let cut = resultTree ? intervalsAt(resultTree, origin, across) : [];
          // A ray can hit a shared triangle edge exactly; retry nearby sections.
          for (let retry = 1; (!original || !cut) && retry <= 3; retry++) {
            origin.addScaledVector(along, 0.001 * retry);
            original = intervalsAt(sourceTree, origin, across);
            cut = resultTree ? intervalsAt(resultTree, origin, across) : [];
          }
          if (!original || !cut) throw new Error('Cannot analyze an open or ambiguous mesh section');
          for (const [start, end] of original) {
            // Only inspect material intersecting the slot's projected vicinity.
            if (end < reach - profile.width / 2 - depth || start > reach + profile.width / 2 + depth) continue;
            const remaining = cut.map(([a, b]) => [Math.max(a, start), Math.min(b, end)] as Interval)
              .filter(([a, b]) => b - a > TOLERANCE);
            const left = remaining.reduce((sum, [a, b]) => sum + b - a, 0);
            if (end - start - left <= TOLERANCE) continue;
            const cutThrough = left <= TOLERANCE;
            const width = cutThrough ? 0 : Math.min(...remaining.map(([a, b]) => b - a));
            if (width >= WARNING_WIDTH || (warning && (warning.cutThrough || (!cutThrough && warning.width <= width)))) continue;
            const narrowest = cutThrough ? null : remaining.reduce((best, item) =>
              item[1] - item[0] < best[1] - best[0] ? item : best);
            const y = narrowest ? (narrowest[0] + narrowest[1]) / 2 : (start + end) / 2;
            const location = origin.clone().addScaledVector(across, y);
            warning = { layerId, width, cutThrough, x: location.x, y: location.y };
          }
        }
      }
    }
    return warning;
  } finally {
    source.dispose();
    result.dispose();
  }
}
