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

export interface SlotStrengthSample extends SlotStrengthWarning {
  z: number;
  profileIndex: number;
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
export function sampleSlotStrength(
  layerId: string,
  before: THREE.BufferGeometry,
  after: THREE.BufferGeometry,
  profiles: SlotProfile2D[],
): SlotStrengthSample[] {
  if (!profiles.length || !before.getAttribute('position')?.count) return [];
  if (!after.getAttribute('position')) throw new Error('Cannot analyze a mesh without positions');
  const source = before.clone();
  const result = after.clone();
  try {
    source.computeBoundingBox();
    result.computeBoundingBox();
    const bounds = source.boundingBox;
    if (!bounds || bounds.isEmpty()) return [];
    const sourceTree = new MeshBVH(source);
    const resultTree = result.getAttribute('position').count ? new MeshBVH(result) : null;
    const reach = 2 * Math.max(Math.abs(bounds.min.x), Math.abs(bounds.max.x),
      Math.abs(bounds.min.y), Math.abs(bounds.max.y)) + 10;
    const depth = bounds.max.z - bounds.min.z;
    const edgeInset = Math.min(0.02, depth / 10);
    const heights = [bounds.min.z + edgeInset, (bounds.min.z + bounds.max.z) / 2, bounds.max.z - edgeInset];
    const warnings: SlotStrengthSample[] = [];
    for (const [profileIndex, profile] of profiles.entries()) {
      const angle = (profile.rotationDeg ?? 0) * Math.PI / 180;
      const along = new THREE.Vector3(Math.cos(angle), Math.sin(angle), 0);
      const across = new THREE.Vector3(-along.y, along.x, 0);
      const yOffset = profile.yOffset ?? 0;
      const samples = Math.max(1, Math.ceil(profile.length / 0.5));
      for (let i = 0; i < samples; i++) {
        const x = (profile.xOffset ?? 0) + profile.length * (i + 0.5) / samples;
        const center = along.clone().multiplyScalar(x).addScaledVector(across, yOffset);
        for (const z of heights) {
          const baseOrigin = center.clone().addScaledVector(across, -reach);
          baseOrigin.z = z;
          const origin = baseOrigin.clone();
          let original = intervalsAt(sourceTree, origin, across);
          let cut = resultTree ? intervalsAt(resultTree, origin, across) : [];
          // A ray can hit a shared triangle edge exactly; retry nearby sections.
          for (let retry = 1; (!original || !cut) && retry <= 8; retry++) {
            origin.copy(baseOrigin).addScaledVector(along, 0.001 * retry);
            origin.z += (retry % 2 ? 1 : -1) * 0.001 * retry;
            original = intervalsAt(sourceTree, origin, across);
            cut = resultTree ? intervalsAt(resultTree, origin, across) : [];
          }
          if (!original || !cut) {
            throw new Error(`Cannot analyze an open or ambiguous mesh section at profile ${profileIndex}, sample ${i}, z=${z.toFixed(3)}`);
          }
          for (const [start, end] of original) {
            // Only inspect material intersecting the slot's projected vicinity.
            if (end < reach - profile.width / 2 - depth || start > reach + profile.width / 2 + depth) continue;
            const remaining = cut.map(([a, b]) => [Math.max(a, start), Math.min(b, end)] as Interval)
              .filter(([a, b]) => b - a > TOLERANCE);
            const left = remaining.reduce((sum, [a, b]) => sum + b - a, 0);
            if (end - start - left <= TOLERANCE) continue;
            const cutThrough = left <= TOLERANCE;
            const sections = cutThrough
              ? [[start, end] as Interval]
              : cut.filter(([a, b]) => Math.min(b, end) - Math.max(a, start) > TOLERANCE);
            for (const [a, b] of sections) {
              const width = cutThrough ? 0 : b - a;
              if (!cutThrough && width >= WARNING_WIDTH) continue;
              const location = origin.clone().addScaledVector(across, (a + b) / 2);
              warnings.push({ layerId, width, cutThrough, x: location.x, y: location.y, z, profileIndex });
            }
          }
        }
      }
    }
    return warnings;
  } finally {
    source.dispose();
    result.dispose();
  }
}

export function analyzeSlotStrength(
  layerId: string,
  before: THREE.BufferGeometry,
  after: THREE.BufferGeometry,
  profiles: SlotProfile2D[],
): SlotStrengthWarning | null {
  const samples = sampleSlotStrength(layerId, before, after, profiles);
  if (!samples.length) return null;
  return samples.reduce((worst, sample) =>
    !worst.cutThrough && (sample.cutThrough || sample.width < worst.width) ? sample : worst);
}
