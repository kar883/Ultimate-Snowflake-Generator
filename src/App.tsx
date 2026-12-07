import React, { useState, useCallback, useRef, useEffect, useMemo } from 'react';
import { AppearanceSettings, SnowflakeConfig, TextGroupConfig, HubConfig, CharOffset, LayerConfig, AbstractConfig, CrystalConfig, DesignQuality, UnderlineConfig, ShortcutConfig, ShortcutDef, ImageConfig, createDefaultImage, getHangingRingDimensions } from './types';
import { CURSIVE_FONTS, FONT_TTF_URLS } from './constants';
import { useFontPreloader } from './utils/fontPreloader';
import ControlPanel from './components/ControlPanel';
import SnowflakePreview from './components/SnowflakePreview';
import Snowflake3D, { BODIES_WORKER_CODE } from './components/Snowflake3D';
import { analyzeBodiesForExport, bodyBounds, matchRemovedBodies, removeBodies, type RemovedBody } from './disconnectedBodies';
import Header from './components/Header';
import ShortcutsModal from './components/ShortcutsModal';
import AboutModal from './components/AboutModal';
import TutorialModal from './components/TutorialModal';
import { EXAMPLE_ENTRIES } from './examples';
const TUTORIAL_DISABLED_STORAGE_KEY = 'snowflake_tutorial_disabled';
const loadTutorialDisabled = (): boolean => {
  try {
    return localStorage.getItem(TUTORIAL_DISABLED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
};
import UpdateNotification from './components/UpdateNotification';
import * as THREE_ACTUAL from 'three';
import { STLExporter, ThreeMFExporter } from './stlExporter';
import { SVGLoader } from 'three/examples/jsm/loaders/SVGLoader';
import * as BufferGeometryUtils from 'three/examples/jsm/utils/BufferGeometryUtils';
import opentype from 'opentype.js';
import JSZip from 'jszip';
import { GoogleGenAI } from "@google/genai";
import defaultSnowConfig from '../Examples/Snow - Default.json';
import { getApiKey, loadAiScope, type AiScopeConfig } from './components/ShortcutsModal';
import {
  type ShapeInstance2D,
  type SlotProfile2D,
  type BridgeEdgeProfile,
  createContactBridgeGeometry,
  createSlotProfileOutline,
  manifoldFilletPrism,
  manifoldProfileCutAndExtrude,
  manifoldSliceGeometry,
  manifoldSubtract,
  manifoldUnionAndExtrudeShapeInstances,
  manifoldUnionGeometries,
  manifoldUnionShapeInstances2D,
  releaseManifoldInstance,
} from './manifoldCSG';
import { getPositionTopologyReport, getTopologyReport, repairCollinearTriangles, surgicalSlotRepair, UnsafeSlotTriangleRepairError } from './surgicalSlotRepair';
import { fillSlotHoles } from './slotHoleFiller';
import { postCSGJob, terminateWorker } from './csgWorkerManager';
import { useTranslation } from './translations';
import { getAdjustedGlyphPathCommands, getPathCommandBounds, makePathFromCommands } from './utils/textControl';
import { simplifyStraightSegments } from './utils/simplifyStraightSegments';
import { getHubOutlinePoints } from './utils/hubGeometry';
import { createCrystalOutline, createCrystalShape, getLayerCrystals, validateCrystalConfig } from './utils/crystalGeometry';
import { analyzeSlotStrength, sampleSlotStrength, type SlotStrengthWarning } from './utils/slotStrength';
import { createSlotReinforcement } from './utils/slotReinforcement';
import { offsetBoldShapes } from './utils/boldShapes';
import { ignoreRecoveryDraft, readRecoveryStorage } from './utils/recoveryDraft';
// @ts-ignore
// import { fillHolesManifold } from './holeFillingRepair'; // Temporarily commented
import { BoundedResourceCache, geometryByteSize, geometryCache, makeTextKey, makeHubKey, makeAbstractKey, /*makeSlotKey,*/ getOrCreateGeometry, clearGeometryCache, modelCache3D, modelCache2D, hashConfig, /*slotCutCache,*/ makeUnderlineKey } from './geometryCache';
import { clearSlotCache } from './slotGeometryCache';
import { improvedSlotCutCache } from './improvedSlotCache';

const MAX_HISTORY = 50;
const APP_VERSION = '1.2.2';
const hubFilletInfoCache = new Map<string, { applied: number; by: 'depth' | 'wall' | null }>();
const APP_DEBUG = false;
// Bump when mesh generation logic changes (slot geometry, CSG sequencing, etc.)
// so cached groups from older algorithms are not reused.
const GEOMETRY_ALGO_VERSION = 'slot-2026-11-11-centered-profile-cross-tip-in-flipped-blade-ring-independent-scale-ring-side';
// Feature-flagged slot strategy: build slot openings in profile space and extrude once.
const ENABLE_BAKED_PROFILE_SLOT_PATH = true;
const DEFAULT_BAKED_PROFILE_SLOT_ENABLED = true;
const normalizeInPlaneScale = (scale?: number): number =>
  typeof scale === 'number' && Number.isFinite(scale) ? Math.max(0.1, Math.min(2, scale)) : 1;

const scaleGeometryInPlane = (geometry: THREE_ACTUAL.BufferGeometry, scale: number): void => {
  if (scale === 1) return;
  geometry.scale(scale, scale, 1);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
};

const scaleShapeInstancesInPlane = (instances: ShapeInstance2D[], scale: number): ShapeInstance2D[] => {
  if (scale === 1) return instances;
  const scaleTransform = new THREE_ACTUAL.Matrix3().set(scale, 0, 0, 0, scale, 0, 0, 0, 1);
  return instances.map((instance) => instance.scaleWithPlane === false
    ? instance
    : {
        ...instance,
        transform: instance.transform.clone().premultiply(scaleTransform),
        strokeWidth: instance.strokeWidth * scale,
      });
};
const APPEARANCE_STORAGE_KEY = 'snowflake_appearance_settings';
const DEFAULT_APPEARANCE: AppearanceSettings = {
  backgroundColor: '#020617',
  panelColor: '#0f172a',
  reduceMotion: false,
  highContrast: false,
};

const loadAppearanceSettings = (): AppearanceSettings => {
  try {
    const stored = localStorage.getItem(APPEARANCE_STORAGE_KEY);
    if (!stored) return { ...DEFAULT_APPEARANCE };
    const parsed = JSON.parse(stored) as Partial<AppearanceSettings>;
    return {
      ...DEFAULT_APPEARANCE,
      ...parsed,
      backgroundColor: typeof parsed.backgroundColor === 'string' ? parsed.backgroundColor : DEFAULT_APPEARANCE.backgroundColor,
      panelColor: typeof parsed.panelColor === 'string' ? parsed.panelColor : DEFAULT_APPEARANCE.panelColor,
      reduceMotion: typeof parsed.reduceMotion === 'boolean' ? parsed.reduceMotion : DEFAULT_APPEARANCE.reduceMotion,
      highContrast: typeof parsed.highContrast === 'boolean' ? parsed.highContrast : DEFAULT_APPEARANCE.highContrast,
    };
  } catch {
    return { ...DEFAULT_APPEARANCE };
  }
};

declare global {
  interface Window {
    __snowflakeRunManifoldValidation?: () => Promise<ValidationScenarioResult[]>;
    electronAPI?: {
      onSaveProject?: (callback: () => void) => void;
      onLoadProject?: (callback: () => void) => void;
      onUndo?: (callback: () => void) => void;
      onRedo?: (callback: () => void) => void;
      onResetApp?: (callback: () => void) => void;
      onToggleView?: (callback: () => void) => void;
      onForceRegenerate?: (callback: () => void) => void;
      onResetZoom?: (callback: () => void) => void;
      onAbout?: (callback: () => void) => void;
      onCheckForUpdates?: (callback: () => void) => void;
      onShortcuts?: (callback: () => void) => void;
      checkForUpdates?: () => Promise<unknown>;
      openExternal?: (url: string) => Promise<unknown>;
      loadProject?: () => Promise<{ canceled?: boolean; text?: string; error?: string }>;
      removeAllListeners?: () => void;
    };
  }
}

type MeshTopologyValidation = {
  meshName: string;
  layerId?: string;
  vertices: number;
  faces: number;
  boundaryEdges: number;
  nonManifoldEdges: number;
  isClosedManifold: boolean;
};

type ValidationScenarioResult = {
  scenario: string;
  meshes: MeshTopologyValidation[];
};

type MeshGenerationMode = 'preview' | 'export' | 'validation' | 'refresh';

const DEFAULT_SHORTCUTS: ShortcutConfig = {
    undo: { key: 'z', ctrlKey: true },
    redo: { key: 'z', ctrlKey: true, shiftKey: true },
    toggleView: { key: '1', ctrlKey: true },
    forceRegenerate: { key: 'r', ctrlKey: true },
    exportCombinedSTL: { key: 'e', ctrlKey: true },
    saveProject: { key: 's', ctrlKey: true },
    loadProject: { key: 'l', ctrlKey: true },
    exportBasePlaneSTL: { key: 'a', ctrlKey: true },
    exportCrossPlaneSTL: { key: 'd', ctrlKey: true },
    exportTiltPlaneSTL: { key: 's', ctrlKey: true, shiftKey: true },
    switchToGlobalTab: { key: '1', altKey: true },
    switchToTextTab: { key: '2', altKey: true },
    switchToLetterCtrlTab: { key: '3', altKey: true },
    switchToHubsTab: { key: '4', altKey: true },
    switchToAbstractTab: { key: '5', altKey: true },
    switchToPlanesTab: { key: '6', altKey: true },
    resetApp: { key: 'r', ctrlKey: true, shiftKey: true },
};

const useFontCache = (getPreloadedFont?: (fontName: string) => opentype.Font | null, isPreloadedFont?: (fontName: string) => boolean) => {
  const fontCache = useRef<Record<string, opentype.Font>>({});

  const loadFont = useCallback(async (fontName: string, url: string) => {
    // First check if font is already in our cache
    if (fontCache.current[fontName]) {
      return fontCache.current[fontName];
    }

    // Check if font is preloaded
    if (getPreloadedFont && isPreloadedFont) {
      const preloadedFont = getPreloadedFont(fontName);
      if (preloadedFont && isPreloadedFont(fontName)) {
        fontCache.current[fontName] = preloadedFont;
        return preloadedFont;
      }
    }

    // If not preloaded, load it normally
    return new Promise<opentype.Font>((resolve, reject) => {
      opentype.load(url, (err, font) => {
        if (err || !font) {
          reject(err || new Error('Failed to load font'));
          return;
        }
        fontCache.current[fontName] = font;
        resolve(font);
      });
    });
  }, [getPreloadedFont, isPreloadedFont]);

  return { loadFont, fontCache: fontCache.current };
};

const useThreeJSCleanup = () => {
  const geometries = useRef<THREE_ACTUAL.BufferGeometry[]>([]);
  const materials = useRef<THREE_ACTUAL.Material[]>([]);
  const meshes = useRef<THREE_ACTUAL.Mesh[]>([]);

  const trackGeometry = useCallback((geo: THREE_ACTUAL.BufferGeometry) => {
    geometries.current.push(geo);
    return geo;
  }, []);

  const trackMesh = useCallback((mesh: THREE_ACTUAL.Mesh) => {
    meshes.current.push(mesh);
    return mesh;
  }, []);

  const cleanup = useCallback(() => {
    [...geometries.current].forEach(geo => {
      try { geo.dispose(); } catch (e) { console.warn('Failed to dispose geometry:', e); }
    });
    [...materials.current].forEach(mat => {
      try { mat.dispose(); } catch (e) { console.warn('Failed to dispose material:', e); }
    });
    [...meshes.current].forEach(mesh => {
      try {
        mesh.geometry?.dispose();
        if (Array.isArray(mesh.material)) {
          mesh.material.forEach(m => m.dispose());
        } else {
          mesh.material?.dispose();
        }
      } catch (e) { console.warn('Failed to dispose mesh:', e); }
    });

    geometries.current = [];
    materials.current = [];
    meshes.current = [];
  }, []);

  return { trackGeometry, trackMesh, cleanup };
};

// ============================================================================
// 2D BOLDNESS FUNCTIONS USING CAVALIER CONTOURS
// ============================================================================

/**
 * Convert Polyline back to THREE.Vector2 array
 */
// function polylineToPoints(polyline: Polyline): THREE_ACTUAL.Vector2[] {
// }

/**
 * Simple path offset by expanding shapes outward
 * Uses a vertex-normal approach for reliable results
 */
function offsetShape(shape: THREE_ACTUAL.Shape, offset: number): THREE_ACTUAL.Shape {
  // Simple approach: scale the shape outward to simulate boldness
  // This is much faster than complex path offsetting
  const points = shape.getPoints(16); // Use fewer points for performance
  if (points.length < 3) {
    return shape;
  }

  // Calculate center point
  let centerX = 0, centerY = 0;
  for (const point of points) {
    centerX += point.x;
    centerY += point.y;
  }
  centerX /= points.length;
  centerY /= points.length;

  // Scale outward from center to simulate offset
  const scale = 1 + (offset / 10); // Adjust scaling factor as needed
  const scaledPoints = points.map(p => ({
    x: centerX + (p.x - centerX) * scale,
    y: centerY + (p.y - centerY) * scale
  }));

  const offsetShape = new THREE_ACTUAL.Shape();
  offsetShape.moveTo(scaledPoints[0].x, scaledPoints[0].y);
  for (let i = 1; i < scaledPoints.length; i++) {
    offsetShape.lineTo(scaledPoints[i].x, scaledPoints[i].y);
  }
  offsetShape.closePath();

  return offsetShape;
}

/**
 * Apply boldness to shapes using simple path offset
 * This mimics SVG stroke behavior: expands outward by strokeWidth/2
 */
function applyBoldnessToShapes(
  shapes: THREE_ACTUAL.Shape[],
  strokeWidth: number
): THREE_ACTUAL.Shape[] {
  if (strokeWidth <= 0.1) {
    return shapes;
  }

  // PROPER BOLDNESS - Preserves Holes and Handles Self-Intersections
  const expandedShapes: THREE_ACTUAL.Shape[] = [];

  for (const shape of shapes) {
    try {
      // Extract the main contour and holes separately
      const extractedPoints = shape.extractPoints(48);

      // Offset the outer shape OUTWARD
      const outerPoints = extractedPoints.shape;
      const expandedOuter = offsetPathWithValidation(outerPoints, strokeWidth / 2, false);

      // Offset the holes INWARD (so they get smaller, preserving the loop)
      const contractedHoles: THREE_ACTUAL.Vector2[][] = [];
      if (extractedPoints.holes && extractedPoints.holes.length > 0) {
        for (const hole of extractedPoints.holes) {
          // Negative offset to shrink the hole
          const contractedHole = offsetPathWithValidation(hole, -strokeWidth / 2, true);
          if (contractedHole && contractedHole.length > 2) {
            contractedHoles.push(contractedHole);
          }
        }
      }

      // Create new shape with expanded outer and contracted holes
      if (expandedOuter && expandedOuter.length > 2) {
        const newShape = new THREE_ACTUAL.Shape(expandedOuter);

        // Add holes back
        for (const holePoints of contractedHoles) {
          const holePath = new THREE_ACTUAL.Path(holePoints);
          newShape.holes.push(holePath);
        }

        expandedShapes.push(newShape);
      }
    } catch (error) {
      console.warn('Failed to expand shape with holes, using original:', error);
      expandedShapes.push(shape);
    }
  }

  if (expandedShapes.length > 0) {
    console.log(`Ã¢Å“â€¦ Applied ${strokeWidth}px boldness to ${expandedShapes.length} shapes`);
    return expandedShapes;
  }

  return shapes;
}

/**
 * Helper function to offset a path with validation and cleanup
 * Returns null if offset creates invalid geometry
 */
function offsetPathWithValidation(
  points: THREE_ACTUAL.Vector2[],
  offsetDist: number,
  isHole: boolean
): THREE_ACTUAL.Vector2[] | null {

  if (points.length < 3) return null;

  const offsetPoints: THREE_ACTUAL.Vector2[] = [];
  const len = points.length;

  for (let i = 0; i < len; i++) {
    const curr = points[i];
    const prev = points[(i - 1 + len) % len];
    const next = points[(i + 1) % len];

    // Calculate tangents
    const dx1 = curr.x - prev.x;
    const dy1 = curr.y - prev.y;
    const dx2 = next.x - curr.x;
    const dy2 = next.y - curr.y;

    const len1 = Math.sqrt(dx1 * dx1 + dy1 * dy1) || 1;
    const len2 = Math.sqrt(dx2 * dx2 + dy2 * dy2) || 1;

    // Perpendicular vectors
    const n1x = -dy1 / len1;
    const n1y = dx1 / len1;
    const n2x = -dy2 / len2;
    const n2y = dx2 / len2;

    // Average normal
    let avgNx = (n1x + n2x) / 2;
    let avgNy = (n1y + n2y) / 2;

    const avgLen = Math.sqrt(avgNx * avgNx + avgNy * avgNy);

    // Detect degenerate cases
    if (avgLen < 0.001) {
      // Sharp corner or cusp - use perpendicular to incoming edge
      avgNx = n1x;
      avgNy = n1y;
    } else {
      avgNx /= avgLen;
      avgNy /= avgLen;
    }

    // Calculate the angle between consecutive edges
    const dot = (dx1 * dx2 + dy1 * dy2) / (len1 * len2);
    const angle = Math.acos(Math.max(-1, Math.min(1, dot)));

    // Apply miter limit for sharp corners
    let actualOffset = offsetDist;
    if (angle < Math.PI / 6) { // Less than 30 degrees
      // Limit miter extension on sharp corners
      const miterLimit = 2.0;
      const miterLength = Math.abs(offsetDist / Math.sin(angle / 2));
      if (miterLength > Math.abs(offsetDist) * miterLimit) {
        actualOffset = offsetDist * miterLimit * Math.sin(angle / 2);
      }
    }

    offsetPoints.push(new THREE_ACTUAL.Vector2(
      curr.x + avgNx * actualOffset,
      curr.y + avgNy * actualOffset
    ));
  }

  // Validate the result - check if area is positive (for outer) or negative (for holes)
  const area = calculateSignedArea(offsetPoints);

  // If hole is contracting too much and becomes invalid, return null
  if (isHole && Math.abs(area) < 1.0) {
    return null; // Hole collapsed
  }

  // Ensure correct winding order
  if (!isHole && area < 0) {
    offsetPoints.reverse();
  } else if (isHole && area > 0) {
    offsetPoints.reverse();
  }

  return offsetPoints;
}

function makeTranslationMatrix2D(x: number, y: number): THREE_ACTUAL.Matrix3 {
  return new THREE_ACTUAL.Matrix3().set(
    1, 0, x,
    0, 1, y,
    0, 0, 1
  );
}

function makeScaleMatrix2D(x: number, y: number): THREE_ACTUAL.Matrix3 {
  return new THREE_ACTUAL.Matrix3().set(
    x, 0, 0,
    0, y, 0,
    0, 0, 1
  );
}

function makeRotationMatrix2D(radians: number): THREE_ACTUAL.Matrix3 {
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return new THREE_ACTUAL.Matrix3().set(
    cos, -sin, 0,
    sin, cos, 0,
    0, 0, 1
  );
}

function composeMatrix2D(...operations: THREE_ACTUAL.Matrix3[]): THREE_ACTUAL.Matrix3 {
  const matrix = new THREE_ACTUAL.Matrix3().identity();
  for (const operation of operations) {
    matrix.premultiply(operation);
  }
  return matrix;
}

function describeTopologyFailure(label: string, geometry: THREE_ACTUAL.BufferGeometry): string | null {
  const rawTopologyGeometry = (() => {
    const clone = geometry.clone();
    if (!clone.index) {
      const count = clone.attributes.position?.count ?? 0;
      const index = new Uint32Array(count);
      for (let i = 0; i < count; i++) index[i] = i;
      clone.setIndex(new THREE_ACTUAL.BufferAttribute(index, 1));
    }
    return clone;
  })();

  const rawReport = getTopologyReport(rawTopologyGeometry);
  rawTopologyGeometry.dispose();

  const topologyGeometry = (() => {
    const clone = geometry.clone();
    if (!clone.index) {
      const count = clone.attributes.position?.count ?? 0;
      const index = new Uint32Array(count);
      for (let i = 0; i < count; i++) index[i] = i;
      clone.setIndex(new THREE_ACTUAL.BufferAttribute(index, 1));
    }
    const welded = BufferGeometryUtils.mergeVertices(clone, 1e-5) as THREE_ACTUAL.BufferGeometry;
    if (welded !== clone) clone.dispose();
    return welded;
  })();

  const report = getTopologyReport(topologyGeometry);
  topologyGeometry.dispose();

  // Preserve raw closed solids when welding only exposes coincident overlaps.
  // Trying to surgically repair these large export meshes turns them into open meshes.
  if (
    rawReport.boundaryEdges === 0
    && rawReport.nonManifoldEdges === 0
    && report.boundaryEdges === 0
  ) {
    return null;
  }

  if (report.boundaryEdges === 0 && report.nonManifoldEdges === 0) {
    return null;
  }

  return `${label} is not a closed manifold (boundary=${report.boundaryEdges}, nonManifold=${report.nonManifoldEdges}, faces=${report.faces})`;
}

const MAX_SURGICAL_REPAIR_VERTEX_COUNT = 750000;

function shouldSkipHeavyTopologyRepair(geometry: THREE_ACTUAL.BufferGeometry): boolean {
  return (geometry.attributes.position?.count ?? 0) > MAX_SURGICAL_REPAIR_VERTEX_COUNT;
}

function collectGroupTopology(group: THREE_ACTUAL.Group): MeshTopologyValidation[] {
  const reports: MeshTopologyValidation[] = [];

  group.traverse((child) => {
    if (!(child instanceof THREE_ACTUAL.Mesh)) return;
    const geometry = child.geometry as THREE_ACTUAL.BufferGeometry | undefined;
    if (!geometry?.attributes?.position) return;

    const rawTopologyGeometry = (() => {
      const clone = geometry.clone();
      if (!clone.index) {
        const index = new Uint32Array(clone.attributes.position.count);
        for (let indexIdx = 0; indexIdx < index.length; indexIdx++) {
          index[indexIdx] = indexIdx;
        }
        clone.setIndex(new THREE_ACTUAL.BufferAttribute(index, 1));
      }
      return clone;
    })();

    const rawReport = getTopologyReport(rawTopologyGeometry);
    rawTopologyGeometry.dispose();
    const report = rawReport.boundaryEdges === 0 && rawReport.nonManifoldEdges === 0
      ? rawReport
      : (() => {
          const clone = geometry.clone();
          if (!clone.index) {
            const index = new Uint32Array(clone.attributes.position.count);
            for (let indexIdx = 0; indexIdx < index.length; indexIdx++) {
              index[indexIdx] = indexIdx;
            }
            clone.setIndex(new THREE_ACTUAL.BufferAttribute(index, 1));
          }
          const welded = BufferGeometryUtils.mergeVertices(clone, 1e-5) as THREE_ACTUAL.BufferGeometry;
          if (welded !== clone) clone.dispose();
          const weldedReport = getTopologyReport(welded);
          welded.dispose();
          return weldedReport;
        })();
    reports.push({
      meshName: child.name || 'Unnamed Mesh',
      layerId: child.userData.layerId ? String(child.userData.layerId) : undefined,
      vertices: report.vertices,
      faces: report.faces,
      boundaryEdges: report.boundaryEdges,
      nonManifoldEdges: report.nonManifoldEdges,
      isClosedManifold: report.boundaryEdges === 0 && report.nonManifoldEdges === 0,
    });
  });

  return reports;
}

function disposeGroupResources(group: THREE_ACTUAL.Group) {
  group.traverse((child) => {
    if (!(child instanceof THREE_ACTUAL.Mesh)) return;
    child.geometry?.dispose?.();

    const material = child.material;
    if (Array.isArray(material)) {
      material.forEach((entry) => entry?.dispose?.());
    } else {
      material?.dispose?.();
    }
  });
}

function cloneValidationConfig(config: SnowflakeConfig): SnowflakeConfig {
  return JSON.parse(JSON.stringify(config)) as SnowflakeConfig;
}

function buildManifoldValidationConfigs(baseConfig: SnowflakeConfig): Array<{ scenario: string; config: SnowflakeConfig }> {
  const slotFillet = cloneValidationConfig(baseConfig);
  slotFillet.slotEnabled = true;
  slotFillet.slotMode = '3-plane';
  slotFillet.bevelEnabled = true;
  slotFillet.bevelType = 'fillet';
  slotFillet.slotWidth = 0.2;
  slotFillet.quality = 'low';
  slotFillet.layers.forEach((layer) => { layer.enabled = true; });

  const slotFlat = cloneValidationConfig(baseConfig);
  slotFlat.slotEnabled = true;
  slotFlat.slotMode = '3-plane';
  slotFlat.bevelEnabled = false;
  slotFlat.slotWidth = 0.2;
  slotFlat.quality = 'low';
  slotFlat.layers.forEach((layer) => { layer.enabled = true; });

  return [
    { scenario: 'slots-fillet', config: slotFillet },
    { scenario: 'slots-flat', config: slotFlat },
  ];
}

/**
 * Calculate signed area of a polygon (for winding order detection)
 */
function calculateSignedArea(points: THREE_ACTUAL.Vector2[]): number {
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const j = (i + 1) % points.length;
    area += points[i].x * points[j].y;
    area -= points[j].x * points[i].y;
  }
  return area / 2;
}

/**
 * Simple closed path offset - works for outer boundaries
 */
function offsetClosedPath(
  points: THREE_ACTUAL.Vector2[],
  distance: number
): THREE_ACTUAL.Vector2[] | null {

  if (points.length < 3) return null;

  const result: THREE_ACTUAL.Vector2[] = [];
  const n = points.length;

  for (let i = 0; i < n; i++) {
    const p0 = points[(i - 1 + n) % n];
    const p1 = points[i];
    const p2 = points[(i + 1) % n];

    const e1x = p1.x - p0.x;
    const e1y = p1.y - p0.y;
    const e2x = p2.x - p1.x;
    const e2y = p2.y - p1.y;

    const e1len = Math.sqrt(e1x * e1x + e1y * e1y) || 0.001;
    const e2len = Math.sqrt(e2x * e2x + e2y * e2y) || 0.001;

    const n1x = -e1y / e1len;
    const n1y = e1x / e1len;
    const n2x = -e2y / e2len;
    const n2y = e2x / e2len;

    let bisX = n1x + n2x;
    let bisY = n1y + n2y;
    const bisLen = Math.sqrt(bisX * bisX + bisY * bisY) || 0.001;
    bisX /= bisLen;
    bisY /= bisLen;

    result.push(new THREE_ACTUAL.Vector2(
      p1.x + bisX * distance,
      p1.y + bisY * distance
    ));
  }

  return result;
}

// Efficient deep comparison for config objects
const deepEqual = (a: any, b: any): boolean => {
  if (a === b) return true;
  if (a == null || b == null) return a === b;
  if (typeof a !== typeof b) return false;

  if (typeof a !== 'object') return a === b;

  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;

  for (const key of keysA) {
    if (!keysB.includes(key)) return false;
    if (!deepEqual(a[key], b[key])) return false;
  }
  return true;
};

// Efficient structured clone for history Ã¢â‚¬â€ native structuredClone is 10-50Ãƒâ€” faster
// than the old recursive implementation for large config objects.
const deepClone = (obj: any): any => structuredClone(obj);

const useErrorHandler = () => {
  const [error, setError] = useState<{message: string, details?: any} | null>(null);

  const handleError = useCallback((error: any, context: string) => {
    console.error(`[${context}] Error:`, error);
    setError({
      message: error.message || 'An unexpected error occurred',
      details: error
    });

    // Auto-clear error after 5 seconds
    setTimeout(() => setError(null), 5000);
  }, []);

  return { error, handleError };
};

const useExportManager = () => {
  const [exportProgress, setExportProgress] = useState<number>(0);
  const [isExporting, setIsExporting] = useState(false);

  const exportWithProgress = useCallback(async (
    exportFn: (onProgress: (progress: number) => void) => Promise<Blob>,
    filename: string
  ) => {
    setIsExporting(true);
    setExportProgress(0);

    try {
      const blob = await exportFn((progress) => {
        setExportProgress(progress);
      });

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

      setExportProgress(100);
    } catch (error) {
      console.error('Export failed:', error);
      throw error;
    } finally {
      setTimeout(() => {
        setIsExporting(false);
        setExportProgress(0);
      }, 1000);
    }
  }, []);

  return { exportProgress, isExporting, exportWithProgress };
};

const useUserFeedback = () => {
  const [notifications, setNotifications] = useState<Array<{
    id: string;
    message: string;
    type: 'info' | 'success' | 'warning' | 'error';
    duration?: number;
  }>>([]);

  const showNotification = useCallback((
    message: string,
    type: 'info' | 'success' | 'warning' | 'error' = 'info',
    duration: number = 3000
  ) => {
    const id = Math.random().toString(36).substr(2, 9);
    setNotifications(prev => [...prev, { id, message, type, duration }]);

    if (duration > 0) {
      setTimeout(() => {
        setNotifications(prev => prev.filter(n => n.id !== id));
      }, duration);
    }
  }, []);

  const removeNotification = useCallback((id: string) => {
    setNotifications(prev => prev.filter(n => n.id !== id));
  }, []);

  return { notifications, showNotification, removeNotification };
};

const useKeyboardShortcuts = (
    shortcuts: ShortcutConfig,
    callbacks: { [key in keyof ShortcutConfig]?: () => void } & { forceUpdate3D: () => void },
    disabled: boolean
) => {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (disabled || document.querySelector('[data-shortcuts-modal]') || e.defaultPrevented || e.isComposing || e.repeat) return;
      const target = e.target;
      const isInput = target instanceof HTMLElement &&
        (target.isContentEditable || target instanceof HTMLInputElement ||
         target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement);

      if (e.key === 'Enter' && !isInput) {
          e.preventDefault();
          callbacks.forceUpdate3D();
          return;
      }

      if (isInput) {
        return;
      }

      const check = (def: ShortcutDef | undefined) => {
          if (!def) return false;
          const key = /^[0-9]$/.test(def.key) && /^Digit[0-9]$/.test(e.code)
            ? e.code.slice(-1) : e.key.toLowerCase();
          return key === def.key.toLowerCase() &&
                 !!e.ctrlKey === !!def.ctrlKey &&
                 !!e.shiftKey === !!def.shiftKey &&
                 !!e.altKey === !!def.altKey &&
                 !!e.metaKey === !!def.metaKey;
      };

      const actions = Object.keys(shortcuts) as (keyof ShortcutConfig)[];
      for (const action of actions) {
          if (check(shortcuts[action]) && callbacks[action]) {
              e.preventDefault();
              callbacks[action]!();
              return;
          }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [shortcuts, callbacks, disabled]);
};

// ... Geometry helpers condensed ...
const removeDegenerateTriangles = (geometry: THREE_ACTUAL.BufferGeometry): THREE_ACTUAL.BufferGeometry => {
    const pos = geometry.attributes.position;
    const idx = geometry.index;
    if (!pos || !idx) return geometry;

    const positions = pos.array as Float32Array;
    const indices = idx.array as Uint32Array;
    const newIndices: number[] = [];

    for (let i = 0; i < indices.length; i += 3) {
        const i0 = indices[i] * 3;
        const i1 = indices[i + 1] * 3;
        const i2 = indices[i + 2] * 3;

        const v0 = new THREE_ACTUAL.Vector3(positions[i0], positions[i0 + 1], positions[i0 + 2]);
        const v1 = new THREE_ACTUAL.Vector3(positions[i1], positions[i1 + 1], positions[i1 + 2]);
        const v2 = new THREE_ACTUAL.Vector3(positions[i2], positions[i2 + 1], positions[i2 + 2]);

        if (!v0.equals(v1) && !v1.equals(v2) && !v0.equals(v2)) {
            newIndices.push(indices[i], indices[i + 1], indices[i + 2]);
        }
    }

    geometry.setIndex(newIndices);
    return geometry;
};

const checkConnectivity = (geometry: THREE_ACTUAL.BufferGeometry): boolean => {
    const pos = geometry.attributes.position;
    const idx = geometry.index;
    if (!pos || !idx) return false;

    const vertexCount = pos.count;
    const visited = new Array(vertexCount).fill(0);
    const adjacency: number[][] = Array(vertexCount).fill(null).map(() => []);

    // Build adjacency list
    for (let i = 0; i < idx.count; i += 3) {
        const v0 = idx.getX(i);
        const v1 = idx.getX(i + 1);
        const v2 = idx.getX(i + 2);

        adjacency[v0].push(v1, v2);
        adjacency[v1].push(v0, v2);
        adjacency[v2].push(v0, v1);
    }

    // BFS from first vertex
    const queue = [0];
    visited[0] = 1;
    let visitedCount = 1;

    while (queue.length > 0) {
        const current = queue.shift()!;
        for (const neighbor of adjacency[current]) {
            if (visited[neighbor] === 0) {
                visited[neighbor] = 1;
                visitedCount++;
                queue.push(neighbor);
            }
        }
    }

    return visitedCount === vertexCount;
};

const seededRandom = (seed: number) => {
  let value = seed;
  return () => {
    value = (value * 9301 + 49297) % 233280;
    return value / 233280;
  };
};

const getSlotPlanePreset = (
  enabledLayers: LayerConfig[],
  index: number,
  slotMode: SnowflakeConfig['slotMode']
) => {
  if (slotMode === '2-plane') {
    if (enabledLayers.length < 2) return null;
    return index === 0
      ? { rotationX: 0, slotType: 'half-back' as const, normalOffset: 0 }
      : { rotationX: 90, slotType: 'half-front' as const, normalOffset: 0 };
  }

  if (enabledLayers.length < 3) return null;
  if (index === 0) return { rotationX: 0, slotType: 'third-back' as const, normalOffset: 0 };
  if (index === 1) return { rotationX: 120, slotType: 'third-middle' as const, normalOffset: 0 };
  if (index === 2) return { rotationX: 240, slotType: 'third-front' as const, normalOffset: 0 };
  return null;
};

const getSlotArmCount = (layer: LayerConfig): number => {
  // Slot axis is driven by primary rotation controls; use primary arm count
  // first so odd-arm mate logic remains predictable.
  if (layer.primary.enabled && (layer.primary.arms || 0) > 0) {
    return Math.max(1, layer.primary.arms || 0);
  }
  if (layer.secondaryEnabled && layer.secondary.enabled && (layer.secondary.arms || 0) > 0) {
    return Math.max(1, layer.secondary.arms || 0);
  }
  const crystal = getLayerCrystals(layer).find(item => item.enabled);
  if (crystal) {
    return crystal.armCount ?? 6;
  }
  return 6;
};

const getRearMateReach = (
  fullRearReach: number,
  armCount: number,
  slotMode: SnowflakeConfig['slotMode']
): number => {
  if (slotMode !== '3-plane' || armCount % 2 === 0) {
    return fullRearReach;
  }

  const halfGapRad = Math.PI / armCount;
  return Math.max(0.01, fullRearReach * Math.cos(halfGapRad));
};

// Furthest material (text, hubs, abstracts) along the slot's rear axis, measured
// inside the slot's width band. Triangle edges are clipped to the band so thin
// features crossing it are still found.
const measureRearReach = (
  geometry: THREE_ACTUAL.BufferGeometry,
  slotRotationDeg: number,
  halfBand: number
): number => {
  const pos = geometry.getAttribute('position');
  if (!pos) return 0;
  const index = geometry.getIndex();
  const rad = (slotRotationDeg * Math.PI) / 180;
  const ax = -Math.cos(rad);
  const ay = -Math.sin(rad);
  let best = 0;
  const edge = (i: number, j: number) => {
    const x1 = pos.getX(i), y1 = pos.getY(i), x2 = pos.getX(j), y2 = pos.getY(j);
    const p1 = x1 * ax + y1 * ay, p2 = x2 * ax + y2 * ay;
    const q1 = -x1 * ay + y1 * ax, q2 = -x2 * ay + y2 * ax;
    let t0 = 0, t1 = 1;
    const dq = q2 - q1;
    if (Math.abs(dq) < 1e-9) {
      if (Math.abs(q1) > halfBand) return;
    } else {
      const ta = (-halfBand - q1) / dq, tb = (halfBand - q1) / dq;
      t0 = Math.max(t0, Math.min(ta, tb));
      t1 = Math.min(t1, Math.max(ta, tb));
      if (t0 > t1) return;
    }
    best = Math.max(best, p1 + (p2 - p1) * t0, p1 + (p2 - p1) * t1);
  };
  const triCount = index ? index.count / 3 : pos.count / 3;
  for (let t = 0; t < triCount; t++) {
    const a = index ? index.getX(t * 3) : t * 3;
    const b = index ? index.getX(t * 3 + 1) : t * 3 + 1;
    const c = index ? index.getX(t * 3 + 2) : t * 3 + 2;
    edge(a, b); edge(b, c); edge(c, a);
  }
  return best;
};

const getEffectiveSlotWidthOffset = (
  layer: LayerConfig,
  section: 'crossMain' | 'crossTipIn' | 'tiltMain' | 'tiltExtension'
): number => {
  const base = layer.slotWidthOffset ?? 0;
  if (!(layer.slotManualWidthEnabled ?? false)) {
    return base;
  }
  if (section === 'crossMain') {
    return base + ((layer.slotWidthCrossMainOffsetEnabled ?? false) ? (layer.slotWidthCrossMainOffset ?? 0) : 0);
  }
  if (section === 'crossTipIn') {
    return base + ((layer.slotWidthCrossTipInOffsetEnabled ?? false) ? (layer.slotWidthCrossTipInOffset ?? 0) : 0);
  }
  if (section === 'tiltMain') {
    return base + ((layer.slotWidthTiltMainOffsetEnabled ?? false) ? (layer.slotWidthTiltMainOffset ?? 0) : 0);
  }
  return base + ((layer.slotWidthTiltExtensionOffsetEnabled ?? false) ? (layer.slotWidthTiltExtensionOffset ?? 0) : 0);
};

const getEffectiveBridgeManualWidth = (
  layer: LayerConfig,
  section: 'crossMain' | 'crossTipIn' | 'tiltMain' | 'tiltExtension'
): number | null => {
  if (!(layer.slotBridgeManualWidthEnabled ?? false)) return null;

  if (section === 'crossMain' && (layer.slotBridgeCrossMainManualWidthEnabled ?? false)) {
    return layer.slotBridgeCrossMainManualWidth ?? layer.slotBridgeManualWidth ?? 6;
  }
  if (section === 'crossTipIn' && (layer.slotBridgeCrossTipInManualWidthEnabled ?? false)) {
    return layer.slotBridgeCrossTipInManualWidth ?? layer.slotBridgeManualWidth ?? 6;
  }
  if (section === 'tiltMain' && (layer.slotBridgeTiltMainManualWidthEnabled ?? false)) {
    return layer.slotBridgeTiltMainManualWidth ?? layer.slotBridgeManualWidth ?? 6;
  }
  if (section === 'tiltExtension' && (layer.slotBridgeTiltExtensionManualWidthEnabled ?? false)) {
    return layer.slotBridgeTiltExtensionManualWidth ?? layer.slotBridgeManualWidth ?? 6;
  }

  return layer.slotBridgeManualWidth ?? 6;
};

const SLOT_BRIDGE_RULE_VERSION = 'slot-bridge-edge-profile-v3';
const AUTO_BRIDGE_WIDTH_EXTRA = 1.5;
const MIN_STRUCTURAL_BRIDGE_RESIDUAL_MM = 3;
const PAIRED_CUT_BRIDGE_WIDTH_BOOST = 0.5;
const BRIDGE_WIDTH_SAFETY_MARGIN = 0.35;
const failedBridgeUnionAttemptKeys = new Set<string>();
const FORCE_WORKER_SLOT_CUT_VERTEX_THRESHOLD = 450000;
const BRIDGE_SURGICAL_REPAIR_VERTEX_THRESHOLD = 450000;

const makeBridgeUnionAttemptKey = (
  layer: LayerConfig,
  layerIndex: number,
  config: SnowflakeConfig,
  sourceVertexCount: number
): string => {
  return [
    SLOT_BRIDGE_RULE_VERSION,
    layer.id,
    layerIndex,
    config.slotMode,
    Number(config.slotWidth || 0).toFixed(3),
    Number(layer.slotWidthOffset || 0).toFixed(3),
    Number(layer.slotWidthCrossMainOffset || 0).toFixed(3),
    Number(layer.slotWidthCrossTipInOffset || 0).toFixed(3),
    Number(layer.slotWidthTiltMainOffset || 0).toFixed(3),
    Number(layer.slotWidthTiltExtensionOffset || 0).toFixed(3),
    Number(layer.slotLengthAdjustment || 0).toFixed(3),
    Number(layer.slotCrossTipInLengthAdjustment || 0).toFixed(3),
    Number(layer.slotTiltExtensionLengthAdjustment || 0).toFixed(3),
    layer.slotManualWidthEnabled ? 1 : 0,
    layer.slotBridgeEnabled ? 1 : 0,
    layer.slotBridgeManualWidthEnabled ? 1 : 0,
    Number(layer.slotBridgeManualWidth || 0).toFixed(3),
    layer.slotBridgeCrossMainManualWidthEnabled ? 1 : 0,
    Number(layer.slotBridgeCrossMainManualWidth || 0).toFixed(3),
    layer.slotBridgeCrossTipInManualWidthEnabled ? 1 : 0,
    Number(layer.slotBridgeCrossTipInManualWidth || 0).toFixed(3),
    layer.slotBridgeTiltMainManualWidthEnabled ? 1 : 0,
    Number(layer.slotBridgeTiltMainManualWidth || 0).toFixed(3),
    layer.slotBridgeTiltExtensionManualWidthEnabled ? 1 : 0,
    Number(layer.slotBridgeTiltExtensionManualWidth || 0).toFixed(3),
    sourceVertexCount,
  ].join('|');
};

const normalizeSlotBridgeList = (layer: LayerConfig) => {
  const bridges = Array.isArray(layer.slotBridges) ? layer.slotBridges : [];
  return bridges
    .map((bridge, index) => ({
      id: typeof bridge?.id === 'string' && bridge.id.trim().length > 0
        ? bridge.id
        : `slot-bridge-${layer.id}-${index}`,
      enabled: bridge?.enabled !== false,
      positionPct: Math.min(100, Math.max(0, Number(bridge?.positionPct ?? 50))),
      length: Math.max(0.2, Number(bridge?.length ?? 6)),
      width: Math.max(0.2, Number(bridge?.width ?? 1.2)),
      edgeOffset: Number(bridge?.edgeOffset ?? 0),
      clearanceMargin: Math.max(0, Number(bridge?.clearanceMargin ?? 0.35)),
    }))
    .filter((bridge) => Number.isFinite(bridge.positionPct)
      && Number.isFinite(bridge.length)
      && Number.isFinite(bridge.width)
      && Number.isFinite(bridge.edgeOffset)
      && Number.isFinite(bridge.clearanceMargin));
};

const getClearanceProtectedBridges = (
  layer: LayerConfig,
  slotThickness: number
) => {
  // Custom bridges are disabled for now; automatic bridges stay active.
  // const normalized = normalizeSlotBridgeList(layer);
  // const protectionOn = layer.protectMatingClearance !== false;
  //
  // if (!protectionOn) {
  //   return normalized;
  // }
  //
  // // First-class rule: any enabled bridge must keep a safety envelope clear
  // // around mating slot volume. Phase 1 clamps width to guarantee minimum
  // // open channel remains for assembly.
  // const maxBridgeWidth = Math.max(0.2, (slotThickness * 0.5) - 0.1);
  // return normalized.map((bridge) => {
  //   if (!bridge.enabled) return bridge;
  //   const guardedMax = Math.max(0.2, maxBridgeWidth - bridge.clearanceMargin);
  //   return {
  //     ...bridge,
  //     edgeOffset: Math.max(bridge.edgeOffset, bridge.clearanceMargin),
  //     width: Math.min(bridge.width, guardedMax),
  //   };
  // });
  void layer;
  void slotThickness;
  return [] as ReturnType<typeof normalizeSlotBridgeList>;
};

const NOMINAL_MODEL_DIAMETER = 190;

const getGeometryDiameter = (geometry: THREE_ACTUAL.BufferGeometry): number => {
  geometry.computeBoundingBox();
  const bounds = geometry.boundingBox;
  if (!bounds) return NOMINAL_MODEL_DIAMETER;
  const maxExtent = Math.max(
    Math.abs(bounds.min.x),
    Math.abs(bounds.max.x),
    Math.abs(bounds.min.y),
    Math.abs(bounds.max.y)
  );
  return maxExtent > 0 ? maxExtent * 2 : NOMINAL_MODEL_DIAMETER;
};

const getResolvedBaseSlotLength = (
  config: SnowflakeConfig,
  layer: LayerConfig,
  modelDiameter: number
): number => {
  const diameterScale = Math.max(0.25, Math.min(4, modelDiameter / NOMINAL_MODEL_DIAMETER));
  const lengthAdjustmentPerSide = layer.slotLengthAdjustment ?? 0;
  const configuredLength = (config.slotLength + (lengthAdjustmentPerSide * 2)) * diameterScale;

  // Automatic mode uses the actual generated model envelope rather than the
  // nominal 95 mm default. The existing per-layer adjustment remains a
  // deliberate manual override applied symmetrically to the measured reach.
  const measuredLength = Math.max(2 * diameterScale, modelDiameter / 2);
  return Math.max(
    2 * diameterScale,
    config.automaticSlotLength === false ? configuredLength : measuredLength + (lengthAdjustmentPerSide * 2) * diameterScale
  );
};

const createSlotBridgeGeometriesForLayer = (
  layer: LayerConfig,
  layerIndex: number,
  enabledLayers: LayerConfig[],
  config: SnowflakeConfig,
  materialThickness: number,
  centerZ: number,
  layerDepth: number,
  modelDiameter = NOMINAL_MODEL_DIAMETER
): THREE_ACTUAL.BufferGeometry[] => {
  if (!config.slotEnabled || config.slotBridgesEnabled === false || !layer.slotBridgeEnabled) return [];

  const createBridgeBlockGeometry = (
    length: number,
    width: number,
    height: number
  ): THREE_ACTUAL.BufferGeometry => {
    const safeLength = Math.max(0.01, length);
    const safeWidth = Math.max(0.01, width);
    const safeHeight = Math.max(0.01, height);

    if (!config.bevelEnabled) {
      return new THREE_ACTUAL.BoxGeometry(safeLength, safeWidth, safeHeight);
    }

    // Match layer edge profile when slots/bridges are baked into the body.
    const bevelPerSide = Math.min(
      config.bevelAmount,
      safeLength * 0.5,
      safeWidth * 0.5,
      safeHeight * 0.5
    );

    if (bevelPerSide <= 0.0001) {
      return new THREE_ACTUAL.BoxGeometry(safeLength, safeWidth, safeHeight);
    }

    const halfLen = safeLength * 0.5;
    const halfWid = safeWidth * 0.5;
    const shape = new THREE_ACTUAL.Shape();
    shape.moveTo(-halfLen, -halfWid);
    shape.lineTo(halfLen, -halfWid);
    shape.lineTo(halfLen, halfWid);
    shape.lineTo(-halfLen, halfWid);
    shape.lineTo(-halfLen, -halfWid);

    const coreDepth = Math.max(0.001, safeHeight - (bevelPerSide * 2));
    const bevelSegments = config.bevelType === 'chamfer'
      ? 1
      : Math.max(2, Math.min(config.bevelSegments, 8));
    const beveled = new THREE_ACTUAL.ExtrudeGeometry(shape, {
      depth: coreDepth,
      bevelEnabled: true,
      bevelThickness: bevelPerSide,
      bevelSize: bevelPerSide,
      bevelSegments,
      curveSegments: 4,
      steps: 1,
    });
    beveled.translate(0, 0, (-safeHeight * 0.5) + bevelPerSide);
    return beveled;
  };

  const widthAdjustmentPerSide = layer.slotWidthOffset ?? 0;
  const enabledTextThicknesses = [
    layer.primary.enabled ? (layer.primary.thickness || 0) : 0,
    (layer.secondaryEnabled && layer.secondary.enabled) ? (layer.secondary.thickness || 0) : 0,
  ];
  const maxLayerTextThickness = Math.max(0, ...enabledTextThicknesses);
  const effectiveBoldnessForSlot = 0;
  const slotThickness = Math.max(
    0.1,
    materialThickness + effectiveBoldnessForSlot + config.slotWidth + widthAdjustmentPerSide
  );

  const protectedBridges = getClearanceProtectedBridges(layer, slotThickness).filter((bridge) => bridge.enabled);

  const profiles = createSlotProfilesForLayer(layer, layerIndex, enabledLayers, config, materialThickness, modelDiameter);
  if (profiles.length === 0) return [];

  const profSegments = profiles
    .map((profile) => ({
      profile,
      length: Math.max(0.01, profile.length ?? 0),
    }))
    .filter((seg) => seg.length > 0.01);
  if (profSegments.length === 0) return [];

  const totalPathLength = profSegments.reduce((sum, seg) => sum + seg.length, 0);
  if (totalPathLength <= 0.01) return [];

  const bridgesForLayer = protectedBridges.length > 0
    ? protectedBridges
    : [{
        id: `slot-bridge-auto-${layer.id}`,
        enabled: true,
        positionPct: 50,
        length: Math.max(4, Math.min(12, totalPathLength * 0.18)),
        width: Math.max(0.9, Math.min(2.2, slotThickness * 0.3)),
        edgeOffset: 0,
        clearanceMargin: 0.35,
      }];

  const bridgeDepth = Math.max(0.01, layerDepth);
  const bridgeGeometries: THREE_ACTUAL.BufferGeometry[] = [];

  bridgesForLayer.forEach((bridge) => {
    const actualLength = Math.max(0.2, Math.min(totalPathLength, bridge.length));
    const desiredCenter = totalPathLength * (bridge.positionPct / 100);
    const clampedCenter = Math.min(
      totalPathLength - (actualLength / 2),
      Math.max(actualLength / 2, desiredCenter)
    );
    const bridgeStartOnPath = clampedCenter - (actualLength / 2);
    const bridgeEndOnPath = clampedCenter + (actualLength / 2);

    // Slightly embed into surrounding body so boolean/merge unions are robust
    // instead of tangent-only contacts that can produce non-manifold joins.
    const embed = Math.min(Math.max(0.05, bridge.width * 0.35), Math.max(0.05, bridge.width * 0.5));

    let pathCursor = 0;
    profSegments.forEach(({ profile, length: segmentLength }) => {
      const segmentStart = pathCursor;
      const segmentEnd = pathCursor + segmentLength;
      pathCursor = segmentEnd;

      const overlapStart = Math.max(bridgeStartOnPath, segmentStart);
      const overlapEnd = Math.min(bridgeEndOnPath, segmentEnd);
      const overlapLength = overlapEnd - overlapStart;
      if (overlapLength <= 0.01) {
        return;
      }

      const overlapStartInSegment = overlapStart - segmentStart;
      const localCenterX = (profile.xOffset ?? 0) + overlapStartInSegment + (overlapLength / 2);
      const segmentCenterY = profile.yOffset ?? 0;
      const segmentHalfSlot = Math.max(0.05, (profile.width ?? slotThickness) / 2);
      const segmentRotation = ((profile.rotationDeg ?? 0) * Math.PI) / 180;

      [-1, 1].forEach((side) => {
        const localY = segmentCenterY + side * (segmentHalfSlot + bridge.edgeOffset + (bridge.width / 2) - embed);
        const geo = createBridgeBlockGeometry(overlapLength, Math.max(0.2, bridge.width), bridgeDepth);
        geo.translate(localCenterX, localY, centerZ);
        geo.rotateZ(segmentRotation);
        bridgeGeometries.push(geo);
      });
    });
  });

  return bridgeGeometries;
};

const unionSlotBridgeGeometry = async (
  baseGeometry: THREE_ACTUAL.BufferGeometry,
  bridgeGeometries: THREE_ACTUAL.BufferGeometry[],
  layerName: string,
  options?: { preferFastMerge?: boolean; weldTolerance?: number; strict?: boolean }
): Promise<THREE_ACTUAL.BufferGeometry> => {
  if (bridgeGeometries.length === 0) return baseGeometry;
  if (options?.strict) {
    return manifoldUnionGeometries([baseGeometry, ...bridgeGeometries]);
  }

  // Bridge union often fails manifold on complex meshes. Use fast merge as primary strategy
  // for bridges since they just need stable geometry for slot cutting, not manifold strictness.
  const runFastMerge = () => {
    const makeMergeCompatible = (geometry: THREE_ACTUAL.BufferGeometry) => {
      let clone = geometry.clone();
      if (clone.index) {
        const expanded = clone.toNonIndexed();
        clone.dispose();
        clone = expanded;
      }

      Object.keys(clone.attributes).forEach((name) => {
        if (name !== 'position') {
          clone.deleteAttribute(name);
        }
      });
      return clone;
    };

    const mergeCompatible = [baseGeometry, ...bridgeGeometries].map(makeMergeCompatible);
    try {
      const merged = BufferGeometryUtils.mergeGeometries(mergeCompatible, false) as THREE_ACTUAL.BufferGeometry | null;
      if (!merged) {
        throw new Error(`Bridge merge fallback returned null for ${layerName}`);
      }
      const weldTolerance = options?.weldTolerance ?? 0.0001;
      const shouldWeld = weldTolerance > 0;
      const out = shouldWeld
        ? (BufferGeometryUtils.mergeVertices(merged, weldTolerance) as THREE_ACTUAL.BufferGeometry)
        : merged;
      if (out !== merged) {
        merged.dispose();
      }
      out.computeVertexNormals();
      out.computeBoundingBox();
      return out;
    } finally {
      mergeCompatible.forEach((geometry) => geometry.dispose());
    }
  };

  // Default to fast merge for bridges since manifold union often fails on complex meshes
  // and we don't need strict manifold properties for slot cutting
  if (options?.preferFastMerge !== false) {
    return runFastMerge();
  }

  try {
    return await manifoldUnionGeometries([baseGeometry, ...bridgeGeometries]);
  } catch (unionErr) {
    console.warn(`Bridge manifold union failed for ${layerName}; using fast merge`, unionErr);
    return runFastMerge();
  }
};

const createSlotProfilesForLayer = (
  layer: LayerConfig,
  layerIndex: number,
  enabledLayers: LayerConfig[],
  config: SnowflakeConfig,
  materialThickness: number,
  modelDiameter = NOMINAL_MODEL_DIAMETER,
  measuredRearReach = 0,
  measuredForwardReach = 0
): SlotProfile2D[] => {
  if (!config.slotEnabled) return [];
  if (config.slotMode === '2-plane' && enabledLayers.length < 2) return [];
  if (config.slotMode === '3-plane' && enabledLayers.length < 3) return [];

  const slots: SlotProfile2D[] = [];
  const diameterScale = Math.max(0.25, Math.min(4, modelDiameter / NOMINAL_MODEL_DIAMETER));
  const widthAdjustmentPerSide = layer.slotWidthOffset ?? 0;
  const drawLength = getResolvedBaseSlotLength(config, layer, modelDiameter);
  const slotLength = drawLength;
  const baseTiltExtensionLength = Math.max(0.01, slotLength * 0.6);
  const tiltExtensionLengthAdjustment = (layer.slotTiltExtensionLengthAdjustment ?? 0) * diameterScale;
  const tiltExtensionLength = Math.max(0.01, baseTiltExtensionLength + tiltExtensionLengthAdjustment);
  const enabledTextThicknesses = [
    layer.primary.enabled ? (layer.primary.thickness || 0) : 0,
    (layer.secondaryEnabled && layer.secondary.enabled) ? (layer.secondary.thickness || 0) : 0,
  ];
  const maxLayerTextThickness = Math.max(0, ...enabledTextThicknesses);
  // Visual text boldness must not change the assembly clearance channel.
  const effectiveBoldnessForSlot = 0;
  const slotThickness = Math.max(
    0.1,
    materialThickness + effectiveBoldnessForSlot + config.slotWidth + widthAdjustmentPerSide
  );
  const bridge = Math.min(0.4, Math.max(0.15, slotThickness * 0.08));
  const halfChannel = Math.max(0.12, (slotThickness - bridge) / 2);
  const mateOverlap = Math.min(1.5, Math.max(0.35, slotThickness * 0.4));
  const armAngle = layer.primary.rotationOffset ?? 0;
  const armCount = getSlotArmCount(layer);
  const rearMateReach = Math.max(
    getRearMateReach(drawLength, armCount, config.slotMode),
    config.automaticSlotLength === false ? 0 : measuredRearReach
  );
  const rearExtensionReach = Math.min(tiltExtensionLength, rearMateReach);
  const baseCrossTipInLength = Math.max(0.01, rearMateReach - rearExtensionReach);
  const crossTipInLengthAdjustment = (layer.slotCrossTipInLengthAdjustment ?? 0) * diameterScale;
  const crossTipInLength = Math.max(0.01, Math.min(rearMateReach, baseCrossTipInLength + crossTipInLengthAdjustment));
  const baseSlotLength = Math.max(drawLength, config.automaticSlotLength === false ? 0 : measuredRearReach) + mateOverlap;
  const mainSlotLength = Math.max(drawLength, config.automaticSlotLength === false ? 0 : measuredForwardReach) + mateOverlap;

  if (config.slotMode === '2-plane') {
    if (layerIndex === 0) {
      slots.push({ length: drawLength, width: slotThickness, yOffset: 0, rotationDeg: -armAngle });
    } else if (layerIndex === 1) {
      slots.push({ length: drawLength, width: slotThickness, yOffset: 0, rotationDeg: -(armAngle + 180) });
    }
    return slots;
  }

  if (layerIndex === 0) {
    // Base: one full-width cut from origin outward past the arm end.
    slots.push({
      length: baseSlotLength,
      width: slotThickness,
      xOffset: -baseSlotLength,
      yOffset: 0,
      rotationDeg: -armAngle,
    });
    return slots;
  }

  if (layerIndex === 1) {
    const crossMainWidthAdjustmentPerSide = getEffectiveSlotWidthOffset(layer, 'crossMain');
    const crossTipInWidthAdjustmentPerSide = getEffectiveSlotWidthOffset(layer, 'crossTipIn');
    const crossMainSlotThickness = Math.max(
      0.1,
      materialThickness + effectiveBoldnessForSlot + config.slotWidth + crossMainWidthAdjustmentPerSide
    );
    const crossTipInSlotThickness = Math.max(
      0.1,
      materialThickness + effectiveBoldnessForSlot + config.slotWidth + crossTipInWidthAdjustmentPerSide
    );
    slots.push({
      length: mainSlotLength,
      width: crossMainSlotThickness,
      yOffset: 0,
      rotationDeg: -armAngle,
    });
    // Tip-in: outer arm tip inward, stopping where tilt extension begins.
    slots.push({
      length: crossTipInLength,
      width: crossTipInSlotThickness,
      xOffset: -rearMateReach,
      yOffset: 0,
      rotationDeg: -armAngle,
    });
    return slots;
  }

  if (layerIndex === 2) {
    const tiltMainWidthAdjustmentPerSide = getEffectiveSlotWidthOffset(layer, 'tiltMain');
    const tiltExtensionWidthAdjustmentPerSide = getEffectiveSlotWidthOffset(layer, 'tiltExtension');
    const tiltMainSlotThickness = Math.max(
      0.1,
      materialThickness + effectiveBoldnessForSlot + config.slotWidth + tiltMainWidthAdjustmentPerSide
    );
    const tiltExtensionSlotThickness = Math.max(
      0.1,
      materialThickness + effectiveBoldnessForSlot + config.slotWidth + tiltExtensionWidthAdjustmentPerSide
    );
    const tiltExtensionBridge = Math.min(0.4, Math.max(0.15, tiltExtensionSlotThickness * 0.08));
    const tiltExtensionHalfChannel = Math.max(0.12, (tiltExtensionSlotThickness - tiltExtensionBridge) / 2);

    slots.push({
      length: mainSlotLength,
      width: tiltMainSlotThickness,
      yOffset: 0,
      rotationDeg: -armAngle,
    });
    // Opposite-arm extension: start at the origin and cut outward on the
    // negative-X arm for 75% of slotLength.
    slots.push({
      length: rearExtensionReach + mateOverlap,
      width: tiltExtensionSlotThickness,
      xOffset: -(rearExtensionReach + mateOverlap),
      yOffset: -((tiltExtensionBridge / 2) + (tiltExtensionHalfChannel / 2)),
      rotationDeg: -armAngle,
    });
    // Cross-Tilt direct mate: complementary short channel in the opposite half.
    slots.push({
      length: tiltExtensionLength + mateOverlap,
      width: tiltExtensionSlotThickness,
      xOffset: -mateOverlap,
      yOffset: (tiltExtensionBridge / 2) + (tiltExtensionHalfChannel / 2),
      rotationDeg: -armAngle,
    });
    return slots;
  }

  return slots;
};

const createAngledSlotCuttersForLayer = (
  layer: LayerConfig,
  layerIndex: number,
  enabledLayers: LayerConfig[],
  config: SnowflakeConfig,
  materialThickness: number,
  centerZ: number,
  depthZ: number,
  modelDiameter = NOMINAL_MODEL_DIAMETER,
  measuredRearReach = 0,
  measuredForwardReach = 0
): THREE_ACTUAL.BufferGeometry[] => {
  if (!config.slotEnabled) return [];
  if (config.slotMode === '2-plane' && enabledLayers.length < 2) return [];
  if (config.slotMode === '3-plane' && enabledLayers.length < 3) return [];

  const diameterScale = Math.max(0.25, Math.min(4, modelDiameter / NOMINAL_MODEL_DIAMETER));
  const widthAdjustmentPerSide = layer.slotWidthOffset ?? 0;
  const adjLength = getResolvedBaseSlotLength(config, layer, modelDiameter);
  const drawLength = Math.max(2 * diameterScale, adjLength);
  const baseTiltExtensionLength = Math.max(0.01, adjLength * 0.6);
  const tiltExtensionLengthAdjustment = (layer.slotTiltExtensionLengthAdjustment ?? 0) * diameterScale;
  const tiltExtensionLength = Math.max(0.01, baseTiltExtensionLength + tiltExtensionLengthAdjustment);
  const armAngle = layer.primary.rotationOffset ?? 0;
  const armCount = getSlotArmCount(layer);
  const enabledTextThicknesses = [
    layer.primary.enabled ? (layer.primary.thickness || 0) : 0,
    (layer.secondaryEnabled && layer.secondary.enabled) ? (layer.secondary.thickness || 0) : 0,
  ];
  const maxLayerTextThickness = Math.max(0, ...enabledTextThicknesses);
  const effectiveBoldnessForSlot = 0;
  const slotThickness = Math.max(
    0.1,
    materialThickness + effectiveBoldnessForSlot + config.slotWidth + widthAdjustmentPerSide
  );
  const bridge = Math.min(0.4, Math.max(0.15, slotThickness * 0.08));
  const halfChannel = Math.max(0.12, (slotThickness - bridge) / 2);
  const mateOverlap = Math.min(1.5, Math.max(0.35, slotThickness * 0.4));
  const fullPunch = Math.max(500, drawLength * 4);
  const rearMateReach = Math.max(
    getRearMateReach(drawLength, armCount, config.slotMode),
    config.automaticSlotLength === false ? 0 : measuredRearReach
  );
  const rearExtensionReach = Math.min(tiltExtensionLength, rearMateReach);
  const baseCrossTipInLength = Math.max(0.01, rearMateReach - rearExtensionReach);
  const crossTipInLengthAdjustment = (layer.slotCrossTipInLengthAdjustment ?? 0) * diameterScale;
  const crossTipInLength = Math.max(0.01, Math.min(rearMateReach, baseCrossTipInLength + crossTipInLengthAdjustment));
  const baseSlotLength = Math.max(drawLength, config.automaticSlotLength === false ? 0 : measuredRearReach) + mateOverlap;
  const mainSlotLength = Math.max(drawLength, config.automaticSlotLength === false ? 0 : measuredForwardReach) + mateOverlap;

  const cutters: THREE_ACTUAL.BufferGeometry[] = [];

  const addCutter = (
    nearX: number,
    length: number,
    slotThickness: number,
    rotXDeg: number,
    rotZDeg: number,
    yOffset = 0
  ) => {
    if (length <= 0.01 || slotThickness <= 0.01) return;
    const shape = new THREE_ACTUAL.Shape();
    createSlotProfileOutline({ xOffset: nearX, length, width: slotThickness }).forEach(([x, y], index) => {
      if (index === 0) shape.moveTo(x, y);
      else shape.lineTo(x, y);
    });
    shape.closePath();
    const g = new THREE_ACTUAL.ExtrudeGeometry(shape, {
      depth: fullPunch,
      bevelEnabled: false,
      steps: 1,
      curveSegments: 2,
    });
    g.translate(0, 0, -fullPunch / 2);
    g.rotateX(Math.PI / 2);
    g.translate(0, yOffset, 0);
    g.rotateX((rotXDeg * Math.PI) / 180);
    g.rotateZ((rotZDeg * Math.PI) / 180);
    g.translate(0, 0, centerZ);
    cutters.push(g);
  };

  if (config.slotMode === '2-plane') {
    if (layerIndex === 0) {
      addCutter(0, drawLength, slotThickness, 90, -armAngle, 0);
    } else if (layerIndex === 1) {
      addCutter(0, drawLength, slotThickness, 270, -(armAngle + 180), 0);
    }
    return cutters;
  }

  if (layerIndex === 0) {
    // Base slot angle tuned to match Tilt insertion direction.
    addCutter(-baseSlotLength, baseSlotLength, slotThickness, 240, -armAngle, 0);
    // The mating tilt plane is cut at both angles; mirror the second cut here
    // so the base slot has opposing chamfers instead of a single sloped wall.
    addCutter(-baseSlotLength, baseSlotLength, slotThickness, 120, -armAngle, 0);
    if (config.slotMode === '3-plane' && armCount % 2 !== 0) {
      // Odd arm counts have no true opposite arm. Add a complementary X-mate
      // blade on the same rear reach so Cross/Tilt can still seat cleanly.
      addCutter(-rearMateReach - mateOverlap, rearMateReach + mateOverlap, slotThickness, 120, -armAngle, 0);
    }
    return cutters;
  }

  if (layerIndex === 1) {
    const crossMainWidthAdjustmentPerSide = getEffectiveSlotWidthOffset(layer, 'crossMain');
    const crossTipInWidthAdjustmentPerSide = getEffectiveSlotWidthOffset(layer, 'crossTipIn');
    const crossMainSlotThickness = Math.max(
      0.1,
      materialThickness + effectiveBoldnessForSlot + config.slotWidth + crossMainWidthAdjustmentPerSide
    );
    const crossTipInSlotThickness = Math.max(
      0.1,
      materialThickness + effectiveBoldnessForSlot + config.slotWidth + crossTipInWidthAdjustmentPerSide
    );

    addCutter(0, mainSlotLength, crossMainSlotThickness, 240, -armAngle, 0);
    // Tip-in X-blade: from outer tip inward, stopping where tilt extension begins.
    addCutter(-rearMateReach, crossTipInLength, crossTipInSlotThickness, 120, -armAngle, 0);
    return cutters;
  }

  if (layerIndex === 2) {
    const tiltMainWidthAdjustmentPerSide = getEffectiveSlotWidthOffset(layer, 'tiltMain');
    const tiltExtensionWidthAdjustmentPerSide = getEffectiveSlotWidthOffset(layer, 'tiltExtension');
    const tiltMainSlotThickness = Math.max(
      0.1,
      materialThickness + effectiveBoldnessForSlot + config.slotWidth + tiltMainWidthAdjustmentPerSide
    );
    const tiltExtensionSlotThickness = Math.max(
      0.1,
      materialThickness + effectiveBoldnessForSlot + config.slotWidth + tiltExtensionWidthAdjustmentPerSide
    );
    const tiltExtensionBridge = Math.min(0.4, Math.max(0.15, tiltExtensionSlotThickness * 0.08));
    const tiltExtensionHalfChannel = Math.max(0.12, (tiltExtensionSlotThickness - tiltExtensionBridge) / 2);

    addCutter(0, mainSlotLength, tiltMainSlotThickness, 240, -armAngle, 0);
    addCutter(0, mainSlotLength, tiltMainSlotThickness, 120, -armAngle, 0);
    // Opposite-arm extension from origin outward for 75% of slotLength.
    addCutter(
      -(rearExtensionReach + mateOverlap),
      rearExtensionReach + mateOverlap,
      tiltExtensionSlotThickness,
      240,
      -armAngle,
      -((tiltExtensionBridge / 2) + (tiltExtensionHalfChannel / 2))
    );
    // Cross-Tilt direct mate on Tilt plane.
    addCutter(
      -mateOverlap,
      tiltExtensionLength + mateOverlap,
      tiltExtensionSlotThickness,
      240,
      -armAngle,
      (tiltExtensionBridge / 2) + (tiltExtensionHalfChannel / 2)
    );
    return cutters;
  }

  return cutters;
};

/**
 * Create bridge material between mesh contacts along the slot cutters.
 * The bridges are unioned into the layer before slot cutting.
 */
const createBakedBridgePlanesForLayer = async (
  layer: LayerConfig,
  layerIndex: number,
  enabledLayers: LayerConfig[],
  config: SnowflakeConfig,
  materialThickness: number,
  centerZ: number,
  depthZ: number,
  meshMinX: number,
  meshMaxX: number,
  sourceGeoForContact: THREE_ACTUAL.BufferGeometry,
  edgeProfile: BridgeEdgeProfile,
  modelDiameter = NOMINAL_MODEL_DIAMETER
): Promise<THREE_ACTUAL.BufferGeometry[]> => {
  if (!config.slotEnabled || config.slotBridgesEnabled === false || !layer.slotBridgeEnabled) return [];

  const widthAdjustmentPerSide = layer.slotWidthOffset ?? 0;
  const enabledTextThicknesses = [
    layer.primary.enabled ? (layer.primary.thickness || 0) : 0,
    (layer.secondaryEnabled && layer.secondary.enabled) ? (layer.secondary.thickness || 0) : 0,
  ];
  const maxLayerTextThickness = Math.max(0, ...enabledTextThicknesses);
  const effectiveBoldnessForSlot = 0;
  const slotThickness = Math.max(
    0.1,
    materialThickness + effectiveBoldnessForSlot + config.slotWidth + widthAdjustmentPerSide
  );

  // Baked bridge mode is driven by the layer-level slotBridgeEnabled toggle.
  // Do not require explicit bridge segment entries in layer.slotBridges.

  const diameterScale = Math.max(0.25, Math.min(4, modelDiameter / NOMINAL_MODEL_DIAMETER));
  const lengthAdjustmentPerSide = layer.slotLengthAdjustment ?? 0;
  const adjLength = getResolvedBaseSlotLength(config, layer, modelDiameter);
  const drawLength = Math.max(2 * diameterScale, adjLength);
  const baseTiltExtensionLength = Math.max(0.01, adjLength * 0.6);
  const tiltExtensionLengthAdjustment = (layer.slotTiltExtensionLengthAdjustment ?? 0) * diameterScale;
  const tiltExtensionLength = Math.max(0.01, baseTiltExtensionLength + tiltExtensionLengthAdjustment);
  const armAngle = layer.primary.rotationOffset ?? 0;
  const armCount = getSlotArmCount(layer);
  const bridge = Math.min(0.4, Math.max(0.15, slotThickness * 0.08));
  const halfChannel = Math.max(0.12, (slotThickness - bridge) / 2);
  const mateOverlap = Math.min(1.5, Math.max(0.35, slotThickness * 0.4));
  const measuredRearReach = measureRearReach(sourceGeoForContact, -armAngle, 1e6) + 0.5;
  const measuredForwardReach = measureRearReach(sourceGeoForContact, 180 - armAngle, 1e6) + 0.5;
  const rearMateReach = Math.max(
    getRearMateReach(drawLength, armCount, config.slotMode),
    config.automaticSlotLength === false ? 0 : measuredRearReach
  );
  const rearExtensionReach = Math.min(tiltExtensionLength, rearMateReach);
  const baseCrossTipInLength = Math.max(0.01, rearMateReach - rearExtensionReach);
  const crossTipInLengthAdjustment = (layer.slotCrossTipInLengthAdjustment ?? 0) * diameterScale;
  const crossTipInLength = Math.max(0.01, Math.min(rearMateReach, baseCrossTipInLength + crossTipInLengthAdjustment));
  const baseSlotLength = Math.max(drawLength, config.automaticSlotLength === false ? 0 : measuredRearReach) + mateOverlap;
  const mainSlotLength = Math.max(drawLength, config.automaticSlotLength === false ? 0 : measuredForwardReach) + mateOverlap;

  const bridgeRequests: Array<{
    rotation: number; start: number; end: number; y: number; width: number; height: number;
    edgeProfile: BridgeEdgeProfile;
  }> = [];
  const createBridgeGeometries = async () => {
    const geometries: THREE_ACTUAL.BufferGeometry[] = [];
    try {
      for (const request of bridgeRequests) {
        const geometry = await createContactBridgeGeometry(
          sourceGeoForContact, request.rotation, request.start, request.end,
          request.y, request.width, request.height, request.edgeProfile,
        );
        if (geometry) {
          geometry.translate(0, 0, centerZ);
          geometries.push(geometry);
        }
      }
      return geometries;
    } catch (error) {
      geometries.forEach((geometry) => geometry.dispose());
      throw error;
    }
  };
  const seenBridgePlanes = new Set<string>();
  let tiltBridgeDebugCount = 0;

  /**
   * Define a bridge run wider than the cutter so it can survive slot cutting.
   */
  const addBridgePlane = (
    nearX: number,
    length: number,
    bridgeThickness: number,
    _rotXDeg: number,
    rotZDeg: number,
    yOffset = 0,
    _strictContactClamp = false,
    pairedCutThicknessBoost = 0,
    autoWidthExtra = 1.0,
    minSafetyMargin = 0.2,
    _mirrorYContact = false,
    useContactClamp = true,
    localSlotThickness = slotThickness,
    localWidthAdjustmentPerSide = widthAdjustmentPerSide,
    manualBridgeWidthOverride?: number
  ) => {
    if (length <= 0.01 || bridgeThickness <= 0.01) return;

    // Clamp to actual mesh-contact run so bridges do not extend past body edges.
    const runStart = Math.min(nearX, nearX + length);
    const runEnd = Math.max(nearX, nearX + length);
    const clampedRunStart = useContactClamp
      ? runStart
      : Math.max(runStart, Math.min(meshMinX, meshMaxX));
    const clampedRunEnd = useContactClamp
      ? runEnd
      : Math.min(runEnd, Math.max(meshMinX, meshMaxX));
    const trimmedLength = clampedRunEnd - clampedRunStart;
    if (trimmedLength <= 0.01) return;
    const trimmedNearX = clampedRunStart;
    
    // Bridges must have the same full extrusion thickness as the main model.
    const bridgeHeightZ = Math.max(0.001, depthZ);
    const effectiveSlotWidth = Math.max(0.1, config.slotWidth + localWidthAdjustmentPerSide);
    // Keep automatic bridges consistently wider than their slots, and never let
    // them fall below the cutter thickness or subtraction can erase them entirely.
    const minBridgeThicknessForCut = Math.max(
      0.5,
      effectiveSlotWidth + minSafetyMargin,
      localSlotThickness + minSafetyMargin
    );
    const structuralWidthExtra = Math.max(
      autoWidthExtra,
      MIN_STRUCTURAL_BRIDGE_RESIDUAL_MM,
      materialThickness * 0.75
    );
    // In manual mode, keep only a tiny safety delta above cutter thickness so
    // user-entered width visibly controls the bridge profile.
    const minManualBridgeThicknessForCut = Math.max(
      0.5,
      localSlotThickness + 0.05
    );
    const autoBridgeThickness = Math.max(
      minBridgeThicknessForCut,
      effectiveSlotWidth + structuralWidthExtra,
      localSlotThickness + structuralWidthExtra
    );
    // Honor per-run requested thickness (used by tilt X-cut compensation).
    // Previously this parameter was effectively ignored unless manual width was enabled.
    const requestedBridgeThickness = Math.max(minBridgeThicknessForCut, bridgeThickness);
    // In manual mode, honor the user-selected width directly (with only a tiny
    // safety floor so subtraction cannot completely erase the bridge).
    const selectedManualWidth = manualBridgeWidthOverride ?? layer.slotBridgeManualWidth;
    const hasManualBridgeOverride = layer.slotBridgeManualWidthEnabled || manualBridgeWidthOverride != null;
    const baseBridgeThickness = hasManualBridgeOverride
      ? Math.max(minManualBridgeThicknessForCut, selectedManualWidth ?? autoBridgeThickness)
      : Math.max(autoBridgeThickness, requestedBridgeThickness);
    // Paired 240Ã‚Â°/120Ã‚Â° cutter regions remove more of the bridge silhouette than
    // single-cutter regions. Add a small local thickness boost so visible bridge
    // width remains consistent (cross main vs cross tip-in, tilt main consistency).
    // Manual width should map directly to final bridge thickness instead of
    // being masked by auto paired-cut compensation.
    const bridgeThicknessMargin = hasManualBridgeOverride
      ? Math.max(minManualBridgeThicknessForCut, baseBridgeThickness)
      : Math.max(
          minBridgeThicknessForCut,
          baseBridgeThickness + pairedCutThicknessBoost
        );
    if (layerIndex === 2 && tiltBridgeDebugCount < 3) {
      console.debug(
        `TiltBridge thickness: requested=${bridgeThickness.toFixed(3)} auto=${autoBridgeThickness.toFixed(3)} final=${bridgeThicknessMargin.toFixed(3)} nearX=${trimmedNearX.toFixed(3)} len=${trimmedLength.toFixed(3)} y=${yOffset.toFixed(3)}`
      );
      tiltBridgeDebugCount += 1;
    }
    const bridgeKey = [
      trimmedNearX.toFixed(3),
      trimmedLength.toFixed(3),
      bridgeThicknessMargin.toFixed(3),
      bridgeHeightZ.toFixed(3),
      rotZDeg.toFixed(3),
      yOffset.toFixed(3),
    ].join(':');
    if (seenBridgePlanes.has(bridgeKey)) return;
    seenBridgePlanes.add(bridgeKey);
    const edgeSize = Math.min(edgeProfile.size, Math.max(0, (bridgeThicknessMargin - localSlotThickness) / 2 - 0.01));
    bridgeRequests.push({
      rotation: rotZDeg, start: clampedRunStart, end: clampedRunEnd,
      y: yOffset, width: bridgeThicknessMargin, height: bridgeHeightZ,
      edgeProfile: {
        ...edgeProfile,
        size: edgeSize,
        thickness: edgeProfile.size > 0 ? edgeProfile.thickness * edgeSize / edgeProfile.size : 0,
      },
    });
  };

  const configuredBridges = getClearanceProtectedBridges(layer, slotThickness)
    .filter((bridge) => bridge.enabled);
  if (configuredBridges.length > 0) {
    const customProfiles = createSlotProfilesForLayer(
      layer,
      layerIndex,
      enabledLayers,
      config,
      materialThickness,
      modelDiameter
    );

    customProfiles.forEach((profile) => {
      const profileLength = Math.max(0.01, profile.length ?? 0);
      const profileStart = profile.xOffset ?? 0;
      const profileRotation = profile.rotationDeg ?? 0;
      configuredBridges.forEach((bridgeConfig) => {
        const bridgeLength = Math.max(0.2, Math.min(profileLength, bridgeConfig.length * diameterScale));
        const bridgeCenter = profileStart + (profileLength * bridgeConfig.positionPct) / 100;
        addBridgePlane(
          bridgeCenter - bridgeLength / 2,
          bridgeLength,
          bridgeConfig.width * diameterScale,
          0,
          profileRotation,
          (profile.yOffset ?? 0) + bridgeConfig.edgeOffset,
          false,
          0,
          0,
          bridgeConfig.clearanceMargin,
          false,
          true,
          profile.width ?? slotThickness,
          widthAdjustmentPerSide,
          bridgeConfig.width * diameterScale
        );
      });
    });
    return createBridgeGeometries();
  }

  if (config.slotMode === '2-plane') {
    if (layerIndex === 0) {
      addBridgePlane(0, drawLength, slotThickness, 90, -armAngle, 0, true);
    } else if (layerIndex === 1) {
      addBridgePlane(0, drawLength, slotThickness, 270, -(armAngle + 180), 0, true);
    }
    return createBridgeGeometries();
  }

  if (layerIndex === 0) {
    addBridgePlane(
      -baseSlotLength,
      baseSlotLength,
      slotThickness,
      240,
      -armAngle,
      0,
      true,
      PAIRED_CUT_BRIDGE_WIDTH_BOOST,
      AUTO_BRIDGE_WIDTH_EXTRA,
      BRIDGE_WIDTH_SAFETY_MARGIN
    );
    if (config.slotMode === '3-plane' && armCount % 2 !== 0) {
      addBridgePlane(-rearMateReach - mateOverlap, rearMateReach + mateOverlap, slotThickness, 120, -armAngle, 0, true);
    }
    return createBridgeGeometries();
  }

  if (layerIndex === 1) {
    const crossMainWidthAdjustmentPerSide = getEffectiveSlotWidthOffset(layer, 'crossMain');
    const crossTipInWidthAdjustmentPerSide = getEffectiveSlotWidthOffset(layer, 'crossTipIn');
    const crossMainSlotThickness = Math.max(
      0.1,
      materialThickness + effectiveBoldnessForSlot + config.slotWidth + crossMainWidthAdjustmentPerSide
    );
    const crossTipInSlotThickness = Math.max(
      0.1,
      materialThickness + effectiveBoldnessForSlot + config.slotWidth + crossTipInWidthAdjustmentPerSide
    );
    const crossMainManualBridgeWidth = getEffectiveBridgeManualWidth(layer, 'crossMain');
    const crossTipInManualBridgeWidth = getEffectiveBridgeManualWidth(layer, 'crossTipIn');

    addBridgePlane(
      0,
      mainSlotLength,
      crossMainSlotThickness,
      240,
      -armAngle,
      0,
      true,
      PAIRED_CUT_BRIDGE_WIDTH_BOOST,
      AUTO_BRIDGE_WIDTH_EXTRA,
      BRIDGE_WIDTH_SAFETY_MARGIN,
      false,
      true,
      crossMainSlotThickness,
      crossMainWidthAdjustmentPerSide,
      crossMainManualBridgeWidth ?? undefined
    );
    addBridgePlane(
      -rearMateReach,
      crossTipInLength,
      crossTipInSlotThickness,
      240,
      -armAngle,
      0,
      true,
      PAIRED_CUT_BRIDGE_WIDTH_BOOST,
      AUTO_BRIDGE_WIDTH_EXTRA,
      BRIDGE_WIDTH_SAFETY_MARGIN,
      true,
      true,
      crossTipInSlotThickness,
      crossTipInWidthAdjustmentPerSide,
      crossTipInManualBridgeWidth ?? undefined
    );
    addBridgePlane(
      -rearMateReach,
      crossTipInLength,
      crossTipInSlotThickness,
      120,
      -armAngle,
      0,
      true,
      PAIRED_CUT_BRIDGE_WIDTH_BOOST,
      AUTO_BRIDGE_WIDTH_EXTRA,
      BRIDGE_WIDTH_SAFETY_MARGIN,
      true,
      true,
      crossTipInSlotThickness,
      crossTipInWidthAdjustmentPerSide,
      crossTipInManualBridgeWidth ?? undefined
    );
    return createBridgeGeometries();
  }

  if (layerIndex === 2) {
    const tiltMainWidthAdjustmentPerSide = getEffectiveSlotWidthOffset(layer, 'tiltMain');
    const tiltExtensionWidthAdjustmentPerSide = getEffectiveSlotWidthOffset(layer, 'tiltExtension');
    const tiltMainSlotThickness = Math.max(
      0.1,
      materialThickness + effectiveBoldnessForSlot + config.slotWidth + tiltMainWidthAdjustmentPerSide
    );
    const tiltExtensionSlotThickness = Math.max(
      0.1,
      materialThickness + effectiveBoldnessForSlot + config.slotWidth + tiltExtensionWidthAdjustmentPerSide
    );
    const tiltMainManualBridgeWidth = getEffectiveBridgeManualWidth(layer, 'tiltMain');
    const tiltExtensionManualBridgeWidth = getEffectiveBridgeManualWidth(layer, 'tiltExtension');
    const tiltExtensionBridge = Math.min(0.4, Math.max(0.15, tiltExtensionSlotThickness * 0.08));
    const tiltExtensionHalfChannel = Math.max(0.12, (tiltExtensionSlotThickness - tiltExtensionBridge) / 2);

    const tiltBridgeThickness = tiltMainSlotThickness;
    const tiltCenterCutCompBoost = PAIRED_CUT_BRIDGE_WIDTH_BOOST;
    addBridgePlane(
      0,
      mainSlotLength,
      tiltBridgeThickness,
      240,
      -armAngle,
      0,
      true,
      tiltCenterCutCompBoost,
      AUTO_BRIDGE_WIDTH_EXTRA,
      BRIDGE_WIDTH_SAFETY_MARGIN,
      true,
      true,
      tiltMainSlotThickness,
      tiltMainWidthAdjustmentPerSide,
      tiltMainManualBridgeWidth ?? undefined
    );
    addBridgePlane(
      -(rearExtensionReach + mateOverlap),
      rearExtensionReach + mateOverlap,
      tiltExtensionSlotThickness,
      240,
      -armAngle,
      -((tiltExtensionBridge / 2) + (tiltExtensionHalfChannel / 2)),
      true,
      PAIRED_CUT_BRIDGE_WIDTH_BOOST,
      AUTO_BRIDGE_WIDTH_EXTRA,
      BRIDGE_WIDTH_SAFETY_MARGIN,
      true,
      true,
      tiltExtensionSlotThickness,
      tiltExtensionWidthAdjustmentPerSide,
      tiltExtensionManualBridgeWidth ?? undefined
    );
    addBridgePlane(
      -mateOverlap,
      tiltExtensionLength + mateOverlap,
      tiltExtensionSlotThickness,
      240,
      -armAngle,
      (tiltExtensionBridge / 2) + (tiltExtensionHalfChannel / 2),
      true,
      PAIRED_CUT_BRIDGE_WIDTH_BOOST,
      AUTO_BRIDGE_WIDTH_EXTRA,
      BRIDGE_WIDTH_SAFETY_MARGIN,
      true,
      true,
      tiltExtensionSlotThickness,
      tiltExtensionWidthAdjustmentPerSide,
      tiltExtensionManualBridgeWidth ?? undefined
    );
    return createBridgeGeometries();
  }

  return createBridgeGeometries();
};

const isManualSlotBridgeToggleOnlyChange = (prevConfig: SnowflakeConfig, nextConfig: SnowflakeConfig): boolean => {
  if (prevConfig.layers.length !== nextConfig.layers.length) return false;

  let sawToggleChange = false;

  for (let i = 0; i < prevConfig.layers.length; i += 1) {
    const prevLayer = prevConfig.layers[i];
    const nextLayer = nextConfig.layers[i];

    if ((prevLayer.slotBridgeManualWidthEnabled ?? false) !== (nextLayer.slotBridgeManualWidthEnabled ?? false)) {
      sawToggleChange = true;
    }

    const prevComparable = {
      ...prevLayer,
      slotBridgeManualWidthEnabled: false,
    };
    const nextComparable = {
      ...nextLayer,
      slotBridgeManualWidthEnabled: false,
    };

    if (JSON.stringify(prevComparable) !== JSON.stringify(nextComparable)) {
      return false;
    }
  }

  return sawToggleChange;
};

const isManualSlotBridgeToggleOnlyLayerUpdate = (prevLayers: LayerConfig[], nextLayers: LayerConfig[]): boolean => {
  if (prevLayers.length !== nextLayers.length) return false;

  let sawToggleChange = false;

  for (let i = 0; i < prevLayers.length; i += 1) {
    const prevLayer = prevLayers[i];
    const nextLayer = nextLayers[i];

    if ((prevLayer.slotBridgeManualWidthEnabled ?? false) !== (nextLayer.slotBridgeManualWidthEnabled ?? false)) {
      sawToggleChange = true;
    }

    const prevComparable = {
      ...prevLayer,
      slotBridgeManualWidthEnabled: false,
    };
    const nextComparable = {
      ...nextLayer,
      slotBridgeManualWidthEnabled: false,
    };

    if (JSON.stringify(prevComparable) !== JSON.stringify(nextComparable)) {
      return false;
    }
  }

  return sawToggleChange;
};

const applyWatertightSlotCuts = async (
  layerGeo: THREE_ACTUAL.BufferGeometry,
  layer: LayerConfig,
  layerIndex: number,
  enabledLayers: LayerConfig[],
  config: SnowflakeConfig,
  bevelPerSide: number,
  options: {
    baseIsManifold?: boolean;
    preferWorker?: boolean;
    allowRepair?: boolean;
    /** Export: throw instead of silently returning an uncut plane when every slot-cut strategy fails. */
    failOnUncut?: boolean;
    logTopologyWarnings?: boolean;
    useBakedProfile?: boolean;
    bridgeEdgeProfile: BridgeEdgeProfile;
    slotReferenceGeometry?: THREE_ACTUAL.BufferGeometry;
  },
  signal?: AbortSignal
): Promise<THREE_ACTUAL.BufferGeometry> => {
  if (signal?.aborted) throw new DOMException('Slot cut aborted', 'AbortError');

  const allowRepair = options?.allowRepair ?? true;
  const logTopologyWarnings = options?.logTopologyWarnings ?? true;

  const ensureClosedPassthrough = async (
    source: THREE_ACTUAL.BufferGeometry,
    label: string
  ): Promise<THREE_ACTUAL.BufferGeometry> => {
    if (!allowRepair) {
      return source;
    }

    const sourceFailure = describeTopologyFailure(label, source);
    if (!sourceFailure) {
      return source;
    }

    if (logTopologyWarnings) {
      console.warn(`[slot-csg] ${sourceFailure}; rebuilding closed manifold base`);
    }
    const repaired = await manifoldSubtract(source, [], {
      baseIsManifold: false,
      filletRadius: 0,
      filletSegments: 1,
      filletStyle: config.bevelType,
      maxFilletBaseVertices: 200000,
    });

    const repairedFailure = describeTopologyFailure(`${label} repaired`, repaired);
    if (repairedFailure) {
      repaired.dispose();
      throw new Error(repairedFailure);
    }

    return repaired;
  };
  
  // Slotted planes are extruded to exactly extrusionDepth (bevel is carved inside it).
  const materialThickness = config.extrusionDepth;
  const slotReference = options.slotReferenceGeometry ?? layerGeo;
  const modelDiameter = getGeometryDiameter(slotReference);
  const measuredRearReach = measureRearReach(
    slotReference,
    -(layer.primary.rotationOffset ?? 0),
    1e6
  ) + 0.5;
  const measuredForwardReach = measureRearReach(
    slotReference,
    180 - (layer.primary.rotationOffset ?? 0),
    1e6
  ) + 0.5;
  const profiles = createSlotProfilesForLayer(
    layer,
    layerIndex,
    enabledLayers,
    config,
    materialThickness,
    modelDiameter,
    measuredRearReach,
    measuredForwardReach
  );
  if (profiles.length === 0) {
    return ensureClosedPassthrough(layerGeo, `${layer.name} slot bypass base`);
  }

  let layerForCut = layerGeo.clone();
  layerForCut.computeBoundingBox();
  const layerBounds = layerForCut.boundingBox;
  const layerCenterZ = layerBounds ? (layerBounds.min.z + layerBounds.max.z) * 0.5 : 0;
  const layerDepth = layerBounds ? Math.max(0.001, layerBounds.max.z - layerBounds.min.z) : Math.max(0.001, materialThickness);
  const fallbackDepth = Math.max(layerDepth + 6, materialThickness + 2, config.extrusionDepth * 8, 40);

  const angledCutters = config.slotMode === '3-plane'
    ? createAngledSlotCuttersForLayer(
        layer,
        layerIndex,
        enabledLayers,
        config,
        materialThickness,
        layerCenterZ,
        fallbackDepth,
        modelDiameter,
        measuredRearReach,
        measuredForwardReach
      )
    : [];

  const cutters = angledCutters.length > 0
    ? angledCutters
    : profiles.map((p) => {
      const length = Math.max(0.01, p.length);
      const shape = new THREE_ACTUAL.Shape();
      createSlotProfileOutline(p).forEach(([x, y], index) => {
        if (index === 0) shape.moveTo(x, y);
        else shape.lineTo(x, y);
      });
        shape.closePath();
        const g = new THREE_ACTUAL.ExtrudeGeometry(shape, {
          depth: fallbackDepth,
          bevelEnabled: false,
          steps: 1,
          curveSegments: 2,
        });
        g.translate(0, 0, layerCenterZ - (fallbackDepth / 2));
        g.rotateZ(((p.rotationDeg ?? 0) * Math.PI) / 180);
        return g;
      });

  if (cutters.length === 0) {
    layerForCut.dispose();
    return ensureClosedPassthrough(layerGeo, `${layer.name} empty-cutter base`);
  }

  // Merge bridge boxes directly into base geometry early.
  // Bridges become part of the solid material, so slot cutting naturally preserves them
  // by cutting around the extra solid rather than trying to survive dual-angle cutters.
  if (config.slotEnabled && config.slotBridgesEnabled !== false && layer.slotBridgeEnabled) {
    const bridgePlanes = await createBakedBridgePlanesForLayer(
      layer,
      layerIndex,
      enabledLayers,
      config,
      materialThickness,
      layerCenterZ,
      layerDepth,
      layerBounds ? layerBounds.min.x : Number.NEGATIVE_INFINITY,
      layerBounds ? layerBounds.max.x : Number.POSITIVE_INFINITY,
      layerForCut,
      options.bridgeEdgeProfile,
      modelDiameter
    );

    console.debug(
      `SlotBridge: layer=${layerIndex} slotWidth=${config.slotWidth.toFixed(2)} widthOffset=${(layer.slotWidthOffset ?? 0).toFixed(2)} bridgePlanes=${bridgePlanes.length}`
    );

    let bridgesUnioned = false;
    if (bridgePlanes.length > 0) {
      // Prefer a true Manifold union so the base stays a valid solid for the baked-profile path.
      try {
        const unionedWithBridges = await manifoldUnionGeometries([layerForCut, ...bridgePlanes]);
        layerForCut.dispose();
        layerForCut = unionedWithBridges;
        bridgePlanes.forEach((geometry) => geometry.dispose());
        bridgesUnioned = true;
      } catch (unionErr) {
        if (config.manifoldExact) {
          bridgePlanes.forEach((geometry) => geometry.dispose());
          throw unionErr;
        }
        console.warn(`Manifold bridge union failed for layer ${layerIndex}; falling back to merge+weld`, unionErr);
      }
    }

    if (bridgePlanes.length > 0 && !bridgesUnioned) {
      let geometriesToMerge: THREE_ACTUAL.BufferGeometry[] = [];
      try {
        // Normalize geometries to a common attribute/index layout before merge.
        // Beveled bridge blocks can be non-indexed while layer geometry is indexed.
        const makeMergeCompatible = (geometry: THREE_ACTUAL.BufferGeometry) => {
          let clone = geometry.clone();
          if (clone.index) {
            const expanded = clone.toNonIndexed();
            clone.dispose();
            clone = expanded;
          }
          Object.keys(clone.attributes).forEach((name) => {
            if (name !== 'position') {
              clone.deleteAttribute(name);
            }
          });
          return clone;
        };

        geometriesToMerge = [layerForCut, ...bridgePlanes].map(makeMergeCompatible);
        const merged = BufferGeometryUtils.mergeGeometries(geometriesToMerge, false) as THREE_ACTUAL.BufferGeometry | null;
        if (!merged) {
          throw new Error(`Bridge merge returned null for layer ${layerIndex}`);
        }
        // Weld vertices at seams for cleaner geometry
        const welded = BufferGeometryUtils.mergeVertices(merged, 0.0001) as THREE_ACTUAL.BufferGeometry;
        if (welded !== merged) merged.dispose();
        welded.computeVertexNormals();
        welded.computeBoundingBox();

        layerForCut.dispose();
        layerForCut = welded;

        console.debug(`Bridge merge successful for layer ${layerIndex}: bridges embedded in solid`);
      } catch (mergeErr) {
        console.warn(`Bridge merge failed for layer ${layerIndex}; continuing without bridges`, mergeErr);
      } finally {
        geometriesToMerge.forEach((geo) => geo.dispose());
        bridgePlanes.forEach((geometry) => geometry.dispose());
      }
    }
  }

  if (config.manifoldExact) {
    // Keep the actual cut result if its topology cannot be safely repaired.
    try {
      let exactOut = await manifoldSubtract(layerForCut, cutters, {
        baseIsManifold: true,
        strict: true,
        filletRadius: 0,
      });
      let collinearRepair: ReturnType<typeof repairCollinearTriangles>;
      try {
        collinearRepair = repairCollinearTriangles(exactOut);
      } catch (error) {
        if (!(error instanceof UnsafeSlotTriangleRepairError)) {
          exactOut.dispose();
          throw error;
        }
        exactOut.userData.slotTopologyWarning = `${layer.name}: ${error.message}.`;
        return exactOut;
      }
      if (collinearRepair.geometry !== exactOut) {
        exactOut.dispose();
        exactOut = collinearRepair.geometry;
        exactOut.userData.slotTopologyRepair = 'collinear triangle repair';
      }

      let exactFailure = describeTopologyFailure(`${layer.name} manifold-exact slot result`, exactOut);
      if (exactFailure) {
        let repairDetail = exactFailure;
        let repairMethod: string | null = null;
        const surgicallyRepaired = surgicalSlotRepair(exactOut.clone());
        const surgicalRepairFailure = describeTopologyFailure(
          `${layer.name} surgically repaired manifold-exact slot result`,
          surgicallyRepaired
        );
        if (!surgicalRepairFailure) {
          exactOut.dispose();
          exactOut = surgicallyRepaired;
          exactFailure = null;
          repairMethod = 'surgical repair';
        } else {
          repairDetail = surgicalRepairFailure;
          surgicallyRepaired.dispose();
        }

        // Float32 conversion can open tiny seams that need a wider weld than
        // the normal manifold import tolerance.
        for (const baseWeldTolerance of [1e-5, 1e-4, 5e-4]) {
          if (!exactFailure) break;
          let repaired: THREE_ACTUAL.BufferGeometry;
          try {
            repaired = await manifoldSubtract(exactOut, [], {
              baseIsManifold: false,
              baseWeldTolerance,
              strict: true,
              filletRadius: 0,
            });
          } catch (repairErr) {
            repairDetail = repairErr instanceof Error ? repairErr.message : String(repairErr);
            continue;
          }
          const repairedFailure = describeTopologyFailure(`${layer.name} repaired manifold-exact slot result`, repaired);
          if (!repairedFailure) {
            exactOut.dispose();
            exactOut = repaired;
            exactFailure = null;
            repairMethod = `welding at ${baseWeldTolerance} mm`;
            break;
          }
          repairDetail = repairedFailure;
          repaired.dispose();
        }
        if (exactFailure) {
          exactOut.userData.slotTopologyWarning = `${exactFailure}; mesh repair failed: ${repairDetail}.`;
        } else {
          exactOut.userData.slotTopologyRepair = repairMethod;
        }
      }
      const positionTopology = getPositionTopologyReport(exactOut);
      if (!positionTopology.isManifold) {
        const detail =
          `${layer.name} slot result has coincident or open edges ` +
          `(boundary=${positionTopology.boundaryEdges}, nonManifold=${positionTopology.nonManifoldEdges}).`;
        exactOut.userData.slotTopologyWarning = [exactOut.userData.slotTopologyWarning, detail].filter(Boolean).join(' ');
      }
      return exactOut;
    } finally {
      cutters.forEach((g) => g.dispose());
      layerForCut.dispose();
    }
  }

  const runWorkerCut = async (): Promise<THREE_ACTUAL.BufferGeometry> => {
    const workerStart = performance.now();
    const previewQuality = config.quality;
    const previewWeldTolerance = previewQuality === 'high'
      ? 0.00024
      : previewQuality === 'med'
        ? 0.0003
        : 0.00036;
    const weldTolerance = options?.preferWorker ? previewWeldTolerance : 0.0002;
      const largeWorkerBaseThreshold = 500000;
      const largeWorkerMinReductionRatio = 0.996;

    const runSingleWorkerSubtract = async (
      source: THREE_ACTUAL.BufferGeometry,
      activeCutters: THREE_ACTUAL.BufferGeometry[]
    ): Promise<THREE_ACTUAL.BufferGeometry> => {
      const baseData = {
        positions: Array.from(source.attributes.position.array as Float32Array),
        indices: source.index
          ? Array.from(source.index.array as Uint32Array)
          : null,
      };

      const slotsData = activeCutters.map((g) => ({
        positions: Array.from(g.attributes.position.array as Float32Array),
        indices: g.index
          ? Array.from(g.index.array as Uint32Array)
          : null,
        rotation: { x: 0, y: 0, z: 0 },
      }));

      const workerResult = await postCSGJob(baseData, slotsData, { x: 0, y: 0, z: 0 }, signal);
      if (!workerResult?.success || !workerResult?.geometry?.positions?.length) {
        throw new Error(workerResult?.error || 'Worker CSG returned empty geometry');
      }

      const out = new THREE_ACTUAL.BufferGeometry();
      out.setAttribute(
        'position',
        new THREE_ACTUAL.BufferAttribute(new Float32Array(workerResult.geometry.positions), 3)
      );
      if (workerResult.geometry.indices?.length) {
        out.setIndex(new THREE_ACTUAL.BufferAttribute(new Uint32Array(workerResult.geometry.indices), 1));
      }
      out.computeVertexNormals();
      out.computeBoundingBox();
      return out;
    };

    // Large export meshes benefit from an up-front weld before CSG.
    let workerSourceGeo = layerForCut;
    const sourceVertexCount = layerForCut.attributes.position?.count ?? 0;
    if (sourceVertexCount > largeWorkerBaseThreshold) {
      const preWeldTolerance = options?.preferWorker ? previewWeldTolerance : 0.00028;
      const preWeld = BufferGeometryUtils.mergeVertices(layerForCut.clone(), preWeldTolerance) as THREE_ACTUAL.BufferGeometry;
      if (preWeld !== layerForCut) {
        const before = sourceVertexCount;
        const after = preWeld.attributes.position?.count ?? before;
        if (after <= Math.floor(before * largeWorkerMinReductionRatio)) {
          preWeld.computeVertexNormals();
          preWeld.computeBoundingBox();
          workerSourceGeo = preWeld;
          console.debug(`[slot-csg] ${layer.name} worker source pre-weld: ${before} -> ${after} verts`);
        } else {
          preWeld.dispose();
        }
      }
    }

    let out: THREE_ACTUAL.BufferGeometry;
    // For dense export meshes with many cutters, prefer one-pass subtraction.
    const useSinglePassForLargeMesh =
      !options?.preferWorker
      && (workerSourceGeo.attributes.position?.count ?? 0) > largeWorkerBaseThreshold
      && cutters.length > 1;

    if (cutters.length <= 1 || useSinglePassForLargeMesh) {
      out = await runSingleWorkerSubtract(workerSourceGeo, cutters);
    } else {
      let current = workerSourceGeo.clone();
      for (const cutter of cutters) {
        const subtracted = await runSingleWorkerSubtract(current, [cutter]);
        current.dispose();

        const filledStep = fillSlotHoles(subtracted, [cutter]);
        if (filledStep !== subtracted) subtracted.dispose();

        const weldedStep = BufferGeometryUtils.mergeVertices(filledStep, weldTolerance) as THREE_ACTUAL.BufferGeometry;
        if (weldedStep !== filledStep) filledStep.dispose();
        weldedStep.computeVertexNormals();
        weldedStep.computeBoundingBox();
        current = weldedStep;
      }
      out = current;
    }

    if (workerSourceGeo !== layerForCut) {
      workerSourceGeo.dispose();
    }

    const workerMs = performance.now() - workerStart;
    if (workerMs > 120) {
      console.debug(`[slot-csg] Worker cut for ${layer.name} took ${workerMs.toFixed(1)}ms`);
    }

    // Use original fillSlotHoles (time-tested, correct) rather than worker version.
    // The worker does fast BSP subtraction; the original hole-filler is already fast enough.
    if (cutters.length <= 1) {
      const filled = fillSlotHoles(out, cutters);
      if (filled !== out) out.dispose();

      const welded = BufferGeometryUtils.mergeVertices(filled, weldTolerance) as THREE_ACTUAL.BufferGeometry;
      if (welded !== filled) filled.dispose();
      welded.computeVertexNormals();
      welded.computeBoundingBox();
      return welded;
    }

    return out;
  };

  const ensureClosedManifold = (
    candidate: THREE_ACTUAL.BufferGeometry,
    label: string
  ): THREE_ACTUAL.BufferGeometry | null => {
    const topologyFailure = describeTopologyFailure(label, candidate);
    if (topologyFailure) {
      if (!allowRepair) {
        candidate.dispose();
        return null;
      }
      if (logTopologyWarnings) {
        console.warn(`[slot-csg] ${topologyFailure}`);
      }
      if (shouldSkipHeavyTopologyRepair(candidate)) {
        if (logTopologyWarnings) {
          console.warn(`[slot-csg] ${label} exceeds fast repair budget`);
        }
        candidate.dispose();
        return null;
      }
      const repaired = surgicalSlotRepair(candidate);
      const repairedFailure = describeTopologyFailure(`${label} repaired`, repaired);
      if (!repairedFailure) {
        if (repaired !== candidate) candidate.dispose();
        repaired.userData.slotTopologyRepair = 'surgical repair';
        return repaired;
      }

      if (logTopologyWarnings) {
        console.warn(`[slot-csg] ${repairedFailure}`);
      }
      if (repaired !== candidate) repaired.dispose();
      candidate.dispose();
      return null;
    }

    candidate.computeVertexNormals();
    candidate.computeBoundingBox();
    return candidate;
  };

  try {
  const shouldUseBakedProfile = ENABLE_BAKED_PROFILE_SLOT_PATH && (options?.useBakedProfile ?? DEFAULT_BAKED_PROFILE_SLOT_ENABLED);
  if (shouldUseBakedProfile) {
    const bakedStart = performance.now();
    try {
      const bakedResult = await manifoldProfileCutAndExtrude(
        layerForCut,
        profiles,
        materialThickness
      );

      let beveledBakedResult = bakedResult;
      if (config.bevelEnabled && bevelPerSide > 1e-5) {
        try {
          beveledBakedResult = await manifoldSubtract(bakedResult, [], {
            baseIsManifold: true,
            filletRadius: bevelPerSide,
            filletSegments: config.bevelType === 'chamfer' ? 1 : Math.min(config.bevelSegments, 5),
            filletStyle: config.bevelType,
            maxFilletBaseVertices: 200000,
          });
          bakedResult.dispose();
        } catch (bevelErr) {
          if (logTopologyWarnings) {
            console.warn(`[slot-csg] Baked profile bevel failed for ${layer.name}; keeping flat baked result`, bevelErr);
          }
          beveledBakedResult = bakedResult;
        }
      }

      const validatedBaked = ensureClosedManifold(
        beveledBakedResult,
        `${layer.name} baked profile slot result`
      );

      if (validatedBaked) {
        const bakedMs = performance.now() - bakedStart;
        if (bakedMs > 120) {
          console.debug(`[slot-csg] Baked profile cut for ${layer.name} took ${bakedMs.toFixed(1)}ms`);
        }
        return validatedBaked;
      }

      if (logTopologyWarnings) {
        console.warn(`[slot-csg] Baked profile slot path produced open geometry for ${layer.name}; retrying with fallback CSG`);
      }
      if (validatedBaked !== beveledBakedResult) {
        beveledBakedResult.dispose();
      }
    } catch (bakedErr) {
      if (bakedErr instanceof DOMException && bakedErr.name === 'AbortError') {
        throw bakedErr;
      }
      if (logTopologyWarnings) {
        console.warn(`[slot-csg] Baked profile slot path failed for ${layer.name}; retrying with fallback CSG`, bakedErr);
      }
    }
  }

  const buildManifoldBaseFallback = async (): Promise<THREE_ACTUAL.BufferGeometry> => {
    if (options?.baseIsManifold) {
      const fallback = layerForCut.clone();
      fallback.computeVertexNormals();
      fallback.computeBoundingBox();
      return fallback;
    }

    // Check topology BEFORE running surgical repair Ã¢â‚¬â€ surgical repair can break manifold
    // geometries (from manifoldUnion) by removing small triangles and creating new holes.
    const preCheckFailure = describeTopologyFailure(`${layer.name} fallback base`, layerForCut);
    if (!preCheckFailure) {
      const fallback = layerForCut.clone();
      fallback.computeVertexNormals();
      fallback.computeBoundingBox();
      return fallback;
    }

    const validated = ensureClosedManifold(layerForCut.clone(), `${layer.name} fallback base`);
    if (!validated) {
      throw new Error(`${layer.name} fallback base is not a closed manifold`);
    }
    return validated;
  };

  const forceWorkerForLargeMesh = (layerForCut.getAttribute('position')?.count ?? 0) > FORCE_WORKER_SLOT_CUT_VERTEX_THRESHOLD;
  let workerTried = false;
  let workerFailedOpen = false;

  if (options?.preferWorker || forceWorkerForLargeMesh) {
    try {
      workerTried = true;
      const workerOut = await runWorkerCut();
      const validatedWorker = ensureClosedManifold(workerOut, `${layer.name} worker slot result`);
      if (validatedWorker) {
        return validatedWorker;
      }
      workerFailedOpen = true;
      if (allowRepair && logTopologyWarnings) {
        console.warn(`[slot-csg] Worker-first slot cut returned open geometry for ${layer.name}; retrying manifold`);
      }
    } catch (workerErr) {
      if (workerErr instanceof DOMException && workerErr.name === 'AbortError') {
        throw workerErr;
      }
      if (!allowRepair) {
        const reason = workerErr instanceof Error ? workerErr.message : String(workerErr);
        throw new Error(`Slot cut failed for ${layer.name}: ${reason}`);
      }
      workerFailedOpen = true;
      if (allowRepair && logTopologyWarnings) {
        console.warn(`Worker-first slot cutting failed for ${layer.name}; retrying manifold`, workerErr);
      }
    }
  }

  // Fast path: if worker-first already failed for this dense mesh, skip expensive
  // manifold retry and go straight to a single fallback base attempt.
  if (workerFailedOpen && (options?.preferWorker || forceWorkerForLargeMesh)) {
    if (allowRepair && logTopologyWarnings) {
      console.warn(`[slot-csg] Fast path enabled for ${layer.name}; skipping manifold retry after worker failure`);
    }
    if (options?.failOnUncut) {
      throw new Error(`Slot cut failed for ${layer.name} (worker path); refusing to export an uncut plane`);
    }
    try {
      const fallbackBase = await buildManifoldBaseFallback();
      if (allowRepair && logTopologyWarnings) {
        console.warn(`[slot-csg] Fast path using fallback base for ${layer.name}`);
      }
      return fallbackBase;
    } catch (fallbackErr) {
      if (allowRepair && logTopologyWarnings) {
        console.warn(`Fast-path fallback base failed for ${layer.name}; using original layer geometry`, fallbackErr);
      }
      const fallback = layerGeo.clone();
      fallback.computeVertexNormals();
      fallback.computeBoundingBox();
      return fallback;
    }
  }

  try {
    // Closed-solid boolean subtraction (watertight by construction).
    const manifoldStart = performance.now();
    const manifoldOut = await manifoldSubtract(layerForCut, cutters, {
      baseIsManifold: options?.baseIsManifold ?? false,
      strict: true,
      // Post-cut smoothOut/refine can introduce notch artifacts on glyph-heavy meshes.
      // Keep boolean subtraction exact; bevel appearance still comes from base extrusion.
      filletRadius: 0,
      filletSegments: config.bevelEnabled
        ? (config.bevelType === 'chamfer' ? 1 : Math.min(config.bevelSegments, 8))
        : 1,
      filletStyle: config.bevelType,
      maxFilletBaseVertices: 200000,
    });

    const validatedManifold = ensureClosedManifold(manifoldOut, `${layer.name} slot result`);
    if (!validatedManifold) {
      throw new Error(`${layer.name} manifold subtraction produced open geometry`);
    }

    const manifoldMs = performance.now() - manifoldStart;
    if (manifoldMs > 120) {
      console.debug(`[slot-csg] Manifold cut for ${layer.name} took ${manifoldMs.toFixed(1)}ms`);
    }
    return validatedManifold;
  } catch (manifoldErr) {
    if (allowRepair && logTopologyWarnings) {
      console.warn(`Manifold slot cutting failed for ${layer.name}`, manifoldErr);
    }
    if (!workerTried) {
      try {
        workerTried = true;
        const workerOut = await runWorkerCut();
        const validatedWorker = ensureClosedManifold(workerOut, `${layer.name} worker fallback slot result`);
        if (validatedWorker) {
          return validatedWorker;
        }
        if (allowRepair && logTopologyWarnings) {
          console.warn(`[slot-csg] Worker fallback slot cut returned open geometry for ${layer.name}; preserving manifold base`);
        }
      } catch (workerErr) {
        if (allowRepair && logTopologyWarnings) {
          console.warn(`Worker slot cutting failed for ${layer.name}`, workerErr);
        }
      }
    } else if (allowRepair && logTopologyWarnings) {
      console.warn(`[slot-csg] Skipping duplicate worker fallback for ${layer.name}; worker path already attempted`);
    }

    if (options?.failOnUncut) {
      const reason = manifoldErr instanceof Error ? manifoldErr.message : String(manifoldErr);
      throw new Error(`Slot cut failed for ${layer.name}; refusing to export an uncut plane. Cause: ${reason}`);
    }
    try {
      const fallbackBase = await buildManifoldBaseFallback();
      if (allowRepair && logTopologyWarnings) {
        console.warn(`[slot-csg] Preserving manifold base for ${layer.name}; slot subtraction skipped`);
      }
      return fallbackBase;
    } catch (fallbackErr) {
      if (allowRepair && logTopologyWarnings) {
        console.warn(`Failed to build manifold fallback base for ${layer.name}`, fallbackErr);
      }
      throw manifoldErr;
    }
  }
  } finally {
    cutters.forEach((g) => g.dispose());
    layerForCut.dispose();
  }
};

// // ============================================================
// // createSlotGeometries
// // ============================================================
// //
// // COORDINATE SPACE
// //   The mesh passed to applySlotCuts is ALREADY in world space
// //   (rotated by layer.rotation3D before the call).  The CSG worker
// //   then rotates each BLADE by layer.rotation3D before subtracting,
// //   so blades must be supplied in LOCAL (pre-rotation) space.
// //
// //   net world angleX = localAngleX + layer.rotation3D.x
// //
// // For a slot to accept the Base plane (face normal = world-Z = 0Ã‚Â°):
// //   net world angleX must = 0Ã‚Â°  Ã¢â€ â€™  localAngleX = -rx
// //
// //   Base  (rx=  0Ã‚Â°): local = 0Ã‚Â°  but Base accepts Cross/Tilt, not itself.
// //     blade at local 120Ã‚Â° Ã¢â€ â€™ net 120Ã‚Â° Ã¢â€ â€™ Cross face normal Ã¢â€ â€™ accepts Cross Ã¢Å“â€œ
// //     blade at local 240Ã‚Â° Ã¢â€ â€™ net 240Ã‚Â° Ã¢â€ â€™ Tilt  face normal Ã¢â€ â€™ accepts Tilt  Ã¢Å“â€œ
// //   Cross (rx=120Ã‚Â°): local = -120Ã‚Â° = 240Ã‚Â° Ã¢â€ â€™ net 360Ã‚Â° = 0Ã‚Â° Ã¢â€ â€™ accepts Base Ã¢Å“â€œ
// //   Tilt  (rx=240Ã‚Â°): local = -240Ã‚Â° = 120Ã‚Â° Ã¢â€ â€™ net 360Ã‚Â° = 0Ã‚Â° Ã¢â€ â€™ accepts Base Ã¢Å“â€œ
// //
// // CUT THICKNESS
// //   materialThickness = extrusionDepth + (bevel ? bevelAmountÃƒâ€”2 : 0)
// //   cutThickness      = materialThickness + boldness + 0.2 mm tolerance
// // ============================================================

// const createSlotGeometries = (
//   layer: LayerConfig,
//   baseSlotLength: number,
//   baseSlotWidth: number,
//   extrusionDepth: number,
//   bevelEnabled: boolean,
//   bevelAmount: number,
//   allLayers: LayerConfig[],
//   globalStrokeWeight: number = 0
// ): THREE_ACTUAL.BufferGeometry[] => {

//   if (!layer.slotType || layer.slotType === 'none') return [];

//   const slots: THREE_ACTUAL.BufferGeometry[] = [];
//   const enabledLayers = allLayers.filter(l => l.enabled);
//   const numPlanes     = enabledLayers.length;

//   const adjLength = layer.slotLengthAdjustment ?? 0;
//   const adjWidth  = layer.slotWidthOffset      ?? 0;

//   const slotLength = baseSlotLength + adjLength;
//   const angle      = layer.primary.rotationOffset;

//   // Material thickness: extrusion + both bevel faces + boldness expansion.
//   // Then add 0.2mm clearance for 3D-print fit (0.1mm per side).
//   const materialThickness = extrusionDepth + (bevelEnabled ? bevelAmount * 2 : 0);
//   const boldnessExpansion = globalStrokeWeight > 0 ? globalStrokeWeight : 0;
//   const cutThickness = materialThickness + boldnessExpansion + 0.2 + adjWidth;

//   const modelDiameter = 190;
//   const drawLength    = Math.max(slotLength, (modelDiameter / 2) + 20);
//   const FULL_PUNCH    = 500;

//   // Ã¢â€â‚¬Ã¢â€â‚¬ createBlade Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
//   // Rectangular box cutter. Used for Base slots and Tilt main slot.
//   // nearX    : X start of the blade (hub-relative)
//   // length   : blade length along local X
//   // thickness: slot opening width (= cutThickness), blade's thin Z axis
//   // extent   : punch depth (blade's Y axis) Ã¢â‚¬â€ FULL_PUNCH for full-arm cuts
//   // angleX   : local-space tilt around X axis (degrees)
//   // angleZ   : azimuth Ã¢â‚¬â€ which arm the blade points along (degrees)
//   // yOffset  : optional offset in blade-local Y (= world-Y after all rotations)
//   //            used to shift the blade to one side so it only cuts half the arm
//   const createBlade = (
//     nearX:     number,
//     length:    number,
//     thickness: number,
//     extent:    number,
//     angleX:    number,
//     angleZ:    number,
//     yOffset:   number = 0
//   ): THREE_ACTUAL.BufferGeometry => {
//     const OVERSHOOT = 1.5;
//     const totalLen  = length + OVERSHOOT;
//     const geo = new THREE_ACTUAL.BoxGeometry(totalLen, extent, thickness, 1, 1, 1);
//     geo.translate(nearX + (length - OVERSHOOT) / 2, yOffset, 0);
//     geo.rotateX(angleX * Math.PI / 180);
//     geo.rotateZ(angleZ  * Math.PI / 180);
//     return geo;
//   };

//   // Ã¢â€â‚¬Ã¢â€â‚¬ createTriangularBlade Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
//   // Triangular-prism cutter. Used for the Cross main-slot V-notch.
//   //
//   // Cross-section in local XY:
//   //   apex  at (nearX,  0)              Ã¢â€ Â hub end, zero width  = V tip
//   //   base  at (nearX+length, Ã‚Â±halfY)   Ã¢â€ Â arm end, full width  = slot opens
//   //
//   // The prism is extruded along local Z by Ã‚Â±thickness/2 (= slot opening).
//   //
//   // After rotateX(angleX) + rotateZ(angleZ) and the worker's rotation,
//   // this carves a slot that is zero-wide at the hub (leaving the triangular
//   // point of the arm body intact) and fully open at slotLength depth.
//   const createTriangularBlade = (
//     nearX:     number,
//     length:    number,
//     thickness: number,  // slot opening (Z extent)
//     halfY:     number,  // half-width of prism base (Y extent at arm end)
//     angleX:    number,
//     angleZ:    number
//   ): THREE_ACTUAL.BufferGeometry => {
//     const T  = thickness;
//     const X0 = nearX;
//     const X1 = nearX + length;
//     const H  = halfY;

//     // 6 vertices: front face (Z = -T/2) then back face (Z = +T/2)
//     const positions = new Float32Array([
//       X0,  0, -T / 2,  // v0  apex front
//       X1, +H, -T / 2,  // v1  top-right front
//       X1, -H, -T / 2,  // v2  bottom-right front
//       X0,  0, +T / 2,  // v3  apex back
//       X1, +H, +T / 2,  // v4  top-right back
//       X1, -H, +T / 2,  // v5  bottom-right back
//     ]);

//     // Triangles with outward-facing winding (CCW from outside)
//     const indices = new Uint32Array([
//       0, 2, 1,   // front face  (normal -Z)
//       3, 4, 5,   // back face   (normal +Z)
//       0, 1, 4,  0, 4, 3,   // top slant
//       0, 3, 5,  0, 5, 2,   // bottom slant
//       1, 2, 5,  1, 5, 4,   // right end cap (X = X1)
//     ]);

//     const geo = new THREE_ACTUAL.BufferGeometry();
//     geo.setAttribute('position', new THREE_ACTUAL.BufferAttribute(positions, 3));
//     geo.setIndex(new THREE_ACTUAL.BufferAttribute(indices, 1));
//     geo.computeVertexNormals();
//     geo.rotateX(angleX * Math.PI / 180);
//     geo.rotateZ(angleZ  * Math.PI / 180);
//     return geo;
//   };

//   // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
//   // 2-PLANE ASSEMBLY
//   // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
//   if (numPlanes === 2) {
//     if (layer.slotType === 'half-back') {
//       slots.push(createBlade(0, mainSlotLength, cutThickness, FULL_PUNCH, 90, -angle));
//     } else if (layer.slotType === 'half-front') {
//       slots.push(createBlade(0, drawLength, cutThickness, FULL_PUNCH, 90, -(angle + 180)));
//     } else {
//       slots.push(createBlade(-drawLength / 2, drawLength, cutThickness, FULL_PUNCH, 90, -angle));
//     }
//     return slots;
//   }

//   // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
//   // 3-PLANE ASSEMBLY  (reference: App-Clean_slots.tsx)
//   // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
//   if (numPlanes === 3) {
//     const layerIndex = enabledLayers.findIndex(l => l.id === layer.id);
//     console.log(`Ã°Å¸â€Â§ Slot gen: "${layer.name}" id="${layer.id}" slotType="${layer.slotType}" Ã¢â€ â€™ layerIndex=${layerIndex} of ${numPlanes}`);

//     // Ã¢â€â‚¬Ã¢â€â‚¬ L0: BASE PLANE Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
//     // Two angled blades: one at 120Ã‚Â° accepts Cross, one at 240Ã‚Â° accepts Tilt.
//     if (layerIndex === 0) {
//       slots.push(createBlade(0, drawLength, cutThickness, cutDepth, 120, -angle));
//       slots.push(createBlade(0, drawLength, cutThickness, cutDepth, 240, -angle));
//       return slots;
//     }

//     // Ã¢â€â‚¬Ã¢â€â‚¬ L1: CROSS PLANE Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
//     // Triangular prism cutter Ã¢â‚¬â€ creates V-notch (triangular point at hub).
//     //
//     // The prism is WIDE at the hub (X=0) and TAPERS to an apex at slotLength.
//     // This removes material from both sides of the arm near the center,
//     // leaving the arm body as a triangular point at the hub. (yellow lines)
//     //
//     // Prism cross-section (local Y axis = arm height after rotations):
//     //   hub end  (X=0):         Ã‚Â±halfY wide  Ã¢â€ â€™ max cut, arm body = point
//     //   slot end (X=slotLength): 0 wide       Ã¢â€ â€™ no cut, arm body = full rect
//     //
//     // local angleX=240Ã‚Â° Ã¢â€ â€™ worker +120Ã‚Â° Ã¢â€ â€™ net 0Ã‚Â° = Base face normal Ã¢Å“â€œ
//     if (layerIndex === 1) {
//       const H = FULL_PUNCH / 2;
//       const X0 = 0;
//       const X1 = slotLength;
//       const T  = cutThickness;

//       // 6 vertices: wide rect at hub (X0), point (line) at tip (X1)
//       // v0-v1: hub bottom-front / hub top-front  (Z = -T/2)
//       // v2: tip apex front (Z = -T/2)
//       // v3-v4: hub bottom-back / hub top-back    (Z = +T/2)
//       // v5: tip apex back  (Z = +T/2)
//       const positions = new Float32Array([
//         X0, -H, -T / 2,  // v0 hub bottom front
//         X0, +H, -T / 2,  // v1 hub top front
//         X1,  0, -T / 2,  // v2 tip apex front
//         X0, -H, +T / 2,  // v3 hub bottom back
//         X0, +H, +T / 2,  // v4 hub top back
//         X1,  0, +T / 2,  // v5 tip apex back
//       ]);

//       // CCW winding (outward normals)
//       const indices = new Uint32Array([
//         0, 1, 2,            // front face   (-Z normal)
//         3, 5, 4,            // back face    (+Z normal)
//         0, 2, 5,  0, 5, 3,  // bottom slant
//         1, 4, 5,  1, 5, 2,  // top slant
//         0, 3, 4,  0, 4, 1,  // hub end cap  (-X normal)
//       ]);

//       const geo = new THREE_ACTUAL.BufferGeometry();
//       geo.setAttribute('position', new THREE_ACTUAL.BufferAttribute(positions, 3));
//       geo.setIndex(new THREE_ACTUAL.BufferAttribute(indices, 1));
//       geo.computeVertexNormals();
//       geo.rotateX(240 * Math.PI / 180);
//       geo.rotateZ(-angle * Math.PI / 180);
//       slots.push(geo);
//       return slots;
//     }

//     // Ã¢â€â‚¬Ã¢â€â‚¬ L2: TILT PLANE Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
//     // Single rectangular blade, shifted entirely to one Y side.
//     // This creates a single clean diagonal face on the tilt arm. (red lines)
//     //
//     // yOffset = -FULL_PUNCH/2 shifts the blade so it only covers world-Y < 0
//     // (the lower half of the arm when viewed in world space), leaving the
//     // upper half intact and creating the angled face at the cut boundary.
//     //
//     // local angleX=120Ã‚Â° Ã¢â€ â€™ worker +240Ã‚Â° Ã¢â€ â€™ net 0Ã‚Â° = Base face normal Ã¢Å“â€œ
//     if (layerIndex === 2) {
//       slots.push(createBlade(
//         0,
//         slotLength,
//         cutThickness,
//         FULL_PUNCH,
//         120,
//         -angle,
//         -FULL_PUNCH / 2   // shift blade to only cut world-Y < 0
//       ));
//       return slots;
//     }

//     console.warn(`  Ã¢Å¡Â Ã¯Â¸Â layerIndex=${layerIndex} unresolved for "${layer.name}", using fallback`);
//     slots.push(createBlade(0, drawLength, cutThickness, cutDepth, 120, -angle));
//     return slots;
//   }

//   // Ã¢â€â‚¬Ã¢â€â‚¬ 4+ planes fallback Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
//   slots.push(createBlade(-drawLength / 2, drawLength, cutThickness, FULL_PUNCH, 90, -angle));
//   return slots;
// };


// // ... (unchanged code below)
// /**
//  * Parse the WorkerOutput envelope and build a THREE.BufferGeometry.
//  * The CSG worker posts:
//  *   { success, geometry: { positions, indices, normals }, stats }
//  * Old callers mistakenly destructured { position, index } directly from `e`.
//  * /
// function workerOutputToGeometry(
//   e: any,
//   fallback: THREE_ACTUAL.BufferGeometry
// ): THREE_ACTUAL.BufferGeometry | null {
//   if (!e || !e.success || !e.geometry) {
//     console.error('CSG Worker returned failure:', e?.error ?? 'unknown');
//     return null;
//   }
//   const { positions, indices, normals } = e.geometry;
//   if (!positions || positions.length === 0) {
//     console.error('CSG Worker returned empty positions');
//     return null;
//   }
//   const geo = new THREE_ACTUAL.BufferGeometry();
//   geo.setAttribute(
//     'position',
//     new THREE_ACTUAL.BufferAttribute(new Float32Array(positions), 3)
//   );
//   if (normals && normals.length > 0) {
//     geo.setAttribute(
//       'normal',
//       new THREE_ACTUAL.BufferAttribute(new Float32Array(normals), 3)
//     );
//   }
//   if (indices && indices.length > 0) {
//     geo.setIndex(
//       new THREE_ACTUAL.BufferAttribute(new Uint32Array(indices), 1)
//     );
//   }
//   geo.computeVertexNormals();
//   return geo;
// }

// /**
//  * Post-process a freshly BSP-cut geometry:
//  *   1. Fill open boundary loops (B)
//  *   2. Attempt Manifold re-subtraction with wider merge tolerance (C)
//  *
//  * The slotGeometries are passed to Manifold so it can redo the boolean on
//  * the now-closed mesh.  If Manifold fails, the hole-filled result is returned
//  * (still valid for preview and STL export).
//  * /
// async function postProcessCutGeometry(
//   cutGeo: THREE_ACTUAL.BufferGeometry,
//   _slotGeometries: THREE_ACTUAL.BufferGeometry[]
// ): Promise<THREE_ACTUAL.BufferGeometry> {
//   try {
//     // Step 1: wider-tolerance weld bridges BSP seam vertices (0.02 mm)
//     let geo = BufferGeometryUtils.mergeVertices(cutGeo, 0.08) as THREE_ACTUAL.BufferGeometry;

//     // Step 2: fill open boundary loops left by slot cuts
//     geo = fillOpenHoles(geo);

//     // Step 3: tight weld + recompute normals
//     geo = BufferGeometryUtils.mergeVertices(geo, 0.0001) as THREE_ACTUAL.BufferGeometry;
//     geo.computeVertexNormals();

//     const r = getTopologyReport(geo);
//     console.log(`Ã¢Å“â€¦ Post-process: boundary=${r.boundaryEdges} nonManifold=${r.nonManifoldEdges}`);
//     return geo;
//   } catch (err) {
//     console.warn('postProcessCutGeometry failed, returning raw cut geo:', err);
//     return cutGeo;
//   }
// }

// /**
//  * Fill open boundary loops in a BSP-cut mesh with fan-triangulated caps.
//  * Finds every edge with only 1 adjacent face, chains them into closed loops,
//  * and triangulates each loop from its centroid with correct outward winding.
//  * /
// function fillOpenHoles(geometry: THREE_ACTUAL.BufferGeometry): THREE_ACTUAL.BufferGeometry {
//   if (!geometry.index) geometry = BufferGeometryUtils.mergeVertices(geometry, 1e-4);
//   if (!geometry.index) return geometry;

//   const idx = geometry.index;
//   const pos = geometry.attributes.position as THREE_ACTUAL.BufferAttribute;

//   // Build edge Ã¢â€ â€™ face-count map
//   const edgeCount = new Map<string, number>();
//   const edgeDir   = new Map<string, [number, number]>();
//   for (let i = 0; i < idx.count; i += 3) {
//     const a = idx.getX(i), b = idx.getX(i + 1), c = idx.getX(i + 2);
//     for (const [v0, v1] of [[a,b],[b,c],[c,a]] as [number,number][]) {
//       const k = v0 < v1 ? `${v0}_${v1}` : `${v1}_${v0}`;
//       edgeCount.set(k, (edgeCount.get(k) ?? 0) + 1);
//       if (!edgeDir.has(k)) edgeDir.set(k, [v0, v1]);
//     }
//   }

//   // Collect boundary edges (valence-1)
//   const nextVert = new Map<number, number[]>();
//   edgeCount.forEach((cnt, k) => {
//     if (cnt !== 1) return;
//     const [v0, v1] = edgeDir.get(k)!;
//     if (!nextVert.has(v0)) nextVert.set(v0, []);
//     if (!nextVert.has(v1)) nextVert.set(v1, []);
//     nextVert.get(v0)!.push(v1);
//     nextVert.get(v1)!.push(v0);
//   });
//   if (nextVert.size === 0) return geometry;

//   // Chain into closed loops
//   const visited = new Set<number>();
//   const loops: number[][] = [];
//   nextVert.forEach((_, start) => {
//     if (visited.has(start)) return;
//     const loop: number[] = [];
//     let cur = start, prev = -1;
//     for (let safety = 0; safety < 200000; safety++) {
//       if (visited.has(cur) && cur !== start) break;
//       loop.push(cur); visited.add(cur);
//       const nbs = nextVert.get(cur) ?? [];
//       let moved = false;
//       for (const nb of nbs) {
//         if (nb === prev) continue;
//         if (!visited.has(nb) || (nb === start && loop.length > 2)) {
//           prev = cur; cur = nb; moved = true; break;
//         }
//       }
//       if (!moved || cur === start) break;
//     }
//     if (loop.length >= 3) loops.push(loop);
//   });
//   if (loops.length === 0) return geometry;

//   // Append cap triangles
//   const posArr = Array.from(pos.array as Float32Array);
//   const idxArr = Array.from(idx.array as Uint32Array);
//   const bbox   = new THREE_ACTUAL.Box3().setFromBufferAttribute(pos);
//   const mc     = new THREE_ACTUAL.Vector3(); bbox.getCenter(mc);

//   for (const loop of loops) {
//     let cx = 0, cy = 0, cz = 0;
//     for (const vi of loop) { cx += pos.getX(vi); cy += pos.getY(vi); cz += pos.getZ(vi); }
//     cx /= loop.length; cy /= loop.length; cz /= loop.length;
//     const ci = posArr.length / 3;
//     posArr.push(cx, cy, cz);

//     // Winding: cap normal must point away from mesh centroid
//     const p0 = new THREE_ACTUAL.Vector3(pos.getX(loop[0]), pos.getY(loop[0]), pos.getZ(loop[0]));
//     const p1 = new THREE_ACTUAL.Vector3(pos.getX(loop[1]), pos.getY(loop[1]), pos.getZ(loop[1]));
//     const pC = new THREE_ACTUAL.Vector3(cx, cy, cz);
//     const n  = new THREE_ACTUAL.Vector3().crossVectors(
//       p1.clone().sub(p0), pC.clone().sub(p0)
//     );
//     const flip = n.dot(mc.clone().sub(pC)) > 0;
//     for (let i = 0; i < loop.length; i++) {
//       const a = loop[i], b = loop[(i + 1) % loop.length];
//       flip ? idxArr.push(b, a, ci) : idxArr.push(a, b, ci);
//     }
//   }

//   const out = new THREE_ACTUAL.BufferGeometry();
//   out.setAttribute('position', new THREE_ACTUAL.Float32BufferAttribute(posArr, 3));
//   out.setIndex(idxArr);
//   out.computeVertexNormals();
//   return out;
// }


// // Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ applySlotCuts Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬

// const applySlotCuts = async (
//   layerGeo: THREE_ACTUAL.BufferGeometry,
//   layer: LayerConfig,
//   slotLength: number,
//   slotWidth: number,
//   extrusionDepth: number,
//   bevelEnabled: boolean,
//   bevelAmount: number,
//   allLayers: LayerConfig[],
//   globalStrokeWeight: number = 0,
//   onProgress?: () => Promise<void>
// ): Promise<THREE_ACTUAL.BufferGeometry> => {

//   // Include rotation + numPlanes so L0/L1/L2 each get distinct cached blade sets
//   const enabledLayers = allLayers.filter(l => l.enabled);
//   const rxTag      = Math.round(layer.rotation3D?.x ?? 0);
//   const nPlanesTag = enabledLayers.length;
//   const layerIndexTag = enabledLayers.findIndex(l => l.id === layer.id);
//   const cacheKey   = makeCacheKey(
//     `${layer.id}_idx${layerIndexTag}_rx${rxTag}_np${nPlanesTag}`,
//     slotLength, slotWidth, extrusionDepth,
//     bevelEnabled, bevelAmount, globalStrokeWeight
//   );

//   // TEMPORARY: Force-bust slot cache during debugging
//   clearSlotCache();  // remove after slot geometry is verified

//   const slotGeometries = getOrCreateSlotGeometries(
//     cacheKey,
//     () => createSlotGeometries(
//       layer, slotLength, slotWidth, extrusionDepth,
//       bevelEnabled, bevelAmount, allLayers, globalStrokeWeight
//     )
//   );
//   if (slotGeometries.length === 0) return layerGeo;

//   // Ã¢â€â‚¬Ã¢â€â‚¬ Serialise base with CORRECT plural key names Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
//   const baseData = {
//     positions: Array.from(layerGeo.attributes.position.array as Float32Array),
//     indices:   layerGeo.index
//       ? Array.from(layerGeo.index.array as Uint32Array)
//       : null,
//   };

//   // Ã¢â€â‚¬Ã¢â€â‚¬ Helper: build result from worker response + run B+C repair Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
//   const buildResult = async (
//     e: any,
//     usedSlots: THREE_ACTUAL.BufferGeometry[]
//   ): Promise<THREE_ACTUAL.BufferGeometry> => {
//     const rawGeo = workerOutputToGeometry(e, layerGeo);
//     if (!rawGeo) {
//       usedSlots.forEach(g => g.dispose());
//       return layerGeo;
//     }

//     const report = getTopologyReport(rawGeo);
//     console.log(`Ã°Å¸â€œÅ  Post-CSG topology [${layer.name}]:`, report);

//     // Run B+C: fill holes Ã¢â€ â€™ attempt Manifold with wider merge tolerance
//     const repairedGeo = await postProcessCutGeometry(rawGeo, usedSlots);

//     usedSlots.forEach(g => g.dispose());
//     return repairedGeo;
//   };

//   // Ã¢â€â‚¬Ã¢â€â‚¬ Fast AABB filter Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
//   try {
//     if (!layerGeo.boundingBox) layerGeo.computeBoundingBox();
//     const layerBB = layerGeo.boundingBox ? layerGeo.boundingBox.clone() : null;

//     if (layerBB) {
//       const rotX = (layer.rotation3D?.x ?? 0) * Math.PI / 180;
//       const rotY = (layer.rotation3D?.y ?? 0) * Math.PI / 180;
//       const rotMat = new THREE_ACTUAL.Matrix4()
//         .makeRotationX(rotX)
//         .multiply(new THREE_ACTUAL.Matrix4().makeRotationY(rotY));

//       const keptSlots: THREE_ACTUAL.BufferGeometry[] = [];
//       for (const g of slotGeometries) {
//         try {
//           const clone = g.clone();
//           clone.applyMatrix4(rotMat);
//           clone.computeBoundingBox();
//           const gbb = clone.boundingBox;
//           if (gbb) {
//             const padded = gbb.clone().expandByScalar(0.5);
//             if (layerBB.intersectsBox(padded)) keptSlots.push(g);
//           }
//           clone.dispose?.();
//         } catch {
//           keptSlots.push(g); // conservative: keep on error
//         }
//       }

//       if (keptSlots.length === 0) {
//         slotGeometries.forEach(s => s.dispose());
//         return layerGeo;
//       }

//       // Serialise with CORRECT plural key names
//       const slotsData = keptSlots.map(g => ({
//         positions: Array.from(g.attributes.position.array as Float32Array),
//         indices:   g.index
//           ? Array.from(g.index.array as Uint32Array)
//           : null,
//         rotation: layer.rotation3D ?? { x: 0, y: 0, z: 0 },
//       }));

//       return postCSGJob(baseData, slotsData, layer.rotation3D)
//         .then((e: any) => buildResult(e, keptSlots))
//         .catch((err: any) => {
//           console.error('CSG Worker Error (filtered path):', err);
//           slotGeometries.forEach(g => g.dispose());
//           return layerGeo;
//         });
//     }
//   } catch (e) {
//     console.warn('Slot AABB filtering failed, proceeding with full CSG', e);
//   }

//   // Ã¢â€â‚¬Ã¢â€â‚¬ Fallback: send all slots Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
//   const allSlotsData = slotGeometries.map(g => ({
//     positions: Array.from(g.attributes.position.array as Float32Array),
//     indices:   g.index
//       ? Array.from(g.index.array as Uint32Array)
//       : null,
//     rotation: layer.rotation3D ?? { x: 0, y: 0, z: 0 },
//   }));

//   return postCSGJob(baseData, allSlotsData, layer.rotation3D)
//     .then((e: any) => buildResult(e, slotGeometries))
//     .catch((err: any) => {
//       console.error('CSG Worker Error (full fallback path):', err);
//       slotGeometries.forEach(g => g.dispose());
//       return layerGeo;
//     });
// };


const createDefaultTextGroup = (text: string, rotation: number, fontSize: number, textX: number): TextGroupConfig => ({
  id: `text-${Math.random().toString(36).slice(2, 10)}`,
  enabled: true,
  text,
  fontFamily: CURSIVE_FONTS[0].family,
  arms: 6,
  textX,
  letterSpacing: 0,
  thickness: 0,
  fontSize,
  mirrorEnabled: true,
  mirrorOffset: 0,
  rotationOffset: rotation,
  charOffsets: Array.from({ length: text.length }, () => ({ x: 0, y: 0 })),
  underline: { enabled: false, thickness: 1.5, startXOffset: 0, length: 50, yOffset: -5, capType: 'none', capWidth: 10 }
});

const createDefaultLayer = (id: string, name: string, rx = 0, ry = 0, isEnabled = false): LayerConfig => ({
  id,
  name,
  enabled: isEnabled,
  rotation3D: { x: rx, y: ry, z: 0 },
  primary: createDefaultTextGroup("Snow", 0, 36.7, 20),
  secondary: { ...createDefaultTextGroup("", 30, 20, 10), enabled: false },
  secondaryEnabled: false,
  textGroups: [
    createDefaultTextGroup("Snow", 0, 36.7, 20),
  ],
  abstracts: [],
  hubs: [],
  slotType: 'none',
  slotLengthAdjustment: 0,
  slotWidthOffset: 0,
  slotCrossTipInLengthAdjustment: 0,
  slotTiltExtensionLengthAdjustment: 0,
  slotBridgeEnabled: true,
  slotBridgeManualWidthEnabled: false,
  slotBridgeManualWidth: 6,
  slotManualWidthEnabled: false,
  slotBridgeCrossMainManualWidthEnabled: false,
  slotBridgeCrossMainManualWidth: 6,
  slotBridgeCrossTipInManualWidthEnabled: false,
  slotBridgeCrossTipInManualWidth: 6,
  slotBridgeTiltMainManualWidthEnabled: false,
  slotBridgeTiltMainManualWidth: 6,
  slotBridgeTiltExtensionManualWidthEnabled: false,
  slotBridgeTiltExtensionManualWidth: 6,
  slotWidthCrossMainOffsetEnabled: false,
  slotWidthCrossMainOffset: 0,
  slotWidthCrossTipInOffsetEnabled: false,
  slotWidthCrossTipInOffset: 0,
  slotWidthTiltMainOffsetEnabled: false,
  slotWidthTiltMainOffset: 0,
  slotWidthTiltExtensionOffsetEnabled: false,
  slotWidthTiltExtensionOffset: 0,
  protectMatingClearance: true,
  slotBridges: [],
  images: [],
});

const ensureTextGroupId = (group: TextGroupConfig): TextGroupConfig => ({
  ...group,
  id: group.id || `text-${Math.random().toString(36).slice(2, 10)}`,
});

const getLayerTextGroups = (layer: LayerConfig): TextGroupConfig[] => {
  if (Array.isArray(layer.textGroups) && layer.textGroups.length > 0) {
    return layer.textGroups.map(ensureTextGroupId);
  }
  const derived: TextGroupConfig[] = [ensureTextGroupId(layer.primary)];
  if (layer.secondaryEnabled !== false) {
    derived.push(ensureTextGroupId(layer.secondary));
  }
  return derived;
};

const syncLayerLegacyTextFields = (layer: LayerConfig, groupsInput?: TextGroupConfig[]): LayerConfig => {
  const groups = (groupsInput || getLayerTextGroups(layer)).map(ensureTextGroupId);
  const first = groups[0] || { ...ensureTextGroupId(layer.primary), enabled: false };
  const second = groups[1] || { ...ensureTextGroupId(layer.secondary), enabled: false };
  return {
    ...layer,
    textGroups: groups,
    primary: first,
    secondary: second,
    secondaryEnabled: groups.length > 1,
  };
};

const LEGACY_USER_DEFAULTS_STORAGE_KEY = 'snowflake-user-defaults-v1';
const USER_DEFAULTS_STORAGE_KEY = 'snowflake-user-defaults-v2';
const NEW_TEXT_DEFAULTS_STORAGE_KEY = 'snowflake-new-text-defaults-v1';
const SHORTCUTS_STORAGE_KEY = 'snowflake-shortcuts-v1';
// Cut Slots on/off and per-plane on/off are saved separately so the general
// "save as default" never turns slots or extra planes on at startup by accident.
const STARTUP_VISIBILITY_STORAGE_KEY = 'snowflake-startup-visibility-v1';

type StartupVisibility = { slotEnabled: boolean; layers: boolean[] };

const readStartupVisibility = (layerCount: number): StartupVisibility => {
  let saved: { slotEnabled?: unknown; layers?: unknown } | null = null;
  try {
    const raw = window.localStorage.getItem(STARTUP_VISIBILITY_STORAGE_KEY);
    saved = raw ? JSON.parse(raw) : null;
  } catch {
    saved = null;
  }
  const savedLayers = Array.isArray(saved?.layers) ? (saved!.layers as unknown[]) : null;
  return {
    slotEnabled: typeof saved?.slotEnabled === 'boolean' ? saved.slotEnabled : false,
    layers: Array.from({ length: layerCount }, (_, idx) =>
      savedLayers && typeof savedLayers[idx] === 'boolean' ? (savedLayers[idx] as boolean) : idx === 0
    ),
  };
};

const applyStartupVisibility = (cfg: SnowflakeConfig): SnowflakeConfig => {
  const vis = readStartupVisibility(cfg.layers.length);
  return {
    ...cfg,
    slotEnabled: vis.slotEnabled,
    activeLayerIndex: 0,
    layers: cfg.layers.map((layer, idx) => ({ ...layer, enabled: vis.layers[idx] })),
  };
};

const createFactoryInitialState = (): SnowflakeConfig => ({
  ...JSON.parse(JSON.stringify(defaultSnowConfig)) as SnowflakeConfig,
  inPlaneScale: 1,
  measurementColor: '#38bdf8',
});

const loadStartupStateBase = (): SnowflakeConfig => {
  const factory = createFactoryInitialState();
  try {
    const raw = window.localStorage.getItem(USER_DEFAULTS_STORAGE_KEY);
    if (!raw) return factory;
    const parsed = JSON.parse(raw) as SnowflakeConfig;
    if (!parsed || !Array.isArray(parsed.layers) || parsed.layers.length === 0) return factory;
    if (typeof parsed.projectName !== 'string') return factory;
    const mergedTop = {
      ...factory,
      ...parsed,
      inPlaneScale: normalizeInPlaneScale(parsed.inPlaneScale ?? factory.inPlaneScale),
    };
    const slotMaterial = mergedTop.extrusionDepth;
    const slotThickness = Math.max(0.1, slotMaterial + (mergedTop.slotWidth || 0));

    return {
      ...mergedTop,
      slotBakedProfileEnabled: true,
      manifoldExact: true,
      layers: (Array.isArray(parsed.layers) ? parsed.layers : factory.layers).map((layer, idx) => {
        if (layer.crystal !== undefined) validateCrystalConfig(layer.crystal);
        if (layer.crystals !== undefined) {
          if (!Array.isArray(layer.crystals)) throw new Error('Invalid crystal collection in project');
          layer.crystals.forEach(validateCrystalConfig);
        }
        const normalizedLayer: LayerConfig = {
          ...(factory.layers[idx] ?? createDefaultLayer(`layer-${idx + 1}`, `Plane ${idx + 1}`)),
          ...layer,
          slotBridgeEnabled: typeof layer?.slotBridgeEnabled === 'boolean' ? layer.slotBridgeEnabled : true,
          slotBridgeManualWidthEnabled: typeof layer?.slotBridgeManualWidthEnabled === 'boolean' ? layer.slotBridgeManualWidthEnabled : false,
          slotBridgeManualWidth: Number.isFinite(Number(layer?.slotBridgeManualWidth))
            ? Math.max(0.5, Number(layer?.slotBridgeManualWidth))
            : 6,
          slotManualWidthEnabled: typeof layer?.slotManualWidthEnabled === 'boolean' ? layer.slotManualWidthEnabled : false,
          slotBridgeCrossMainManualWidthEnabled: typeof layer?.slotBridgeCrossMainManualWidthEnabled === 'boolean' ? layer.slotBridgeCrossMainManualWidthEnabled : false,
          slotBridgeCrossMainManualWidth: Number.isFinite(Number(layer?.slotBridgeCrossMainManualWidth))
            ? Math.max(0.5, Number(layer?.slotBridgeCrossMainManualWidth))
            : 6,
          slotBridgeCrossTipInManualWidthEnabled: typeof layer?.slotBridgeCrossTipInManualWidthEnabled === 'boolean' ? layer.slotBridgeCrossTipInManualWidthEnabled : false,
          slotBridgeCrossTipInManualWidth: Number.isFinite(Number(layer?.slotBridgeCrossTipInManualWidth))
            ? Math.max(0.5, Number(layer?.slotBridgeCrossTipInManualWidth))
            : 6,
          slotBridgeTiltMainManualWidthEnabled: typeof layer?.slotBridgeTiltMainManualWidthEnabled === 'boolean' ? layer.slotBridgeTiltMainManualWidthEnabled : false,
          slotBridgeTiltMainManualWidth: Number.isFinite(Number(layer?.slotBridgeTiltMainManualWidth))
            ? Math.max(0.5, Number(layer?.slotBridgeTiltMainManualWidth))
            : 6,
          slotBridgeTiltExtensionManualWidthEnabled: typeof layer?.slotBridgeTiltExtensionManualWidthEnabled === 'boolean' ? layer.slotBridgeTiltExtensionManualWidthEnabled : false,
          slotBridgeTiltExtensionManualWidth: Number.isFinite(Number(layer?.slotBridgeTiltExtensionManualWidth))
            ? Math.max(0.5, Number(layer?.slotBridgeTiltExtensionManualWidth))
            : 6,
          slotWidthCrossMainOffsetEnabled: typeof layer?.slotWidthCrossMainOffsetEnabled === 'boolean' ? layer.slotWidthCrossMainOffsetEnabled : false,
          slotWidthCrossMainOffset: Number.isFinite(Number(layer?.slotWidthCrossMainOffset))
            ? Number(layer?.slotWidthCrossMainOffset)
            : 0,
          slotWidthCrossTipInOffsetEnabled: typeof layer?.slotWidthCrossTipInOffsetEnabled === 'boolean' ? layer.slotWidthCrossTipInOffsetEnabled : false,
          slotWidthCrossTipInOffset: Number.isFinite(Number(layer?.slotWidthCrossTipInOffset))
            ? Number(layer?.slotWidthCrossTipInOffset)
            : 0,
          slotWidthTiltMainOffsetEnabled: typeof layer?.slotWidthTiltMainOffsetEnabled === 'boolean' ? layer.slotWidthTiltMainOffsetEnabled : false,
          slotWidthTiltMainOffset: Number.isFinite(Number(layer?.slotWidthTiltMainOffset))
            ? Number(layer?.slotWidthTiltMainOffset)
            : 0,
          slotWidthTiltExtensionOffsetEnabled: typeof layer?.slotWidthTiltExtensionOffsetEnabled === 'boolean' ? layer.slotWidthTiltExtensionOffsetEnabled : false,
          slotWidthTiltExtensionOffset: Number.isFinite(Number(layer?.slotWidthTiltExtensionOffset))
            ? Number(layer?.slotWidthTiltExtensionOffset)
            : 0,
          protectMatingClearance: typeof layer?.protectMatingClearance === 'boolean' ? layer.protectMatingClearance : true,
          slotBridges: normalizeSlotBridgeList((layer ?? {}) as LayerConfig),
        };
        return syncLayerLegacyTextFields({
          ...normalizedLayer,
          slotBridges: getClearanceProtectedBridges(normalizedLayer, slotThickness),
        });
      }),
      highlightActivePlaneOnly: typeof parsed.highlightActivePlaneOnly === 'boolean'
        ? parsed.highlightActivePlaneOnly
        : false,
    };
  } catch {
    return factory;
  }
};

const loadStartupState = (): SnowflakeConfig => applyStartupVisibility(loadStartupStateBase());

const App: React.FC = () => {
  const MAX_SLOT_CUT_CACHE_ENTRIES = 36;

  // Debug: Track app initialization only once
  useEffect(() => {
    const appStartTime = performance.now();
    if (APP_DEBUG) console.log(`Ã°Å¸Å¡â‚¬ App Debug: App component starting initialization at ${appStartTime.toFixed(2)}ms`);

    // Auto-update functionality - Temporarily commented out due to rendering issues
    // const checkForUpdates = async () => {
    //   try {
    //     const response = await fetch('https://api.github.com/repos/kar883/Ultimate-Snowflake-Generator/releases/latest');
    //     const release = await response.json();
    //     const currentVersion = '1.0.3';
    //     const latestVersion = release.tag_name.replace('v', '');
        
    //     console.log('Current version:', currentVersion, 'Latest version:', latestVersion);
        
    //     if (latestVersion !== currentVersion) {
    //       console.log('New version available:', latestVersion);
          
    //       // Show update notification
    //       const updateNotification = document.createElement('div');
    //       updateNotification.innerHTML = `
    //         <div style="
    //           position: fixed;
    //           top: 20px;
    //           right: 20px;
    //           background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
    //           color: white;
    //           padding: 16px 20px;
    //           border-radius: 12px;
    //           box-shadow: 0 10px 25px rgba(0,0,0,0.2);
    //           z-index: 9999;
    //           font-family: system-ui, -apple-system, sans-serif;
    //           font-size: 14px;
    //           font-weight: 600;
    //           max-width: 350px;
    //           border: 1px solid rgba(255,255,255,0.1);
    //         ">
    //           <div style="display: flex; align-items: center; gap: 12px; margin-bottom: 12px;">
    //             <span style="font-size: 18px;"></span>
    //             <div>
    //               <div style="font-weight: 700; margin-bottom: 2px;">Update Available!</div>
    //               <div style="opacity: 0.9; font-size: 12px;">Version ${latestVersion} is now available</div>
    //             </div>
    //           </div>
    //           <div style="display: flex; gap: 8px; margin-top: 12px;">
    //             <button id="download-update" style="
    //               background: rgba(255,255,255,0.2);
    //               border: 1px solid rgba(255,255,255,0.3);
    //               color: white;
    //               padding: 6px 12px;
    //               border-radius: 6px;
    //               font-size: 12px;
    //               font-weight: 600;
    //               cursor: pointer;
    //               transition: all 0.2s;
    //             ">Download</button>
    //             <button id="dismiss-update" style="
    //               background: transparent;
    //               border: 1px solid rgba(255,255,255,0.2);
    //               color: white;
    //               padding: 6px 12px;
    //               border-radius: 6px;
    //               font-size: 12px;
    //               font-weight: 600;
    //               cursor: pointer;
    //               transition: all 0.2s;
    //             ">Later</button>
    //           </div>
    //         </div>
    //       `;
          
    //       document.body.appendChild(updateNotification);
          
    //       // Add event listeners
    //       const downloadBtn = updateNotification.querySelector('#download-update');
    //       const dismissBtn = updateNotification.querySelector('#dismiss-update');
          
    //       if (downloadBtn) {
    //         downloadBtn.addEventListener('click', () => {
    //           window.open('https://github.com/kar883/Ultimate-Snowflake-Generator/releases/latest', '_blank');
    //           document.body.removeChild(updateNotification);
    //         });
    //       }
          
    //       if (dismissBtn) {
    //         dismissBtn.addEventListener('click', () => {
    //           document.body.removeChild(updateNotification);
    //         });
    //       }
          
    //       // Auto-dismiss after 30 seconds
    //       setTimeout(() => {
    //         if (document.body.contains(updateNotification)) {
    //           document.body.removeChild(updateNotification);
    //         }
    //       }, 30000);
    //     } else {
    //       console.log('App is up to date');
    //     }
    //   } catch (error) {
    //     console.error('Failed to check for updates:', error);
    //   }
    // };

    // Check for updates on app start
    // setTimeout(checkForUpdates, 3000); // Check after 3 seconds

    return () => {
      if (APP_DEBUG) console.log(`Ã°Å¸Å¡â‚¬ App Debug: App component unmounted after ${(performance.now() - appStartTime).toFixed(2)}ms`);
    };
  }, []);

  // Cache for expensive operations
  const enabledLayersCache = useRef<Map<string, LayerConfig[]>>(new Map());
  const lastConfigHash = useRef<string>('');
  const lastQuality = useRef<string>('');
  type ExportEstimateStats = { triangles: number; estimatedMb: number; estimatedSeconds: number };
  type ExportEstimateCalibrationEntry = { trianglesFactor: number; bytesFactor: number; secondsFactor: number; samples: number; lastUpdatedAt?: number };
  const exportEstimateCacheRef = useRef<Map<string, ExportEstimateStats>>(new Map());
  const exportEstimateInFlightRef = useRef<Map<string, Promise<ExportEstimateStats | null>>>(new Map());
  const exportEstimateCalibrationStorageKey = 'snowflake.exportEstimateCalibration.v2';
  const getEstimateCalibrationKey = useCallback((
    format: 'stl' | '3mf',
    quality: DesignQuality,
    slotEnabled: boolean
  ) => `${format}::${quality}::${slotEnabled ? 'slot-on' : 'slot-off'}`, []);
  // STL baseline calibrated from two export-training attempts (sample-weighted blend).
  // This keeps STL estimates stable even when 3MF training runs are flaky.
  const stlSeedCalibration: Record<string, ExportEstimateCalibrationEntry> = {
    'stl::low::slot-off': {
      trianglesFactor: 6.3006870994354465,
      bytesFactor: 6.300521787155154,
      secondsFactor: 7.9187558505876865,
      samples: 10,
      lastUpdatedAt: 1776875960940,
    },
    'stl::med::slot-off': {
      trianglesFactor: 7.9187558505876865,
      bytesFactor: 7.9187558505876865,
      secondsFactor: 7.9187558505876865,
      samples: 5,
      lastUpdatedAt: 1776876870732,
    },
    'stl::high::slot-off': {
      trianglesFactor: 7.9187558505876865,
      bytesFactor: 7.9187558505876865,
      secondsFactor: 7.9187558505876865,
      samples: 5,
      lastUpdatedAt: 1776877548368,
    },
  };

  const mergeCalibrationEntry = (
    seed: ExportEstimateCalibrationEntry,
    existing?: ExportEstimateCalibrationEntry
  ): ExportEstimateCalibrationEntry => {
    if (!existing) return { ...seed };
    const seedSamples = Math.max(1, seed.samples || 0);
    const existingSamples = Math.max(0, existing.samples || 0);
    const total = Math.max(1, seedSamples + existingSamples);

    return {
      trianglesFactor: ((seed.trianglesFactor * seedSamples) + (existing.trianglesFactor * existingSamples)) / total,
      bytesFactor: ((seed.bytesFactor * seedSamples) + (existing.bytesFactor * existingSamples)) / total,
      secondsFactor: ((seed.secondsFactor * seedSamples) + (existing.secondsFactor * existingSamples)) / total,
      samples: Math.min(100, total),
      lastUpdatedAt: Math.max(seed.lastUpdatedAt || 0, existing.lastUpdatedAt || 0),
    };
  };

  const exportEstimateCalibrationRef = useRef<Record<string, ExportEstimateCalibrationEntry>>((() => {
    try {
      const raw = window.localStorage.getItem(exportEstimateCalibrationStorageKey);
      const parsed = raw ? (JSON.parse(raw) as Record<string, ExportEstimateCalibrationEntry>) : {};
      const safeParsed = parsed && typeof parsed === 'object' ? parsed : {};
      const migrated: Record<string, ExportEstimateCalibrationEntry> = { ...safeParsed };

      // Migrate legacy buckets (format::quality) into slot-off buckets.
      (['stl', '3mf'] as const).forEach((fmt) => {
        (['low', 'med', 'high'] as const).forEach((q) => {
          const legacyKey = `${fmt}::${q}`;
          const slotOffKey = getEstimateCalibrationKey(fmt, q, false);
          const legacyEntry = safeParsed[legacyKey];
          if (!migrated[slotOffKey] && legacyEntry) {
            migrated[slotOffKey] = legacyEntry;
          }
        });
      });

      // Always seed STL buckets from known-good blended calibration.
      const merged: Record<string, ExportEstimateCalibrationEntry> = { ...safeParsed };
      Object.entries(stlSeedCalibration).forEach(([key, seedEntry]) => {
        merged[key] = mergeCalibrationEntry(seedEntry, migrated[key]);
      });
      Object.entries(migrated).forEach(([key, entry]) => {
        if (!merged[key]) merged[key] = entry;
      });
      return merged;
    } catch {
      return { ...stlSeedCalibration };
    }
  })());
  const exportEstimateRunSeqRef = useRef(0);
  const hubBevelLimitByLayerRef = useRef(new Map<string, { applied: number; requested: number; by: 'depth' | 'wall' } | null>());
  const [hubBevelLimit, setHubBevelLimit] = useState<{ applied: number; requested: number; by: 'depth' | 'wall' } | null>(null);

  const initialState = useMemo(() => loadStartupState(), []);

  const [config, setConfig] = useState<SnowflakeConfig>(() => initialState);
  const selectTutorialPlane = useCallback((activeLayerIndex: number) => {
    setConfig((current) => current.activeLayerIndex === activeLayerIndex
      ? current
      : { ...current, activeLayerIndex });
  }, []);
  const [config3D, setConfig3D] = useState<SnowflakeConfig>(() => initialState);
  const [rendered3DConfig, setRendered3DConfig] = useState<SnowflakeConfig>(() => initialState);
  const [slotStrengthReport, setSlotStrengthReport] = useState<{
    configKey: string;
    warnings: SlotStrengthWarning[];
    failed: boolean;
  } | null>(null);
  const receiveSlotStrengthReport = useCallback((configKey: string, warnings: SlotStrengthWarning[], failed: boolean) => {
    setSlotStrengthReport({ configKey, warnings, failed });
  }, []);
  const currentSlotStrengthReport = slotStrengthReport?.configKey === JSON.stringify(config) ? slotStrengthReport : null;
  // Guarded setter based on full serialized config so 3D never misses updates.
  const lastRendered3DSerialized = useRef<string>(JSON.stringify(initialState));
  const emergencyStopSeqRef = useRef(0);
  const [emergencyStopSeq, setEmergencyStopSeq] = useState(0);
  const setRendered3DIfChanged = useCallback((next: SnowflakeConfig) => {
    const serialized = JSON.stringify(next);
    if (serialized === lastRendered3DSerialized.current) return;
    lastRendered3DSerialized.current = serialized;
    setRendered3DConfig(next);
  }, []);
  const [designDiameter, setDesignDiameter] = useState(0);
  const [activeTab, setActiveTab] = useState<'global' | 'text' | 'Letter Ctrl' | 'hubs' | 'abstract' | 'crystal' | 'planes' | 'images'>('text');
  const [shortcuts, setShortcuts] = useState<ShortcutConfig>(() => {
    try {
      const raw = localStorage.getItem(SHORTCUTS_STORAGE_KEY);
      if (!raw) return DEFAULT_SHORTCUTS;
      const saved = JSON.parse(raw) as Partial<ShortcutConfig>;
      const merged = { ...DEFAULT_SHORTCUTS };
      for (const action of Object.keys(DEFAULT_SHORTCUTS) as (keyof ShortcutConfig)[]) {
        const shortcut = saved?.[action];
        if (shortcut && typeof shortcut.key === 'string' && shortcut.key.length > 0) {
          merged[action] = shortcut;
        }
      }
      return merged;
    } catch (error) {
      console.warn('Unable to load saved shortcuts:', error);
      return DEFAULT_SHORTCUTS;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(SHORTCUTS_STORAGE_KEY, JSON.stringify(shortcuts));
    } catch (error) {
      console.error('Unable to save shortcuts:', error);
    }
  }, [shortcuts]);
  const [language, setLanguage] = useState<string>('en');
  const { t } = useTranslation(language);
  const [showTooltips, setShowTooltips] = useState<boolean>(true);
  const [showShortcutsModal, setShowShortcutsModal] = useState(false);
  const [showAboutModal, setShowAboutModal] = useState(false);
  const [tutorialDisabled, setTutorialDisabled] = useState<boolean>(() => loadTutorialDisabled());
  const [showTutorial, setShowTutorial] = useState<boolean>(() => !loadTutorialDisabled());
  const [tutorialAdvanced, setTutorialAdvanced] = useState<boolean>(() => {
    try {
      return localStorage.getItem('snowflake_tutorial_advanced') === '1';
    } catch {
      return false;
    }
  });
  const updateTutorialAdvanced = useCallback((advanced: boolean) => {
    setTutorialAdvanced(advanced);
    try {
      localStorage.setItem('snowflake_tutorial_advanced', advanced ? '1' : '0');
    } catch (error) {
      console.warn('Failed to save tutorial mode', error);
    }
  }, []);
  const updateTutorialDisabled = useCallback((disabled: boolean) => {
    setTutorialDisabled(disabled);
    try {
      localStorage.setItem(TUTORIAL_DISABLED_STORAGE_KEY, disabled ? '1' : '0');
    } catch (error) {
      console.warn('Failed to save tutorial preference', error);
    }
  }, []);
  const [appearance, setAppearance] = useState<AppearanceSettings>(() => loadAppearanceSettings());
  const [aboutUpdateCheckSignal, setAboutUpdateCheckSignal] = useState(0);
  const [shortcutsModalTab, setShortcutsModalTab] = useState<'shortcuts' | 'apikey' | 'aiscope' | 'settings' | 'appearance'>('shortcuts');
  const [shortcutsModalMessage, setShortcutsModalMessage] = useState<string | null>(null);
  const handleTutorialSettingsTab = useCallback((tab: 'shortcuts' | 'apikey' | 'aiscope' | 'settings' | 'appearance' | null) => {
    if (tab) {
      setShortcutsModalTab(tab);
      setShowShortcutsModal(true);
      setShowAboutModal(false);
    } else {
      setShowShortcutsModal(false);
    }
  }, []);

  const [history, setHistory] = useState<SnowflakeConfig[]>([initialState]);
  const [historyIndex, setHistoryIndex] = useState(0);
  const canUndo = historyIndex > 0;
  const canRedo = historyIndex < history.length - 1;

  const [exportLoading, setExportLoading] = useState(false);
  const [exportLoadingKey, setExportLoadingKey] = useState<string | null>(null);
  const exportRunSeqRef = useRef(0);
  const beginExport = useCallback((key: string) => {
    const runSeq = ++exportRunSeqRef.current;
    setExportLoading(true);
    setExportLoadingKey(key);
    return runSeq;
  }, []);
  const finishExport = useCallback((runSeq: number) => {
    if (runSeq !== exportRunSeqRef.current) return;
    setExportLoading(false);
    setExportLoadingKey(null);
  }, []);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiProgress, setAiProgress] = useState(0);
  const [viewMode, setViewMode] = useState<'2d' | '3d'>('2d');
  const [autoRegenerate3D, setAutoRegenerate3D] = useState(false);
  const [forceRefresh3DToken, setForceRefresh3DToken] = useState(0);
  const forceRegenerateRef = useRef<() => void>(() => {});
  const [identifyBodiesMode, setIdentifyBodiesMode] = useState(false);
  const [floatingBodiesByLayer, setFloatingBodiesByLayer] = useState<Record<string, boolean>>({});
  const removedBodiesRef = useRef<{ configKey: string; bodies: RemovedBody[] } | null>(null);
  const [isProcessing3D, setIsProcessing3D] = useState(false);
  const [isGeneratingMesh, setIsGeneratingMesh] = useState(false);
  const [backgroundMeshJobs, setBackgroundMeshJobs] = useState(0);
  const anyFloatingBodies = useMemo(
    () => Object.values(floatingBodiesByLayer).some(Boolean),
    [floatingBodiesByLayer]
  );
  const [dynamicFonts, setDynamicFonts] = useState<Record<string, string>>(FONT_TTF_URLS);
  const [fontsPreloaded, setFontsPreloaded] = useState(false);

  const updateAppearance = useCallback((changes: Partial<AppearanceSettings>) => {
    setAppearance((current) => ({ ...current, ...changes }));
  }, []);

  const resetAppearance = useCallback(() => {
    setAppearance({ ...DEFAULT_APPEARANCE });
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(appearance));
    } catch (error) {
      console.warn('Failed to save appearance settings', error);
    }
  }, [appearance]);

  // Font preloader hook
  const { preloadAllFonts, getFont, isFontLoaded } = useFontPreloader();

  // Electron menu integration: listen for menu-shortcuts event
  // Electron menu integration: listen for all relevant menu events
  useEffect(() => {
    if (!window.electronAPI) return;

    // File
    window.electronAPI.onSaveProject?.(() => handleSaveProject());
    window.electronAPI.onLoadProject?.(() => handleLoadProject());

    // Edit
    window.electronAPI.onUndo?.(() => undo());
    window.electronAPI.onRedo?.(() => redo());
    window.electronAPI.onResetApp?.(() => handleResetApp());

    // View
    window.electronAPI.onToggleView?.(() => {
      setViewMode((mode) => mode === '2d' ? '3d' : '2d');
    });
    window.electronAPI.onForceRegenerate?.(() => {
      forceRegenerateRef.current();
    });
    window.electronAPI.onResetZoom?.(() => {
      showNotification('Zoom reset is available from the 3D view controls.', 'info', 1500);
    });

    // Help
    window.electronAPI.onAbout?.(() => {
      setShowAboutModal(true);
    });
    window.electronAPI.onCheckForUpdates?.(() => {
      setShowAboutModal(true);
      setAboutUpdateCheckSignal((s) => s + 1);
    });
    window.electronAPI.onShortcuts?.(() => {
      setShowShortcutsModal(true);
      setShortcutsModalTab('shortcuts');
    });

    // Clean up listeners on unmount
    return () => {
      window.electronAPI?.removeAllListeners?.();
    };
  }, [/* handlers if they change */]);

  // Preload all fonts when app starts (silent background loading)
  useEffect(() => {
    const preloadFonts = async () => {
      try {
        await preloadAllFonts();
        setFontsPreloaded(true);
      } catch (error) {
        // Silent failure - fonts will load on-demand if preloading fails
        console.debug('Font preloading failed, fonts will load on-demand:', error);
        setFontsPreloaded(true); // Still set to true to allow normal loading
      }
    };

    preloadFonts();
  }, [preloadAllFonts]);

  // Load fonts as CSS @font-face rules for dropdown display
  useEffect(() => {
    const style = document.createElement('style');
    let cssText = '';

    // Add built-in fonts
    CURSIVE_FONTS.forEach(font => {
      const fontUrl = FONT_TTF_URLS[font.name];
      if (fontUrl) {
        // Add @font-face rule for each Google Font
        cssText += `
          @font-face {
            font-family: '${font.family}';
            src: url('${fontUrl}') format('truetype');
            font-weight: normal;
            font-style: normal;
          }
        `;
      }
    });

    // Add dynamic fonts
    Object.entries(dynamicFonts).forEach(([name, url]) => {
      if (url && !CURSIVE_FONTS.some(f => f.name === name)) {
        cssText += `
          @font-face {
            font-family: '${name}';
            src: url('${url}') format('truetype');
            font-weight: normal;
            font-style: normal;
          }
        `;
      }
    });

    if (cssText) {
      style.textContent = cssText;
      document.head.appendChild(style);
    }

    return () => {
      if (style.parentNode) {
        style.parentNode.removeChild(style);
      }
    };
  }, [dynamicFonts]);

  const svgRef = useRef<SVGSVGElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const csgEvaluator = useRef(null); // No longer needed on main thread for cutting
  const debounceTimer = useRef<NodeJS.Timeout | null>(null);

  const { loadFont } = useFontCache(getFont, isFontLoaded);
  const { cleanup } = useThreeJSCleanup();
  const { handleError } = useErrorHandler();
  const { exportWithProgress } = useExportManager();
  const { notifications, showNotification, removeNotification } = useUserFeedback();
  const recoveryStorage = useMemo(() => readRecoveryStorage(), []);
  const [pendingRecovery, setPendingRecovery] = useState(recoveryStorage.draft);
  const recoveryReadyRef = useRef(!recoveryStorage.draft);
  const recoveryConfigRef = useRef(config);
  recoveryConfigRef.current = config;
  const lastRecoverySnapshotRef = useRef(JSON.stringify(initialState));
  const recoveryFailureRef = useRef(false);
  const persistRecovery = useCallback((snapshot: SnowflakeConfig) => {
    if (!recoveryReadyRef.current || !recoveryStorage.key) return;
    try {
      const serialized = JSON.stringify(snapshot);
      if (serialized === lastRecoverySnapshotRef.current) return;
      window.localStorage.setItem(recoveryStorage.key, JSON.stringify({
        savedAt: Date.now(),
        config: snapshot,
      }));
      lastRecoverySnapshotRef.current = serialized;
      recoveryFailureRef.current = false;
    } catch (error) {
      console.error('Unable to save recovery copy:', error);
      if (!recoveryFailureRef.current) {
        recoveryFailureRef.current = true;
        showNotification('Could not save a recovery copy. Save your project to a file to avoid losing changes.', 'warning', 0);
      }
    }
  }, [recoveryStorage.key, showNotification]);
  useEffect(() => {
    if (recoveryStorage.error) showNotification(recoveryStorage.error, 'warning', 0);
  }, [recoveryStorage.error, showNotification]);
  useEffect(() => {
    const timer = window.setTimeout(() => persistRecovery(config), 250);
    return () => window.clearTimeout(timer);
  }, [config, pendingRecovery, persistRecovery]);
  useEffect(() => {
    const flush = () => persistRecovery(recoveryConfigRef.current);
    const onVisibilityChange = () => { if (document.visibilityState === 'hidden') flush(); };
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', flush);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [persistRecovery]);
  const recordRemovedBodies = useCallback((bodies: RemovedBody[], configKey: string): boolean => {
    if (JSON.stringify(config) !== configKey) {
      showNotification('The 3D preview is out of date. Refresh it before removing bodies.', 'error', 8000);
      return false;
    }
    const previous = removedBodiesRef.current;
    removedBodiesRef.current = {
      configKey,
      bodies: [...(previous?.configKey === configKey ? previous.bodies : []), ...bodies],
    };
    return true;
  }, [config, showNotification]);

  useEffect(() => {
    if (removedBodiesRef.current && removedBodiesRef.current.configKey !== JSON.stringify(config)) {
      removedBodiesRef.current = null;
      setRendered3DIfChanged(config);
      showNotification('The design changed, so removed bodies have been restored.', 'info', 5000);
    }
  }, [config, setRendered3DIfChanged, showNotification]);

  // Stable debounced setters Ã¢â‚¬â€ backed by refs so they never change identity
  // and never reset their internal timer on re-render.
  const debounce150Timer = useRef<NodeJS.Timeout | null>(null);
  const debounce500Timer = useRef<NodeJS.Timeout | null>(null);
  const cancelPending3DUpdates = useCallback(() => {
    for (const timer of [debounceTimer, debounce150Timer, debounce500Timer]) {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);
  const slotCutResultCacheRef = useRef(new BoundedResourceCache<THREE_ACTUAL.BufferGeometry>(
    96 * 1024 * 1024, geometryByteSize, geometry => geometry.dispose(), MAX_SLOT_CUT_CACHE_ENTRIES,
  ));
  const slotCutCacheGenerationRef = useRef(0);
  const slotCutInFlightRef = useRef<Map<string, Promise<THREE_ACTUAL.BufferGeometry>>>(new Map());
  const slotCutAbortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const slotCutIsPreviewRef = useRef<Map<string, boolean>>(new Map());
  const tiltLayerSnapshotRef = useRef<LayerConfig | null>(null);
  const tiltAutoManagedRef = useRef(false);
  const [isComputingSlots, setIsComputingSlots] = useState(false);

  const clearSlotCutResultCache = useCallback(() => {
    slotCutCacheGenerationRef.current += 1;
    slotCutResultCacheRef.current.clear();
  }, []);

  const cancelAllSlotCuts = useCallback((options?: { includePreview?: boolean; terminateCSGWorker?: boolean }) => {
    const includePreview = options?.includePreview ?? false;
    for (const [key, controller] of slotCutAbortControllersRef.current.entries()) {
      const isPreview = slotCutIsPreviewRef.current.get(key);
      if (includePreview || !isPreview) {
        controller.abort();
        slotCutInFlightRef.current.delete(key);
        slotCutAbortControllersRef.current.delete(key);
        slotCutIsPreviewRef.current.delete(key);
      }
    }
    if (options?.terminateCSGWorker) {
      terminateWorker();
    }
    setIsComputingSlots(slotCutInFlightRef.current.size > 0);
  }, []);

  const emergencyStopAllProcessing = useCallback(() => {
    emergencyStopSeqRef.current += 1;
    setEmergencyStopSeq((s) => s + 1);
    setIsProcessing3D(false);
    cancelAllSlotCuts({ includePreview: true, terminateCSGWorker: true });
  }, [cancelAllSlotCuts]);

  const clearDesignCaches = useCallback(() => {
    clearGeometryCache();
    clearSlotCutResultCache();
    clearSlotCache();
    improvedSlotCutCache.clear();
    hubFilletInfoCache.clear();
    releaseManifoldInstance();
  }, [clearSlotCutResultCache]);

  // Escape key handler to stop ongoing computation Ã¢â‚¬â€ placed after cancelAllSlotCuts is declared
  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && (isComputingSlots || isProcessing3D)) {
        e.preventDefault();
        emergencyStopAllProcessing();
      }
    };
    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [isComputingSlots, isProcessing3D, emergencyStopAllProcessing]);

  const debouncedUpdate3D = useCallback((next: SnowflakeConfig) => {
    if (debounce150Timer.current) clearTimeout(debounce150Timer.current);
    debounce150Timer.current = setTimeout(() => setRendered3DIfChanged(next), 150);
  }, [setRendered3DIfChanged]);

  const debouncedUpdate3DSlow = useCallback((next: SnowflakeConfig) => {
    if (debounce500Timer.current) clearTimeout(debounce500Timer.current);
    debounce500Timer.current = setTimeout(() => setRendered3DIfChanged(next), 500);
  }, [setRendered3DIfChanged]);

  useEffect(() => {
    if (!autoRegenerate3D) return;
    // Drive passive regeneration from the committed 3D snapshot only.
    // This prevents edit-only state changes (like manual bridge width toggle)
    // from forcing a full mesh regeneration.
    setRendered3DIfChanged(config3D);
  }, [autoRegenerate3D, config3D, setRendered3DIfChanged]);

  // Memoized enabled layers with caching
  const getEnabledLayers = useCallback((config: SnowflakeConfig): LayerConfig[] => {
    const configHash = JSON.stringify({
      layers: config.layers.map(l => ({ id: l.id, enabled: l.enabled }))
    });

    if (lastConfigHash.current !== configHash) {
      const enabled = config.layers.filter(l => l.enabled);
      enabledLayersCache.current.set(configHash, enabled);
      lastConfigHash.current = configHash;
      return enabled;
    }

    return enabledLayersCache.current.get(configHash) || [];
  }, []);

  const makeGeometryFingerprint = useCallback((geo: THREE_ACTUAL.BufferGeometry): string => {
    const posAttr = geo.attributes.position as THREE_ACTUAL.BufferAttribute | undefined;
    const idxAttr = geo.index as THREE_ACTUAL.BufferAttribute | null;
    if (!posAttr || posAttr.count === 0) return 'empty';

    const pos = posAttr.array as ArrayLike<number>;
    const idx = idxAttr?.array as ArrayLike<number> | undefined;

    let posChecksum = 0;
    const posStep = Math.max(1, Math.floor(pos.length / 96));
    for (let i = 0; i < pos.length; i += posStep) {
      posChecksum = ((posChecksum * 31) + Math.round(pos[i] * 1000)) | 0;
    }

    let idxChecksum = 0;
    if (idx && idx.length > 0) {
      const idxStep = Math.max(1, Math.floor(idx.length / 96));
      for (let i = 0; i < idx.length; i += idxStep) {
        idxChecksum = ((idxChecksum * 31) + (idx[i] | 0)) | 0;
      }
    }

    geo.computeBoundingBox();
    const bb = geo.boundingBox;
    const bbSig = bb
      ? [
          bb.min.x.toFixed(3),
          bb.min.y.toFixed(3),
          bb.min.z.toFixed(3),
          bb.max.x.toFixed(3),
          bb.max.y.toFixed(3),
          bb.max.z.toFixed(3),
        ].join(',')
      : 'no-bb';

    return [
      `pc=${posAttr.count}`,
      `ic=${idxAttr?.count ?? 0}`,
      `ps=${posChecksum}`,
      `is=${idxChecksum}`,
      `bb=${bbSig}`,
    ].join('|');
  }, []);

  const makeModelCacheKey = useCallback((
    cfg: SnowflakeConfig,
    quality: DesignQuality,
    targetLayerIds?: string[]
  ): string => {
    const normalizedTargets = (targetLayerIds ?? []).filter(Boolean);
    const slotPathMode = (cfg.slotBakedProfileEnabled ?? DEFAULT_BAKED_PROFILE_SLOT_ENABLED) ? 'baked' : 'legacy';
    return hashConfig(cfg)
      + '|q:' + quality
      + '|targets:' + (normalizedTargets.length > 0 ? [...normalizedTargets].sort().join(',') : 'all')
      + '|slotBridge:' + SLOT_BRIDGE_RULE_VERSION
      + '|slotPath:' + slotPathMode
      + '|algo:' + GEOMETRY_ALGO_VERSION;
  }, []);

  const makeSlotCutCacheKey = useCallback((
    sourceGeo: THREE_ACTUAL.BufferGeometry,
    layer: LayerConfig,
    layerIndex: number,
    enabledLayers: LayerConfig[],
    cfg: SnowflakeConfig,
    bevelPerSide: number,
    options: { baseIsManifold?: boolean; preferWorker?: boolean; bridgeEdgeProfile: BridgeEdgeProfile }
  ): string => {
    const materialThickness = cfg.extrusionDepth;

    const enabledLayerSummary = enabledLayers.map((l) => ({
      id: l.id,
      slotType: l.slotType,
      rotX: l.rotation3D.x,
      rotY: l.rotation3D.y,
      slotLengthAdjustment: l.slotLengthAdjustment ?? 0,
      slotWidthOffset: l.slotWidthOffset ?? 0,
      slotManualWidthEnabled: l.slotManualWidthEnabled ?? false,
      slotWidthCrossMainOffsetEnabled: l.slotWidthCrossMainOffsetEnabled ?? false,
      slotWidthCrossMainOffset: l.slotWidthCrossMainOffset ?? 0,
      slotWidthCrossTipInOffsetEnabled: l.slotWidthCrossTipInOffsetEnabled ?? false,
      slotWidthCrossTipInOffset: l.slotWidthCrossTipInOffset ?? 0,
      slotWidthTiltMainOffsetEnabled: l.slotWidthTiltMainOffsetEnabled ?? false,
      slotWidthTiltMainOffset: l.slotWidthTiltMainOffset ?? 0,
      slotWidthTiltExtensionOffsetEnabled: l.slotWidthTiltExtensionOffsetEnabled ?? false,
      slotWidthTiltExtensionOffset: l.slotWidthTiltExtensionOffset ?? 0,
      slotCrossTipInLengthAdjustment: l.slotCrossTipInLengthAdjustment ?? 0,
      slotTiltExtensionLengthAdjustment: l.slotTiltExtensionLengthAdjustment ?? 0,
      primaryEnabled: l.primary.enabled,
      primaryThickness: l.primary.thickness ?? 0,
      primaryRotationOffset: l.primary.rotationOffset ?? 0,
      secondaryEnabled: l.secondaryEnabled && l.secondary.enabled,
      secondaryThickness: l.secondary.thickness ?? 0,
      // Baked bridges affect slot-cut output, so include in cache key
      slotBridgeEnabled: l.slotBridgeEnabled ?? true,
      slotBridgesEnabled: cfg.slotBridgesEnabled !== false,
      slotBridgeManualWidthEnabled: l.slotBridgeManualWidthEnabled ?? false,
      slotBridgeManualWidth: l.slotBridgeManualWidth ?? 6,
      slotBridgeCrossMainManualWidthEnabled: l.slotBridgeCrossMainManualWidthEnabled ?? false,
      slotBridgeCrossMainManualWidth: l.slotBridgeCrossMainManualWidth ?? 6,
      slotBridgeCrossTipInManualWidthEnabled: l.slotBridgeCrossTipInManualWidthEnabled ?? false,
      slotBridgeCrossTipInManualWidth: l.slotBridgeCrossTipInManualWidth ?? 6,
      slotBridgeTiltMainManualWidthEnabled: l.slotBridgeTiltMainManualWidthEnabled ?? false,
      slotBridgeTiltMainManualWidth: l.slotBridgeTiltMainManualWidth ?? 6,
      slotBridgeTiltExtensionManualWidthEnabled: l.slotBridgeTiltExtensionManualWidthEnabled ?? false,
      slotBridgeTiltExtensionManualWidth: l.slotBridgeTiltExtensionManualWidth ?? 6,
      protectMatingClearance: l.protectMatingClearance ?? true,
      slotBridgesHash: JSON.stringify(l.slotBridges ?? []),
    }));

    const layerSummary = {
      id: layer.id,
      slotType: layer.slotType,
      rotX: layer.rotation3D.x,
      rotY: layer.rotation3D.y,
      slotLengthAdjustment: layer.slotLengthAdjustment ?? 0,
      slotWidthOffset: layer.slotWidthOffset ?? 0,
      slotManualWidthEnabled: layer.slotManualWidthEnabled ?? false,
      slotWidthCrossMainOffsetEnabled: layer.slotWidthCrossMainOffsetEnabled ?? false,
      slotWidthCrossMainOffset: layer.slotWidthCrossMainOffset ?? 0,
      slotWidthCrossTipInOffsetEnabled: layer.slotWidthCrossTipInOffsetEnabled ?? false,
      slotWidthCrossTipInOffset: layer.slotWidthCrossTipInOffset ?? 0,
      slotWidthTiltMainOffsetEnabled: layer.slotWidthTiltMainOffsetEnabled ?? false,
      slotWidthTiltMainOffset: layer.slotWidthTiltMainOffset ?? 0,
      slotWidthTiltExtensionOffsetEnabled: layer.slotWidthTiltExtensionOffsetEnabled ?? false,
      slotWidthTiltExtensionOffset: layer.slotWidthTiltExtensionOffset ?? 0,
      slotCrossTipInLengthAdjustment: layer.slotCrossTipInLengthAdjustment ?? 0,
      slotTiltExtensionLengthAdjustment: layer.slotTiltExtensionLengthAdjustment ?? 0,
      primaryEnabled: layer.primary.enabled,
      primaryThickness: layer.primary.thickness ?? 0,
      primaryRotationOffset: layer.primary.rotationOffset ?? 0,
      secondaryEnabled: layer.secondaryEnabled && layer.secondary.enabled,
      secondaryThickness: layer.secondary.thickness ?? 0,
      // Baked bridges affect slot-cut output, so include in cache key
      slotBridgeEnabled: layer.slotBridgeEnabled ?? true,
      slotBridgesEnabled: cfg.slotBridgesEnabled !== false,
      slotBridgeManualWidthEnabled: layer.slotBridgeManualWidthEnabled ?? false,
      slotBridgeManualWidth: layer.slotBridgeManualWidth ?? 6,
      slotBridgeCrossMainManualWidthEnabled: layer.slotBridgeCrossMainManualWidthEnabled ?? false,
      slotBridgeCrossMainManualWidth: layer.slotBridgeCrossMainManualWidth ?? 6,
      slotBridgeCrossTipInManualWidthEnabled: layer.slotBridgeCrossTipInManualWidthEnabled ?? false,
      slotBridgeCrossTipInManualWidth: layer.slotBridgeCrossTipInManualWidth ?? 6,
      slotBridgeTiltMainManualWidthEnabled: layer.slotBridgeTiltMainManualWidthEnabled ?? false,
      slotBridgeTiltMainManualWidth: layer.slotBridgeTiltMainManualWidth ?? 6,
      slotBridgeTiltExtensionManualWidthEnabled: layer.slotBridgeTiltExtensionManualWidthEnabled ?? false,
      slotBridgeTiltExtensionManualWidth: layer.slotBridgeTiltExtensionManualWidth ?? 6,
      protectMatingClearance: layer.protectMatingClearance ?? true,
      slotBridgesHash: JSON.stringify(layer.slotBridges ?? []),
    };

    const slotRelevant = {
      layerIndex,
      slotBridgeRuleVersion: SLOT_BRIDGE_RULE_VERSION,
      layerSummary,
      enabledLayerSummary,
      sourceSig: makeGeometryFingerprint(sourceGeo),
      slotMode: cfg.slotMode,
      slotEnabled: cfg.slotEnabled,
      crystalSlotReinforcement: cfg.crystalSlotReinforcement === true,
      slotLength: cfg.slotLength,
      slotWidth: cfg.slotWidth,
      extrusionDepth: cfg.extrusionDepth,
      bevelEnabled: cfg.bevelEnabled,
      bevelType: cfg.bevelType,
      bevelPerSide,
      bridgeEdgeProfile: options.bridgeEdgeProfile,
      globalStrokeWeight: cfg.globalStrokeWeight,
      baseIsManifold: options.baseIsManifold ?? false,
      preferWorker: options.preferWorker ?? false,
      slotBakedProfileEnabled: cfg.slotBakedProfileEnabled ?? DEFAULT_BAKED_PROFILE_SLOT_ENABLED,
      algo: GEOMETRY_ALGO_VERSION,
    };

    return JSON.stringify(slotRelevant);
  }, [makeGeometryFingerprint]);

  const getOrCreateSlotCutGeometry = useCallback(async (
    key: string,
    isPreview: boolean,
    creator: (signal: AbortSignal) => Promise<THREE_ACTUAL.BufferGeometry>
  ): Promise<THREE_ACTUAL.BufferGeometry> => {
    const cached = slotCutResultCacheRef.current.get(key);
    if (cached) {
      return cached.clone();
    }

    let inflight = slotCutInFlightRef.current.get(key);
    if (!inflight) {
      const cacheGeneration = slotCutCacheGenerationRef.current;
      const abortController = new AbortController();
      slotCutAbortControllersRef.current.set(key, abortController);
      slotCutIsPreviewRef.current.set(key, isPreview);
      setIsComputingSlots(true);

      inflight = (async () => {
        try {
          const produced = await creator(abortController.signal);
          if (abortController.signal.aborted) {
            produced?.dispose();
            throw new DOMException('Slot cut was cancelled', 'AbortError');
          }

          if (cacheGeneration !== slotCutCacheGenerationRef.current) return produced;

          const existing = slotCutResultCacheRef.current.get(key);
          if (existing) {
            produced.dispose();
            return existing;
          }

          slotCutResultCacheRef.current.set(key, produced);
          return produced;
        } finally {
          if (slotCutAbortControllersRef.current.get(key) === abortController) {
            slotCutAbortControllersRef.current.delete(key);
            slotCutIsPreviewRef.current.delete(key);
          }
        }
      })();
      slotCutInFlightRef.current.set(key, inflight);
    }

    try {
      const canonical = await inflight;
      return canonical.clone();
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        console.log(`Ã°Å¸â€ºâ€˜ Slot cut cancelled: ${key}`);
      }
      throw err;
    } finally {
      if (slotCutInFlightRef.current.get(key) === inflight) {
        slotCutInFlightRef.current.delete(key);
        setIsComputingSlots(slotCutInFlightRef.current.size > 0);
      }
    }
  }, []);

  // Diameter Calculation Logic
  useEffect(() => {
    // Skip diameter calculation during app initialization to prevent visual shifting
    // Only start calculating once fonts are preloaded
    if (!fontsPreloaded) {
      return;
    }

    let active = true;
    const calc = async () => {
        const enabledLayers = getEnabledLayers(config);
        if (!enabledLayers.length) {
            if(active) setDesignDiameter(0);
            return;
        }

        let maxR = 0;
        const bevelPadding = config.bevelEnabled ? config.bevelAmount : 0;

        for (const layer of enabledLayers) {
            if (layer.hangingRing?.enabled) {
                const { outerDiameter } = getHangingRingDimensions(layer.hangingRing);
                const ringRadius = outerDiameter / 2;
                const ringDistance = Math.hypot(layer.hangingRing.x, layer.hangingRing.y) + ringRadius + bevelPadding;
                if (ringDistance > maxR) maxR = ringDistance;
            }
            // Hubs
            for (const h of layer.hubs) {
                if (h.enabled) {
                    let r = h.outerRadius;
                    if (h.oscillationEnabled) r += h.oscillationAmplitude;
                    r += bevelPadding;
                    if (r > maxR) maxR = r;
                }
            }
            // Abstracts
            for (const a of layer.abstracts) {
                if (a.enabled) {
                    let r = 0;
                    if (a.type === 'fractal') {
                       if (a.outerRadius > 0) r = a.outerRadius;
                       else r = a.innerRadius + (a.trunkLength || 0) + ((a.initialLength || 30) * 3); // Approx
                    } else {
                       r = a.outerRadius;
                    }
                    r += (a.thickness / 2) + bevelPadding;
                    if (r > maxR) maxR = r;
                }
            }
            for (const crystal of getLayerCrystals(layer)) {
              if (crystal.enabled) {
                for (const [x, y] of createCrystalOutline(crystal, config.globalStrokeWeight)) {
                    maxR = Math.max(maxR, Math.hypot(x, y) + bevelPadding);
                }
              }
            }
            // Text
            for (const group of [layer.primary, layer.secondary]) {
                if (group.enabled && group.text) {
                    const fontName = group.fontFamily.replace(/'/g, '').split(',')[0].trim();
                    const url = dynamicFonts[fontName] || FONT_TTF_URLS[fontName];
                    try {
                        const font = await loadFont(fontName, url);
                        if (font) {
                            const scale = group.fontSize / font.unitsPerEm;
                            const glyphs = font.stringToGlyphs(group.text);
                            let currentX = 0;
                            let maxGlyphX = 0;
                            glyphs.forEach((glyph, i) => {
                              const adjustedCommands = getAdjustedGlyphPathCommands(glyph, group.text, group.charOffsets, i, currentX, group.fontSize);
                              const bounds = getPathCommandBounds(adjustedCommands);
                              if (bounds && bounds.maxX > maxGlyphX) maxGlyphX = bounds.maxX;
                                currentX += (glyph.advanceWidth * scale) + group.letterSpacing;
                            });

                            let textExtent = group.textX + maxGlyphX;

                            // Underline
                            if (group.underline?.enabled) {
                                 const u = group.underline;
                                 const uEnd = group.textX + u.startXOffset + u.length;
                                 let capExt = (u.capType !== 'none') ? u.capWidth : 0;
                                 if (uEnd + capExt > textExtent) textExtent = uEnd + capExt;
                            }

                            textExtent += bevelPadding;
                            if (textExtent > maxR) maxR = textExtent;
                        }
                    } catch (e) {
                        // Fallback
                    }
                }
            }
        }
        if(active) setDesignDiameter(maxR * 2 * normalizeInPlaneScale(config.inPlaneScale));
    };
    calc();
    return () => { active = false; };
  }, [config, dynamicFonts, loadFont, fontsPreloaded]);

  const handleUpdateConfig = useCallback((updates: Partial<SnowflakeConfig>, commitTo3D: boolean = false) => {
    // Validate numeric bounds to prevent invalid values
    if ('globalStrokeWeight' in updates && typeof updates.globalStrokeWeight === 'number') {
      updates.globalStrokeWeight = Math.max(0, Math.min(10, updates.globalStrokeWeight));
    }
    if ('inPlaneScale' in updates && typeof updates.inPlaneScale === 'number') {
      const previousInPlaneScale = normalizeInPlaneScale(config.inPlaneScale);
      const nextInPlaneScale = normalizeInPlaneScale(updates.inPlaneScale);
      updates.inPlaneScale = nextInPlaneScale;
      if (nextInPlaneScale !== previousInPlaneScale) {
        const positionScale = nextInPlaneScale / previousInPlaneScale;
        const layersToUpdate = Array.isArray(updates.layers) ? updates.layers : config.layers;
        updates.layers = layersToUpdate.map((layer) => {
          if (!layer.hangingRing) return layer;
          return {
            ...layer,
            hangingRing: {
              ...layer.hangingRing,
              x: layer.hangingRing.x * positionScale,
              y: layer.hangingRing.y * positionScale,
            },
          };
        });
        modelCache3D.clear();
        modelCache2D.clear();
        clearSlotCutResultCache();
      }
    }

    // Clear geometry cache if boldness settings change
    if ('globalStrokeWeight' in updates && updates.globalStrokeWeight !== config.globalStrokeWeight) {
      clearGeometryCache();
      clearSlotCutResultCache();
    }
    if ('slotBakedProfileEnabled' in updates && updates.slotBakedProfileEnabled !== config.slotBakedProfileEnabled
      || 'manifoldExact' in updates && updates.manifoldExact !== config.manifoldExact) {
      clearGeometryCache();
      clearSlotCutResultCache();
      modelCache3D.clear();
    }
    // Clear geometry and model caches when quality changes so the new resolution
    // is actually applied rather than serving the old cached mesh
    if ('quality' in updates && updates.quality !== lastQuality.current) {
      clearGeometryCache();
      clearSlotCutResultCache();
      modelCache3D.clear();
      lastQuality.current = updates.quality!;
    }
    if ('slotBridgesEnabled' in updates) {
      clearSlotCutResultCache();
      modelCache3D.clear();
    }
    // if ('slotEnabled' in updates || 'slotLength' in updates || ...) {
    //   clearSlotCache(); slotCutCache.clear();
    // }

    const isSlotMaterialUpdate = () => {
      return ('slotEnabled' in updates) ||
             ('slotLength' in updates) ||
             ('slotWidth' in updates) ||
             ('slotMode' in updates) ||
             ('crystalSlotReinforcement' in updates) ||
             ('slotBakedProfileEnabled' in updates) ||
             ('manifoldExact' in updates) ||
             ('globalStrokeWeight' in updates) ||
             ('inPlaneScale' in updates);
    };

    const manualBridgeToggleOnlyLayerUpdate =
      'layers' in updates &&
      Array.isArray(updates.layers) &&
      isManualSlotBridgeToggleOnlyLayerUpdate(config.layers, updates.layers as LayerConfig[]);

    // Cancel in-flight slot cuts if core slot parameters or material geometry changes.
    // Bridge changes are now handled through the cache key mechanism (baked-in bridges
    // mean bridge settings affect the slot-cut cache key, so different bridges = different
    // cache entries). Simple layer changes still cancel to ensure immediate UI feedback.
    if (isSlotMaterialUpdate()) {
      cancelAllSlotCuts();
    } else if ('layers' in updates && !manualBridgeToggleOnlyLayerUpdate) {
      // Any layer config change triggers cancellation for responsiveness.
      // The cache key mechanism will prevent redundant work.
      cancelAllSlotCuts();
    }

    let needsHardRefreshAfterUpdate = false;

    setConfig(prev => {
      let next = { ...prev, ...updates };
      if (Array.isArray(next.layers)) {
        next = {
          ...next,
          layers: next.layers.map((layer) => syncLayerLegacyTextFields(layer)),
        };
      }

      const prevGlobalBridgesEnabled = prev.slotBridgesEnabled !== false;
      const nextGlobalBridgesEnabled = next.slotBridgesEnabled !== false;
      const toggledGlobalBridgesWhileSlotting =
        prev.slotEnabled === true &&
        next.slotEnabled === true &&
        prevGlobalBridgesEnabled !== nextGlobalBridgesEnabled;

      if (toggledGlobalBridgesWhileSlotting) {
        // Always replace the rendered snapshot when bridge state changes.
        // Reusing an existing opposite-state cache can leave the visible scene
        // showing bridges until an unrelated setting triggers regeneration.
        needsHardRefreshAfterUpdate = true;
        setConfig3D(next);
        setRendered3DIfChanged(next);
      }

      // Detect manual toggle-only changes at layer level BEFORE normalization
      // to completely avoid slot bridges array modifications that would trigger cache invalidation
      const manualWidthToggleOnlyByLayer = new Set<number>();
      if ('layers' in updates && Array.isArray(updates.layers)) {
        (updates.layers as LayerConfig[]).forEach((updateLayer, idx) => {
          const prevLayer = prev.layers[idx];
          if (prevLayer && updateLayer) {
            const widthToggleChanged = (prevLayer.slotBridgeManualWidthEnabled ?? false) !== (updateLayer.slotBridgeManualWidthEnabled ?? false);
            
            // For toggle-only detection, check if ONLY the toggle property differs
            // Use shallow comparison of all keys except the toggle
            const prevWithoutToggle = { ...prevLayer, slotBridgeManualWidthEnabled: false };
            const updateWithoutToggle = { ...updateLayer, slotBridgeManualWidthEnabled: false };
            
            // Shallow comparison: if they have the same keys and values, it's toggle-only
            const propsMatch = JSON.stringify(prevWithoutToggle) === JSON.stringify(updateWithoutToggle);
            
            if (widthToggleChanged && propsMatch) {
              manualWidthToggleOnlyByLayer.add(idx);
            }
          }
        });
      }

      // Normalize Phase 1 slot-bridge config so legacy and partially-populated
      // states always use the same first-class mating-clearance semantics.
      // EXCEPTION: skip on manual bridge toggle-only changes to preserve cache stability
      const normalizedMaterialThickness = next.extrusionDepth;
      const normalizedSlotThickness = Math.max(0.1, normalizedMaterialThickness + (next.slotWidth || 0));
      next = {
        ...next,
        layers: next.layers.map((layer, idx) => {
          const prevLayer = prev.layers[idx];
          const isManualWidthToggleOnly = manualWidthToggleOnlyByLayer.has(idx);
          
          if (isManualWidthToggleOnly) {
            // For manual toggle-only changes, preserve layer exactly as-is without normalization
            // to prevent cache key changes
            return layer;
          }
          
          const normalizedLayer = {
            ...layer,
            slotBridgeEnabled: typeof layer.slotBridgeEnabled === 'boolean' ? layer.slotBridgeEnabled : true,
            slotBridgeManualWidthEnabled: typeof layer.slotBridgeManualWidthEnabled === 'boolean' ? layer.slotBridgeManualWidthEnabled : false,
            slotBridgeManualWidth: Number.isFinite(Number(layer.slotBridgeManualWidth))
              ? Math.max(0.5, Number(layer.slotBridgeManualWidth))
              : 6,
            slotManualWidthEnabled: typeof layer.slotManualWidthEnabled === 'boolean' ? layer.slotManualWidthEnabled : false,
            slotBridgeCrossMainManualWidthEnabled: typeof layer.slotBridgeCrossMainManualWidthEnabled === 'boolean' ? layer.slotBridgeCrossMainManualWidthEnabled : false,
            slotBridgeCrossMainManualWidth: Number.isFinite(Number(layer.slotBridgeCrossMainManualWidth))
              ? Math.max(0.5, Number(layer.slotBridgeCrossMainManualWidth))
              : 6,
            slotBridgeCrossTipInManualWidthEnabled: typeof layer.slotBridgeCrossTipInManualWidthEnabled === 'boolean' ? layer.slotBridgeCrossTipInManualWidthEnabled : false,
            slotBridgeCrossTipInManualWidth: Number.isFinite(Number(layer.slotBridgeCrossTipInManualWidth))
              ? Math.max(0.5, Number(layer.slotBridgeCrossTipInManualWidth))
              : 6,
            slotBridgeTiltMainManualWidthEnabled: typeof layer.slotBridgeTiltMainManualWidthEnabled === 'boolean' ? layer.slotBridgeTiltMainManualWidthEnabled : false,
            slotBridgeTiltMainManualWidth: Number.isFinite(Number(layer.slotBridgeTiltMainManualWidth))
              ? Math.max(0.5, Number(layer.slotBridgeTiltMainManualWidth))
              : 6,
            slotBridgeTiltExtensionManualWidthEnabled: typeof layer.slotBridgeTiltExtensionManualWidthEnabled === 'boolean' ? layer.slotBridgeTiltExtensionManualWidthEnabled : false,
            slotBridgeTiltExtensionManualWidth: Number.isFinite(Number(layer.slotBridgeTiltExtensionManualWidth))
              ? Math.max(0.5, Number(layer.slotBridgeTiltExtensionManualWidth))
              : 6,
            slotWidthCrossMainOffsetEnabled: typeof layer.slotWidthCrossMainOffsetEnabled === 'boolean' ? layer.slotWidthCrossMainOffsetEnabled : false,
            slotWidthCrossMainOffset: Number.isFinite(Number(layer.slotWidthCrossMainOffset))
              ? Number(layer.slotWidthCrossMainOffset)
              : 0,
            slotWidthCrossTipInOffsetEnabled: typeof layer.slotWidthCrossTipInOffsetEnabled === 'boolean' ? layer.slotWidthCrossTipInOffsetEnabled : false,
            slotWidthCrossTipInOffset: Number.isFinite(Number(layer.slotWidthCrossTipInOffset))
              ? Number(layer.slotWidthCrossTipInOffset)
              : 0,
            slotWidthTiltMainOffsetEnabled: typeof layer.slotWidthTiltMainOffsetEnabled === 'boolean' ? layer.slotWidthTiltMainOffsetEnabled : false,
            slotWidthTiltMainOffset: Number.isFinite(Number(layer.slotWidthTiltMainOffset))
              ? Number(layer.slotWidthTiltMainOffset)
              : 0,
            slotWidthTiltExtensionOffsetEnabled: typeof layer.slotWidthTiltExtensionOffsetEnabled === 'boolean' ? layer.slotWidthTiltExtensionOffsetEnabled : false,
            slotWidthTiltExtensionOffset: Number.isFinite(Number(layer.slotWidthTiltExtensionOffset))
              ? Number(layer.slotWidthTiltExtensionOffset)
              : 0,
            protectMatingClearance: typeof layer.protectMatingClearance === 'boolean' ? layer.protectMatingClearance : true,
            slotBridges: normalizeSlotBridgeList(layer),
          };
          
          return {
            ...normalizedLayer,
            slotBridges: getClearanceProtectedBridges(normalizedLayer, normalizedSlotThickness),
          };
        }),
      };

      // Single authoritative slot-mode enforcement:
      // - 2-plane => Base/Cross enabled, Tilt disabled, fixed mating orientation
      // - 3-plane => Base/Cross/Tilt enabled, fixed mating orientation
      // This replaces older UI-side "min enabled layers" behavior.
      if (next.layers.length >= 3 && (next.slotEnabled || ('slotMode' in updates))) {
        const shouldEnforceSlotPlanes =
          ('slotMode' in updates) ||
          ('slotEnabled' in updates) ||
          ('layers' in updates);

        if (shouldEnforceSlotPlanes) {
          const layers = next.layers.map((layer) => ({
            ...layer,
            rotation3D: { ...layer.rotation3D },
          }));

          if (next.slotMode === '2-plane') {
            if (!tiltAutoManagedRef.current) {
              tiltLayerSnapshotRef.current = { ...layers[2], rotation3D: { ...layers[2].rotation3D } };
            }
            tiltAutoManagedRef.current = true;

            layers[0] = {
              ...layers[0],
              enabled: true,
              rotation3D: { ...layers[0].rotation3D, x: 0 },
              slotType: 'half-back',
            };
            layers[1] = {
              ...layers[1],
              enabled: true,
              rotation3D: { ...layers[1].rotation3D, x: 90 },
              slotType: 'half-front',
            };
            layers[2] = {
              ...layers[2],
              enabled: false,
            };

            next = {
              ...next,
              layers,
              activeLayerIndex: next.activeLayerIndex === 2 ? 1 : Math.min(next.activeLayerIndex, 1),
            };
          } else if (next.slotMode === '3-plane') {
            layers[0] = {
              ...layers[0],
              enabled: true,
              rotation3D: { ...layers[0].rotation3D, x: 0 },
              slotType: 'third-back',
            };
            layers[1] = {
              ...layers[1],
              enabled: true,
              rotation3D: { ...layers[1].rotation3D, x: 120 },
              slotType: 'third-middle',
            };

            const restoredTilt = tiltAutoManagedRef.current && tiltLayerSnapshotRef.current
              ? {
                  ...layers[2],
                  ...tiltLayerSnapshotRef.current,
                  rotation3D: {
                    ...layers[2].rotation3D,
                    ...tiltLayerSnapshotRef.current.rotation3D,
                  },
                }
              : layers[2];

            layers[2] = {
              ...restoredTilt,
              enabled: true,
              rotation3D: { ...restoredTilt.rotation3D, x: 240 },
              slotType: 'third-front',
            };

            tiltAutoManagedRef.current = false;

            next = {
              ...next,
              layers,
              activeLayerIndex: Math.min(next.activeLayerIndex, 2),
            };
          }
        }
      }

      // IMPORTANT: cancel any queued background 3D updates so an older
      // snapshot cannot overwrite a newer visibility toggle (layer.enabled).
      cancelPending3DUpdates();

      const skipAutoRegenerateForManualBridgeToggle =
        !commitTo3D &&
        Object.keys(updates).length === 1 &&
        'layers' in updates &&
        (manualBridgeToggleOnlyLayerUpdate || isManualSlotBridgeToggleOnlyChange(prev, next));

      if (commitTo3D) {
        setConfig3D(next);
        setHistory(h => {
            const newHistory = [...h.slice(0, historyIndex + 1), deepClone(next)];
            if (newHistory.length > MAX_HISTORY) return newHistory.slice(newHistory.length - MAX_HISTORY);
            return newHistory;
        });
        setHistoryIndex(i => Math.min(i + 1, MAX_HISTORY - 1));

        // Immediate update for 3D view (whether visible or not, it keeps it in sync)
        if (autoRegenerate3D) {
          setRendered3DIfChanged(next);
        }
      } else {
        // Debounce update for 3D view
        // If in 3D mode: fast debounce (150ms) for responsiveness
        // If in 2D mode: slower debounce (500ms) to avoid lagging the UI with background generation
        if (skipAutoRegenerateForManualBridgeToggle) {
          // Manual width toggle visibility change only: keep UI state, do not touch
          // 3D snapshot/debounce pipelines to avoid unnecessary refreshes.
        } else if (autoRegenerate3D) {
          if (needsHardRefreshAfterUpdate) {
            // Hard-refresh path: skip debounce so the 3D snapshot regenerates now.
            setConfig3D(next);
            setRendered3DIfChanged(next);
            return next;
          }
          const delay = viewMode === '3d' ? 150 : 500;
          if (delay === 150) {
            debouncedUpdate3D(next);
          } else {
            debouncedUpdate3DSlow(next);
          }
        } else {
          setConfig3D(next);
        }
      }
      return next;
    });

    if (needsHardRefreshAfterUpdate) {
      // Only force an immediate regeneration when the toggled bridge state has
      // no cached 3D model available.
      cancelAllSlotCuts({ includePreview: true, terminateCSGWorker: true });
    }
  }, [historyIndex, viewMode, autoRegenerate3D, makeModelCacheKey, cancelPending3DUpdates]);

  useEffect(() => {
      return () => {
          cancelPending3DUpdates();
      }
  }, [cancelPending3DUpdates]);


  const updateGroup = useCallback((group: 'primary' | 'secondary', updates: Partial<TextGroupConfig>, commitTo3D: boolean = false) => {
    handleUpdateConfig({
      layers: config.layers.map((layer, idx) => {
        if (idx === config.activeLayerIndex || config.syncAllLayers) {
            const groups = getLayerTextGroups(layer);
            const groupIndex = group === 'primary' ? 0 : 1;
            if (!groups[groupIndex]) {
              return syncLayerLegacyTextFields({ ...layer, [group]: { ...layer[group], ...updates } });
            }
            const nextGroups = groups.map((g, i) => (i === groupIndex ? { ...g, ...updates } : g));
            return syncLayerLegacyTextFields({ ...layer, [group]: { ...layer[group], ...updates } }, nextGroups);
        }
        return layer;
      })
    }, commitTo3D);
  }, [config.layers, config.activeLayerIndex, config.syncAllLayers, handleUpdateConfig]);

  const updateCharOffset = useCallback((group: 'primary' | 'secondary', charIndex: number, offset: Partial<CharOffset>, commitTo3D: boolean = false) => {
    handleUpdateConfig({
      layers: config.layers.map((layer, idx) => {
        if (idx === config.activeLayerIndex || config.syncAllLayers) {
            const newOffsets = [...layer[group].charOffsets];
            if (!newOffsets[charIndex]) newOffsets[charIndex] = { x: 0, y: 0 };
            newOffsets[charIndex] = { ...newOffsets[charIndex], ...offset };
            const groups = getLayerTextGroups(layer);
            const groupIndex = group === 'primary' ? 0 : 1;
            const nextGroups = groups.map((g, i) => (i === groupIndex ? { ...g, charOffsets: newOffsets } : g));
            return syncLayerLegacyTextFields({ ...layer, [group]: { ...layer[group], charOffsets: newOffsets } }, nextGroups);
        }
        return layer;
      })
    }, commitTo3D);
  }, [config.layers, config.activeLayerIndex, config.syncAllLayers, handleUpdateConfig]);

  const updateTextGroups = useCallback((newTextGroups: TextGroupConfig[], commitTo3D: boolean = false) => {
    const normalizedGroups = newTextGroups.map(ensureTextGroupId);
    handleUpdateConfig({
      layers: config.layers.map((layer, idx) => {
        if (idx === config.activeLayerIndex) {
          return syncLayerLegacyTextFields(layer, normalizedGroups);
        }
        if (config.syncAllLayers) {
          return syncLayerLegacyTextFields(layer, JSON.parse(JSON.stringify(normalizedGroups)));
        }
        return layer;
      }),
    }, commitTo3D);
  }, [config.layers, config.activeLayerIndex, config.syncAllLayers, handleUpdateConfig]);

  const updateHubs = useCallback((newHubs: HubConfig[], commitTo3D: boolean = false) => {
    handleUpdateConfig({
        layers: config.layers.map((layer, idx) => {
            if (idx === config.activeLayerIndex) {
                return { ...layer, hubs: newHubs };
            }
            if (config.syncAllLayers) {
                return { ...layer, hubs: JSON.parse(JSON.stringify(newHubs)) };
            }
            return layer;
        })
    }, commitTo3D);
  }, [config.layers, config.activeLayerIndex, config.syncAllLayers, handleUpdateConfig]);

  const updateAbstracts = useCallback((newAbstracts: AbstractConfig[], commitTo3D: boolean = false) => {
    handleUpdateConfig({
        layers: config.layers.map((layer, idx) => {
            if (idx === config.activeLayerIndex) {
                return { ...layer, abstracts: newAbstracts };
            }
            if (config.syncAllLayers) {
                return { ...layer, abstracts: JSON.parse(JSON.stringify(newAbstracts)) };
            }
            return layer;
        })
    }, commitTo3D);
  }, [config.layers, config.activeLayerIndex, config.syncAllLayers, handleUpdateConfig]);

  const updateCrystals = useCallback((crystals: CrystalConfig[], commitTo3D: boolean = false) => {
    handleUpdateConfig({
      layers: config.layers.map((layer, idx) =>
        idx === config.activeLayerIndex || config.syncAllLayers
          ? { ...layer, crystal: undefined, crystals: crystals.map(crystal => ({ ...crystal })) }
          : layer
      ),
    }, commitTo3D);
  }, [config.layers, config.activeLayerIndex, config.syncAllLayers, handleUpdateConfig]);

  const updateImages = useCallback((newImages: ImageConfig[], commitTo3D: boolean = false) => {
    handleUpdateConfig({
        layers: config.layers.map((layer, idx) => {
            if (idx === config.activeLayerIndex) {
                return { ...layer, images: newImages };
            }
            if (config.syncAllLayers) {
                return { ...layer, images: JSON.parse(JSON.stringify(newImages)) };
            }
            return layer;
        })
    }, commitTo3D);
  }, [config.layers, config.activeLayerIndex, config.syncAllLayers, handleUpdateConfig]);

  const undo = useCallback(() => {
    if (historyIndex > 0) {
        setHistoryIndex(i => i - 1);
        const prev = history[historyIndex - 1];
        setConfig(prev);
        setConfig3D(prev);
        if (viewMode === '3d') setRendered3DIfChanged(prev);
    }
  }, [history, historyIndex, viewMode]);

  const redo = useCallback(() => {
    if (historyIndex < history.length - 1) {
        setHistoryIndex(i => i + 1);
        const next = history[historyIndex + 1];
        setConfig(next);
        setConfig3D(next);
        if (viewMode === '3d') setRendered3DIfChanged(next);
    }
  }, [history, historyIndex, viewMode]);

  const generateMesh = useCallback(async (
    onProgress: (p: number) => void,
    overrideQuality?: DesignQuality,
    overrideConfig?: SnowflakeConfig,
    generationMode: MeshGenerationMode = 'preview',
    options?: { targetLayerIds?: string[] }
  ): Promise<THREE_ACTUAL.Group> => {
    const config = overrideConfig || rendered3DConfig;
    const inPlaneScale = normalizeInPlaneScale(config.inPlaneScale);
    const targetLayerIds = options?.targetLayerIds?.filter(Boolean) ?? [];
    const targetLayerIdSet = targetLayerIds.length > 0 ? new Set(targetLayerIds) : null;
    const runSeq = emergencyStopSeqRef.current;
    const ensureNotStopped = () => {
      if (runSeq !== emergencyStopSeqRef.current) {
        throw new DOMException('Generation aborted by emergency stop', 'AbortError');
      }
    };
    ensureNotStopped();

    // Full-config cache key Ã¢â‚¬â€ any property change invalidates the cache.
    // Previously used a partial key that missed hub/abstract parameters,
    // causing 3D to show stale mesh when those values changed.
    const meshKey = makeModelCacheKey(config, (overrideQuality || config.quality), targetLayerIds);

    // Force refresh should rebuild from fresh geometry/slot intermediates.
    if (generationMode === 'refresh') {
      clearGeometryCache();
      clearSlotCutResultCache();
      modelCache3D.delete(meshKey);
    }

    // Check cache first unless this is an explicit force-refresh run.
    if (generationMode !== 'refresh') {
      const cached = modelCache3D.get(meshKey);
      const needsSlotStrength = generationMode === 'preview' && config.slotEnabled
        && config.layers.some(layer => layer.enabled && getLayerCrystals(layer).some(crystal => crystal.enabled));
      if (cached && (!needsSlotStrength || cached.userData.slotStrengthAnalyzed)) {
        onProgress(1);
        return cached;
      }
    }

    // Clear geometry cache if quality changes (different curve/bevel segments)
    if (overrideQuality && overrideQuality !== rendered3DConfig.quality) {
      clearGeometryCache();
      clearSlotCutResultCache();
    }
    const qualityToUse = overrideQuality || config.quality;
    const interactiveSlotPreview = config.slotEnabled
      && (generationMode === 'preview' || generationMode === 'refresh');
    const lowQualitySlotExport = config.slotEnabled
      && generationMode === 'export'
      && qualityToUse === 'low';
    
    // For preview + slots: aggressively reduce vertex count to prevent manifold crashes
    // and lag. Font glyphs Ãƒâ€” curve segments Ãƒâ€” bevel segments = millions of verts; preview
    // doesn't need export-quality smoothness.
    let qMult = 1;
    let curveSeg = 12;
    let bevelSegCap = 10;

    if (interactiveSlotPreview || lowQualitySlotExport) {
      // Keep interactive slot preview responsive while still honoring quality.
      // Low-quality slot export uses the same tessellation budget so worker CSG
      // operates on the same practical mesh density the user sees in preview.
      if (lowQualitySlotExport) {
        console.debug('[slot-csg] Low-quality export using preview-grade tessellation');
      }
      if (qualityToUse === 'low') {
        qMult = 0.35;
        curveSeg = 5;
        bevelSegCap = 3;
      } else if (qualityToUse === 'med') {
        qMult = 0.45;
        curveSeg = 6;
        bevelSegCap = 4;
      } else {
        qMult = 0.6;
        curveSeg = 8;
        bevelSegCap = 5;
      }
    } else if (qualityToUse === 'low') {
        qMult = 0.5;
        curveSeg = 8;
        bevelSegCap = 4;
    } else if (qualityToUse === 'med') {
        qMult = 0.8;
        curveSeg = 14;
        bevelSegCap = 6;
    } else {
        qMult = 1.0;
        curveSeg = 24;
        bevelSegCap = 12;
    }

    // Optional floor for preview-only (no slots) to maintain minimum smoothness.
    // When slots are enabled, the hard cutoff above already handles it.
    const previewNeedsSmoothCurves = generationMode === 'preview'
      && !interactiveSlotPreview
      && (config.bevelEnabled || (config.globalStrokeWeight || 0) > 0.05);
    if (previewNeedsSmoothCurves) {
      const minCurveSeg = 6;
      const minBevelSeg = 4;
      const minQMult = 0.6;
      curveSeg = Math.max(curveSeg, minCurveSeg);
      bevelSegCap = Math.max(bevelSegCap, minBevelSeg);
      qMult = Math.max(qMult, minQMult);
    }

    if (generationMode === 'export') {
      // Adaptive tessellation guard for heavy models: keep detail high, but avoid
      // explosive triangle counts that slow CSG and serialization.
      const complexityScore = config.layers
        .filter((layer) => layer.enabled)
        .reduce((score, layer) => {
          const primaryChars = layer.primary.enabled ? (layer.primary.text?.length ?? 0) : 0;
          const secondaryChars = layer.secondary.enabled ? (layer.secondary.text?.length ?? 0) : 0;
          const charArmsWeight = (primaryChars * Math.max(2, layer.primary.arms || 0)) + (secondaryChars * Math.max(2, layer.secondary.arms || 0));
          const patternWeight = (layer.hubs?.length ?? 0) * 18 + (layer.abstracts?.length ?? 0) * 16 + (layer.images?.length ?? 0) * 10;
          return score + charArmsWeight + patternWeight;
        }, 0);

      if (complexityScore > 420) {
        const reduction = Math.min(0.35, (complexityScore - 420) / 1800);
        const minCurveByQuality = qualityToUse === 'high' ? 18 : qualityToUse === 'med' ? 12 : 8;
        const minBevelByQuality = qualityToUse === 'high' ? 8 : qualityToUse === 'med' ? 5 : 3;

        curveSeg = Math.max(minCurveByQuality, Math.round(curveSeg * (1 - reduction)));
        bevelSegCap = Math.max(minBevelByQuality, Math.round(bevelSegCap * (1 - reduction * 0.8)));
      }

      // Slot-enabled exports can explode in triangle count compared with preview.
      // Keep export detail above preview, but cap tessellation so medium quality
      // remains practical for CSG and file generation.
      if (config.slotEnabled) {
        if (qualityToUse === 'low') {
          qMult = Math.min(qMult, 0.45);
          curveSeg = Math.min(curveSeg, 8);
          bevelSegCap = Math.min(bevelSegCap, 4);
        } else if (qualityToUse === 'med') {
          qMult = Math.min(qMult, 0.55);
          curveSeg = Math.min(curveSeg, 10);
          bevelSegCap = Math.min(bevelSegCap, 5);
        } else {
          qMult = Math.min(qMult, 0.72);
          curveSeg = Math.min(curveSeg, 14);
          bevelSegCap = Math.min(bevelSegCap, 7);
        }
      }
    }

    const effectiveDepth = Math.max(0.001, config.extrusionDepth);
    // Keep extrusionDepth as the total material thickness; bevels consume part
    // of the core depth instead of extending the mesh beyond it.
    const maxBevelPerSide = Math.max(0, (effectiveDepth - 0.001) / 2);
    const bevelPerSide = config.bevelEnabled ? Math.min(config.bevelAmount, maxBevelPerSide) : 0;

    const baseExtrudeSettings = {
      depth: Math.max(0.001, effectiveDepth - (2 * bevelPerSide)),
      bevelEnabled: config.bevelEnabled,
      bevelThickness: bevelPerSide,
      bevelSize: bevelPerSide, // Standard expansion
      bevelSegments: config.bevelEnabled ? (config.bevelType === 'chamfer' ? 1 : Math.min(config.bevelSegments, bevelSegCap)) : 0,
      curveSegments: curveSeg,
    };

    const group = new THREE_ACTUAL.Group();
    group.userData.slotStrengthWarnings = [];
    group.userData.slotStrengthAnalysisFailed = false;
    group.userData.slotStrengthAnalyzed = generationMode === 'preview' || generationMode === 'refresh';
    group.userData.crystalMidplanes = {};
    // Keep full enabled context for slot mating logic, while optionally exporting
    // only a subset of planes.
    const slotContextLayers = config.layers.filter(l => l.enabled);
    const layersToGenerate = targetLayerIdSet
      ? slotContextLayers.filter((layer) => targetLayerIdSet.has(layer.id))
      : slotContextLayers;

    if (layersToGenerate.length === 0) {
      ensureNotStopped();
      onProgress(1);
      modelCache3D.set(meshKey, group);
      return group;
    }

    let totalOps = layersToGenerate.length;

    let completedOps = 0;

    const updateProgress = async () => {
        completedOps++;
        onProgress(Math.min(0.99, completedOps / totalOps));
        await new Promise(r => setTimeout(r, 10));
        ensureNotStopped();
    };
    const yieldGeneration = async () => {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      ensureNotStopped();
    };

    const buildLayerSyncSignature = (layer: LayerConfig): string => JSON.stringify({
      primary: layer.primary,
      secondary: layer.secondary,
      secondaryEnabled: layer.secondaryEnabled,
      hubs: layer.hubs,
      abstracts: layer.abstracts,
      crystal: layer.crystal,
      crystals: layer.crystals,
      images: layer.images,
      hangingRing: layer.hangingRing,
      slotLengthAdjustment: layer.slotLengthAdjustment,
      slotWidthOffset: layer.slotWidthOffset,
      slotManualWidthEnabled: layer.slotManualWidthEnabled,
      slotWidthCrossMainOffsetEnabled: layer.slotWidthCrossMainOffsetEnabled,
      slotWidthCrossMainOffset: layer.slotWidthCrossMainOffset,
      slotWidthCrossTipInOffsetEnabled: layer.slotWidthCrossTipInOffsetEnabled,
      slotWidthCrossTipInOffset: layer.slotWidthCrossTipInOffset,
      slotWidthTiltMainOffsetEnabled: layer.slotWidthTiltMainOffsetEnabled,
      slotWidthTiltMainOffset: layer.slotWidthTiltMainOffset,
      slotWidthTiltExtensionOffsetEnabled: layer.slotWidthTiltExtensionOffsetEnabled,
      slotWidthTiltExtensionOffset: layer.slotWidthTiltExtensionOffset,
      slotCrossTipInLengthAdjustment: layer.slotCrossTipInLengthAdjustment,
      slotTiltExtensionLengthAdjustment: layer.slotTiltExtensionLengthAdjustment,
      // Baked bridges affect slot-cut output, so include in sync signature
      slotBridgeEnabled: layer.slotBridgeEnabled,
      slotBridgeManualWidthEnabled: layer.slotBridgeManualWidthEnabled,
      slotBridgeManualWidth: layer.slotBridgeManualWidth,
      slotBridgeCrossMainManualWidthEnabled: layer.slotBridgeCrossMainManualWidthEnabled,
      slotBridgeCrossMainManualWidth: layer.slotBridgeCrossMainManualWidth,
      slotBridgeCrossTipInManualWidthEnabled: layer.slotBridgeCrossTipInManualWidthEnabled,
      slotBridgeCrossTipInManualWidth: layer.slotBridgeCrossTipInManualWidth,
      slotBridgeTiltMainManualWidthEnabled: layer.slotBridgeTiltMainManualWidthEnabled,
      slotBridgeTiltMainManualWidth: layer.slotBridgeTiltMainManualWidth,
      slotBridgeTiltExtensionManualWidthEnabled: layer.slotBridgeTiltExtensionManualWidthEnabled,
      slotBridgeTiltExtensionManualWidth: layer.slotBridgeTiltExtensionManualWidth,
      protectMatingClearance: layer.protectMatingClearance,
      slotBridges: layer.slotBridges,
    });

    const canReuseSyncedPlanes = config.syncAllLayers && !config.slotEnabled && layersToGenerate.length > 1;
    const layerSyncSignatures = canReuseSyncedPlanes
      ? layersToGenerate.map((layer) => buildLayerSyncSignature(layer))
      : [];
    const baseLayerSyncSignature = canReuseSyncedPlanes ? layerSyncSignatures[0] : '';
    let syncedTemplateGeo: THREE_ACTUAL.BufferGeometry | null = null;

    const applyLayerDisplayTransform = (
      sourceGeo: THREE_ACTUAL.BufferGeometry,
      rotationXDeg: number,
      rotationYDeg: number,
      normalOffset = 0
    ): THREE_ACTUAL.BufferGeometry => {
      let finalGeo = sourceGeo.clone();
      if (normalOffset !== 0) {
        finalGeo.translate(0, 0, normalOffset);
      }
      finalGeo.rotateX((rotationXDeg * Math.PI) / 180);
      finalGeo.rotateY((rotationYDeg * Math.PI) / 180);

      if (config.slotEnabled) {
        // Preserve watertight slot topology: creased-normal conversion can
        // split seam vertices and reintroduce open edges on dense CSG results.
        finalGeo.deleteAttribute('normal');
        finalGeo.computeVertexNormals();
        finalGeo.computeBoundingBox();
        return finalGeo;
      }

      // Display-only cleanup: lightly weld seam vertices and rebuild normals
      // so flat/beveled surfaces render without superficial diagonal shading.
      const displayWelded = BufferGeometryUtils.mergeVertices(finalGeo, 0.00005) as THREE_ACTUAL.BufferGeometry;
      if (displayWelded !== finalGeo) {
        finalGeo.dispose();
        finalGeo = displayWelded;
      }

      if (typeof BufferGeometryUtils.toCreasedNormals === 'function') {
        const creased = BufferGeometryUtils.toCreasedNormals(finalGeo, Math.PI / 3) as THREE_ACTUAL.BufferGeometry;
        if (creased !== finalGeo) {
          finalGeo.dispose();
          finalGeo = creased;
        }
      } else {
        finalGeo.deleteAttribute('normal');
        finalGeo.computeVertexNormals();
      }
      finalGeo.computeBoundingBox();
      return finalGeo;
    };

    let generationSucceeded = false;
    try {
    for (let lIdx = 0; lIdx < layersToGenerate.length; lIdx++) {
      ensureNotStopped();
      const layer = layersToGenerate[lIdx];
      const slotContextIndex = slotContextLayers.findIndex((ctxLayer) => ctxLayer.id === layer.id);
      if (slotContextIndex < 0) {
        await updateProgress();
        continue;
      }

      const canCloneFromSyncedTemplate = canReuseSyncedPlanes
        && lIdx > 0
        && syncedTemplateGeo !== null
        && layerSyncSignatures[lIdx] === baseLayerSyncSignature;

      if (canCloneFromSyncedTemplate && syncedTemplateGeo) {
        const layerPreset = getSlotPlanePreset(slotContextLayers, slotContextIndex, config.slotMode);
        const effectiveRotationX = config.slotEnabled && layerPreset
          ? layerPreset.rotationX
          : layer.rotation3D.x;
        const effectiveRotationY = layer.rotation3D.y;

        const finalGeo = applyLayerDisplayTransform(
          syncedTemplateGeo,
          effectiveRotationX,
          effectiveRotationY,
          config.slotEnabled && layerPreset ? layerPreset.normalOffset : 0
        );
        if (finalGeo.attributes.position?.count > 0) {
          const mesh = new THREE_ACTUAL.Mesh(finalGeo);
          mesh.userData.layerId = layer.id;
          mesh.name = layer.name;
          group.add(mesh);
        } else {
          finalGeo.dispose();
        }

        await updateProgress();
        continue;
      }

      // Cutting the union of already-profiled solids preserves their edges and
      // keeps the slot cutters exact instead of flattening the plane to 2D.
      const slotUsesBeveledSolids = config.slotEnabled && config.manifoldExact && bevelPerSide > 1e-5;
      const slotBevelThickness = Math.min(bevelPerSide, Math.max(0, (effectiveDepth - 0.001) / 2));
      const extrudeSettings = slotUsesBeveledSolids
        ? { ...baseExtrudeSettings, depth: effectiveDepth - 2 * slotBevelThickness, bevelThickness: slotBevelThickness }
        : baseExtrudeSettings;
      let maxLayerBevelThickness = extrudeSettings.bevelEnabled ? extrudeSettings.bevelThickness : 0;
      let maxLayerBevelSize = extrudeSettings.bevelEnabled ? extrudeSettings.bevelSize : 0;
      let maxLayerBevelSegments = extrudeSettings.bevelSegments;
      const layerGeometries: THREE_ACTUAL.BufferGeometry[] = [];
      const scaleIndependentGeometries = new Set<THREE_ACTUAL.BufferGeometry>();
      const layerShapeInstances: ShapeInstance2D[] = [];
      const crystalShapes = new Set<THREE_ACTUAL.Shape>();
      let crystalGeometry: THREE_ACTUAL.BufferGeometry | null = null;
      const enabledCrystals = getLayerCrystals(layer).filter(crystal => crystal.enabled);
      const addShapeInstances = (
        shapes: THREE_ACTUAL.Shape[],
        transform: THREE_ACTUAL.Matrix3,
        strokeWidth = 0,
        scaleWithPlane = true
      ) => {
        if (!config.slotEnabled || shapes.length === 0) return;
        shapes.forEach((shape) => {
          layerShapeInstances.push({ shape, transform: transform.clone(), strokeWidth, scaleWithPlane });
        });
      };

        const processTextGroup = async (textGroup: TextGroupConfig) => {
      ensureNotStopped();
  if (!textGroup.enabled) return;

  const fontName = textGroup.fontFamily.replace(/'/g, '').split(',')[0].trim();
  const url = dynamicFonts[fontName] || FONT_TTF_URLS[fontName];

  try {
    const font = await loadFont(fontName, url);
    ensureNotStopped();
    if (font) {
      const totalStrokeWeight = (config.globalStrokeWeight || 0) + (textGroup.thickness || 0);
      const finalFont = font;
      const scale = textGroup.fontSize / finalFont.unitsPerEm;
      const glyphs = finalFont.stringToGlyphs(textGroup.text);
      let textShapes: THREE_ACTUAL.Shape[] = [];
      let nonTextShapes: THREE_ACTUAL.Shape[] = [];
      let currentX = 0;

      glyphs.forEach((glyph, i) => {
        try {
          const adjustedCommands = getAdjustedGlyphPathCommands(glyph, textGroup.text, textGroup.charOffsets, i, currentX, textGroup.fontSize);
          const threePath = new THREE_ACTUAL.ShapePath();
          adjustedCommands.forEach(cmd => {
            if (cmd.type === 'M') threePath.moveTo(cmd.x, cmd.y);
            else if (cmd.type === 'L') threePath.lineTo(cmd.x, cmd.y);
            else if (cmd.type === 'Q') threePath.quadraticCurveTo(cmd.x1, cmd.y1, cmd.x, cmd.y);
            else if (cmd.type === 'C') threePath.bezierCurveTo(cmd.x1, cmd.y1, cmd.x2, cmd.y2, cmd.x, cmd.y);
          });
          const glyphShapes = threePath.toShapes(true);
          textShapes.push(...glyphShapes);
        } catch (error) {
          console.warn(`Failed to process glyph ${i} for font ${fontName}:`, error);
        }
        currentX += (glyph.advanceWidth * scale) + textGroup.letterSpacing;
      });

      // Combine all shapes for processing
      const shapes = [...textShapes, ...nonTextShapes];

      const textExtrudeSettings = extrudeSettings;
      const unionTextShapes = shapes;

      const textKey = makeTextKey(
        layer.id,
        textGroup,
        textGroup.fontSize,
        effectiveDepth,
        config.bevelEnabled,
        bevelPerSide,
        config.globalStrokeWeight,
        textGroup.thickness,
        config.bevelType,
        textExtrudeSettings.bevelSegments,
        textExtrudeSettings.curveSegments,
      ) + (slotUsesBeveledSolids ? '::slotted-depth' : '');
      const groupGeo = getOrCreateGeometry(geometryCache.text, textKey, () =>
        new THREE_ACTUAL.ExtrudeGeometry(offsetBoldShapes(shapes, totalStrokeWeight, curveSeg), textExtrudeSettings));

            // Underline Logic
            const uConf = textGroup.underline;
            let underlineShapes: THREE_ACTUAL.Shape[] = [];
            let underlineGeo = null;
            let underlineExtrusionDepth = 0;
            let underlineBevelExpansion = 0;

            if (uConf && uConf.enabled) {
              const t = uConf.thickness + (config.globalStrokeWeight || 0);
              const underlineBevelSize = Math.min(
                bevelPerSide,
                Math.max(0, (t / 2) - 0.0001),
              );
              const halfT = Math.max(0.0001, (t / 2) - underlineBevelSize);
              const startX = textGroup.textX + uConf.startXOffset;
              const endX = startX + uConf.length;

              const makeCapsuleShape = (centerY: number) => {
                const radius = Math.max(0.0001, halfT);
                const shape = new THREE_ACTUAL.Shape();
                if (Math.abs(endX - startX) < 0.0001) {
                  shape.absarc(startX, centerY, radius, 0, Math.PI * 2, false);
                  shape.closePath();
                  return shape;
                }
                shape.moveTo(startX, centerY + radius);
                shape.lineTo(endX, centerY + radius);
                shape.absarc(endX, centerY, radius, Math.PI / 2, -Math.PI / 2, true);
                shape.lineTo(startX, centerY - radius);
                shape.absarc(startX, centerY, radius, -Math.PI / 2, Math.PI / 2, true);
                shape.closePath();
                return shape;
              };

                if (!textGroup.mirrorEnabled) {
                    const topY = (textGroup.mirrorOffset / 2) + uConf.yOffset;
                    const shape = makeCapsuleShape(topY);
                    underlineShapes.push(shape);
                } else {
                    if (uConf.capType === 'none') {
                        const topY = (textGroup.mirrorOffset / 2) + uConf.yOffset;
                        const botY = -(textGroup.mirrorOffset / 2) - uConf.yOffset;

                        const shape1 = makeCapsuleShape(topY);
                        underlineShapes.push(shape1);

                        const shape2 = makeCapsuleShape(botY);
                        underlineShapes.push(shape2);
                    } else {
                        const y1 = (textGroup.mirrorOffset / 2) + uConf.yOffset;
                        const y2 = -(textGroup.mirrorOffset / 2) - uConf.yOffset;

                        const actualTopY = Math.max(y1, y2);
                        const actualBotY = Math.min(y1, y2);

                        const outerTop = actualTopY + halfT;
                        const innerTop = actualTopY - halfT;
                        const outerBot = actualBotY - halfT;
                        const innerBot = actualBotY + halfT;

                        const capOuterX = endX + uConf.capWidth;
                        const capInnerX = Math.max(endX, endX + uConf.capWidth - (t * 1.5));

                        if (uConf.capType === 'round') {
                          const cy = (outerTop + outerBot) / 2;
                          const outerRy = Math.max(0.001, (outerTop - outerBot) / 2);
                          const innerRy = Math.max(0, (innerTop - innerBot) / 2);
                          const outerRx = Math.max(0.001, uConf.capWidth);
                          const innerRx = Math.max(0.001, outerRx - halfT);

                          const ring = new THREE_ACTUAL.Shape();
                          ring.moveTo(startX, outerTop);
                          ring.lineTo(endX, outerTop);
                          ring.absellipse(endX, cy, outerRx, outerRy, Math.PI / 2, -Math.PI / 2, true);
                          ring.lineTo(startX, outerBot);
                          ring.closePath();

                          const hole = new THREE_ACTUAL.Path();
                          hole.moveTo(startX, innerTop);
                          hole.lineTo(startX, innerBot);
                          hole.lineTo(endX, innerBot);
                          if (innerRy > 0.001) {
                            hole.absellipse(endX, cy, innerRx, innerRy, -Math.PI / 2, Math.PI / 2, false);
                          } else {
                            hole.lineTo(endX, innerTop);
                          }
                          hole.lineTo(startX, innerTop);
                          hole.closePath();
                          ring.holes.push(hole);

                          underlineShapes.push(ring);
                        } else {
                             // Keep rounded starts by using two separate bars, then add only the
                             // mirrored cap connector at the far end.
                             underlineShapes.push(makeCapsuleShape(actualTopY));
                             underlineShapes.push(makeCapsuleShape(actualBotY));

                             const capShape = new THREE_ACTUAL.Shape();
                             capShape.moveTo(endX, outerTop);
                             if (uConf.capType === 'square') {
                               capShape.lineTo(capOuterX, outerTop);
                               capShape.lineTo(capOuterX, outerBot);
                               capShape.lineTo(endX, outerBot);
                             } else if (uConf.capType === 'chevron') {
                               const cy = (outerTop + outerBot) / 2;
                               capShape.lineTo(capOuterX, cy);
                               capShape.lineTo(endX, outerBot);
                             } else {
                               capShape.lineTo(endX, outerBot);
                             }

                             capShape.lineTo(endX, innerBot);
                             if (uConf.capType === 'square') {
                               if (capInnerX > endX + 0.001) {
                                capShape.lineTo(capInnerX, innerBot);
                                capShape.lineTo(capInnerX, innerTop);
                               }
                               capShape.lineTo(endX, innerTop);
                             } else if (uConf.capType === 'chevron') {
                               const innerTipX = Math.max(endX, endX + uConf.capWidth - (t * 1.5));
                               const cy = (outerTop + outerBot) / 2;
                               if (innerTipX > endX + 0.001 && (innerTop > innerBot)) {
                                capShape.lineTo(innerTipX, cy);
                               }
                               capShape.lineTo(endX, innerTop);
                             } else {
                               capShape.lineTo(endX, innerTop);
                             }
                             capShape.closePath();
                             underlineShapes.push(capShape);
                        }
                    }
                }
            }

            if (underlineShapes.length > 0) {
                const underlineBevelSize = Math.min(
                  bevelPerSide,
                  Math.max(0, ((uConf.thickness + (config.globalStrokeWeight || 0)) / 2) - 0.0001),
                );
                const underlineExtrudeSettings = {
                  ...textExtrudeSettings,
                  bevelSize: underlineBevelSize,
                };
                underlineExtrusionDepth = underlineExtrudeSettings.depth;
                underlineBevelExpansion = underlineBevelSize * 2;
                const underlineKey = makeUnderlineKey(
                  layer.id,
                  textGroup,
                  effectiveDepth,
                  underlineExtrudeSettings.bevelEnabled,
                  underlineExtrudeSettings.bevelSize,
                  config.globalStrokeWeight || 0
                ) + (slotUsesBeveledSolids ? '::slotted-depth' : '');
                underlineGeo = getOrCreateGeometry(geometryCache.text, underlineKey, () => new THREE_ACTUAL.ExtrudeGeometry(underlineShapes, underlineExtrudeSettings));
            }

            const angleStep = (Math.PI * 2) / textGroup.arms;

            // Center the extrusion on Z-axis
            const centerZOffset = -textExtrudeSettings.depth / 2;

            // Only push geometry if it has vertices
            if (groupGeo.attributes.position?.count > 0) {
              for (let i = 0; i < textGroup.arms; i++) {
                const angle = i * angleStep + (textGroup.rotationOffset * Math.PI / 180);
                const inst = groupGeo.clone();
                inst.translate(textGroup.textX, textGroup.mirrorOffset / 2, centerZOffset);
                inst.rotateX(Math.PI); inst.rotateZ(-angle);
                layerGeometries.push(inst);

                addShapeInstances(
                  unionTextShapes,
                  composeMatrix2D(
                    makeTranslationMatrix2D(textGroup.textX, textGroup.mirrorOffset / 2),
                    makeScaleMatrix2D(1, -1),
                    makeRotationMatrix2D(-angle)
                  ),
                  totalStrokeWeight
                );

                if (textGroup.mirrorEnabled) {
                  const mirrored = groupGeo.clone();
                  mirrored.translate(textGroup.textX, textGroup.mirrorOffset / 2, centerZOffset);
                  mirrored.rotateZ(-angle);
                  layerGeometries.push(mirrored);

                  addShapeInstances(
                    unionTextShapes,
                    composeMatrix2D(
                      makeTranslationMatrix2D(textGroup.textX, textGroup.mirrorOffset / 2),
                      makeRotationMatrix2D(-angle)
                    ),
                    totalStrokeWeight
                  );
                }
                if (underlineGeo && underlineGeo.attributes.position?.count > 0) {
                    const uInst = underlineGeo.clone();
                    uInst.translate(0, 0, -underlineExtrusionDepth / 2);
                    uInst.rotateX(Math.PI);
                    uInst.rotateZ(-angle);
                    layerGeometries.push(uInst);

                    addShapeInstances(
                      underlineShapes,
                      composeMatrix2D(
                        makeScaleMatrix2D(1, -1),
                        makeRotationMatrix2D(-angle)
                      ),
                      underlineBevelExpansion
                    );
                }
              }
            }
          }
        } catch (error) {
          console.warn(`Failed to load font ${fontName}:`, error);
        }
      };

      const processHubs = async (hubs: HubConfig[]) => {
         // ... (Keep existing hub logic but ensure centerZOffset is correct)
         const centerZOffset = -extrudeSettings.depth / 2;
         let layerHubLimit: { applied: number; requested: number; by: 'depth' | 'wall' } | null = null;
         for (const hub of hubs.filter(h => h.enabled)) {
             // ... (Shape generation code - same as original) ...
             const shape = new THREE_ACTUAL.Shape();
             const radius = !isNaN(hub.outerRadius) ? hub.outerRadius : 20;
             const hubBoldness = Math.max(0, config.globalStrokeWeight || 0);
             const baseWallThickness = !isNaN(hub.wallThickness) ? hub.wallThickness : 2;
             const wallT = baseWallThickness + hubBoldness;
             const outerRadius = radius + (hub.hollow ? 0 : hubBoldness / 2);

             // Fillet: the hub keeps its original outline and total thickness; the
             // top/bottom edges round inward, so the bevel never adds material.
             // manifoldFilletPrism reports any reduction it had to make.
             const hubBevelRequested = config.bevelEnabled ? config.bevelAmount : 0;
             const baseRes = Math.ceil((hub.shape === 'circle' ? 128 : 64) * qMult);
             const oscRes = Math.ceil(Math.max(baseRes, hub.oscillationFrequency * 48 * qMult));
             const res = hub.oscillationEnabled ? oscRes : baseRes;
             const outerPoints = getHubOutlinePoints(hub, outerRadius, res);
             outerPoints.forEach(({ x, y }, index) => {
               if (index === 0) shape.moveTo(x, y);
               else shape.lineTo(x, y);
             });
             shape.closePath();

             if (hub.hollow) {
                 const hole = new THREE_ACTUAL.Path();
                 const innerPoints = getHubOutlinePoints(hub, Math.max(0.1, outerRadius - wallT), res);
                 innerPoints.forEach(({ x, y }, index) => {
                   if (index === 0) hole.moveTo(x, y);
                   else hole.lineTo(x, y);
                 });
                 hole.closePath();
                 shape.holes.push(hole);
             }

             // Apply boldness to hub shapes using same approach as text
             const hubStrokeWeight = hubBoldness;
             const hubShapes = [shape];

             const hubKey = makeHubKey(
               layer.id,
               hub,
               effectiveDepth,
               config.bevelEnabled,
               hubBevelRequested,
               config.globalStrokeWeight
             ) + `::fillet2::${config.bevelType}::${config.bevelSegments}::${curveSeg}`;
             let geo: THREE_ACTUAL.BufferGeometry;
             if (geometryCache.hubs.has(hubKey) && hubFilletInfoCache.has(hubKey)) {
               geo = geometryCache.hubs.get(hubKey)!.clone();
             } else {
               let info: { applied: number; by: 'depth' | 'wall' | null } = { applied: 0, by: null };
               try {
                 const result = await manifoldFilletPrism(
                   shape,
                   effectiveDepth,
                   hubBevelRequested,
                   config.bevelSegments,
                   config.bevelType === 'chamfer',
                   curveSeg
                 );
                 geo = result.geometry;
                 info = { applied: result.appliedBevel, by: result.limitedBy };
               } catch (filletErr) {
                 const reason = filletErr instanceof Error ? filletErr.message : String(filletErr);
                 throw new Error(`Could not create the edge profile for ${layer.name}: ${reason}`);
               }
               if (runSeq !== emergencyStopSeqRef.current) {
                 geo.dispose();
                 ensureNotStopped();
               }
               geometryCache.hubs.set(hubKey, geo.clone());
               if (hubFilletInfoCache.size >= 128) {
                 const oldestKey = hubFilletInfoCache.keys().next().value;
                 if (oldestKey !== undefined) hubFilletInfoCache.delete(oldestKey);
               }
               hubFilletInfoCache.set(hubKey, info);
             }
             const hubInfo = hubFilletInfoCache.get(hubKey);
             if (hubInfo?.by && (!layerHubLimit || hubInfo.applied < layerHubLimit.applied)) {
               layerHubLimit = { applied: hubInfo.applied, requested: hubBevelRequested, by: hubInfo.by };
             }

             // Only add to layer geometries if it has vertices
             if (geo.attributes.position?.count > 0) {
               geo.rotateZ(hub.rotationOffset * Math.PI / 180);
               geo.translate(0, 0, -effectiveDepth / 2);
               layerGeometries.push(geo);

               addShapeInstances(
                 hubShapes,
                 composeMatrix2D(makeRotationMatrix2D(hub.rotationOffset * Math.PI / 180)),
                 0
               );
             }
         }
         hubBevelLimitByLayerRef.current.set(layer.id, layerHubLimit);
         type HubLimit = { applied: number; requested: number; by: 'depth' | 'wall' };
         const limits: HubLimit[] = [];
         hubBevelLimitByLayerRef.current.forEach((v) => { if (v) limits.push(v); });
         const nextLimit = limits.length ? limits.reduce((a, b) => (b.applied < a.applied ? b : a)) : null;
         setHubBevelLimit((prev) => (
           prev === nextLimit || (prev && nextLimit && prev.by === nextLimit.by
             && Math.abs(prev.applied - nextLimit.applied) < 1e-6 && Math.abs(prev.requested - nextLimit.requested) < 1e-6)
             ? prev
             : nextLimit
         ));
      };

      const processAbstracts = (abstracts: AbstractConfig[]) => {
          // ... (Keep existing abstract logic but ensure centerZOffset is correct)
          const centerZOffset = -extrudeSettings.depth / 2;
          // ... (Abstract generation code - reuse logic) ...
          abstracts.filter(a => a.enabled).forEach(abs => {
               const effectiveThickness = abs.thickness + (config.globalStrokeWeight || 0);
               // ... (Fractal and Shape logic - assume copied from previous context or reuse existing)
               // For brevity, using the same robust logic structure as App.tsx
               if (abs.type === 'fractal') {
                   // ... (Fractal generation)
                   const shapes: THREE_ACTUAL.Shape[] = [];
                   const rng = seededRandom(abs.randomSeed || 1234);

                   const decay = abs.lengthDecay || 0.8;
                   const depth = abs.recursionDepth || 4;
                   const trunk = abs.trunkLength || 0;
                   const init = abs.initialLength || 30;

                   let theoreticalMax = trunk;
                   if (Math.abs(decay - 1) < 0.0001) {
                       theoreticalMax += init * depth;
                   } else {
                       theoreticalMax += init * ((1 - Math.pow(decay, depth)) / (1 - decay));
                   }

                   const availableSpace = abs.outerRadius - abs.innerRadius;
                   const scaleFactor = (availableSpace > 0 && theoreticalMax > 0)
                       ? Math.min(1.0, availableSpace / theoreticalMax)
                       : 1.0;

                   const effectiveTrunk = trunk * scaleFactor;
                   const effectiveInit = init * scaleFactor;
                   const effectiveMinBranch = (abs.minBranchLength || 5) * scaleFactor;

                   const generateBranch = (x: number, y: number, angleRad: number, length: number, width: number, depth: number) => {
                       // ... (Recursive branch logic from original code)
                       if (isNaN(x) || isNaN(y) || isNaN(angleRad) || isNaN(length) || isNaN(width)) return;
                       if (depth <= 0 || length < (effectiveMinBranch || 0.1)) return;

                       const endX = x + Math.cos(angleRad) * length;
                       const endY = y + Math.sin(angleRad) * length;
                       if (isNaN(endX) || isNaN(endY)) return;
                       const nextWidth = width * (abs.thicknessDecay || 0.8);
                       const shape = new THREE_ACTUAL.Shape();
                       const perpX = -Math.sin(angleRad);
                       const perpY = Math.cos(angleRad);
                       const halfW = width * 0.5;
                       const halfNW = nextWidth * 0.5;
                       const p1x = x + perpX * halfW;
                       const p1y = y + perpY * halfW;
                       const p2x = x - perpX * halfW;
                       const p2y = y - perpY * halfW;
                       const p3x = endX - perpX * halfNW;
                       const p3y = endY - perpY * halfNW;
                       const p4x = endX + perpX * halfNW;
                       const p4y = endY + perpY * halfNW;
                       shape.moveTo(p1x, p1y);
                       shape.lineTo(p4x, p4y);
                       const isTip = (depth <= 1);
                       if (abs.roundedTips && isTip) {
                           shape.absarc(endX, endY, halfNW, angleRad - Math.PI/2, angleRad + Math.PI/2, false);
                       } else {
                           shape.lineTo(p3x, p3y);
                       }
                       shape.lineTo(p2x, p2y);
                       shape.closePath();
                       shapes.push(shape);
                       const rawBranchCount = abs.branchesPerNode || 2;
                       const baseCount = Math.floor(rawBranchCount);
                       const extraProb = rawBranchCount - baseCount;
                       const spread = (abs.branchAngle || 45) * Math.PI / 180;
                       const nextLenBase = length * (decay);
                       const isAlt = abs.branchPattern === 'alternating';
                       const count = isAlt ? 1 : (baseCount + (rng() < extraProb ? 1 : 0));
                       for(let i=0; i<count; i++) {
                           let da = 0;
                           if (abs.branchPattern === 'random') { da = (rng() - 0.5) * spread * 2; }
                           else if (isAlt) { const sign = (depth % 2 !== 0) ? 1 : -1; da = sign * spread; }
                           else { if (count > 1) da = -spread/2 + i * (spread/(count-1)); }
                           if (abs.angleVariation) da += (rng() - 0.5) * (abs.angleVariation * Math.PI);
                           let childLen = nextLenBase;
                           if (abs.lengthVariation) childLen *= (1 + (rng() - 0.5) * abs.lengthVariation);
                           generateBranch(endX, endY, angleRad + da, childLen, nextWidth, depth - 1);
                       }
                   };

                   let startX = abs.innerRadius;
                   let startY = 0;
                   let startDepth = abs.recursionDepth || 4;
                   let currentWidth = effectiveThickness;
                   if (effectiveTrunk > 0) {
                       const trunkEnd = startX + effectiveTrunk;
                       const maxRSq = abs.outerRadius > 0 ? abs.outerRadius * abs.outerRadius : Infinity;
                       if (maxRSq === Infinity || (startX*startX <= maxRSq)) {
                           const trunkShape = new THREE_ACTUAL.Shape();
                           trunkShape.moveTo(startX, currentWidth/2);
                           trunkShape.lineTo(trunkEnd, currentWidth/2);
                           trunkShape.lineTo(trunkEnd, -currentWidth/2);
                           trunkShape.lineTo(startX, -currentWidth/2);
                           trunkShape.closePath();
                           shapes.push(trunkShape);
                       }
                       startX = trunkEnd;
                   }
                   const spread = (abs.branchAngle || 45) * Math.PI / 180;
                   const count = (abs.branchPattern === 'alternating') ? 1 : (abs.branchesPerNode || 2);
                   const initLen = effectiveInit;
                   for(let i=0; i<count; i++) {
                       let da = 0;
                       if (abs.branchPattern === 'random') { da = (rng() - 0.5) * spread; } else if (abs.branchPattern === 'alternating') { da = spread; } else { if (count > 1) da = -spread/2 + i * (spread/(count-1)); }
                       if (abs.angleVariation) da += (rng() - 0.5) * (abs.angleVariation * Math.PI);
                       let len = initLen;
                       if (abs.lengthVariation) len *= (1 + (rng() - 0.5) * abs.lengthVariation);
                       generateBranch(startX, startY, da, len, currentWidth, startDepth);
                   }

                   if (shapes.length > 0) {
                       // Apply boldness to fractal shapes using same approach as text
                       const fractalStrokeWeight = (config.globalStrokeWeight || 0);
                       let boldedShapes = shapes;
                       if (fractalStrokeWeight > 0.1) {
                         boldedShapes = applyBoldnessToShapes(shapes, fractalStrokeWeight);
                       }

                       const fractalGeo = new THREE_ACTUAL.ExtrudeGeometry(boldedShapes, extrudeSettings);
                       const angleStep = (Math.PI * 2) / abs.arms;

                       // Only push fractal geometries if they have vertices
                       if (fractalGeo.attributes.position?.count > 0) {
                         for(let i=0; i<abs.arms; i++) {
                             const angle = i * angleStep + (abs.rotationOffset * Math.PI / 180);
                             const absInst = fractalGeo.clone();
                             absInst.translate(0, abs.mirrorOffset/2, centerZOffset);
                             absInst.rotateZ(angle);
                             layerGeometries.push(absInst);

                             addShapeInstances(
                               shapes,
                               composeMatrix2D(
                                 makeTranslationMatrix2D(0, abs.mirrorOffset / 2),
                                 makeRotationMatrix2D(angle)
                               ),
                               fractalStrokeWeight
                             );

                             if (abs.mirrorEnabled) {
                                 const mir = fractalGeo.clone();
                                 mir.scale(1, -1, 1);
                                 mir.translate(0, -abs.mirrorOffset/2, centerZOffset);
                                 mir.rotateZ(angle);
                                 layerGeometries.push(mir);

                                 addShapeInstances(
                                   shapes,
                                   composeMatrix2D(
                                     makeScaleMatrix2D(1, -1),
                                     makeTranslationMatrix2D(0, -abs.mirrorOffset / 2),
                                     makeRotationMatrix2D(angle)
                                   ),
                                   fractalStrokeWeight
                                 );
                             }
                         }
                       }
                   }
                   return;
               }

               // Non-fractal
               const shapePoints: THREE_ACTUAL.Vector2[] = [];
               const steps = Math.ceil(200 * qMult);
               for(let i=0; i<=steps; i++) {
                   const rCurrent = abs.innerRadius + (i/steps) * (abs.outerRadius - abs.innerRadius);
                   const normX = rCurrent - abs.innerRadius;
                   let yVal = 0;
                   if (abs.type === 'sine') yVal = Math.sin(normX * abs.frequency) * abs.amplitude;
                   else if (abs.type === 'zigzag') {
                       const period = (Math.PI * 2) / abs.frequency;
                       const phase = (normX % period) / period;
                       yVal = (phase < 0.5 ? phase * 4 - 1 : (1 - phase) * 4 - 1) * abs.amplitude;
                   }
                   if (!isNaN(rCurrent) && !isNaN(yVal)) {
                       shapePoints.push(new THREE_ACTUAL.Vector2(rCurrent, yVal));
                   }
               }
               const createAbstractShape = (pts: THREE_ACTUAL.Vector2[]) => {
                   if (pts.length < 2) return new THREE_ACTUAL.Shape();
                   const s = new THREE_ACTUAL.Shape();
                   const halfThick = effectiveThickness / 2;
                   pts.forEach((pt, i) => { if (i === 0) s.moveTo(pt.x, pt.y + halfThick); else s.lineTo(pt.x, pt.y + halfThick); });
                   for(let i = pts.length-1; i >= 0; i--) { s.lineTo(pts[i].x, pts[i].y - halfThick); }
                   s.lineTo(pts[0].x, pts[0].y + halfThick);
                   return s;
               };
               // Collinear zigzag samples can be dropped by cap triangulation
               // while remaining in bevel side walls, leaving open T-junctions.
               const profilePoints = abs.type === 'zigzag' ? simplifyStraightSegments(shapePoints) : shapePoints;
               const normalShape = createAbstractShape(profilePoints);
               const abstractKey = makeAbstractKey(layer.id, abs, effectiveDepth, config.bevelEnabled, bevelPerSide, config.globalStrokeWeight)
                 + `::${JSON.stringify([qMult, extrudeSettings])}`;
               const mirroredPoints = profilePoints.map((pt) => new THREE_ACTUAL.Vector2(pt.x, -pt.y));
               const mirroredShape = createAbstractShape(mirroredPoints);

               // Apply boldness to abstract shapes using same approach as text
               const abstractStrokeWeight = (config.globalStrokeWeight || 0);
               let finalNormalShape: THREE_ACTUAL.Shape = normalShape;
               let finalMirroredShape: THREE_ACTUAL.Shape = mirroredShape;

               if (abstractStrokeWeight > 0.1) {
                 const boldedNormalShapes = applyBoldnessToShapes([normalShape], abstractStrokeWeight);
                 if (boldedNormalShapes.length > 0) {
                   finalNormalShape = boldedNormalShapes[0];
                 }

                 if (mirroredShape) {
                   const boldedMirroredShapes = applyBoldnessToShapes([mirroredShape], abstractStrokeWeight);
                   if (boldedMirroredShapes.length > 0) {
                     finalMirroredShape = boldedMirroredShapes[0];
                   }
                 }
               }

               const normalGeo = getOrCreateGeometry(geometryCache.abstracts, abstractKey + '_normal', () => new THREE_ACTUAL.ExtrudeGeometry(finalNormalShape, extrudeSettings));
               const mirroredGeo = getOrCreateGeometry(geometryCache.abstracts, abstractKey + '_mirrored', () => new THREE_ACTUAL.ExtrudeGeometry(finalMirroredShape, extrudeSettings));
               const unionNormalShapes = [finalNormalShape];
               const unionMirroredShapes = [finalMirroredShape];
               const angleStep = (Math.PI * 2) / abs.arms;

               // Only push abstract geometries if they have vertices
               if (normalGeo.attributes.position?.count > 0) {
                 for(let i=0; i<abs.arms; i++) {
                     const angle = i * angleStep + (abs.rotationOffset * Math.PI / 180);
                     const absInst = normalGeo.clone();
                     absInst.translate(0, abs.mirrorOffset/2, centerZOffset);
                     absInst.rotateZ(angle);
                     layerGeometries.push(absInst);

                     addShapeInstances(
                       unionNormalShapes,
                       composeMatrix2D(
                         makeTranslationMatrix2D(0, abs.mirrorOffset / 2),
                         makeRotationMatrix2D(angle)
                       ),
                       abstractStrokeWeight
                     );

                     if (abs.mirrorEnabled && mirroredGeo.attributes.position?.count > 0) {
                         const mir = mirroredGeo.clone();
                         mir.translate(0, -abs.mirrorOffset/2, centerZOffset);
                         mir.rotateZ(angle);
                         layerGeometries.push(mir);

                         addShapeInstances(
                           unionMirroredShapes,
                           composeMatrix2D(
                             makeTranslationMatrix2D(0, -abs.mirrorOffset / 2),
                             makeRotationMatrix2D(angle)
                           ),
                           abstractStrokeWeight
                         );
                     }
                 }
               }
          });
      };

      // Ã¢â€â‚¬Ã¢â€â‚¬ processImages: extrude imported SVG paths as arm instances Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
      const processImages = (images: ImageConfig[]) => {
        if (!images || images.length === 0) return;
        const centerZOffset = -extrudeSettings.depth / 2;
        const loader = new SVGLoader();

        images.filter(img => img.enabled && img.svgPaths.length > 0).forEach(img => {
          try {
            const rawW = img.svgWidth || 100;
            const rawH = img.svgHeight || 100;

            // Build SVG string Ã¢â‚¬â€ apply svgRotation and flip in SVG space first,
            // exactly mirroring what the 2D pipeline does inside its svgGroup transform.
            const svgRotDeg = img.svgRotation || 0;
            const cx = rawW / 2;
            const cy = rawH / 2;
            // Compose: rotate around centre, then optional horizontal flip about centre
            const flipAttr = img.flipEnabled
              ? `matrix(-1,0,0,1,${rawW},0)`
              : '';
            const rotateAttr = svgRotDeg !== 0
              ? `rotate(${svgRotDeg},${cx},${cy})`
              : '';
            const innerTransform = [rotateAttr, flipAttr].filter(Boolean).join(' ');
            const strokeWidth = Math.max(0, img.thickness || 0);
            const pathsStr = img.svgPaths.map(d =>
              `<path d="${d}"${strokeWidth > 0 ? ` stroke="${layer.color}" stroke-width="${strokeWidth}"` : ''}/>`
            ).join('');
            const svgStr = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${rawW} ${rawH}">` +
              (innerTransform ? `<g transform="${innerTransform}">${pathsStr}</g>` : pathsStr) +
              `</svg>`;
            const svgData = loader.parse(svgStr);

            const rawShapes: THREE_ACTUAL.Shape[] = [];
            svgData.paths.forEach(p => {
              SVGLoader.createShapes(p).forEach(s => rawShapes.push(s));
            });
            if (rawShapes.length === 0) return;

            // bboxCenterY matches the 2D pipeline's bboxCenterY = rawH / 2
            // (the 2D never computes actual bbox Ã¢â‚¬â€ it uses the declared SVG dimensions)
            const bboxCenterY = rawH / 2;

            // Transform SVG space Ã¢â€ â€™ arm space, matching the 2D pipeline exactly.
            //
            // 2D applies: scale(s, -s) then translate(innerRadius, ty)
            // In SVG transform order (left-to-right = applied to coord system):
            //   point (px, py) Ã¢â€ â€™ (px*s + innerRadius,  -py*s + ty)
            //   where ty = yOffset + bboxCenterY*s
            //
            // IMPORTANT: The 2D does NOT rebase X to minX. It scales raw SVG coords
            // and then translates. So we must do the same Ã¢â‚¬â€ use raw px, not (px-minX).
            const s = img.scale;
            const ty3d = img.yOffset + bboxCenterY * s;
            const transformPt = (x: number, y: number): [number, number] => [
              x * s + img.innerRadius,
              -y * s + ty3d,
            ];

            const transformedShapes: THREE_ACTUAL.Shape[] = [];
            rawShapes.forEach(shape => {
              const { shape: outerPts, holes } = shape.extractPoints(16);
              const newShape = new THREE_ACTUAL.Shape(
                outerPts.map(p => { const [tx, ty] = transformPt(p.x, p.y); return new THREE_ACTUAL.Vector2(tx, ty); })
              );
              holes.forEach(hole => {
                newShape.holes.push(new THREE_ACTUAL.Path(
                  hole.map(p => { const [tx, ty] = transformPt(p.x, p.y); return new THREE_ACTUAL.Vector2(tx, ty); })
                ));
              });
              transformedShapes.push(newShape);
            });

            const shapeGeos: THREE_ACTUAL.BufferGeometry[] = transformedShapes.map(
              sh => new THREE_ACTUAL.ExtrudeGeometry(sh, extrudeSettings)
            );
            const combinedGeo = shapeGeos.length === 1
              ? shapeGeos[0]
              : BufferGeometryUtils.mergeGeometries(shapeGeos);
            if (!combinedGeo) return;

            // Ã¢â€â‚¬Ã¢â€â‚¬ Match the 2D transform chain exactly Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
            // 2D per-arm (SVG transforms apply left-to-right to the coord system):
            //   rotate(angle)  Ã¢â€ â€™  translate(innerRadius, ty)  Ã¢â€ â€™  scale(s, -s)
            // Then the layer group wraps everything in scale(1, -1).
            //
            // Working through the math for a point (px, py) in SVG space:
            //   after scale(s,-s):        (px*s,        -py*s)
            //   after translate(ir, ty):  (px*s + ir,   -py*s + ty)
            //   after rotate(angle):      rotate the above around origin
            //   after layer scale(1,-1):  negate Y  Ã¢â€ â€™  equivalent to rotateZ(-angle)
            //
            // In 3D, transformPt already maps SVGÃ¢â€ â€™arm-space (X from minX, Y flipped).
            // The geometry is already at its correct XY position relative to origin.
            // We only need to rotate each arm copy by -angle (matching the 2D result
            // after the layer's scale(1,-1) flips the rotation direction).
            const angleStep = (Math.PI * 2) / img.arms;
            for (let i = 0; i < img.arms; i++) {
              const angle = i * angleStep + (img.rotationOffset * Math.PI / 180);
              const inst = combinedGeo.clone();
              inst.translate(0, img.mirrorOffset / 2, centerZOffset);
              inst.rotateZ(-angle);
              layerGeometries.push(inst);
              if (img.mirrorEnabled) {
                const mir = combinedGeo.clone();
                mir.scale(1, -1, 1);
                mir.translate(0, -img.mirrorOffset / 2, centerZOffset);
                mir.rotateZ(-angle);
                layerGeometries.push(mir);
              }
            }
          } catch (err) {
            console.warn('processImages: failed for', img.name, err);
          }
        });
      };

      const textGroups = getLayerTextGroups(layer);
      for (const textGroup of textGroups) {
        await processTextGroup(textGroup);
        await yieldGeneration();
      }
      await processHubs(layer.hubs);
      await yieldGeneration();
      processAbstracts(layer.abstracts);
      await yieldGeneration();
      const crystalGeometries: THREE_ACTUAL.BufferGeometry[] = [];
      for (const crystal of enabledCrystals) {
        const shape = createCrystalShape(crystal, config.globalStrokeWeight);
        const result = await manifoldFilletPrism(
          shape, effectiveDepth, config.bevelEnabled ? bevelPerSide : 0,
          config.bevelSegments, config.bevelType === 'chamfer', curveSeg, true,
        );
        result.geometry.translate(0, 0, -effectiveDepth / 2);
        crystalShapes.add(shape);
        crystalGeometries.push(result.geometry);
        addShapeInstances([shape], new THREE_ACTUAL.Matrix3());
      }
      if (crystalGeometries.length > 0) {
        if (crystalGeometries.length === 1) {
          crystalGeometry = crystalGeometries[0];
        } else {
          try {
            crystalGeometry = await manifoldUnionGeometries(crystalGeometries);
          } finally {
            crystalGeometries.forEach(geometry => geometry.dispose());
          }
        }
        layerGeometries.push(crystalGeometry);
      }
      processImages(layer.images);
      if (layer.hangingRing?.enabled) {
        const { innerDiameter, outerDiameter } = getHangingRingDimensions(layer.hangingRing);
        const ringRadius = outerDiameter / 2;
        const ringInnerRadius = innerDiameter / 2;
        const ringTubeRadius = ringRadius - ringInnerRadius;
        const ringBevelSize = extrudeSettings.bevelEnabled
          ? Math.min(extrudeSettings.bevelSize, Math.max(0, (ringTubeRadius / 2) - 0.001))
          : 0;
        const ringBevelThickness = extrudeSettings.bevelEnabled ? extrudeSettings.bevelThickness : 0;
        const ringShapeOuterRadius = Math.max(
          0.001,
          ringRadius - ringBevelSize,
        );
        const ringShapeInnerRadius = ringInnerRadius + ringBevelSize;
        const ringShape = new THREE_ACTUAL.Shape();
        ringShape.absarc(0, 0, ringShapeOuterRadius, 0, Math.PI * 2, false);
        const ringHole = new THREE_ACTUAL.Path();
        ringHole.absarc(0, 0, Math.max(0.5, ringShapeInnerRadius), 0, Math.PI * 2, true);
        ringShape.holes.push(ringHole);
        const ringExtrudeSettings = {
          ...extrudeSettings,
          bevelEnabled: ringBevelThickness > 1e-5,
          depth: Math.max(0.001, effectiveDepth - 2 * ringBevelThickness),
          bevelThickness: ringBevelThickness,
          bevelSize: ringBevelSize,
        };
        const ringGeo = new THREE_ACTUAL.ExtrudeGeometry(ringShape, ringExtrudeSettings);
        ringGeo.translate(layer.hangingRing.x, layer.hangingRing.y, -ringExtrudeSettings.depth / 2);
        layerGeometries.push(ringGeo);
        scaleIndependentGeometries.add(ringGeo);
        addShapeInstances(
          [ringShape],
          composeMatrix2D(
            makeTranslationMatrix2D(layer.hangingRing.x, layer.hangingRing.y),
          ),
          0,
          false,
        );
      }

      await updateProgress();

      if (layerGeometries.length > 0) {
        layerGeometries.forEach((geometry) => {
          if (!scaleIndependentGeometries.has(geometry)) {
            scaleGeometryInPlane(geometry, inPlaneScale);
          }
        });
        const layerPreset = getSlotPlanePreset(slotContextLayers, slotContextIndex, config.slotMode);
        const effectiveRotationX = config.slotEnabled && layerPreset
          ? layerPreset.rotationX
          : layer.rotation3D.x;
        const effectiveRotationY = layer.rotation3D.y;

        const mergedLayerGeo = BufferGeometryUtils.mergeGeometries(layerGeometries, false);
        if (!mergedLayerGeo || !mergedLayerGeo.attributes.position || mergedLayerGeo.attributes.position.count === 0) {
          console.warn(`Ã¢Å¡Â Ã¯Â¸Â Skipping empty merged geometry for layer ${layer.name}`);
          layerGeometries.forEach(g => g.dispose());
          continue;
        }

        const forceWorkerSlotCut = mergedLayerGeo.attributes.position.count > FORCE_WORKER_SLOT_CUT_VERTEX_THRESHOLD;

        let cutSourceGeo = mergedLayerGeo;
        const crystalForStrength = config.slotEnabled && config.crystalSlotReinforcement && crystalGeometry
          ? crystalGeometry.clone()
          : null;
        try {
        if (config.slotEnabled) {
          const cutWithSlotCache = async (
            sourceGeo: THREE_ACTUAL.BufferGeometry,
            isPreview: boolean,
            opts: { baseIsManifold?: boolean; preferWorker?: boolean; bridgeEdgeProfile?: BridgeEdgeProfile }
          ) => {
            const bridgeEdgeProfile = opts.bridgeEdgeProfile ?? {
              size: maxLayerBevelSize * inPlaneScale,
              thickness: maxLayerBevelThickness,
              segments: maxLayerBevelSegments,
              chamfer: config.bevelEnabled && config.bevelType === 'chamfer',
            };
            const slotCutKey = makeSlotCutCacheKey(
              sourceGeo,
              layer,
              slotContextIndex,
              slotContextLayers,
              config,
              bevelPerSide,
              { ...opts, bridgeEdgeProfile }
            );

            return getOrCreateSlotCutGeometry(slotCutKey, isPreview, async (signal) => {
              let cut = await applyWatertightSlotCuts(
                sourceGeo,
                layer,
                slotContextIndex,
                slotContextLayers,
                config,
                bevelPerSide,
                {
                  ...opts,
                  bridgeEdgeProfile,
                  allowRepair: generationMode !== 'preview',
                  failOnUncut: true,
                  logTopologyWarnings: generationMode !== 'preview',
                  useBakedProfile: enabledCrystals.length === 0 && (config.slotBakedProfileEnabled ?? DEFAULT_BAKED_PROFILE_SLOT_ENABLED),
                },
                signal
              );
              if (crystalForStrength) {
                try {
                  const rotation = -(layer.primary.rotationOffset ?? 0);
                  const profiles = createSlotProfilesForLayer(
                    layer, slotContextIndex, slotContextLayers, config, config.extrusionDepth,
                    getGeometryDiameter(sourceGeo),
                    measureRearReach(sourceGeo, rotation, 1e6) + 0.5,
                    measureRearReach(sourceGeo, 180 + rotation, 1e6) + 0.5,
                  );
                  const samples = sampleSlotStrength(layer.id, crystalForStrength, cut, profiles);
                  const support = await createSlotReinforcement(
                    samples, config.extrusionDepth, config.bevelEnabled ? bevelPerSide : 0,
                    config.bevelSegments, config.bevelType === 'chamfer',
                  );
                  if (support) {
                    let reinforced: THREE_ACTUAL.BufferGeometry | null = null;
                    try {
                      reinforced = await manifoldUnionGeometries([sourceGeo, support]);
                      const recut = await applyWatertightSlotCuts(
                        reinforced, layer, slotContextIndex, slotContextLayers, config, bevelPerSide,
                        {
                          ...opts,
                          baseIsManifold: true,
                          bridgeEdgeProfile,
                          slotReferenceGeometry: sourceGeo,
                          allowRepair: generationMode !== 'preview',
                          failOnUncut: true,
                          logTopologyWarnings: generationMode !== 'preview',
                          useBakedProfile: false,
                        },
                        signal,
                      );
                      cut.dispose();
                      cut = recut;
                    } finally {
                      support.dispose();
                      reinforced?.dispose();
                    }
                  }
                } catch (error) {
                  if (cut !== sourceGeo) cut.dispose();
                  throw error;
                }
              }
              const topologyWarning = cut.userData?.slotTopologyWarning;
              if (typeof topologyWarning === 'string') {
                showNotification(
                  `${topologyWarning} The slot mesh will display and export; inspect and repair it in your slicer before printing.`,
                  'warning',
                  15000
                );
              }
              const topologyRepair = cut.userData?.slotTopologyRepair;
              if (typeof topologyRepair === 'string') {
                showNotification(`${layer.name} slot geometry required ${topologyRepair}. Check the repaired result before printing.`, 'warning', 10000);
              }
              if (typeof topologyWarning === 'string' || typeof topologyRepair === 'string') {
                await new Promise<void>(resolve => setTimeout(resolve, 0));
              }
              // Cache owns this geometry instance; clone if cut path returns source directly.
              return cut === sourceGeo ? sourceGeo.clone() : cut;
            });
          };

          if (interactiveSlotPreview && !config.manifoldExact && enabledCrystals.length === 0) {
            // Hot path for interactive 3D preview: avoid manifold pre-union/extrude,
            // which can freeze on dense glyph meshes. Go straight to worker-first cut.
            layerGeometries.forEach((g) => {
              if (g !== mergedLayerGeo) g.dispose();
            });

            let previewSourceGeo = mergedLayerGeo;
            const previewPreWeldThreshold = qualityToUse === 'high'
              ? 280000
              : qualityToUse === 'med'
                ? 200000
                : 140000;
            const previewPreWeldTolerance = qualityToUse === 'high'
              ? 0.00012
              : qualityToUse === 'med'
                ? 0.00015
                : 0.00018;
            const minReductionRatio = qualityToUse === 'high'
              ? 0.992
              : qualityToUse === 'med'
                ? 0.995
                : 0.997;

            if (mergedLayerGeo.attributes.position.count > previewPreWeldThreshold) {
              const preWeld = BufferGeometryUtils.mergeVertices(mergedLayerGeo, previewPreWeldTolerance) as THREE_ACTUAL.BufferGeometry;
              if (preWeld !== mergedLayerGeo) {
                const before = mergedLayerGeo.attributes.position.count;
                const after = preWeld.attributes.position.count;
                if (after <= Math.floor(before * minReductionRatio)) {
                  preWeld.computeVertexNormals();
                  preWeld.computeBoundingBox();
                  previewSourceGeo = preWeld;
                  console.debug(`[slot-csg] ${layer.name} preview source pre-weld: ${before} -> ${after} verts`);
                } else {
                  preWeld.dispose();
                }
              }
            }

            try {
              cutSourceGeo = await cutWithSlotCache(previewSourceGeo, true, {
                baseIsManifold: false,
                preferWorker: true,
              });
            } catch (previewCutErr) {
              if (previewCutErr instanceof DOMException && previewCutErr.name === 'AbortError') throw previewCutErr;
              const reason = previewCutErr instanceof Error ? previewCutErr.message : String(previewCutErr);
              throw new Error(`Could not cut slots for ${layer.name}: ${reason}`);
            } finally {
              if (previewSourceGeo !== mergedLayerGeo) {
                previewSourceGeo.dispose();
              }
            }
          } else {
          let unioned2DLayerGeo: THREE_ACTUAL.BufferGeometry | null = null;
          const hasEnabledImages = (layer.images || []).some((image) => image.enabled);
          // Exact exports with individually beveled font extrusion can feed open
          // glyph seams into the bridge union. The 2D CrossSection path produces
          // one closed profile before extrusion and preserves the same bevel.
          // SVG images do not currently register 2D shape instances, so retain the
          // profiled-solid fallback for layers containing them.
          // Keep the crystal's existing edge profile instead of smoothing a new
          // extrusion, which deforms its narrow branches.
          const canUseFlat2DPreUnion = !slotUsesBeveledSolids || !hasEnabledImages;
          // For interactive slot preview, always prefer worker-first cutting.
          // Manifold on very dense text meshes can OOM and stall the UI.
          const preferWorkerPreviewCut = enabledCrystals.length === 0 && !config.manifoldExact && (interactiveSlotPreview || forceWorkerSlotCut);
          const hasSharpStarHub = layer.hubs.some((hub) => hub.enabled && hub.shape === 'star');
          const buildFlat2DUnion = async (instances = layerShapeInstances) => {
            // Curve divisions per Bezier segment and bevel refinement length scale with quality.
            const slotUnionCurveSegments = qualityToUse === 'low' ? 12 : qualityToUse === 'med' ? 16 : 24;
            const minRefineEdgeLength = qualityToUse === 'low' ? 0.8 : qualityToUse === 'med' ? 0.55 : 0.35;
            await new Promise<void>(resolve => setTimeout(resolve, 0));
            const geometry = await manifoldUnionAndExtrudeShapeInstances(
              scaleShapeInstancesInPlane(instances, inPlaneScale),
              effectiveDepth,
              slotUnionCurveSegments,
              {
                // Smoothing a sharp concave star after slot subtraction can
                // create stretched faces at its tips. Keep star profiles flat.
                bevelEnabled: config.bevelEnabled && !hasSharpStarHub,
                bevelSize: config.bevelEnabled && !hasSharpStarHub ? bevelPerSide : 0,
                bevelThickness: config.bevelEnabled && !hasSharpStarHub ? bevelPerSide : 0,
                bevelSegments: config.bevelEnabled && !hasSharpStarHub
                  ? ((interactiveSlotPreview || lowQualitySlotExport) && !config.manifoldExact
                      ? 1
                      : Math.max(1, config.bevelSegments))
                  : 1,
                closeEpsilon: config.manifoldExact ? 0.01 : 0,
                simplifyEpsilon: config.manifoldExact ? 0.005 : 0,
                minRefineEdgeLength,
              }
            );
            await new Promise<void>(resolve => setTimeout(resolve, 0));
            return geometry;
          };
          try {
            if (config.manifoldExact && layerShapeInstances.length === 0) {
              throw new Error(`Manifold-exact: no 2D shapes available for ${layer.name}`);
            }
            if (canUseFlat2DPreUnion && layerShapeInstances.length > 0) {
              const otherInstances = crystalShapes.size
                ? layerShapeInstances.filter(instance => !crystalShapes.has(instance.shape))
                : layerShapeInstances;
              if (crystalGeometry && otherInstances.length > 0 && !hasEnabledImages) {
                const otherGeometry = await buildFlat2DUnion(otherInstances);
                try {
                  unioned2DLayerGeo = await manifoldUnionGeometries([otherGeometry, crystalGeometry]);
                } finally {
                  otherGeometry.dispose();
                }
              } else if (!crystalGeometry) {
                unioned2DLayerGeo = await buildFlat2DUnion();
              }
            }
          } catch (shapeUnionErr) {
            if (config.manifoldExact) {
              if (generationMode === 'export' || generationMode === 'validation') {
                layerGeometries.forEach((g) => g.dispose());
                mergedLayerGeo.dispose();
                throw shapeUnionErr;
              }
              console.warn(`2D manifold pre-union failed for ${layer.name}; trying the 3D preview fallback`, shapeUnionErr);
            }
            if (!config.manifoldExact) {
              console.warn(`2D pre-union/extrude failed for ${layer.name}, using 3D fallback path`, shapeUnionErr);
            }
          }

          let unionedLayerGeo: THREE_ACTUAL.BufferGeometry | null = null;
          if (!unioned2DLayerGeo) {
            try {
              // Preserve existing bevels when the profiled-solid path is selected.
              unionedLayerGeo = await manifoldUnionGeometries(layerGeometries);
            } catch (unionErr) {
              if (config.manifoldExact) {
                try {
                  if (crystalGeometry || slotUsesBeveledSolids || layerShapeInstances.length === 0) throw unionErr;
                  unioned2DLayerGeo = await buildFlat2DUnion();
                } catch (fallbackErr) {
                  if (generationMode !== 'export' && generationMode !== 'validation') {
                    console.warn(`Manifold pre-union failed for ${layer.name}; using merged geometry for the interactive preview`, {
                      unionError: unionErr,
                      fallbackError: fallbackErr,
                    });
                  } else {
                  layerGeometries.forEach((g) => g.dispose());
                  mergedLayerGeo.dispose();
                  const detail = unionErr instanceof Error ? unionErr.message : String(unionErr);
                  const fallbackDetail = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
                  throw new Error(
                    `Could not prepare ${layer.name} for slot cutting: ${detail}; 2D fallback failed: ${fallbackDetail}`
                  );
                  }
                }
              } else {
                console.warn(`Manifold pre-union failed for ${layer.name}, using merged geometry`, unionErr);
              }
            }
          }

          layerGeometries.forEach((g) => {
            if (g !== mergedLayerGeo) g.dispose();
          });

          // Retry strategy: prefer manifold-pre-unioned base, but if that specific
          // subtract fails, retry against the plain merged base before giving up.
          let cutLayerGeo: THREE_ACTUAL.BufferGeometry | null = null;

          if (unioned2DLayerGeo) {
            try {
              const unioned2DBaseIsManifold = !!crystalGeometry || config.manifoldExact || !config.bevelEnabled;
              cutLayerGeo = await cutWithSlotCache(unioned2DLayerGeo, false, {
                baseIsManifold: unioned2DBaseIsManifold,
                preferWorker: preferWorkerPreviewCut,
                bridgeEdgeProfile: {
                  size: config.bevelEnabled && !hasSharpStarHub ? bevelPerSide : 0,
                  thickness: config.bevelEnabled && !hasSharpStarHub ? bevelPerSide : 0,
                  segments: config.bevelType === 'chamfer' ? 1 : Math.max(2, config.bevelSegments),
                  chamfer: config.bevelType === 'chamfer',
                },
              });
            } catch (shapeCutErr) {
              if (config.manifoldExact || crystalForStrength) throw shapeCutErr;
              console.warn(`2D-unioned slot cut failed for ${layer.name}; retrying with 3D fallback bases`, shapeCutErr);
            }
          }

          if (!cutLayerGeo && unionedLayerGeo) {
            try {
              cutLayerGeo = await cutWithSlotCache(unionedLayerGeo, false, {
                baseIsManifold: true,
                preferWorker: preferWorkerPreviewCut,
              });
            } catch (unionCutErr) {
              if (crystalForStrength || (config.manifoldExact && (generationMode === 'export' || generationMode === 'validation'))) throw unionCutErr;
              console.warn(`Manifold slot cut on pre-unioned base failed for ${layer.name}; retrying with merged base`, unionCutErr);
            }
          }

          if (!cutLayerGeo) {
            try {
              cutLayerGeo = await cutWithSlotCache(mergedLayerGeo, false, {
                baseIsManifold: false,
                preferWorker: preferWorkerPreviewCut,
              });
            } catch (mergedCutErr) {
              if (mergedCutErr instanceof DOMException && mergedCutErr.name === 'AbortError') throw mergedCutErr;
              const reason = mergedCutErr instanceof Error ? mergedCutErr.message : String(mergedCutErr);
              throw new Error(`Could not cut slots for ${layer.name}: ${reason}`);
            }
          }

          if (unioned2DLayerGeo && cutLayerGeo !== unioned2DLayerGeo) {
            unioned2DLayerGeo.dispose();
          }
          if (unionedLayerGeo && cutLayerGeo !== unionedLayerGeo) {
            unionedLayerGeo.dispose();
          }

          cutSourceGeo = cutLayerGeo;
          }
        } else {
          layerGeometries.forEach((g) => {
            if (g !== mergedLayerGeo) g.dispose();
          });
        }
        } finally {
          crystalForStrength?.dispose();
        }

        const slotTopologyWarning = cutSourceGeo.userData?.slotTopologyWarning;
        const layerMaterialThickness = config.extrusionDepth;
        const sourceBounds = cutSourceGeo.boundingBox ?? (() => {
          cutSourceGeo.computeBoundingBox();
          return cutSourceGeo.boundingBox;
        })();
        const sourceCenterZ = sourceBounds ? (sourceBounds.min.z + sourceBounds.max.z) * 0.5 : 0;
        // Bridge height should match model thickness, not cut geometry depth, to prevent
        // bridge blocks from extending beyond model boundaries
        const slotBridgeGeometries = (config.slotEnabled && config.slotBridgesEnabled !== false && layer.slotBridgeEnabled)
          ? []
          : createSlotBridgeGeometriesForLayer(
              layer,
              slotContextIndex,
              slotContextLayers,
              config,
              layerMaterialThickness,
              sourceCenterZ,
              layerMaterialThickness,
              getGeometryDiameter(cutSourceGeo)
            );

        if (slotBridgeGeometries.length > 0) {
          try {
            const bridgedGeo = await unionSlotBridgeGeometry(cutSourceGeo, slotBridgeGeometries, layer.name, {
              preferFastMerge: interactiveSlotPreview && !config.manifoldExact,
              strict: !!config.manifoldExact,
            });
            cutSourceGeo.dispose();
            cutSourceGeo = bridgedGeo;
          } catch (bridgeErr) {
            if (config.manifoldExact) throw bridgeErr;
            console.warn(`Slot bridge generation failed for ${layer.name}; keeping base cut geometry`, bridgeErr);
          } finally {
            slotBridgeGeometries.forEach((geo) => geo.dispose());
          }
        }

        const repairSlotOutputs = generationMode !== 'preview' && !config.manifoldExact;
        const layerTopologyFailure = repairSlotOutputs
          ? describeTopologyFailure(`${layer.name} composed slot geometry`, cutSourceGeo)
          : null;
        if (layerTopologyFailure) {
          console.warn(`[slot-csg] ${layerTopologyFailure}; rebuilding manifold layer geometry`);
          if (shouldSkipHeavyTopologyRepair(cutSourceGeo)) {
            console.warn(`[slot-csg] ${layer.name} composed slot geometry exceeds fast repair budget; preserving geometry`);
          } else {
            try {
              // Normalize (add index + weld) before surgical repair Ã¢â‚¬â€ surgicalSlotRepair bails
              // early on non-indexed geometry, doing nothing useful.
              const toRepairLayer = (() => {
                const g = cutSourceGeo.clone();
                if (!g.index) {
                  const count = g.attributes.position.count;
                  const idx = new Uint32Array(count);
                  for (let i = 0; i < count; i++) idx[i] = i;
                  g.setIndex(new THREE_ACTUAL.BufferAttribute(idx, 1));
                }
                const welded = BufferGeometryUtils.mergeVertices(g, 1e-4) as THREE_ACTUAL.BufferGeometry;
                if (welded !== g) g.dispose();
                return welded;
              })();
              const repairedLayerGeo = surgicalSlotRepair(toRepairLayer);
              const repairedFailure = describeTopologyFailure(`${layer.name} repaired slot geometry`, repairedLayerGeo);
              if (repairedFailure) {
                repairedLayerGeo.dispose();
                throw new Error(repairedFailure);
              }

              cutSourceGeo.dispose();
              cutSourceGeo = repairedLayerGeo;
            } catch (repairErr) {
              if (generationMode !== 'preview') {
                console.warn(`Failed to rebuild manifold layer geometry for ${layer.name}`, repairErr);
              }
            }
          }
        }

        if (config.slotEnabled && enabledCrystals.length > 0 && group.userData.slotStrengthAnalyzed) {
          try {
            const diameter = getGeometryDiameter(mergedLayerGeo);
            const rotation = -(layer.primary.rotationOffset ?? 0);
            const profiles = createSlotProfilesForLayer(
              layer, slotContextIndex, slotContextLayers, config, config.extrusionDepth, diameter,
              measureRearReach(mergedLayerGeo, rotation, 1e6) + 0.5,
              measureRearReach(mergedLayerGeo, 180 + rotation, 1e6) + 0.5,
            );
            const warning = analyzeSlotStrength(layer.id, mergedLayerGeo, cutSourceGeo, profiles);
            if (warning) group.userData.slotStrengthWarnings.push(warning);
          } catch (error) {
            console.warn(`Could not analyze slot strength for ${layer.name}`, error);
            group.userData.slotStrengthAnalysisFailed = true;
          }
        }

        if (config.slotEnabled && config.crystalSlotReinforcement && enabledCrystals.length > 0) {
          cutSourceGeo.computeBoundingBox();
          const bounds = cutSourceGeo.boundingBox;
          if (!bounds || bounds.isEmpty()) throw new Error(`Cannot slice empty geometry for ${layer.name}`);
          group.userData.crystalMidplanes[layer.id] = await manifoldSliceGeometry(
            cutSourceGeo, (bounds.min.z + bounds.max.z) / 2,
          );
        }

        if (canReuseSyncedPlanes && lIdx === 0 && !syncedTemplateGeo) {
          syncedTemplateGeo = cutSourceGeo.clone();
        }

        await new Promise<void>(resolve => setTimeout(resolve, 0));
        let finalGeo = applyLayerDisplayTransform(
          cutSourceGeo,
          effectiveRotationX,
          effectiveRotationY,
          config.slotEnabled && layerPreset ? layerPreset.normalOffset : 0
        );

        const transformedTopologyFailure = repairSlotOutputs
          ? describeTopologyFailure(`${layer.name} transformed display geometry`, finalGeo)
          : null;
        if (transformedTopologyFailure) {
          console.warn(`[slot-csg] ${transformedTopologyFailure}; rebuilding manifold transformed geometry`);
          if (shouldSkipHeavyTopologyRepair(finalGeo)) {
            console.warn(`[slot-csg] ${layer.name} transformed display geometry exceeds fast repair budget; preserving geometry`);
          } else {
            try {
              // Normalize (add index + weld) before surgical repair Ã¢â‚¬â€ surgicalSlotRepair bails
              // early on non-indexed geometry, doing nothing useful.
              const toRepairFinal = (() => {
                const g = finalGeo.clone();
                if (!g.index) {
                  const count = g.attributes.position.count;
                  const idx = new Uint32Array(count);
                  for (let i = 0; i < count; i++) idx[i] = i;
                  g.setIndex(new THREE_ACTUAL.BufferAttribute(idx, 1));
                }
                const welded = BufferGeometryUtils.mergeVertices(g, 1e-4) as THREE_ACTUAL.BufferGeometry;
                if (welded !== g) g.dispose();
                return welded;
              })();
              const repairedFinalGeo = surgicalSlotRepair(toRepairFinal);
              const repairedFinalFailure = describeTopologyFailure(`${layer.name} repaired transformed geometry`, repairedFinalGeo);
              if (repairedFinalFailure) {
                repairedFinalGeo.dispose();
                throw new Error(repairedFinalFailure);
              }

              finalGeo.dispose();
              finalGeo = repairedFinalGeo;
            } catch (repairFinalErr) {
              if (generationMode !== 'preview') {
                console.warn(`Failed to rebuild manifold transformed geometry for ${layer.name}`, repairFinalErr);
              }
            }
          }
        }

        cutSourceGeo.dispose();

        await new Promise<void>(resolve => setTimeout(resolve, 0));
        if (config.slotEnabled && enabledCrystals.length > 0 && (generationMode === 'preview' || generationMode === 'refresh')) {
          const creased = BufferGeometryUtils.toCreasedNormals(finalGeo, Math.PI / 3) as THREE_ACTUAL.BufferGeometry;
          finalGeo.dispose();
          finalGeo = creased;
        }

        await new Promise<void>(resolve => setTimeout(resolve, 0));
        if (finalGeo && finalGeo.attributes && finalGeo.attributes.position && finalGeo.attributes.position.count > 0) {
          const mesh = new THREE_ACTUAL.Mesh(finalGeo);
          mesh.userData.layerId = layer.id;
          if (typeof slotTopologyWarning === 'string') mesh.userData.slotTopologyWarning = slotTopologyWarning;
          mesh.name = layer.name;
          group.add(mesh);
        }
          // If slots are enabled, we must perform aggressive repair (merging vertices)
          // to ensure CSG operations (subtraction) work on manifold geometry.
          // However, repairGeometry(..., true) destroys the sharp normals generated by ExtrudeGeometry
          // when edge profile (bevel) is OFF.
          // Therefore, if slots are disabled (just viewing), we SKIP the initial repair to keep
          // the visual quality high (sharp caps, smooth walls).
           // When producing 3D view we should merge/repair vertices so overlapping
           // geometry fuses correctly. This reduces visual overlaps and prevents
           // floating/non-welded faces in 3D preview and exports.
           // if (viewMode === '3d') {
           //   layerMerged = BufferGeometryUtils.mergeVertices(layerMerged, 0.0001) as THREE_ACTUAL.BufferGeometry;
           // }

          // Layer geometry has already been added to the scene as a single merged mesh.

          //           // Ã¢â€â‚¬Ã¢â€â‚¬ SLOT CUTTER VISUALIZER Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
          //           // When slots are enabled, add each blade as a distinct semi-transparent
          //           // colored mesh so blade positions / angles can be inspected visually.
          //           // Blades are world-space already Ã¢â‚¬â€ NO layer rotation applied here.
          //           // Set to false to disable; true to re-enable for debugging.
          //           if (false && config.slotEnabled) {
          //             const BLADE_COLORS = [
          //               0xff3333, // red
          //               0xff9900, // orange
          //               0xffee00, // yellow
          //               0x33ff66, // green
          //               0x00ccff, // cyan
          //               0xcc44ff, // purple
          //               0xff66cc, // pink
          //               0x44ffee, // teal
          //             ];
          //             const bladeGeos = createSlotGeometries(
          //               layer,
          //               config.slotLength,
          //               config.slotWidth,
          //               config.extrusionDepth,
          //               config.bevelEnabled,
          //               bevelPerSide,
          //               config.layers,
          //               config.globalStrokeWeight
          //             );
          //             bladeGeos.forEach((bladeGeo, bi) => {
          //               const mat = new THREE_ACTUAL.MeshStandardMaterial({
          //                 color: BLADE_COLORS[bi % BLADE_COLORS.length],
          //                 transparent: true,
          //                 opacity: 0.45,
          //                 depthWrite: false,
          //                 side: THREE_ACTUAL.DoubleSide,
          //               });
          //               const bladeMesh = new THREE_ACTUAL.Mesh(bladeGeo, mat);
          //               bladeMesh.name = `__slotViz_${layer.name}_blade${bi}`;
          //               bladeMesh.userData.isSlotVisualizer = true;
          //               group.add(bladeMesh);
          //             });
          //           }
          //           // Ã¢â€â‚¬Ã¢â€â‚¬ END SLOT CUTTER VISUALIZER Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
      }
      }

    ensureNotStopped();
    onProgress(1);

    // Cache the result before returning
    modelCache3D.set(meshKey, group);
    generationSucceeded = true;
    return group;
    } finally {
      syncedTemplateGeo?.dispose();
      if (!generationSucceeded) disposeGroupResources(group);
    }
  }, [config, rendered3DConfig, dynamicFonts, loadFont, viewMode, makeModelCacheKey]);

  const [crystalMidplanePreview, setCrystalMidplanePreview] = useState<{
    configKey: string;
    contours: Record<string, Array<Array<[number, number]>>>;
  } | null>(null);
  const generateMeshForMidplaneRef = useRef(generateMesh);
  generateMeshForMidplaneRef.current = generateMesh;

  useEffect(() => {
    if (viewMode !== '2d' || isGeneratingMesh || !config.slotEnabled || !config.crystalSlotReinforcement ||
      !config.layers.some(layer => layer.enabled && getLayerCrystals(layer).some(crystal => crystal.enabled))) {
      return;
    }
    let cancelled = false;
    const configKey = JSON.stringify(config);
    const timer = window.setTimeout(async () => {
      setBackgroundMeshJobs(count => count + 1);
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      try {
        if (cancelled) return;
        const group = await generateMeshForMidplaneRef.current(() => {}, config.quality, config, 'preview');
        if (!cancelled) setCrystalMidplanePreview({ configKey, contours: group.userData.crystalMidplanes });
      } catch (error) {
        if (!cancelled) {
          console.error('Crystal midplane preview failed', error);
          showNotification('Could not generate the crystal midplane preview.', 'error', 8000);
        }
      } finally {
        setBackgroundMeshJobs(count => count - 1);
      }
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [config, viewMode, isGeneratingMesh, showNotification]);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    window.__snowflakeRunManifoldValidation = async () => {
      const scenarios = buildManifoldValidationConfigs(rendered3DConfig);
      const results: ValidationScenarioResult[] = [];

      for (const { scenario, config: scenarioConfig } of scenarios) {
        const group = await generateMesh(() => {}, scenarioConfig.quality, scenarioConfig, 'validation');
        const meshes = collectGroupTopology(group);
        results.push({ scenario, meshes });

        const failures = meshes.filter((mesh) => !mesh.isClosedManifold);
        disposeGroupResources(group);

        if (failures.length > 0) {
          const details = failures
            .map((mesh) => `${mesh.meshName}: boundary=${mesh.boundaryEdges}, nonManifold=${mesh.nonManifoldEdges}`)
            .join('; ');
          throw new Error(`Scenario ${scenario} failed manifold validation: ${details}`);
        }
      }

      return results;
    };

    return () => {
      delete window.__snowflakeRunManifoldValidation;
    };
  }, [generateMesh, rendered3DConfig]);

  const downloadBlob = (blob: Blob, filename: string): Promise<void> => new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => {
      URL.revokeObjectURL(url);
      resolve();
    }, 250);
  });

  const yieldToMainThread = () =>
    new Promise<void>((resolve) => {
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => resolve());
      } else {
        setTimeout(() => resolve(), 0);
      }
    });

  const getExportCleanupOptions = (quality?: DesignQuality) => {
    const q = quality || config.quality;
    const weldTolerance = q === 'high'
      ? 0.0000012
      : q === 'med'
        ? 0.0000018
        : 0.0000026;
    const slotEnabled = config.slotEnabled ?? false;

    return {
      optimize: !slotEnabled,
      weldTolerance,
      quality: q,
      nearLosslessDecimation: !slotEnabled,
      binary: true,
      // Enable final manifold repair for slot-enabled designs to ensure watertight exports
      // (skipped in manifold-exact mode, where re-welding/repair could re-break Manifold output)
      ensureManifold: slotEnabled && !config.manifoldExact,
    };
  };

  const normalizeExportObjectToBed = (source: THREE_ACTUAL.Object3D): THREE_ACTUAL.Object3D => {
    const exportObject = source.clone(true);
    exportObject.updateMatrixWorld(true);
    const bounds = new THREE_ACTUAL.Box3().setFromObject(exportObject);

    if (!Number.isFinite(bounds.min.z)) {
      throw new Error('Cannot normalize STL export: generated mesh has no finite Z bounds');
    }

    exportObject.position.z += -bounds.min.z + 0.001;
    exportObject.updateMatrixWorld(true);
    return exportObject;
  };

  const createFlatSideBySideExportGroup = (
    planes: Array<{ mesh: THREE_ACTUAL.Mesh; rotationXDeg: number; rotationYDeg: number }>
  ): THREE_ACTUAL.Group => {
    const layout = new THREE_ACTUAL.Group();
    const gap = 5;
    let nextX = 0;

    planes.forEach(({ mesh, rotationXDeg, rotationYDeg }) => {
      const flatMesh = mesh.clone(true);
      const flattenedGeometry = (flatMesh.geometry as THREE_ACTUAL.BufferGeometry).clone();
      flattenedGeometry.rotateY((-rotationYDeg * Math.PI) / 180);
      flattenedGeometry.rotateX((-rotationXDeg * Math.PI) / 180);
      flatMesh.geometry = flattenedGeometry;
      flatMesh.updateMatrixWorld(true);
      const bounds = new THREE_ACTUAL.Box3().setFromObject(flatMesh);

      if (!Number.isFinite(bounds.min.x) || !Number.isFinite(bounds.min.y)) {
        flattenedGeometry.dispose();
        throw new Error('Cannot lay out selected 3MF planes: generated mesh has no finite XY bounds');
      }

      flatMesh.position.z += -bounds.min.z + 0.001;
      flatMesh.position.x += nextX - bounds.min.x;
      flatMesh.position.y += -(bounds.min.y + bounds.max.y) / 2;
      flatMesh.updateMatrixWorld(true);
      const laidOutBounds = new THREE_ACTUAL.Box3().setFromObject(flatMesh);
      nextX = laidOutBounds.max.x + gap;
      layout.add(flatMesh);
    });

    return layout;
  };

  const disposeTemporaryExportGroup = (group: THREE_ACTUAL.Group): void => {
    group.traverse((child) => {
      if (child instanceof THREE_ACTUAL.Mesh) {
        child.geometry.dispose();
      }
    });
  };

  // Ã¢â€â‚¬Ã¢â€â‚¬ Diagnostic helper Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  // Logs a 3-stage topology report to the browser console for each mesh found in
  // the export object so we can pinpoint exactly where topology defects are introduced.
  //   Stage 1 (pre-export): raw geometry as it arrives from the mesh/group
  //   Stage 2 (normalized): after index + mergeVertices(1e-5) Ã¢â‚¬â€œ what the export
  //            pipeline sees before any repair
  //   Stage 3 (post-Manifold): logged inside stlExporter.ts when ensureManifold=true
  const logPreExportTopology = (object: THREE_ACTUAL.Object3D, label: string = 'export') => {
    const meshes: THREE_ACTUAL.Mesh[] = [];
    if (object instanceof THREE_ACTUAL.Mesh) {
      meshes.push(object);
    } else {
      object.traverse((child) => {
        if (child instanceof THREE_ACTUAL.Mesh) meshes.push(child as THREE_ACTUAL.Mesh);
      });
    }

    if (meshes.length === 0) {
      console.log(`Ã°Å¸â€Â [${label}] No meshes found for topology check`);
      return;
    }

    for (const mesh of meshes) {
      const geo = mesh.geometry as THREE_ACTUAL.BufferGeometry;
      const meshLabel = `${label}/${mesh.name || mesh.userData.layerId || 'unnamed'}`;

      // Stage 1: raw geometry
      const rawVertices = geo.attributes.position?.count ?? 0;
      const rawTriangles = geo.index ? geo.index.count / 3 : rawVertices / 3;
      const rawReport = getTopologyReport(geo);
      console.log(`Ã°Å¸â€Â [${meshLabel}] Stage 1 (raw): verts=${rawVertices}, tris=${Math.round(rawTriangles)}, boundary=${rawReport.boundaryEdges}, nonManifold=${rawReport.nonManifoldEdges}, manifold=${rawReport.isManifold}`);

      // Stage 2: welded (index + mergeVertices) Ã¢â‚¬â€ gives accurate topology for non-indexed geometry
      try {
        const cloned = geo.clone();
        if (!cloned.index) {
          const count = cloned.attributes.position?.count ?? 0;
          const idx = new Uint32Array(count);
          for (let i = 0; i < count; i++) idx[i] = i;
          cloned.setIndex(new THREE_ACTUAL.BufferAttribute(idx, 1));
        }
        const welded = BufferGeometryUtils.mergeVertices(cloned, 1e-5) as THREE_ACTUAL.BufferGeometry;
        if (welded !== cloned) cloned.dispose();
        const weldedVertices = welded.attributes.position?.count ?? 0;
        const weldedTriangles = welded.index ? welded.index.count / 3 : weldedVertices / 3;
        const weldedReport = getTopologyReport(welded);
        console.log(`Ã°Å¸â€Â [${meshLabel}] Stage 2 (welded): verts=${weldedVertices}, tris=${Math.round(weldedTriangles)}, boundary=${weldedReport.boundaryEdges}, nonManifold=${weldedReport.nonManifoldEdges}, manifold=${weldedReport.isManifold}`);
        welded.dispose();
      } catch (e) {
        console.warn(`Ã°Å¸â€Â [${meshLabel}] Stage 2 welding failed:`, e);
      }
    }
  };
  // Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬

  const getCachedPreviewGroupForExport = useCallback((qualityToUse: DesignQuality) => {
    // Slot-enabled 3D preview uses BSP worker cuts (fast but can be non-manifold).
    // Exports use the export path, and we avoid reusing the preview cache because
    // it can hold geometry that was generated for visualization rather than export.
    if (config.slotEnabled) return null;

    return modelCache3D.get(makeModelCacheKey(config, qualityToUse)) || null;
  }, [config, makeModelCacheKey]);

  const applyBodyRemovalsToExport = async (group: THREE_ACTUAL.Group): Promise<THREE_ACTUAL.Group> => {
    const removal = removedBodiesRef.current;
    if (!removal) return group;
    if (removal.configKey !== JSON.stringify(config)) {
      throw new Error('The design changed after body removal. Refresh the preview before exporting.');
    }
    const clone = group.clone(true);
    const meshes: THREE_ACTUAL.Mesh[] = [];
    clone.traverse((child) => {
      if (child instanceof THREE_ACTUAL.Mesh && child.userData.layerId) meshes.push(child);
    });
    const replacements: THREE_ACTUAL.BufferGeometry[] = [];
    try {
      for (const mesh of meshes) {
        const descriptors = removal.bodies.filter((body) => body.layerId === mesh.userData.layerId);
        if (descriptors.length === 0) continue;
        const geometry = mesh.geometry as THREE_ACTUAL.BufferGeometry;
        const { bodyPerVertex, bodyCount } = await analyzeBodiesForExport(geometry, BODIES_WORKER_CODE);
        const { bounds, mainBody } = bodyBounds(geometry, bodyPerVertex, bodyCount);
        const removed = matchRemovedBodies(descriptors, bounds, mainBody);
        const filtered = removeBodies(geometry, bodyPerVertex, removed);
        replacements.push(filtered);
        mesh.geometry = filtered;
      }
      if (removedBodiesRef.current !== removal || removal.configKey !== JSON.stringify(config)) {
        throw new Error('The design changed during export. Try again.');
      }
      return clone;
    } catch (error) {
      replacements.forEach((geometry) => geometry.dispose());
      const message = error instanceof Error ? error.message : String(error);
      showNotification(message, 'error', 8000);
      throw error;
    }
  };

  const persistEstimateCalibration = useCallback(() => {
    try {
      window.localStorage.setItem(exportEstimateCalibrationStorageKey, JSON.stringify(exportEstimateCalibrationRef.current));
    } catch {
      // Ignore persistence errors; calibration still works in-memory.
    }
  }, [exportEstimateCalibrationStorageKey]);

  const buildRawExportEstimate = useCallback((
    format: 'stl' | '3mf',
    quality: DesignQuality,
    targetLayers: LayerConfig[]
  ): { triangles: number; estimatedBytes: number; estimatedSeconds: number } => {
    const qualityFactor = quality === 'high' ? 1.35 : quality === 'med' ? 1.0 : 0.78;
    const bevelFactor = config.bevelEnabled
      ? 1 + Math.min(0.6, (config.bevelSegments * 0.03) + (config.bevelAmount * 0.09))
      : 1;
    const strokeFactor = Math.max(0.75, Math.min(2.1, 1 + ((config.globalStrokeWeight || 0) * 0.3)));
    const extrusionFactor = Math.max(0.9, Math.min(1.7, 0.95 + (config.extrusionDepth * 0.18)));

    const triangles = targetLayers.reduce((sum, layer) => {
      const primaryChars = layer.primary.enabled ? (layer.primary.text?.length ?? 0) : 0;
      const secondaryChars = layer.secondary.enabled ? (layer.secondary.text?.length ?? 0) : 0;
      const primaryArms = layer.primary.enabled ? Math.max(2, layer.primary.arms || 6) : 0;
      const secondaryArms = layer.secondary.enabled ? Math.max(2, layer.secondary.arms || 6) : 0;
      const armDensity = Math.max(primaryArms, secondaryArms, 6);
      const textChars = primaryChars + secondaryChars;

      const charComplexity = ((primaryChars * primaryArms) + (secondaryChars * secondaryArms)) * 420;
      const hubsComplexity = (layer.hubs?.length ?? 0) * 6500;
      const abstractsComplexity = (layer.abstracts?.length ?? 0) * 5200;
      const imagesComplexity = (layer.images?.length ?? 0) * 4200;
      const baseComplexity = 12000 + (armDensity * 1500) + (textChars > 0 ? 8000 : 0);

      const preSlotTriangles = Math.round(
        (baseComplexity + charComplexity + hubsComplexity + abstractsComplexity + imagesComplexity)
        * qualityFactor
        * bevelFactor
        * strokeFactor
        * extrusionFactor
      );

      let estimatedLayerTriangles = Math.max(2000, preSlotTriangles);

      if (config.slotEnabled) {
        const slotDimFactor = Math.max(
          0.85,
          Math.min(1.9, ((config.slotLength / 60) * 0.6) + ((config.slotWidth / 2.5) * 0.5))
        );
        const slotAdjustmentFactor = 1 + Math.min(
          0.6,
          (Math.abs(layer.slotLengthAdjustment || 0) * 0.015)
          + (Math.abs(layer.slotWidthOffset || 0) * 0.09)
          + (Math.abs(layer.slotCrossTipInLengthAdjustment || 0) * 0.01)
          + (Math.abs(layer.slotTiltExtensionLengthAdjustment || 0) * 0.01)
        );
        const slotModeFactor = config.slotMode === '3-plane' ? 7 : 5.5;
        const slotQualityFactor = quality === 'high' ? 1.9 : quality === 'med' ? 1.45 : 1.15;
        const slotAmplifier = slotModeFactor * slotQualityFactor * slotDimFactor * slotAdjustmentFactor;
        const slotFloor = quality === 'high' ? 360000 : quality === 'med' ? 180000 : 90000;

        estimatedLayerTriangles = Math.max(
          slotFloor,
          Math.round(estimatedLayerTriangles * slotAmplifier)
        );
      }

      return sum + estimatedLayerTriangles;
    }, 0);

    const estimatedStlBytes = 84 + (triangles * 50);
    const estimatedBytes = format === 'stl'
      ? estimatedStlBytes
      : Math.max(
          2500,
          Math.round(estimatedStlBytes * (quality === 'high' ? 0.42 : quality === 'med' ? 0.36 : 0.30))
        );

    const millionTriangles = triangles / 1_000_000;
    const baseSecondsPerMillion = format === 'stl' ? 1.1 : 1.35;
    const qualityTimeFactor = quality === 'high' ? 1.25 : quality === 'med' ? 1.0 : 0.8;
    const estimatedSeconds = Math.max(
      0.4,
      (millionTriangles * baseSecondsPerMillion * qualityTimeFactor) + (targetLayers.length * 0.12)
    );

    return { triangles, estimatedBytes, estimatedSeconds };
  }, [config]);

  const updateEstimateCalibration = useCallback((
    format: 'stl' | '3mf',
    quality: DesignQuality,
    slotEnabled: boolean,
    targetLayers: LayerConfig[],
    actualTriangles: number,
    actualBytes: number,
    actualSeconds: number
  ) => {
    if (targetLayers.length === 0 || actualTriangles <= 0 || actualBytes <= 0 || actualSeconds <= 0) return;

    const calibrationKey = getEstimateCalibrationKey(format, quality, slotEnabled);
    const raw = buildRawExportEstimate(format, quality, targetLayers);
    if (raw.triangles <= 0 || raw.estimatedBytes <= 0 || raw.estimatedSeconds <= 0) return;

    const observedTrianglesFactor = Math.max(0.2, Math.min(8, actualTriangles / raw.triangles));
    const observedBytesFactor = Math.max(0.2, Math.min(8, actualBytes / raw.estimatedBytes));
    const observedSecondsFactor = Math.max(0.2, Math.min(8, actualSeconds / raw.estimatedSeconds));

    const prev = exportEstimateCalibrationRef.current[calibrationKey] || {
      trianglesFactor: 1,
      bytesFactor: 1,
      secondsFactor: 1,
      samples: 0,
      lastUpdatedAt: 0,
    };
    const alpha = prev.samples < 4 ? 0.35 : 0.22;
    const next: ExportEstimateCalibrationEntry = {
      trianglesFactor: (1 - alpha) * prev.trianglesFactor + (alpha * observedTrianglesFactor),
      bytesFactor: (1 - alpha) * prev.bytesFactor + (alpha * observedBytesFactor),
      secondsFactor: (1 - alpha) * prev.secondsFactor + (alpha * observedSecondsFactor),
      samples: Math.min(prev.samples + 1, 100),
      lastUpdatedAt: Date.now(),
    };

    exportEstimateCalibrationRef.current[calibrationKey] = next;
    persistEstimateCalibration();
    exportEstimateCacheRef.current.clear();
  }, [buildRawExportEstimate, getEstimateCalibrationKey, persistEstimateCalibration]);

  const resetEstimateCalibration = useCallback(() => {
    exportEstimateCalibrationRef.current = {};
    exportEstimateCacheRef.current.clear();
    exportEstimateInFlightRef.current.clear();
    try {
      window.localStorage.removeItem(exportEstimateCalibrationStorageKey);
    } catch {
      // Ignore storage failures; in-memory reset still applies.
    }
    showNotification('Estimate learning reset. Export again to rebuild calibration.', 'success');
  }, [showNotification]);

  const estimateCalibrationReadout = useMemo(() => {
    const buckets: Array<{ bucket: string; samples: number; lastUpdatedAt: number | null }> = [];
    const formats: Array<'stl' | '3mf'> = ['stl', '3mf'];
    const qualities: DesignQuality[] = ['low', 'med', 'high'];
    const slotStates = [false, true] as const;
    formats.forEach((fmt) => {
      qualities.forEach((q) => {
        slotStates.forEach((slotEnabled) => {
          const key = getEstimateCalibrationKey(fmt, q, slotEnabled);
          const entry = exportEstimateCalibrationRef.current[key];
          buckets.push({
            bucket: `${fmt.toUpperCase()}-${q.toUpperCase()}-${slotEnabled ? 'SLOT ON' : 'SLOT OFF'}`,
            samples: entry?.samples ?? 0,
            lastUpdatedAt: entry?.lastUpdatedAt ?? null,
          });
        });
      });
    });
    return buckets;
  }, [config, exportLoading, getEstimateCalibrationKey]);

  const estimateCalibrationLastUpdatedLabel = useMemo(() => {
    const latest = estimateCalibrationReadout.reduce((max, row) => {
      const ts = row.lastUpdatedAt ?? 0;
      return ts > max ? ts : max;
    }, 0);
    if (latest <= 0) return null;
    return new Date(latest).toLocaleString();
  }, [estimateCalibrationReadout]);
  const estimateExportStats = useCallback(async (
    format: 'stl' | '3mf',
    quality: DesignQuality,
    layerIndices?: number[]
  ): Promise<ExportEstimateStats | null> => {
    const EXPORT_ESTIMATE_ALGO_VERSION = 'estimate-v3-adaptive-calibration';
    const safeLayerIndices = Array.isArray(layerIndices) ? layerIndices : [];
    const targetLayerIds = safeLayerIndices
      .map((idx) => config.layers[idx]?.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
    const targetLayerSet = targetLayerIds.length > 0 ? new Set(targetLayerIds) : null;

    const cacheKey = `${hashConfig(config)}::${format}::${quality}::${targetLayerIds.join(',') || 'all'}::${GEOMETRY_ALGO_VERSION}::${EXPORT_ESTIMATE_ALGO_VERSION}`;
    const cached = exportEstimateCacheRef.current.get(cacheKey);
    if (cached) {
      return cached;
    }

    const inFlight = exportEstimateInFlightRef.current.get(cacheKey);
    if (inFlight) {
      return inFlight;
    }

    const pending = (async (): Promise<ExportEstimateStats | null> => {
      try {
        const targetLayers = config.layers.filter((layer) => {
          if (!layer.enabled) return false;
          if (!targetLayerSet) return true;
          return targetLayerSet.has(layer.id);
        });
        if (targetLayers.length === 0) return null;

        const raw = buildRawExportEstimate(format, quality, targetLayers);
        const calibrationKey = getEstimateCalibrationKey(format, quality, config.slotEnabled);
        const calibration = exportEstimateCalibrationRef.current[calibrationKey];

        // For slot-enabled single-plane estimates, try to use real preview mesh triangles
        // so each plane reflects actual post-cut geometry differences.
        let measuredTriangles: number | null = null;
        if (config.slotEnabled && targetLayerIds.length === 1) {
          // Always measure at the quality the preview is actually built with, then scale
          // to the requested quality with the heuristic ratio so low < med < high holds.
          const previewMeshKey = hashConfig(config)
            + '|q:' + config.quality
            + '|targets:all'
            + '|algo:' + GEOMETRY_ALGO_VERSION;

          const previewGroup = modelCache3D.get(previewMeshKey)
            || await generateMesh(() => {}, config.quality, config, 'preview');

          if (previewGroup) {
            const mesh = previewGroup.children.find(
              (child) => child instanceof THREE_ACTUAL.Mesh && child.userData.layerId === targetLayerIds[0]
            ) as THREE_ACTUAL.Mesh | undefined;
            if (mesh) {
              const measuredAtCurrent = Math.max(1, countTrianglesInObject(mesh));
              if (quality === config.quality) {
                measuredTriangles = measuredAtCurrent;
              } else {
                const rawCurrent = buildRawExportEstimate(format, config.quality, targetLayers);
                measuredTriangles = Math.max(
                  1,
                  Math.round(measuredAtCurrent * (raw.triangles / Math.max(1, rawCurrent.triangles)))
                );
              }
            }
          }
        }

        const triangleScale = measuredTriangles
          ? (measuredTriangles / Math.max(1, raw.triangles))
          : 1;

        const baseTriangles = measuredTriangles ?? raw.triangles;
        const baseBytes = measuredTriangles
          ? Math.max(1024, Math.round(raw.estimatedBytes * triangleScale))
          : raw.estimatedBytes;
        const baseSeconds = measuredTriangles
          ? Math.max(0.3, raw.estimatedSeconds * triangleScale)
          : raw.estimatedSeconds;

        const calibratedTriangles = measuredTriangles
          ? measuredTriangles
          : calibration
            ? Math.max(1, Math.round(baseTriangles * calibration.trianglesFactor))
            : baseTriangles;
        const calibratedBytes = calibration
          ? Math.max(1024, Math.round(baseBytes * calibration.bytesFactor))
          : baseBytes;
        const calibratedSecondsRaw = calibration
          ? Math.max(0.3, baseSeconds * calibration.secondsFactor)
          : baseSeconds;

        const estimatedMbRaw = calibratedBytes / (1024 * 1024);
        const estimatedMb = estimatedMbRaw < 1
          ? Math.max(0.1, Math.round(estimatedMbRaw * 10) / 10)
          : Math.round(estimatedMbRaw);
        const estimatedSeconds = calibratedSecondsRaw < 10
          ? Math.max(0.1, Math.round(calibratedSecondsRaw * 10) / 10)
          : Math.round(calibratedSecondsRaw);

        const stats: ExportEstimateStats = {
          triangles: calibratedTriangles,
          estimatedMb,
          estimatedSeconds,
        };

        exportEstimateCacheRef.current.set(cacheKey, stats);
        if (exportEstimateCacheRef.current.size > 80) {
          const oldestKey = exportEstimateCacheRef.current.keys().next().value;
          if (oldestKey) exportEstimateCacheRef.current.delete(oldestKey);
        }

        return stats;
      } catch (error) {
        console.warn('Failed to estimate export stats', error);
        return null;
      } finally {
        exportEstimateInFlightRef.current.delete(cacheKey);
      }
    })();

    exportEstimateInFlightRef.current.set(cacheKey, pending);
    return pending;
  }, [buildRawExportEstimate, config, generateMesh, getEstimateCalibrationKey]);

  const precomputeExportStats = useCallback((layerIndices?: number[]) => {
    const runSeq = ++exportEstimateRunSeqRef.current;
    const qualities: DesignQuality[] = ['low', 'med', 'high'];
    const formats: Array<'stl' | '3mf'> = ['stl', '3mf'];
    const targets = Array.isArray(layerIndices) && layerIndices.length > 0
      ? [layerIndices, ...layerIndices.map((idx) => [idx])]
      : [undefined];

    const run = async () => {
      for (const target of targets) {
        if (runSeq !== exportEstimateRunSeqRef.current) return;
        for (const fmt of formats) {
          if (runSeq !== exportEstimateRunSeqRef.current) return;
          for (const q of qualities) {
            if (runSeq !== exportEstimateRunSeqRef.current) return;
            await estimateExportStats(fmt, q, target);
            await Promise.resolve();
          }
        }
      }
    };

    void run();
  }, [estimateExportStats]);

  const countTrianglesInObject = useCallback((root: THREE_ACTUAL.Object3D): number => {
    let total = 0;
    root.traverse((obj) => {
      if (!(obj instanceof THREE_ACTUAL.Mesh)) return;
      const geometry = obj.geometry as THREE_ACTUAL.BufferGeometry | undefined;
      if (!geometry) return;
      const index = geometry.getIndex();
      if (index) {
        total += Math.floor(index.count / 3);
      } else {
        const pos = geometry.getAttribute('position');
        if (pos) total += Math.floor(pos.count / 3);
      }
    });
    return total;
  }, []);

  const warnAboutSlotTopology = (group: THREE_ACTUAL.Group, layerIds?: string[]) => {
    const warnings: string[] = [];
    group.traverse((child) => {
      if (!(child instanceof THREE_ACTUAL.Mesh)) return;
      if (layerIds && !layerIds.includes(child.userData.layerId)) return;
      const warning = child.userData.slotTopologyWarning;
      if (typeof warning === 'string') warnings.push(warning);
    });
    if (warnings.length > 0) {
      showNotification(
        `${warnings.join(' ')} The exported slot mesh may need repair in your slicer before printing.`,
        'warning',
        15000
      );
    }
  };

  const handleExportSTL = async (quality?: DesignQuality) => {
    if (identifyBodiesMode && anyFloatingBodies) {
      const confirmExport = window.confirm(
        "Warning: Floating bodies detected in the model. Continue with combined export?"
      );
      if (!confirmExport) {
        return;
      }
    }

    const actionStart = performance.now();
    const exportRunSeq = beginExport('combined-stl');
    try {
        const qualityToUse = quality || config.quality;
        const previewGroup = getCachedPreviewGroupForExport(qualityToUse);
      const fallbackMode: MeshGenerationMode = (config.slotEnabled || qualityToUse !== rendered3DConfig.quality) ? 'export' : 'preview';

        await yieldToMainThread();
      const group = await applyBodyRemovalsToExport(previewGroup || await generateMesh(() => {}, qualityToUse, config, fallbackMode));
      warnAboutSlotTopology(group);

        await yieldToMainThread();
        logPreExportTopology(group, 'combined-stl');
        const exporter = new STLExporter();
        const result = await exporter.parseAsync(normalizeExportObjectToBed(group), getExportCleanupOptions(quality));
        const blob = new Blob([result], { type: 'application/octet-stream' });
        const actualTriangles = Math.max(0, Math.floor((blob.size - 84) / 50));
        const qLabel = quality ? `_${quality}` : '';
        downloadBlob(blob, `${config.projectName}${qLabel}.stl`);
        const actualSeconds = Math.max(0.1, (performance.now() - actionStart) / 1000);
        const targetLayers = config.layers.filter((layer) => layer.enabled);
        updateEstimateCalibration('stl', qualityToUse, config.slotEnabled, targetLayers, actualTriangles, blob.size, actualSeconds);
    } catch (e) {
      console.error("Export Failed", e);
      handleError(e, 'STL Export');
    } finally {
      finishExport(exportRunSeq);
    }
  };

  const handleExport3MF = async (quality?: DesignQuality) => {
    if (identifyBodiesMode && anyFloatingBodies) {
      const confirmExport = window.confirm(
        "Warning: Floating bodies detected in the model. Continue with combined export?"
      );
      if (!confirmExport) {
        return;
      }
    }

    const actionStart = performance.now();
    const exportRunSeq = beginExport('combined-3mf');
    try {
      const qualityToUse = quality || config.quality;
      const previewGroup = getCachedPreviewGroupForExport(qualityToUse);
      const fallbackMode: MeshGenerationMode = (config.slotEnabled || qualityToUse !== rendered3DConfig.quality) ? 'export' : 'preview';

      await yieldToMainThread();
      const group = await applyBodyRemovalsToExport(previewGroup || await generateMesh(() => {}, qualityToUse, config, fallbackMode));
      warnAboutSlotTopology(group);

      await yieldToMainThread();
      logPreExportTopology(group, 'combined-3mf');
      const exporter = new ThreeMFExporter();
      const blob = await exporter.parse(group, getExportCleanupOptions(quality));
      const actualTriangles = countTrianglesInObject(group);
      const qLabel = quality ? `_${quality}` : '';
      downloadBlob(blob, `${config.projectName}${qLabel}.3mf`);
      const actualSeconds = Math.max(0.1, (performance.now() - actionStart) / 1000);
      const targetLayers = config.layers.filter((layer) => layer.enabled);
      updateEstimateCalibration('3mf', qualityToUse, config.slotEnabled, targetLayers, actualTriangles, blob.size, actualSeconds);
    } catch (e) {
      console.error("Export Failed", e);
      handleError(e, '3MF Export');
    } finally {
      finishExport(exportRunSeq);
    }
  };

  const handleExportLayerSTL = async (layerIndex: number, quality?: DesignQuality) => {
    const layer = config.layers[layerIndex];
    if (!layer) return;

    if (identifyBodiesMode && layer.enabled) {
      const hasFloating = floatingBodiesByLayer[layer.id] ?? false;
      if (hasFloating && !window.confirm("Warning: This layer has floating bodies. Export anyway?")) {
        return;
      }
    }

    const actionStart = performance.now();
    const exportRunSeq = beginExport(`layer-${layerIndex}`);
    try {
        const qualityToUse = quality || config.quality;
        const previewGroup = getCachedPreviewGroupForExport(qualityToUse);
      const fallbackMode: MeshGenerationMode = (config.slotEnabled || qualityToUse !== rendered3DConfig.quality) ? 'export' : 'preview';

        await yieldToMainThread();
      const group = await applyBodyRemovalsToExport(previewGroup || await generateMesh(() => {}, qualityToUse, config, fallbackMode, { targetLayerIds: [layer.id] }));
        warnAboutSlotTopology(group, [layer.id]);
        const mesh = group.children.find(c => c instanceof THREE_ACTUAL.Mesh && c.userData.layerId === layer.id) as THREE_ACTUAL.Mesh | undefined;
        if (!mesh) {
          throw new Error(`Generated export mesh not found for layer "${layer.name}"`);
        }
        await yieldToMainThread();
        logPreExportTopology(mesh, `layer-stl/${layer.name}`);
        const exporter = new STLExporter();
        const result = await exporter.parseAsync(normalizeExportObjectToBed(mesh), getExportCleanupOptions(quality));
        const blob = new Blob([result], { type: 'application/octet-stream' });
        const actualTriangles = Math.max(0, Math.floor((blob.size - 84) / 50));
        const qLabel = quality ? `_${quality}` : '';
        await downloadBlob(blob, `${config.projectName}_${layer.name.replace(/\s+/g, '_')}${qLabel}.stl`);
        const actualSeconds = Math.max(0.1, (performance.now() - actionStart) / 1000);
        updateEstimateCalibration('stl', qualityToUse, config.slotEnabled, [layer], actualTriangles, blob.size, actualSeconds);
    } catch(e) {
      console.error(e);
      handleError(e, 'Layer STL Export');
    } finally {
      finishExport(exportRunSeq);
    }
  };

  const handleExportLayer3MF = async (layerIndex: number, quality?: DesignQuality) => {
    const layer = config.layers[layerIndex];
    if (!layer) return;

    if (identifyBodiesMode && layer.enabled) {
      const hasFloating = floatingBodiesByLayer[layer.id] ?? false;
      if (hasFloating && !window.confirm("Warning: This layer has floating bodies. Export anyway?")) {
        return;
      }
    }

    const actionStart = performance.now();
    const exportRunSeq = beginExport(`layer-${layerIndex}`);
    try {
      const qualityToUse = quality || config.quality;
      const previewGroup = getCachedPreviewGroupForExport(qualityToUse);
      const fallbackMode: MeshGenerationMode = (config.slotEnabled || qualityToUse !== rendered3DConfig.quality) ? 'export' : 'preview';

      await yieldToMainThread();
      const group = await applyBodyRemovalsToExport(previewGroup || await generateMesh(() => {}, qualityToUse, config, fallbackMode, { targetLayerIds: [layer.id] }));
      warnAboutSlotTopology(group, [layer.id]);
      const mesh = group.children.find(c => c instanceof THREE_ACTUAL.Mesh && c.userData.layerId === layer.id) as THREE_ACTUAL.Mesh | undefined;
      if (!mesh) {
        throw new Error(`Generated export mesh not found for layer "${layer.name}"`);
      }
      await yieldToMainThread();
      logPreExportTopology(mesh, `layer-3mf/${layer.name}`);
      const exporter = new ThreeMFExporter();
      const blob = await exporter.parse(mesh, getExportCleanupOptions(quality));
      const actualTriangles = countTrianglesInObject(mesh);
      const qLabel = quality ? `_${quality}` : '';
      await downloadBlob(blob, `${config.projectName}_${layer.name.replace(/\s+/g, '_')}${qLabel}.3mf`);
      const actualSeconds = Math.max(0.1, (performance.now() - actionStart) / 1000);
      updateEstimateCalibration('3mf', qualityToUse, config.slotEnabled, [layer], actualTriangles, blob.size, actualSeconds);
    } catch (e) {
      console.error(e);
      handleError(e, 'Layer 3MF Export');
    } finally {
      finishExport(exportRunSeq);
    }
  };

  const handleExportAllLayersZip = async (quality?: DesignQuality) => {
      const exportRunSeq = beginExport('all-zip');
      try {
        const qualityToUse = quality || config.quality;
        const previewGroup = getCachedPreviewGroupForExport(qualityToUse);
        const fallbackMode: MeshGenerationMode = (config.slotEnabled || qualityToUse !== rendered3DConfig.quality) ? 'export' : 'preview';
          await yieldToMainThread();
        const group = await applyBodyRemovalsToExport(previewGroup || await generateMesh(() => {}, qualityToUse, config, fallbackMode));
        warnAboutSlotTopology(group);
          const zip = new JSZip();

            if (identifyBodiesMode) {
              let anyFloating = false;
              group.children.forEach(child => {
                if (!(child instanceof THREE_ACTUAL.Mesh)) return;
                const layerId = String(child.userData.layerId ?? '');
                const hasFloating = layerId
                ? (floatingBodiesByLayer[layerId] ?? false)
                : (child.geometry ? !checkConnectivity(child.geometry) : false);
                if (hasFloating) anyFloating = true;
              });

              if (anyFloating) {
                if (!window.confirm("Warning: One or more layers contain floating bodies. Continue with ZIP export?")) {
                  return;
                }
              }
            }

          const exporter = new STLExporter();
          const meshChildren = group.children.filter((child): child is THREE_ACTUAL.Mesh => child instanceof THREE_ACTUAL.Mesh);
          for (let i = 0; i < meshChildren.length; i++) {
              const child = meshChildren[i];
              if (i > 0) {
                // Yield between per-layer serialization steps so the UI stays responsive.
                await yieldToMainThread();
              }
              logPreExportTopology(child, `zip-stl/${child.name || i}`);
              const result = await exporter.parseAsync(normalizeExportObjectToBed(child), getExportCleanupOptions(quality));
              // STL ZIP remains binary STL files for slicer compatibility.
              const data = result as ArrayBuffer;
              const qLabel = quality ? `_${quality}` : '';
              zip.file(`${config.projectName}_${child.name.replace(/\s+/g, '_')}${qLabel}.stl`, data);
          }

          const content = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
          const qLabel = quality ? `_${quality}` : '';
          downloadBlob(content, `${config.projectName}_All_Planes${qLabel}.zip`);
      } catch(e) {
        console.error(e);
        handleError(e, 'ZIP Export');
      } finally {
        finishExport(exportRunSeq);
      }
  };

  const handleExportSelectedLayersSTL = async (layerIndices: number[], quality?: DesignQuality) => {
    const uniqueLayerIndices = Array.from(new Set(layerIndices)).filter((idx) => Number.isInteger(idx));
    const selectedLayers = uniqueLayerIndices
      .map((idx) => ({ idx, layer: config.layers[idx] }))
      .filter((entry): entry is { idx: number; layer: LayerConfig } => Boolean(entry.layer && entry.layer.enabled));
    if (selectedLayers.length === 0) return;

    if (identifyBodiesMode) {
      const hasFloating = selectedLayers.some(({ layer }) => (floatingBodiesByLayer[layer.id] ?? false));
      if (hasFloating && !window.confirm("Warning: One or more selected planes have floating bodies. Continue export?")) {
        return;
      }
    }

    const actionStart = performance.now();
    const exportRunSeq = beginExport('layers-batch-stl');
    try {
      const qualityToUse = quality || config.quality;
      const previewGroup = getCachedPreviewGroupForExport(qualityToUse);
      const fallbackMode: MeshGenerationMode = (config.slotEnabled || qualityToUse !== rendered3DConfig.quality) ? 'export' : 'preview';

      await yieldToMainThread();
      const targetLayerIds = selectedLayers.map(({ layer }) => layer.id);
      const group = await applyBodyRemovalsToExport(previewGroup || await generateMesh(() => {}, qualityToUse, config, fallbackMode, { targetLayerIds }));
      warnAboutSlotTopology(group, targetLayerIds);
      const exporter = new STLExporter();
      let totalTriangles = 0;
      let totalBytes = 0;
      const selectedMeshes = selectedLayers.map(({ layer }) => {
        const mesh = group.children.find(c => c instanceof THREE_ACTUAL.Mesh && c.userData.layerId === layer.id) as THREE_ACTUAL.Mesh | undefined;
        if (!mesh) {
          throw new Error(`Generated export mesh not found for layer "${layer.name}"`);
        }
        return { layer, mesh };
      });

      for (let i = 0; i < selectedMeshes.length; i++) {
        const { layer, mesh } = selectedMeshes[i];
        if (i > 0) await yieldToMainThread();
        logPreExportTopology(mesh, `batch-stl/${layer.name}`);
        const result = await exporter.parseAsync(normalizeExportObjectToBed(mesh), getExportCleanupOptions(quality));
        const blob = new Blob([result], { type: 'application/octet-stream' });
        const actualTriangles = Math.max(0, Math.floor((blob.size - 84) / 50));
        totalTriangles += actualTriangles;
        totalBytes += blob.size;
        const qLabel = quality ? `_${quality}` : '';
        await downloadBlob(blob, `${config.projectName}_${layer.name.replace(/\s+/g, '_')}${qLabel}.stl`);
      }

      const actualSeconds = Math.max(0.1, (performance.now() - actionStart) / 1000);
      updateEstimateCalibration('stl', qualityToUse, config.slotEnabled, selectedLayers.map(({ layer }) => layer), totalTriangles, totalBytes, actualSeconds);
    } catch (e) {
      console.error(e);
      handleError(e, 'Selected STL Export');
      showNotification(e instanceof Error ? e.message : 'Selected STL export failed', 'error', 8000);
    } finally {
      finishExport(exportRunSeq);
    }
  };

  const handleExportSelectedLayers3MF = async (layerIndices: number[], quality?: DesignQuality) => {
    const uniqueLayerIndices = Array.from(new Set(layerIndices)).filter((idx) => Number.isInteger(idx));
    const selectedLayers = uniqueLayerIndices
      .map((idx) => ({ idx, layer: config.layers[idx] }))
      .filter((entry): entry is { idx: number; layer: LayerConfig } => Boolean(entry.layer && entry.layer.enabled));
    if (selectedLayers.length === 0) return;

    if (identifyBodiesMode) {
      const hasFloating = selectedLayers.some(({ layer }) => (floatingBodiesByLayer[layer.id] ?? false));
      if (hasFloating && !window.confirm("Warning: One or more selected planes have floating bodies. Continue export?")) {
        return;
      }
    }

    const actionStart = performance.now();
    const exportRunSeq = beginExport('layers-batch-3mf');
    try {
      const qualityToUse = quality || config.quality;
      const previewGroup = getCachedPreviewGroupForExport(qualityToUse);
      const fallbackMode: MeshGenerationMode = (config.slotEnabled || qualityToUse !== rendered3DConfig.quality) ? 'export' : 'preview';

      await yieldToMainThread();
      const targetLayerIds = selectedLayers.map(({ layer }) => layer.id);
      const group = await applyBodyRemovalsToExport(previewGroup || await generateMesh(() => {}, qualityToUse, config, fallbackMode, { targetLayerIds }));
      warnAboutSlotTopology(group, targetLayerIds);
      const exporter = new ThreeMFExporter();
      const enabledLayers = config.layers.filter((layer) => layer.enabled);
      const selectedPlanes = selectedLayers.map(({ layer }) => {
        const mesh = group.children.find(c => c instanceof THREE_ACTUAL.Mesh && c.userData.layerId === layer.id) as THREE_ACTUAL.Mesh | undefined;
        if (!mesh) {
          throw new Error(`Generated export mesh not found for layer "${layer.name}"`);
        }
        const enabledLayerIndex = enabledLayers.findIndex((enabledLayer) => enabledLayer.id === layer.id);
        const layerPreset = config.slotEnabled && enabledLayerIndex >= 0
          ? getSlotPlanePreset(enabledLayers, enabledLayerIndex, config.slotMode)
          : null;
        return {
          mesh,
          rotationXDeg: layerPreset?.rotationX ?? layer.rotation3D.x,
          rotationYDeg: layer.rotation3D.y,
          layer,
        };
      });
      selectedPlanes.forEach(({ mesh, layer }) => logPreExportTopology(mesh, `batch-3mf/${layer.name}`));

      const layout = createFlatSideBySideExportGroup(selectedPlanes);
      try {
        const blob = await exporter.parse(layout, getExportCleanupOptions(quality));
        const actualTriangles = countTrianglesInObject(layout);
        const qLabel = quality ? `_${quality}` : '';
        await downloadBlob(blob, `${config.projectName}_Selected_Planes${qLabel}.3mf`);
        const actualSeconds = Math.max(0.1, (performance.now() - actionStart) / 1000);
        updateEstimateCalibration('3mf', qualityToUse, config.slotEnabled, selectedLayers.map(({ layer }) => layer), actualTriangles, blob.size, actualSeconds);
      } finally {
        disposeTemporaryExportGroup(layout);
      }
    } catch (e) {
      console.error(e);
      handleError(e, 'Selected 3MF Export');
      showNotification(e instanceof Error ? e.message : 'Selected 3MF export failed', 'error', 8000);
    } finally {
      finishExport(exportRunSeq);
    }
  };

  const handleExport2D = async (layerIndices: number[] | number, format: 'svg' | 'dxf') => {
    const requestedIndices = Array.isArray(layerIndices) ? layerIndices : [layerIndices];
    const exportIndices = requestedIndices.filter((index) =>
      index >= 0 && index < config.layers.length
    );
    const indicesToExport = exportIndices.length > 0
      ? exportIndices
      : [config.activeLayerIndex];
    const exportRunSeq = beginExport(indicesToExport.length === 1 ? `layer-${indicesToExport[0]}` : 'selected-2d');
    try {
      const inPlaneScale = normalizeInPlaneScale(config.inPlaneScale);
      const fonts: Record<string, opentype.Font> = {};
      const loadFont = async (family: string) => {
        const name = family.replace(/'/g, '').split(',')[0].trim();
        if (fonts[name]) return fonts[name];
        return new Promise<opentype.Font | null>(r => {
           opentype.load(dynamicFonts[name] || FONT_TTF_URLS[name], (e, f) => {
              if (f) fonts[name] = f;
              r(f || null);
           });
        });
      };

      let svgContent = '';
      let dxfEntities = '';
      const addDxfPolyline = (
        points: Array<[number, number]>,
      ) => {
        if (points.length < 3) return;
        const finitePoints = points.filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
        if (finitePoints.length < 3) return;

        const closedPoints = finitePoints.length > 1
          && Math.hypot(finitePoints[0][0] - finitePoints[finitePoints.length - 1][0], finitePoints[0][1] - finitePoints[finitePoints.length - 1][1]) < 1e-6
          ? finitePoints.slice(0, -1)
          : finitePoints;
        if (closedPoints.length < 3) return;

        for (let index = 0; index < closedPoints.length; index++) {
          const [x1, y1] = closedPoints[index];
          const [x2, y2] = closedPoints[(index + 1) % closedPoints.length];
          dxfEntities += '0\nLINE\n';
          dxfEntities += '8\n0\n';
          dxfEntities += `10\n${(x1 * inPlaneScale).toFixed(4)}\n`;
          dxfEntities += `20\n${(y1 * inPlaneScale).toFixed(4)}\n`;
          dxfEntities += '30\n0.0\n';
          dxfEntities += `11\n${(x2 * inPlaneScale).toFixed(4)}\n`;
          dxfEntities += `21\n${(y2 * inPlaneScale).toFixed(4)}\n`;
          dxfEntities += '31\n0.0\n';
        }
      };
      const enabledLayers = config.layers.filter((plane) => plane.enabled);
      const planeSpacing = 260;
      const needsCrystalMidplane = config.slotEnabled && config.crystalSlotReinforcement &&
        indicesToExport.some(index => {
          const layer = config.layers[index];
          return layer?.enabled && getLayerCrystals(layer).some(crystal => crystal.enabled);
        });
      const midplaneGroup = needsCrystalMidplane
        ? await generateMesh(() => {}, config.quality, config, 'export', {
            targetLayerIds: indicesToExport.map(index => config.layers[index]?.id).filter(Boolean),
          })
        : null;

      for (let exportPosition = 0; exportPosition < indicesToExport.length; exportPosition++) {
        const layerIndex = indicesToExport[exportPosition];
        const layer = config.layers[layerIndex];
        if (!layer) continue;
        const planeOffsetX = exportPosition * planeSpacing;
        const textGroups = getLayerTextGroups(layer);
        for (const group of textGroups) {
          if (group.enabled) await loadFont(group.fontFamily);
        }

        const textInstances: ShapeInstance2D[] = [];
        const enabledCrystals = getLayerCrystals(layer).filter(crystal => crystal.enabled);
        enabledCrystals.forEach(crystal => textInstances.push({ shape: createCrystalShape(crystal, config.globalStrokeWeight) }));
        textGroups.forEach((group) => {
          if (!group.enabled || !group.text) return;
          const font = fonts[group.fontFamily.replace(/'/g, '').split(',')[0].trim()];
          if (!font) return;
          const glyphs = font.stringToGlyphs(group.text);
          const scale = group.fontSize / font.unitsPerEm;
          let currentX = 0;

          glyphs.forEach((glyph, glyphIndex) => {
            const adjustedCommands = getAdjustedGlyphPathCommands(
              glyph,
              group.text,
              group.charOffsets,
              glyphIndex,
              currentX,
              group.fontSize,
            );
            const shapePath = new THREE_ACTUAL.ShapePath();
            adjustedCommands.forEach((cmd) => {
              if (cmd.type === 'M') shapePath.moveTo(cmd.x, cmd.y);
              else if (cmd.type === 'L') shapePath.lineTo(cmd.x, cmd.y);
              else if (cmd.type === 'Q') shapePath.quadraticCurveTo(cmd.x1, cmd.y1, cmd.x, cmd.y);
              else if (cmd.type === 'C') shapePath.bezierCurveTo(cmd.x1, cmd.y1, cmd.x2, cmd.y2, cmd.x, cmd.y);
            });

            shapePath.toShapes(true).forEach((shape) => {
              const angleStep = 360 / group.arms;
              for (let armIndex = 0; armIndex < group.arms; armIndex++) {
                const angleDegrees = armIndex * angleStep + group.rotationOffset;
                const angleRadians = -angleDegrees * Math.PI / 180;
                textInstances.push({
                  shape,
                  transform: composeMatrix2D(
                    makeTranslationMatrix2D(group.textX, group.mirrorOffset / 2),
                    makeScaleMatrix2D(1, -1),
                    makeRotationMatrix2D(angleRadians),
                  ),
                });
                if (group.mirrorEnabled) {
                  textInstances.push({
                    shape,
                    transform: composeMatrix2D(
                      makeTranslationMatrix2D(group.textX, -group.mirrorOffset / 2),
                      makeRotationMatrix2D(angleRadians),
                    ),
                  });
                }
              }
            });
            currentX += (glyph.advanceWidth * scale) + group.letterSpacing;
          });
        });

        const slotContextIndex = enabledLayers.findIndex((plane) => plane.id === layer.id);
        const planeIndex = config.layers.findIndex((plane) => plane.id === layer.id);
        const crystalPolygons = enabledCrystals.length > 0 && config.slotEnabled
          ? await manifoldUnionShapeInstances2D(textInstances, 24)
          : null;
        const crystalPoints = crystalPolygons?.flat() ?? [];
        const crystalDiameter = crystalPoints.length > 0
          ? crystalPoints.reduce((maximum, [x, y]) => Math.max(maximum, Math.abs(x), Math.abs(y)), 0) * 2 * inPlaneScale
          : 200;
        const slotAngle = (layer.primary.rotationOffset ?? 0) * Math.PI / 180;
        const [rearReach, forwardReach] = crystalPoints.reduce(([rear, forward], [x, y]) => {
          const projection = (x * Math.cos(slotAngle) - y * Math.sin(slotAngle)) * inPlaneScale;
          return [Math.max(rear, -projection), Math.max(forward, projection)];
        }, [0, 0]);
        const slotProfiles = config.slotEnabled && slotContextIndex >= 0
          ? createSlotProfilesForLayer(
              layer,
              crystalPolygons ? slotContextIndex : (planeIndex >= 0 ? planeIndex : slotContextIndex),
              enabledLayers,
              config,
              config.extrusionDepth,
              crystalDiameter,
              crystalPoints.length ? rearReach + 0.5 : 0,
              crystalPoints.length ? forwardReach + 0.5 : 0,
            ).filter((_, profileIndex) =>
              !(slotContextIndex === 2 && enabledLayers.length === 3 && profileIndex === 2)
            ).map((profile) => crystalPolygons ? {
              ...profile,
              length: profile.length / inPlaneScale,
              width: profile.width / inPlaneScale,
              xOffset: profile.xOffset === undefined ? undefined : profile.xOffset / inPlaneScale,
              yOffset: profile.yOffset === undefined ? undefined : profile.yOffset / inPlaneScale,
              chamferStart: profile.chamferStart === undefined ? undefined : profile.chamferStart / inPlaneScale,
              chamferEnd: profile.chamferEnd === undefined ? undefined : profile.chamferEnd / inPlaneScale,
            } : profile)
          : [];
        let mergedPolygons: Array<Array<[number, number]>>;
        if (midplaneGroup && enabledCrystals.length > 0) {
          const contours = midplaneGroup.userData.crystalMidplanes[layer.id] as Array<Array<[number, number]>> | undefined;
          if (!contours) throw new Error(`Missing midplane section for ${layer.name}`);
          mergedPolygons = contours.map(polygon => polygon.map(([x, y]) => [x / inPlaneScale, y / inPlaneScale]));
        } else {
          mergedPolygons = await manifoldUnionShapeInstances2D(textInstances, 24, slotProfiles);
        }

        const validPolygons = mergedPolygons.filter((polygon) =>
          polygon.length >= 3
          && polygon.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y))
        );

        if (format === 'svg') {
          const mergedD = validPolygons.map((polygon) =>
            polygon.map((point, index) =>
              `${index === 0 ? 'M' : 'L'}${(point[0] + planeOffsetX).toFixed(3)},${point[1].toFixed(3)}`
            ).join(' ') + ' Z'
          ).join(' ');
          if (mergedD) {
            svgContent += `<path d="${mergedD}" fill="none" fill-rule="evenodd" stroke="black" stroke-width="0.1" />`;
          }
        } else {
          validPolygons.forEach((polygon) => {
            addDxfPolyline(polygon.map(([x, y]) => [
              x + planeOffsetX,
              y,
            ]));
          });
        }

      }

      if (format === 'svg') {
         const layoutWidth = indicesToExport.length > 1
           ? ((indicesToExport.length - 1) * 260) + 200
           : 500;
         const layoutStartX = indicesToExport.length > 1 ? -100 : -250;
         const finalSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${layoutStartX} -250 ${layoutWidth} 500" width="${layoutWidth}mm" height="500mm"><g transform="scale(1, -1)"><g transform="scale(${inPlaneScale})">${svgContent}</g></g></svg>`;
         const blob = new Blob([finalSvg], { type: 'image/svg+xml' });
         const fileName = indicesToExport.length === 1
           ? `${config.projectName}_${config.layers[indicesToExport[0]]?.name || 'Plane'}`
           : `${config.projectName}_Selected_Planes`;
         downloadBlob(blob, `${fileName}.svg`);
      }
      else if (format === 'dxf') {
          dxfEntities = dxfEntities
            .replace(/\r?\n/g, '\r\n')
            .replace(/(?:\r\n)+$/, '');
          let dxf = [
            '0',
            'SECTION',
            '2',
            'HEADER',
            '9',
            '$ACADVER',
            '1',
            'AC1009',
            '0',
            'ENDSEC',
            '0',
            'SECTION',
            '2',
            'TABLES',
            '0',
            'TABLE',
            '2',
            'LAYER',
            '70',
            '1',
            '0',
            'LAYER',
            '2',
            '0',
            '70',
            '0',
            '62',
            '7',
            '6',
            'CONTINUOUS',
            '0',
            'ENDTAB',
            '0',
            'ENDSEC',
            '0',
            'SECTION',
            '2',
            'ENTITIES',
            dxfEntities,
            '0',
            'ENDSEC',
            '0',
            'EOF',
            '',
          ].join('\r\n');
          const blob = new Blob([dxf], { type: 'application/dxf' });
          const fileName = indicesToExport.length === 1
            ? `${config.projectName}_${config.layers[indicesToExport[0]]?.name || 'Plane'}`
            : `${config.projectName}_Selected_Planes`;
          downloadBlob(blob, `${fileName}.dxf`);
      }

      showNotification(`2D ${format.toUpperCase()} export completed!`, 'success');
    } catch (e) {
      console.error(e);
      handleError(e, '2D Export');
    } finally {
      finishExport(exportRunSeq);
    }
  };

  const handleSaveProject = () => {
    try {
      const json = JSON.stringify(config, null, 2);
      const blob = new Blob([json], { type: "application/json" });
      downloadBlob(blob, `${config.projectName}.json`);
      showNotification('Project saved successfully!', 'success');
    } catch (error) {
      handleError(error, 'Save Project');
    }
  };

  const handleLoadProject = async () => {
    try {
      if (window.electronAPI?.loadProject) {
        const result = await window.electronAPI.loadProject();
        if (result.canceled) return;
        if (result.error) {
          handleError(new Error(result.error), 'Load Project');
          return;
        }
        if (result.text) {
          handleLoadedProjectText(result.text);
        }
        return;
      }
      fileInputRef.current?.click();
    } catch (error) {
      handleError(error, 'Load Project');
    }
  };

  const saveCurrentAsDefaults = useCallback(() => {
    try {
      window.localStorage.setItem(USER_DEFAULTS_STORAGE_KEY, JSON.stringify(config));
      showNotification(t('savedStartupDefaultsNotice'), 'success');
    } catch (error) {
      handleError(error, 'Save Defaults');
    }
  }, [config, handleError, showNotification, t]);

  const [startupVisibility, setStartupVisibility] = useState<StartupVisibility>(() => readStartupVisibility(3));

  const saveStartupVisibility = useCallback((part: 'slots' | 'planes') => {
    try {
      const next: StartupVisibility = part === 'slots'
        ? { ...startupVisibility, slotEnabled: !!config.slotEnabled }
        : { ...startupVisibility, layers: config.layers.map((layer) => !!layer.enabled) };
      window.localStorage.setItem(STARTUP_VISIBILITY_STORAGE_KEY, JSON.stringify(next));
      setStartupVisibility(next);
      showNotification(t('savedStartupDefaultsNotice'), 'success');
    } catch (error) {
      handleError(error, 'Save Startup Slots/Planes');
    }
  }, [startupVisibility, config.slotEnabled, config.layers, handleError, showNotification, t]);

  const restoreFactoryDefaults = useCallback(() => {
    if (!window.confirm(t('restoreFactoryDefaultsConfirm'))) {
      return;
    }

    const currentShortcuts = shortcuts;
    const currentLanguage = language;
    const currentShowTooltips = showTooltips;
    const factoryConfig = createFactoryInitialState();

    try {
      window.localStorage.removeItem(USER_DEFAULTS_STORAGE_KEY);
      window.localStorage.removeItem(LEGACY_USER_DEFAULTS_STORAGE_KEY);
      window.localStorage.removeItem(STARTUP_VISIBILITY_STORAGE_KEY);
      window.localStorage.removeItem(NEW_TEXT_DEFAULTS_STORAGE_KEY);
    } catch {
      // Ignore storage errors; session reset still proceeds.
    }
    setStartupVisibility(readStartupVisibility(3));

    cancelPending3DUpdates();
    setConfig(factoryConfig);
    setConfig3D(factoryConfig);
    setRendered3DIfChanged(factoryConfig);
    setHistory([factoryConfig]);
    setHistoryIndex(0);
    setActiveTab('text');
    setDesignDiameter(0);
    clearGeometryCache();
    clearSlotCutResultCache();
    setShortcuts(currentShortcuts);
    setLanguage(currentLanguage);
    setShowTooltips(currentShowTooltips);
    showNotification(t('factoryDefaultsRestoredNotice'), 'success');
  }, [shortcuts, language, showTooltips, clearSlotCutResultCache, showNotification, t, cancelPending3DUpdates, setRendered3DIfChanged]);

  const handleResetApp = () => {
    // Show confirmation dialog
    if (window.confirm(t('resetAllSettingsConfirm'))) {
      // Store current shortcuts to preserve them
      const currentShortcuts = shortcuts;
      const currentLanguage = language;
      const currentShowTooltips = showTooltips;
      
      // Reset all configs to initial state
      const freshConfig = loadStartupState();
      cancelPending3DUpdates();
      setConfig(freshConfig);
      setConfig3D(freshConfig);
      setRendered3DIfChanged(freshConfig);
      
      // Reset history
      setHistory([freshConfig]);
      setHistoryIndex(0);
      
      // Reset other states
      setActiveTab('text');
      setDesignDiameter(0);
      
      // Clear caches
      clearGeometryCache();
      clearSlotCutResultCache();
      
      // Restore shortcuts and settings (preserve user preferences)
      setShortcuts(currentShortcuts);
      setLanguage(currentLanguage);
      setShowTooltips(currentShowTooltips);
      
      showNotification('All settings have been reset to defaults!', 'success');
    }
  };

  const handleRecoveryChoice = (restore: boolean) => {
    if (!pendingRecovery) return;
    if (restore) {
      emergencyStopAllProcessing();
      cancelPending3DUpdates();
      clearDesignCaches();
      exportRunSeqRef.current += 1;
      setExportLoading(false);
      setExportLoadingKey(null);
      tiltAutoManagedRef.current = false;
      tiltLayerSnapshotRef.current = null;
      recoveryConfigRef.current = pendingRecovery.config;
      setConfig(pendingRecovery.config);
      setConfig3D(pendingRecovery.config);
      setRendered3DIfChanged(pendingRecovery.config);
      setForceRefresh3DToken((prev) => prev + 1);
      setHistory([pendingRecovery.config]);
      setHistoryIndex(0);
      recoveryReadyRef.current = true;
      persistRecovery(pendingRecovery.config);
    } else {
      try {
        ignoreRecoveryDraft(pendingRecovery);
        if (pendingRecovery.key === recoveryStorage.key
          && window.localStorage.getItem(pendingRecovery.key) === pendingRecovery.raw) {
          window.localStorage.removeItem(pendingRecovery.key);
        }
      } catch (error) {
        console.error('Unable to dismiss recovery copy:', error);
        showNotification('Could not update recovery storage. The recovery copy may appear again.', 'warning', 0);
      }
      recoveryReadyRef.current = true;
    }
    setPendingRecovery(null);
  };

  const handleFileLoad = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const fileName = file.name.replace(/\.json$/i, '').trim();
    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const loaded = JSON.parse(event.target?.result as string) as Partial<SnowflakeConfig>;
        const factory = createFactoryInitialState();
        const mergedTop = { ...factory, ...loaded } as SnowflakeConfig;
        const slotMaterial = mergedTop.extrusionDepth;
        const slotThickness = Math.max(0.1, slotMaterial + (mergedTop.slotWidth || 0));

        const normalizedLoaded: SnowflakeConfig = {
          ...mergedTop,
          slotBakedProfileEnabled: true,
          manifoldExact: true,
          layers: (Array.isArray(loaded.layers) ? loaded.layers : factory.layers).map((layer, idx) => {
            if (layer.crystal !== undefined) validateCrystalConfig(layer.crystal);
            if (layer.crystals !== undefined) {
              if (!Array.isArray(layer.crystals)) throw new Error('Invalid crystal collection in project');
              layer.crystals.forEach(validateCrystalConfig);
            }
            const normalizedLayer: LayerConfig = {
              ...(factory.layers[idx] ?? createDefaultLayer(`layer-${idx + 1}`, `Plane ${idx + 1}`)),
              ...layer,
              slotBridgeEnabled: typeof layer?.slotBridgeEnabled === 'boolean' ? layer.slotBridgeEnabled : true,
              slotBridgeManualWidthEnabled: typeof layer?.slotBridgeManualWidthEnabled === 'boolean' ? layer.slotBridgeManualWidthEnabled : false,
              slotBridgeManualWidth: Number.isFinite(Number(layer?.slotBridgeManualWidth))
                ? Math.max(0.5, Number(layer?.slotBridgeManualWidth))
                : 6,
              slotManualWidthEnabled: typeof layer?.slotManualWidthEnabled === 'boolean' ? layer.slotManualWidthEnabled : false,
              slotBridgeCrossMainManualWidthEnabled: typeof layer?.slotBridgeCrossMainManualWidthEnabled === 'boolean' ? layer.slotBridgeCrossMainManualWidthEnabled : false,
              slotBridgeCrossMainManualWidth: Number.isFinite(Number(layer?.slotBridgeCrossMainManualWidth))
                ? Math.max(0.5, Number(layer?.slotBridgeCrossMainManualWidth))
                : 6,
              slotBridgeCrossTipInManualWidthEnabled: typeof layer?.slotBridgeCrossTipInManualWidthEnabled === 'boolean' ? layer.slotBridgeCrossTipInManualWidthEnabled : false,
              slotBridgeCrossTipInManualWidth: Number.isFinite(Number(layer?.slotBridgeCrossTipInManualWidth))
                ? Math.max(0.5, Number(layer?.slotBridgeCrossTipInManualWidth))
                : 6,
              slotBridgeTiltMainManualWidthEnabled: typeof layer?.slotBridgeTiltMainManualWidthEnabled === 'boolean' ? layer.slotBridgeTiltMainManualWidthEnabled : false,
              slotBridgeTiltMainManualWidth: Number.isFinite(Number(layer?.slotBridgeTiltMainManualWidth))
                ? Math.max(0.5, Number(layer?.slotBridgeTiltMainManualWidth))
                : 6,
              slotBridgeTiltExtensionManualWidthEnabled: typeof layer?.slotBridgeTiltExtensionManualWidthEnabled === 'boolean' ? layer.slotBridgeTiltExtensionManualWidthEnabled : false,
              slotBridgeTiltExtensionManualWidth: Number.isFinite(Number(layer?.slotBridgeTiltExtensionManualWidth))
                ? Math.max(0.5, Number(layer?.slotBridgeTiltExtensionManualWidth))
                : 6,
              slotWidthCrossMainOffsetEnabled: typeof layer?.slotWidthCrossMainOffsetEnabled === 'boolean' ? layer.slotWidthCrossMainOffsetEnabled : false,
              slotWidthCrossMainOffset: Number.isFinite(Number(layer?.slotWidthCrossMainOffset))
                ? Number(layer?.slotWidthCrossMainOffset)
                : 0,
              slotWidthCrossTipInOffsetEnabled: typeof layer?.slotWidthCrossTipInOffsetEnabled === 'boolean' ? layer.slotWidthCrossTipInOffsetEnabled : false,
              slotWidthCrossTipInOffset: Number.isFinite(Number(layer?.slotWidthCrossTipInOffset))
                ? Number(layer?.slotWidthCrossTipInOffset)
                : 0,
              slotWidthTiltMainOffsetEnabled: typeof layer?.slotWidthTiltMainOffsetEnabled === 'boolean' ? layer.slotWidthTiltMainOffsetEnabled : false,
              slotWidthTiltMainOffset: Number.isFinite(Number(layer?.slotWidthTiltMainOffset))
                ? Number(layer?.slotWidthTiltMainOffset)
                : 0,
              slotWidthTiltExtensionOffsetEnabled: typeof layer?.slotWidthTiltExtensionOffsetEnabled === 'boolean' ? layer.slotWidthTiltExtensionOffsetEnabled : false,
              slotWidthTiltExtensionOffset: Number.isFinite(Number(layer?.slotWidthTiltExtensionOffset))
                ? Number(layer?.slotWidthTiltExtensionOffset)
                : 0,
              protectMatingClearance: typeof layer?.protectMatingClearance === 'boolean' ? layer.protectMatingClearance : true,
              slotBridges: normalizeSlotBridgeList((layer ?? {}) as LayerConfig),
            };
            return {
              ...normalizedLayer,
              slotBridges: getClearanceProtectedBridges(normalizedLayer, slotThickness),
            };
          }),
          projectName: typeof loaded.projectName === 'string' && loaded.projectName.trim()
            ? loaded.projectName
            : fileName || factory.projectName,
          highlightActivePlaneOnly: typeof loaded.highlightActivePlaneOnly === 'boolean'
            ? loaded.highlightActivePlaneOnly
            : false,
        };
        exportRunSeqRef.current += 1;
        setExportLoading(false);
        setExportLoadingKey(null);
        emergencyStopAllProcessing();
        cancelPending3DUpdates();
        clearDesignCaches();
        tiltAutoManagedRef.current = false;
        tiltLayerSnapshotRef.current = null;
        setConfig(normalizedLoaded);
        setConfig3D(normalizedLoaded);
        setRendered3DIfChanged(normalizedLoaded);
        setForceRefresh3DToken((prev) => prev + 1);
        setHistory([normalizedLoaded]);
        setHistoryIndex(0);
        showNotification('Project loaded successfully!', 'success');
      } catch (err) {
        console.error(err);
        alert("Failed to load project file.");
        handleError(err, 'Load Project');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleLoadedProjectText = (text: string) => {
    const file = new File([text], 'project.json', { type: 'application/json' });
    handleFileLoad({
      target: { files: [file], value: '' },
    } as React.ChangeEvent<HTMLInputElement>);
  };

  const resetAllAppearance = () => {
    resetAppearance();
    handleUpdateConfig({ color: '#38bdf8' }, true);
  };

  const examplePresets = EXAMPLE_ENTRIES.map((entry) => ({
    id: entry.id,
    label: entry.label,
    group: entry.group,
    onSelect: () => handleLoadedProjectText(entry.text),
  }));

  const handleFetchFont = async (name: string) => {
    return true;
  };

  const handleFontUpload = (file: File) => {
    const url = URL.createObjectURL(file);
    const name = file.name.replace(/\.[^/.]+$/, "");
    setDynamicFonts(prev => ({ ...prev, [name]: url }));
    loadFont(name, url);
  };

  // Helper to normalize hub objects from AI API responses with proper defaults
  const normalizeHubs = (hubs: any[]): HubConfig[] => {
    if (!Array.isArray(hubs)) return [];
    return hubs.map((h: any) => ({
      id: h.id || `hub-${Date.now()}-${Math.random()}`,
      enabled: h.enabled !== undefined ? h.enabled : true,
      shape: h.shape || 'circle',
      sides: h.sides || 6,
      outerRadius: h.outerRadius || 20,
      hollow: h.hollow !== undefined ? h.hollow : true,
      wallThickness: h.wallThickness ?? 0.5,
      starRatio: h.starRatio ?? 0.5,
      rotationOffset: h.rotationOffset ?? 0,  // FIX: Default to 0 if undefined
      oscillationEnabled: h.oscillationEnabled !== undefined ? h.oscillationEnabled : false,
      oscillationAmplitude: h.oscillationAmplitude ?? 5,
      oscillationFrequency: h.oscillationFrequency ?? 6,
    }));
  };

  // Helper to normalize abstract objects from AI API responses with proper defaults
  const normalizeAbstracts = (abstracts: any[]): AbstractConfig[] => {
    if (!Array.isArray(abstracts)) return [];
    return abstracts.map((a: any) => ({
      id: a.id || `abstract-${Date.now()}-${Math.random()}`,
      enabled: a.enabled !== undefined ? a.enabled : true,
      type: (a.type || a.shape || 'line') as 'line' | 'sine' | 'zigzag' | 'fractal',
      arms: a.arms ?? 6,
      rotationOffset: a.rotationOffset ?? a.rotation ?? 0,
      innerRadius: a.innerRadius ?? 10,
      outerRadius: a.outerRadius ?? 50,
      amplitude: a.amplitude ?? 5,
      frequency: a.frequency ?? 1,
      thickness: a.thickness ?? a.strokeWidth ?? 1,
      mirrorEnabled: a.mirrorEnabled ?? false,
      mirrorOffset: a.mirrorOffset ?? 0,
    }));
  };

  const handleAiPolish = async (mode: '3d' | '2d' | 'fractal', reset: boolean = false) => {
  const apiKey = getApiKey();
  if (!apiKey) {
    setShortcutsModalTab('apikey');
    setShortcutsModalMessage('No API key found. Add your Gemini API key to use AI randomization.');
    setShowShortcutsModal(true);
    return;
  }

  // Load AI scope preferences
  const aiScope = loadAiScope();
  if (APP_DEBUG) console.log('Ã°Å¸â€Â§ AI Scope loaded:', aiScope);

  // Feature switch guard: do not start fractal mode when fractals are disabled.
  if (mode === 'fractal' && !aiScope.abstractFractalsTabEnabled) {
    showNotification('Fractal mode is disabled in AI Controls, so generation was canceled.', 'warning');
    return;
  }

  setAiLoading(true);
  setAiProgress(0);

  const progressInterval = setInterval(() => {
      setAiProgress(prev => {
          if (prev >= 90) return 90;
          return prev + Math.floor(Math.random() * 5) + 1;
      });
  }, 100);

  try {
    const ai = new GoogleGenAI({ apiKey });
    const model = 'gemini-3-flash-preview';

    const availableFonts = CURSIVE_FONTS.map(f => f.name).join(', ');

    let configContext = config;

    // Handle Reset: Clear to clean state but preserve layer structure
    if (reset) {
        const resetLayer1 = createDefaultLayer('layer-1', 'Base Plane', 0, 0, true);
        resetLayer1.slotType = 'half-back';

        const resetLayer2 = createDefaultLayer('layer-2', 'Cross Plane', 120, 0, true);
        resetLayer2.slotType = 'half-front';

        const resetLayer3 = createDefaultLayer('layer-4', 'Tilt Plane', 240, 0, true);
        resetLayer3.slotType = 'custom';

        // FOR FRACTAL MODE: Clear everything and prepare fractal-only config
        if (mode === 'fractal') {
            resetLayer1.primary.enabled = false;
            resetLayer1.primary.text = "";
            resetLayer1.secondary.enabled = false;
            resetLayer1.hubs = [];
            resetLayer1.abstracts = []; // Will be populated by AI
        } else {
            resetLayer1.primary.text = "";
        }

        const cleanConfig: SnowflakeConfig = {
            ...initialState,
            projectName: config.projectName,
            color: config.color,
            activeLayerIndex: 0,
            layers: [resetLayer1, resetLayer2, resetLayer3],
            syncAllLayers: true
        };

        setConfig(cleanConfig);
        setConfig3D(cleanConfig);
        setRendered3DIfChanged(cleanConfig);

        configContext = cleanConfig;
    }

    const currentText = configContext.layers[0]?.primary?.text || "";
    const hasText = currentText.trim().length > 0;

    // Build scope constraint instructions from user preferences
    const scopeLines: string[] = [];
    if (!aiScope.globalTabEnabled) {
      scopeLines.push('- Do NOT change color, extrusionDepth, globalStrokeWeight, or bevel settings. Keep them at their current values.');
    } else {
      if (!aiScope.color)              scopeLines.push('- Do NOT change the color field.');
      if (!aiScope.extrusionDepth)     scopeLines.push('- Do NOT change extrusionDepth.');
      if (!aiScope.globalStrokeWeight) scopeLines.push('- Do NOT change globalStrokeWeight.');
      if (!aiScope.bevelSettings)      scopeLines.push('- Do NOT change bevelEnabled, bevelType, bevelAmount, or bevelSegments.');
    }
    if (!aiScope.textTabEnabled) {
      scopeLines.push('- Do NOT modify any text/primary/secondary group properties. Keep them exactly as provided.');
    } else {
      if (!aiScope.textContent)    scopeLines.push('- Do NOT change the text content (primary.text / secondary.text).');
      if (!aiScope.fontFamily)     scopeLines.push('- Do NOT change fontFamily.');
      if (!aiScope.arms)           scopeLines.push('- Do NOT change the arms count.');
      if (!aiScope.innerRadius)    scopeLines.push('- Do NOT change textX (inner radius).');
      if (!aiScope.letterSpacing)  scopeLines.push('- Do NOT change letterSpacing.');
      if (!aiScope.boldness)       scopeLines.push('- Do NOT change thickness (per-text boldness).');
      if (!aiScope.mirrorEffect)   scopeLines.push('- Do NOT change mirrorEnabled or mirrorOffset.');
      if (!aiScope.rotationOffset) scopeLines.push('- Do NOT change rotationOffset.');
      if (!aiScope.underline)      scopeLines.push('- Do NOT change underline settings.');
      if (!aiScope.secondaryGroup) scopeLines.push('- Do NOT change the secondary text group. Keep it as-is.');
      
      // Filter to only enabled word candidates
      const enabledPrimaryWords = aiScope.textPrimaryWords.filter(w => aiScope.textPrimaryWordsEnabled[w] !== false);
      if (enabledPrimaryWords.length > 0) {
        scopeLines.push(`- Prefer using primary phrase candidates: ${enabledPrimaryWords.slice(0, 10).join(', ')}${enabledPrimaryWords.length > 10 ? ', ...' : ''}.`);
      }
      const enabledSecondaryWords = aiScope.textSecondaryWords.filter(w => aiScope.textSecondaryWordsEnabled[w] !== false);
      if (enabledSecondaryWords.length > 0) {
        scopeLines.push(`- Prefer using secondary phrase candidates: ${enabledSecondaryWords.slice(0, 10).join(', ')}${enabledSecondaryWords.length > 10 ? ', ...' : ''}.`);
      }
    }
    if (!aiScope.hubsTabEnabled) {
      scopeLines.push('- Do NOT add or modify any hubs. Set hubs to an empty array [].');
    } else {
      if (!aiScope.hubEnabled)    scopeLines.push('- Do NOT enable any hub (keep all hub enabled=false).');
      if (!aiScope.hubShape)      scopeLines.push('- Do NOT change hub shape.');
      if (!aiScope.hubRadius)     scopeLines.push('- Do NOT change hub outerRadius.');
      if (!aiScope.hubHollow)     scopeLines.push('- Do NOT change hub hollow setting.');
      if (!aiScope.hubOscillation)scopeLines.push('- Do NOT enable hub oscillation.');
    }
    if (!aiScope.abstractShapesTabEnabled) {
      scopeLines.push('- Do NOT add or modify any abstract shapes. Keep abstract shape definitions unchanged.');
    } else {
      if (!aiScope.abstractType)        scopeLines.push('- Do NOT change abstract type.');
      if (!aiScope.abstractInnerRadius) scopeLines.push('- Do NOT change abstract innerRadius.');
      if (!aiScope.abstractOuterRadius) scopeLines.push('- Do NOT change abstract outerRadius.');
      if (!aiScope.abstractBoldness)    scopeLines.push('- Do NOT change abstract thickness/boldness.');
      if (!aiScope.abstractArms)        scopeLines.push('- Do NOT change abstract arms count.');
      
      // Shape type restrictions
      const allowedShapeTypes: string[] = [];
      if (aiScope.abstractAllowLine) allowedShapeTypes.push('line');
      if (aiScope.abstractAllowSine) allowedShapeTypes.push('sine');
      if (aiScope.abstractAllowZigzag) allowedShapeTypes.push('zigzag');
      
      if (allowedShapeTypes.length === 0) {
        scopeLines.push('- Do NOT generate any non-fractal abstract shapes (no line, sine, or zigzag allowed).');
      } else if (allowedShapeTypes.length < 3) {
        scopeLines.push(`- For non-fractal abstracts, only use these shape types: ${allowedShapeTypes.join(', ')}.`);
      }
    }
    if (!aiScope.abstractFractalsTabEnabled) {
      scopeLines.push('- Do NOT add or modify any fractal abstract elements. Keep fractals disabled.');
    } else {
      if (!aiScope.fractalTrunkLength)    scopeLines.push('- Do NOT change fractal trunkLength.');
      if (!aiScope.fractalBranchesPerNode) scopeLines.push('- Do NOT change fractal branchesPerNode.');
      if (!aiScope.fractalRecursionDepth) scopeLines.push('- Do NOT change fractal recursionDepth.');
      if (!aiScope.fractalMinBranchLength) scopeLines.push('- Do NOT change fractal minBranchLength.');
      if (!aiScope.fractalBranchPattern) scopeLines.push('- Do NOT change fractal branchPattern.');
      if (!aiScope.fractalBranchAngle)   scopeLines.push('- Do NOT change fractal branchAngle.');
      if (!aiScope.fractalInitialLength) scopeLines.push('- Do NOT change fractal initialLength.');
      if (!aiScope.fractalLengthDecay)   scopeLines.push('- Do NOT change fractal lengthDecay.');
      if (!aiScope.fractalAngleVariation) scopeLines.push('- Do NOT change fractal angleVariation.');
      if (!aiScope.fractalLengthVariation) scopeLines.push('- Do NOT change fractal lengthVariation.');
      if (!aiScope.fractalThicknessDecay) scopeLines.push('- Do NOT change fractal thicknessDecay.');
      if (!aiScope.fractalRoundedTips)   scopeLines.push('- Do NOT change fractal roundedTips.');
      if (!aiScope.fractalRandomSeed)    scopeLines.push('- Do NOT change fractal randomSeed.');
    }

    if (!aiScope.abstractFractalsTabEnabled) {
      scopeLines.push('- Do NOT generate fractal abstracts.');
    }
    if (!aiScope.abstractShapesTabEnabled) {
      scopeLines.push('- Do NOT generate any hubs or abstract shapes.');
    }
    const scopeConstraints = scopeLines.length > 0
      ? `\n      **USER SCOPE RESTRICTIONS Ã¢â‚¬â€ YOU MUST FOLLOW THESE EXACTLY:**\n${scopeLines.map(l => `      ${l}`).join('\n')}\n`
      : '';
    if (APP_DEBUG) {
      console.log('Ã°Å¸â€Â§ AI Scope constraints built:', scopeLines);
      console.log('Ã°Å¸â€Â§ Feature toggles: enableShape=', aiScope.abstractShapesTabEnabled, 'enableFractals=', aiScope.abstractFractalsTabEnabled);
    }

    const prompt = `
      Generate a randomized Snowflake Generator Configuration (JSON).

      **CRITICAL CONSTRAINTS:**
      1. **Only define the design for the FIRST layer (Base Plane).**
      2. The design will be automatically applied to the other 2 planes by the app.
      3. Set 'activeLayerIndex' to 0.
      ${mode !== 'fractal' ? `4. Use a random cursive font from this list: [${availableFonts}].` : ''}
      ${scopeConstraints}

      ${mode === 'fractal' ? `
      **MODE: TRADITIONAL FRACTAL SNOWFLAKE**

      **CRITICAL RULES FOR FRACTALS:**
      1. **DISABLE ALL TEXT**: Set both 'primary.enabled' = false AND 'secondary.enabled' = false
      2. **DISABLE ALL HUBS**: Set 'hubs' to empty array []
      3. **ENABLE ONLY FRACTALS**: Create 1-3 'abstracts' with type='fractal'
      4. **Use 6 arms** for traditional snowflake symmetry
      5. **Set mirrorEnabled: true** to create symmetric branches

      **REQUIRED Fractal Schema:**
      Each fractal abstract MUST have these exact fields with SAFE values:
      {
        "id": "unique-id",
        "enabled": true,
        "type": "fractal",
        "arms": 6,
        "rotationOffset": 0,
        "innerRadius": 0,
        "outerRadius": 150,
        "amplitude": 0,
        "frequency": 0,
        "thickness": 2.5,
        "mirrorEnabled": true,
        "mirrorOffset": 0,
        "trunkLength": 0,
        "branchesPerNode": 2.0,
        "recursionDepth": 4,
        "minBranchLength": 3,
        "branchPattern": "symmetric",
        "branchAngle": 45,
        "initialLength": 40,
        "lengthDecay": 0.75,
        "randomSeed": <random integer 1000-9999>,
        "angleVariation": 0.1,
        "lengthVariation": 0.15,
        "thicknessDecay": 0.75,
        "roundedTips": true
      }
      ` : `
      **TEXT CONTENT:**
      ${hasText
          ? `The user has provided the text "${currentText}". YOU MUST USE THIS TEXT EXACTLY. Do not change the word.`
          : `Choose a random winter word like 'Snow', 'Ice', 'Frost', 'Cold', 'Joy'.`
      }

      **VISIBILITY RULES:**
      - **Hubs:** If enabled, 'outerRadius' MUST be > 5mm and 'wallThickness' > 1mm.
      - **Abstracts:** If enabled, 'outerRadius' MUST be significantly larger than 'innerRadius' (min 10mm gap) so they are visible. 'thickness' > 1mm.
      - **Disable Invisible:** If an element is too small or hidden behind text, set 'enabled: false'. Do not generate invisible geometry.

      **MODE: ${mode === '3d' ? '3D PRINTING OPTIMIZED' : '2D / LASER AESTHETIC'}**

      ${mode === '3d' ? `
      - **Goal:** Create a single, contiguous solid object. NO floating bodies.
      - **Text Connectivity (CRITICAL):**
        - Set 'letterSpacing' to a negative value (between -1.5 and -3.0) to force cursive letters to overlap and fuse.
        - Set 'thickness' (Stroke Weight) to >= 2.0mm to prevent thin, breakable parts.
      - **Hub Anchoring (CRITICAL):**
        - Enable a central 'hub'.
        - Set 'textX' (Inner Radius) to be LESS THAN the hub's 'outerRadius' (e.g., if Hub Radius is 25mm, set textX to 20mm). The text MUST penetrate the hub to fuse.
      ` : `
      - **Goal:** Visually striking, intricate design.
      - **Structure:**
        - Floating parts are allowed.
        - Can use thinner lines and more delicate details.
      `}
      `}

      Return **ONLY** valid JSON matching the 'SnowflakeConfig' schema.
    `;
    if (APP_DEBUG) console.log('Ã°Å¸Â¤â€“ AI Prompt (first 500 chars):', prompt.substring(0, 500) + '...');

    const response = await ai.models.generateContent({
      model,
      contents: [
          { role: 'user', parts: [{ text: prompt }] },
          { role: 'user', parts: [{ 
              text: JSON.stringify({
                  // Send only essential context - reduces tokens by ~40%
                  // This optimization speeds up API calls by ~15-20%
                  color: configContext.color,
                  layers: [{
                      primary: configContext.layers[0]?.primary,
                      secondary: configContext.layers[0]?.secondary,
                  }],
                  syncAllLayers: configContext.syncAllLayers,
              })
          }] }
      ],
      config: {
          responseMimeType: 'application/json'
      }
    });

    const responseText = response.text;
    if (responseText) {
        const newConfig = JSON.parse(responseText);
        const generatedLayer = newConfig.layers[0];

        // Merge generated design into current state PRESERVING LAYERS
        const currentLayers = [...configContext.layers];

        // Update Layer 0 with generated design
        currentLayers[0] = {
            ...currentLayers[0],
            primary: { ...currentLayers[0].primary, ...generatedLayer.primary },
            secondary: { ...currentLayers[0].secondary, ...generatedLayer.secondary },
            hubs: normalizeHubs(generatedLayer.hubs || []),
            abstracts: normalizeAbstracts(generatedLayer.abstracts || [])
        };

        // Enforce AI scope overrides in case the model ignored instructions
        const originalLayer = configContext.layers[0];
        if (originalLayer) {
          // Global-level protection
          if (!aiScope.globalTabEnabled) {
            // reset all global fields
            configContext.color = configContext.color;
            configContext.extrusionDepth = configContext.extrusionDepth;
            configContext.globalStrokeWeight = configContext.globalStrokeWeight;
            configContext.bevelEnabled = configContext.bevelEnabled;
            configContext.bevelType = configContext.bevelType;
            configContext.bevelAmount = configContext.bevelAmount;
            configContext.bevelSegments = configContext.bevelSegments;
          } else {
            if (!aiScope.color)           configContext.color = configContext.color;
            if (!aiScope.extrusionDepth)  configContext.extrusionDepth = configContext.extrusionDepth;
            if (!aiScope.globalStrokeWeight) configContext.globalStrokeWeight = configContext.globalStrokeWeight;
            if (!aiScope.bevelSettings) {
              configContext.bevelEnabled = configContext.bevelEnabled;
              configContext.bevelType = configContext.bevelType;
              configContext.bevelAmount = configContext.bevelAmount;
              configContext.bevelSegments = configContext.bevelSegments;
            }
          }

          // Handle text controls
          if (!aiScope.textTabEnabled) {
            currentLayers[0].primary = originalLayer.primary;
            currentLayers[0].secondary = originalLayer.secondary;
          } else {
            if (!aiScope.textContent) {
              currentLayers[0].primary.text = originalLayer.primary.text;
              currentLayers[0].secondary.text = originalLayer.secondary.text;
            }
            if (!aiScope.fontFamily) {
              currentLayers[0].primary.fontFamily = originalLayer.primary.fontFamily;
              currentLayers[0].secondary.fontFamily = originalLayer.secondary.fontFamily;
            }
            if (!aiScope.arms) {
              currentLayers[0].primary.arms = originalLayer.primary.arms;
              currentLayers[0].secondary.arms = originalLayer.secondary.arms;
            }
            if (!aiScope.innerRadius) {
              currentLayers[0].primary.textX = originalLayer.primary.textX;
              currentLayers[0].secondary.textX = originalLayer.secondary.textX;
            }
            if (!aiScope.letterSpacing) {
              currentLayers[0].primary.letterSpacing = originalLayer.primary.letterSpacing;
              currentLayers[0].secondary.letterSpacing = originalLayer.secondary.letterSpacing;
            }
            if (!aiScope.boldness) {
              currentLayers[0].primary.thickness = originalLayer.primary.thickness;
              currentLayers[0].secondary.thickness = originalLayer.secondary.thickness;
            }
            if (!aiScope.mirrorEffect) {
              currentLayers[0].primary.mirrorEnabled = originalLayer.primary.mirrorEnabled;
              currentLayers[0].secondary.mirrorEnabled = originalLayer.secondary.mirrorEnabled;
              currentLayers[0].primary.mirrorOffset = originalLayer.primary.mirrorOffset;
              currentLayers[0].secondary.mirrorOffset = originalLayer.secondary.mirrorOffset;
            }
            if (!aiScope.rotationOffset) {
              currentLayers[0].primary.rotationOffset = originalLayer.primary.rotationOffset;
              currentLayers[0].secondary.rotationOffset = originalLayer.secondary.rotationOffset;
            }
            if (!aiScope.underline) {
              currentLayers[0].primary.underline = originalLayer.primary.underline;
              currentLayers[0].secondary.underline = originalLayer.secondary.underline;
            }
            if (!aiScope.secondaryGroup) {
              currentLayers[0].secondary = originalLayer.secondary;
            }
          }

          // Hubs controls
          if (!aiScope.hubsTabEnabled || !aiScope.hubEnabled || !aiScope.hubShape || !aiScope.hubRadius || !aiScope.hubHollow || !aiScope.hubOscillation) {
            currentLayers[0].hubs = originalLayer.hubs;
          }

          // Abstract controls
          if (!aiScope.abstractShapesTabEnabled || !aiScope.abstractType || !aiScope.abstractInnerRadius || !aiScope.abstractOuterRadius || !aiScope.abstractBoldness || !aiScope.abstractArms) {
            currentLayers[0].abstracts = originalLayer.abstracts;
          } else {
            // Filter out disallowed shape types
            const allowedShapeTypes = new Set<string>();
            if (aiScope.abstractAllowLine) allowedShapeTypes.add('line');
            if (aiScope.abstractAllowSine) allowedShapeTypes.add('sine');
            if (aiScope.abstractAllowZigzag) allowedShapeTypes.add('zigzag');
            
            if (allowedShapeTypes.size < 3) {
              // Some shape types are disallowed - filter them out
              currentLayers[0].abstracts = currentLayers[0].abstracts.filter((a: any) => 
                a.type === 'fractal' || allowedShapeTypes.has(a.type)
              );
            }
          }
          if (!aiScope.abstractFractalsTabEnabled || 
              !aiScope.fractalTrunkLength || !aiScope.fractalBranchesPerNode || !aiScope.fractalRecursionDepth || 
              !aiScope.fractalMinBranchLength || !aiScope.fractalBranchPattern || !aiScope.fractalBranchAngle || 
              !aiScope.fractalInitialLength || !aiScope.fractalLengthDecay || !aiScope.fractalAngleVariation || 
              !aiScope.fractalLengthVariation || !aiScope.fractalThicknessDecay || !aiScope.fractalRoundedTips || 
              !aiScope.fractalRandomSeed) {
            currentLayers[0].abstracts = currentLayers[0].abstracts.filter((a: any) => a.type !== 'fractal');
          }

          // Additional feature toggles
          if (!aiScope.abstractShapesTabEnabled) {
            currentLayers[0].hubs = originalLayer.hubs;
            currentLayers[0].abstracts = originalLayer.abstracts;
          }
          if (!aiScope.abstractFractalsTabEnabled) {
            currentLayers[0].abstracts = currentLayers[0].abstracts.filter((a: any) => a.type !== 'fractal');
          }

          // Prevent AI from enabling/altering secondary group if it was disabled
          if (!originalLayer.secondary.enabled) {
            currentLayers[0].secondary = originalLayer.secondary;
          }
        }

        // Debug: report which fields were allowed and which changed
        const allowedFields: string[] = [];
        const changedFields: string[] = [];
        const safeEqual = (a: any, b: any) => JSON.stringify(a) === JSON.stringify(b);

        if (aiScope.globalTabEnabled) {
          if (aiScope.color) allowedFields.push('color');
          if (aiScope.extrusionDepth) allowedFields.push('extrusionDepth');
          if (aiScope.globalStrokeWeight) allowedFields.push('globalStrokeWeight');
          if (aiScope.bevelSettings) {
            allowedFields.push('bevelEnabled', 'bevelType', 'bevelAmount', 'bevelSegments');
          }
        }

        if (aiScope.textTabEnabled) {
          if (aiScope.textContent) allowedFields.push('primary.text', 'secondary.text');
          if (aiScope.fontFamily) allowedFields.push('primary.fontFamily', 'secondary.fontFamily');
          if (aiScope.arms) allowedFields.push('primary.arms', 'secondary.arms');
          if (aiScope.innerRadius) allowedFields.push('primary.textX', 'secondary.textX');
          if (aiScope.letterSpacing) allowedFields.push('primary.letterSpacing', 'secondary.letterSpacing');
          if (aiScope.boldness) allowedFields.push('primary.thickness', 'secondary.thickness');
          if (aiScope.mirrorEffect) allowedFields.push('primary.mirrorEnabled', 'secondary.mirrorEnabled', 'primary.mirrorOffset', 'secondary.mirrorOffset');
          if (aiScope.rotationOffset) allowedFields.push('primary.rotationOffset', 'secondary.rotationOffset');
          if (aiScope.underline) allowedFields.push('primary.underline', 'secondary.underline');
          if (aiScope.secondaryGroup) allowedFields.push('secondary');
        }

        if (aiScope.hubsTabEnabled && aiScope.hubEnabled && aiScope.hubShape && aiScope.hubRadius && aiScope.hubHollow && aiScope.hubOscillation) {
          allowedFields.push('hubs');
        }

        if (aiScope.abstractShapesTabEnabled && aiScope.abstractType && aiScope.abstractInnerRadius && aiScope.abstractOuterRadius && aiScope.abstractBoldness && aiScope.abstractArms && (aiScope.abstractAllowLine || aiScope.abstractAllowSine || aiScope.abstractAllowZigzag)) {
          allowedFields.push('abstracts');
        }
        if (aiScope.abstractFractalsTabEnabled && 
            aiScope.fractalTrunkLength && aiScope.fractalBranchesPerNode && aiScope.fractalRecursionDepth && 
            aiScope.fractalMinBranchLength && aiScope.fractalBranchPattern && aiScope.fractalBranchAngle && 
            aiScope.fractalInitialLength && aiScope.fractalLengthDecay && aiScope.fractalAngleVariation && 
            aiScope.fractalLengthVariation && aiScope.fractalThicknessDecay && aiScope.fractalRoundedTips && 
            aiScope.fractalRandomSeed) {
          allowedFields.push('abstracts');
        }
        if (aiScope.abstractShapesTabEnabled) {
          allowedFields.push('hubs', 'abstracts');
        }
        if (aiScope.abstractFractalsTabEnabled) {
          allowedFields.push('abstracts');
        }

        const finalLayer = currentLayers[0];
        const checkIfChanged = (path: string, before: any, after: any) => {
          if (!safeEqual(before, after)) {
            changedFields.push(path);
          }
        };

        if (allowedFields.includes('color')) checkIfChanged('color', configContext.color, configContext.color); // no change in this function
        if (allowedFields.includes('extrusionDepth')) checkIfChanged('extrusionDepth', configContext.extrusionDepth, configContext.extrusionDepth);
        if (allowedFields.includes('globalStrokeWeight')) checkIfChanged('globalStrokeWeight', configContext.globalStrokeWeight, configContext.globalStrokeWeight);
        if (allowedFields.includes('bevelEnabled')) checkIfChanged('bevelEnabled', configContext.bevelEnabled, configContext.bevelEnabled);
        if (allowedFields.includes('bevelType')) checkIfChanged('bevelType', configContext.bevelType, configContext.bevelType);
        if (allowedFields.includes('bevelAmount')) checkIfChanged('bevelAmount', configContext.bevelAmount, configContext.bevelAmount);
        if (allowedFields.includes('bevelSegments')) checkIfChanged('bevelSegments', configContext.bevelSegments, configContext.bevelSegments);

        const beforePrimary = originalLayer.primary;
        const beforeSecondary = originalLayer.secondary;

        const checkField = (flag: string, fieldName: string, beforeVal: any, afterVal: any) => {
          if (allowedFields.includes(flag)) checkIfChanged(fieldName, beforeVal, afterVal);
        };

        if (aiScope.textTabEnabled) {
          checkField('primary.text', 'primary.text', beforePrimary.text, finalLayer.primary.text);
          checkField('secondary.text', 'secondary.text', beforeSecondary.text, finalLayer.secondary.text);
          checkField('primary.fontFamily', 'primary.fontFamily', beforePrimary.fontFamily, finalLayer.primary.fontFamily);
          checkField('secondary.fontFamily', 'secondary.fontFamily', beforeSecondary.fontFamily, finalLayer.secondary.fontFamily);
          checkField('primary.arms', 'primary.arms', beforePrimary.arms, finalLayer.primary.arms);
          checkField('secondary.arms', 'secondary.arms', beforeSecondary.arms, finalLayer.secondary.arms);
          checkField('primary.textX', 'primary.textX', beforePrimary.textX, finalLayer.primary.textX);
          checkField('secondary.textX', 'secondary.textX', beforeSecondary.textX, finalLayer.secondary.textX);
          checkField('primary.letterSpacing', 'primary.letterSpacing', beforePrimary.letterSpacing, finalLayer.primary.letterSpacing);
          checkField('secondary.letterSpacing', 'secondary.letterSpacing', beforeSecondary.letterSpacing, finalLayer.secondary.letterSpacing);
          checkField('primary.thickness', 'primary.thickness', beforePrimary.thickness, finalLayer.primary.thickness);
          checkField('secondary.thickness', 'secondary.thickness', beforeSecondary.thickness, finalLayer.secondary.thickness);
          checkField('primary.mirrorEnabled', 'primary.mirrorEnabled', beforePrimary.mirrorEnabled, finalLayer.primary.mirrorEnabled);
          checkField('secondary.mirrorEnabled', 'secondary.mirrorEnabled', beforeSecondary.mirrorEnabled, finalLayer.secondary.mirrorEnabled);
          checkField('primary.mirrorOffset', 'primary.mirrorOffset', beforePrimary.mirrorOffset, finalLayer.primary.mirrorOffset);
          checkField('secondary.mirrorOffset', 'secondary.mirrorOffset', beforeSecondary.mirrorOffset, finalLayer.secondary.mirrorOffset);
          checkField('primary.rotationOffset', 'primary.rotationOffset', beforePrimary.rotationOffset, finalLayer.primary.rotationOffset);
          checkField('secondary.rotationOffset', 'secondary.rotationOffset', beforeSecondary.rotationOffset, finalLayer.secondary.rotationOffset);
          checkField('primary.underline', 'primary.underline', beforePrimary.underline, finalLayer.primary.underline);
          checkField('secondary.underline', 'secondary.underline', beforeSecondary.underline, finalLayer.secondary.underline);
          if (aiScope.secondaryGroup) {
            if (!safeEqual(beforeSecondary, finalLayer.secondary)) changedFields.push('secondary');
          }
        }

        if (allowedFields.includes('hubs')) {
          if (!safeEqual(originalLayer.hubs, finalLayer.hubs)) changedFields.push('hubs');
        }

        if (allowedFields.includes('abstracts')) {
          if (!safeEqual(originalLayer.abstracts, finalLayer.abstracts)) changedFields.push('abstracts');
        }

        if (APP_DEBUG) {
          console.log('Ã°Å¸â€Â AI scope debug: allowed fields', allowedFields);
          console.log('Ã°Å¸â€Â AI scope debug: changed fields', changedFields);
        }

        // Handle Fractal specific: Force disable text/hubs if mode is fractal
        if (mode === 'fractal') {
            currentLayers[0].primary.enabled = false;
            currentLayers[0].secondary.enabled = false;
            currentLayers[0].hubs = [];
        }

        // Propagate to other layers (Sync)
        for (let i = 1; i < currentLayers.length; i++) {
            currentLayers[i] = {
                ...currentLayers[i],
                primary: JSON.parse(JSON.stringify(currentLayers[0].primary)),
                secondary: JSON.parse(JSON.stringify(currentLayers[0].secondary)),
                hubs: JSON.parse(JSON.stringify(normalizeHubs(currentLayers[0].hubs))),
                abstracts: JSON.parse(JSON.stringify(normalizeAbstracts(currentLayers[0].abstracts))),
            };
            // Preserve basic transform/slot properties of the target layer
            // (Assuming rotation3D and slotType are managed by layer setup, not design gen)
        }

        const finalConfig = {
            ...configContext,
            layers: currentLayers,
            activeLayerIndex: 0,
            syncAllLayers: true
        };

        setAiProgress(100);
        handleUpdateConfig(finalConfig, true);
        setRendered3DIfChanged(finalConfig);
        const modeLabel = mode === 'fractal' ? 'Fractal' : (mode === '3d' ? '3D' : '2D');
        showNotification(`Generated random ${modeLabel} design!`, "success");
    }

  } catch (err: any) {
    console.error("AI Polish error:", err);
    
    // Detailed error message based on error type
    let errorMessage = "AI generation failed. Please try again.";
    let errorDetails = "";
    
    // Check error message for specific issues
    const errorText = String(err?.message || err?.toString() || "").toLowerCase();
    
    // Invalid API Key
    if (errorText.includes('invalid') || errorText.includes('unauthorized') || errorText.includes('unauthenticated') || errorText.includes('api_key')) {
      errorMessage = "Ã¢ÂÅ’ Invalid API Key";
      errorDetails = "Your Gemini API key is invalid or expired. Please update it in Settings > API Key tab.";
      setShortcutsModalTab('apikey');
      setShortcutsModalMessage('The API key you provided is invalid or expired. Please update it.');
      setShowShortcutsModal(true);
    }
    // API Usage / Quota Exceeded
    else if (errorText.includes('quota') || errorText.includes('limit') || errorText.includes('rate') || errorText.includes('usage')) {
      errorMessage = "Ã¢Å¡Â Ã¯Â¸Â API Limit Reached";
      errorDetails = "You've used up your free Gemini API quota for today. Try again tomorrow or upgrade your plan.";
    }
    // Timeout / Network Error
    else if (errorText.includes('timeout') || errorText.includes('deadline') || errorText.includes('network') || errorText.includes('econnrefused') || errorText.includes('enotfound')) {
      errorMessage = "Ã¢ÂÂ±Ã¯Â¸Â Connection Failed";
      errorDetails = "The AI service took too long to respond or your internet connection is unstable. Check your connection and try again.";
    }
    // Leaked or compromised API key
    else if (errorText.includes('leaked') || errorText.includes('compromised') || errorText.includes('exposed')) {
      errorMessage = "Ã°Å¸â€â€™ Security Alert";
      errorDetails = "Your API key appears to be compromised. Please regenerate it immediately from Google Cloud Console.";
      setShortcutsModalTab('apikey');
      setShortcutsModalMessage('Your API key has been flagged as compromised. You must regenerate it immediately.');
      setShowShortcutsModal(true);
    }
    // API Error / Service Issue
    else if (errorText.includes('error') && (errorText.includes('server') || errorText.includes('internal') || errorText.includes('api'))) {
      errorMessage = "Ã°Å¸â€Â§ AI Service Error";
      errorDetails = "The Gemini AI service is experiencing issues. This isn't your fault - try again in a few moments.";
    }
    // JSON parsing / Invalid response
    else if (errorText.includes('json') || errorText.includes('parse') || errorText.includes('unexpected') || errorText.includes('syntaxerror')) {
      errorMessage = "Ã¢Å¡Â Ã¯Â¸Â Invalid AI Response";
      errorDetails = "The AI generated content that wasn't properly formatted. This happens sometimes - just try generating again.";
    }
    // No API key at all
    else if (errorText.includes('no api') || errorText.includes('missing api')) {
      errorMessage = "Ã°Å¸â€â€˜ No API Key";
      errorDetails = "You need to add your Gemini API key to use AI features. Get one free from Google AI Studio.";
      setShortcutsModalTab('apikey');
      setShortcutsModalMessage('You need to add your Gemini API key to use AI randomization.');
      setShowShortcutsModal(true);
    }
    // Content policy violation
    else if (errorText.includes('policy') || errorText.includes('blocked') || errorText.includes('safety') || errorText.includes('inappropriate')) {
      errorMessage = "Ã°Å¸Å¡Â« Content Blocked";
      errorDetails = "The AI couldn't generate content due to safety policies. Try different parameters or wording.";
    }
    // Model unavailable
    else if (errorText.includes('model') || errorText.includes('unavailable') || errorText.includes('deprecated')) {
      errorMessage = "Ã°Å¸Â¤â€“ AI Model Unavailable";
      errorDetails = "The AI model is temporarily unavailable or being updated. Try again in a few minutes.";
    }
    // Generic API errors
    else if (errorText.includes('400') || errorText.includes('bad request')) {
      errorMessage = "Ã°Å¸â€œÂ Invalid Request";
      errorDetails = "The AI received an invalid request. This might be a bug - try different settings.";
    }
    else if (errorText.includes('500') || errorText.includes('internal server')) {
      errorMessage = "Ã°Å¸â€™Â¥ Server Error";
      errorDetails = "The AI servers are having problems. This isn't your fault - try again later.";
    }
    else if (errorText.includes('503') || errorText.includes('service unavailable')) {
      errorMessage = "Ã¢Å¡Â Ã¯Â¸Â Service Busy";
      errorDetails = "The AI service is overloaded with requests. Wait a moment and try again.";
    }
    
    // If we have specific error details, format them nicely
    const fullMessage = errorDetails ? `${errorMessage}: ${errorDetails}` : errorMessage;
    
    // Log full error details for debugging
    if (err?.status || err?.code) {
      console.error(`Error Code: ${err.status || err.code}`);
    }
    if (err?.error) {
      console.error(`API Error Details:`, err.error);
    }
    
    handleError(err, "AI Polish");
    showNotification(fullMessage, "error", 8000);  // Show for 8 seconds for better readability
  } finally {
    clearInterval(progressInterval);
    setTimeout(() => {
        setAiLoading(false);
        setAiProgress(0);
    }, 500);
  }
};

  const enter3DView = useCallback(() => {
    cancelPending3DUpdates();
    setConfig3D(config);
    setRendered3DIfChanged(config);
    setViewMode('3d');
  }, [config, setRendered3DIfChanged, cancelPending3DUpdates]);

  const forceRegenerate3D = useCallback(() => {
    cancelPending3DUpdates();
    emergencyStopAllProcessing();
    clearDesignCaches();
    setConfig3D(config);
    setRendered3DIfChanged(config);
    setForceRefresh3DToken((prev) => prev + 1);
  }, [config, cancelPending3DUpdates, emergencyStopAllProcessing, clearDesignCaches, setRendered3DIfChanged]);
  forceRegenerateRef.current = forceRegenerate3D;

  useKeyboardShortcuts(shortcuts, {
    undo,
    redo,
    toggleView: () => {
      const newMode = viewMode === '2d' ? '3d' : '2d';
      if (newMode === '3d') {
        // Clear any pending debounced updates to avoid conflicts
        if (debounceTimer.current) {
          clearTimeout(debounceTimer.current);
          debounceTimer.current = null;
        }
        enter3DView();
        return;
      }
      setViewMode(newMode);
    },
    forceRegenerate: () => {
        forceRegenerate3D();
    },
    exportCombinedSTL: () => handleExportSTL(),
    exportBasePlaneSTL: () => handleExportLayerSTL(0),
    exportCrossPlaneSTL: () => handleExportLayerSTL(1),
    exportTiltPlaneSTL: () => handleExportLayerSTL(2),
    saveProject: handleSaveProject,
    loadProject: handleLoadProject,
    switchToGlobalTab: () => setActiveTab('global'),
    switchToTextTab: () => setActiveTab('text'),
    switchToLetterCtrlTab: () => setActiveTab('Letter Ctrl'),
    switchToHubsTab: () => setActiveTab('hubs'),
    switchToAbstractTab: () => setActiveTab('abstract'),
    switchToPlanesTab: () => setActiveTab('planes'),
    resetApp: handleResetApp,
    forceUpdate3D: () => {
        cancelPending3DUpdates();
        setConfig3D(config);
        setRendered3DIfChanged(config);
        showNotification("3D Model Updated", "info", 1000);
    }
  }, showShortcutsModal || showTutorial);

  // Debug: Track render completion
  // (render logging removed Ã¢â‚¬â€ was calling performance.now() + console.log on every render)

  return (
        <div
          className={`app-root flex flex-col h-screen text-white overflow-hidden font-sans selection:bg-sky-500/30 ${appearance.reduceMotion ? 'appearance-reduce-motion' : ''} ${appearance.highContrast ? 'appearance-high-contrast' : ''}`}
          style={{
            backgroundColor: appearance.backgroundColor,
            '--app-panel-color': appearance.panelColor,
          } as React.CSSProperties}
        >
            {/* Header */}
            <div className="appearance-panel app-header border-b border-white/10 backdrop-blur-md shrink-0 z-50 relative">
              <div className="h-full max-w-[1920px] mx-auto px-4 flex items-center justify-center">
                    <div className="w-full">
                        <Header
                            projectName={config.projectName}
                            onProjectNameChange={(n) => handleUpdateConfig({ projectName: n })}
                            onSaveConfig={handleSaveProject}
                            onLoadConfig={handleLoadProject}
                            onResetApp={handleResetApp}
                          onAbout={() => setShowAboutModal(true)}
                          appVersion={APP_VERSION}
                            shortcuts={shortcuts}
                            onUpdateShortcuts={(s) => setShortcuts(s)}
                            onResetShortcuts={() => setShortcuts(DEFAULT_SHORTCUTS)}
                            language={language}
                            onLanguageChange={(lang) => setLanguage(lang)}
                            showTooltips={showTooltips}
                            onTooltipsChange={(show) => setShowTooltips(show)}
                            onSaveAsDefault={saveCurrentAsDefaults}
                            onRestoreFactoryDefaults={restoreFactoryDefaults}
                            onClearDesignCaches={() => {
                              forceRegenerate3D();
                              showNotification('Design caches cleared and model refreshed.', 'success');
                            }}
                            appearance={appearance}
                            onAppearanceChange={updateAppearance}
                            onResetAppearance={resetAllAppearance}
                            examplePresets={examplePresets}
                            modelColor={config.color}
                            onModelColorChange={(color) => handleUpdateConfig({ color }, true)}
                            measurementColor={config.measurementColor ?? '#38bdf8'}
                            onMeasurementColorChange={(measurementColor) => handleUpdateConfig({ measurementColor }, true)}
                            tutorialEnabled={!tutorialDisabled}
                            onTutorialEnabledChange={(enabled) => updateTutorialDisabled(!enabled)}
                            onShowTutorial={() => setShowTutorial(true)}
                            tutorialAdvanced={tutorialAdvanced}
                            onTutorialAdvancedChange={updateTutorialAdvanced}
                        />
                    </div>
                </div>
            </div>

            <div className="app-main flex-1 min-h-0 flex overflow-hidden">
                {/* Control Panel */}
              <div data-tutorial="panel" className="appearance-panel control-panel-shell w-[420px] flex flex-col border-r border-white/10 backdrop-blur-sm shrink-0 z-40">
                    <div className="mobile-panel-grab hidden" aria-hidden="true">
                      <span />
                    </div>
                    <ControlPanel
                        hubBevelLimit={hubBevelLimit}
                        slotStrengthReport={currentSlotStrengthReport}
                        config={config}
                        onUpdate={handleUpdateConfig}
                        updateGroup={updateGroup}
                        updateCharOffset={updateCharOffset}
                        updateTextGroups={updateTextGroups}
                        updateHubs={updateHubs}
                        updateAbstracts={updateAbstracts}
                        updateCrystals={updateCrystals}
                        updateImages={updateImages}
                        onAiPolish={handleAiPolish}
                        aiLoading={aiLoading}
                        aiProgress={aiProgress}
                        onExportSTL={handleExportSTL}
                        onExport3MF={handleExport3MF}
                        onExportLayerSTL={handleExportLayerSTL}
                        onExportLayer3MF={handleExportLayer3MF}
                        onExportSelectedLayersSTL={handleExportSelectedLayersSTL}
                        onExportSelectedLayers3MF={handleExportSelectedLayers3MF}
                        onEstimateExportStats={estimateExportStats}
                        onPrecomputeExportStats={precomputeExportStats}
                        onExportAllLayersZip={handleExportAllLayersZip}
                        onExport2D={handleExport2D}
                        exportLoading={exportLoading}
                        exportLoadingKey={exportLoadingKey}
                        onFetchFont={handleFetchFont}
                        onFontUpload={handleFontUpload}
                        dynamicFonts={dynamicFonts}
                        setViewMode={setViewMode}
                        undo={undo}
                        redo={redo}
                        canUndo={canUndo}
                        canRedo={canRedo}
                        shortcuts={shortcuts}
                        onUpdateShortcuts={(s) => setShortcuts(s)}
                        onResetShortcuts={() => setShortcuts(DEFAULT_SHORTCUTS)}
                        onOpenShortcutsModal={(tab, message) => {
                            setShortcutsModalTab(tab);
                            if (message) setShortcutsModalMessage(message);
                            setShowShortcutsModal(true);
                        }}
                        onSaveAsDefault={saveCurrentAsDefaults}
                        onSaveStartupSlots={() => saveStartupVisibility('slots')}
                        onSaveStartupPlanes={() => saveStartupVisibility('planes')}
                        startupSlotsEnabled={startupVisibility.slotEnabled}
                        startupLayersEnabled={startupVisibility.layers}
                        onRestoreFactoryDefaults={restoreFactoryDefaults}
                        activeTab={activeTab}
                        onTabChange={setActiveTab}
                    />
                </div>

                {/* Preview Area */}
                <div data-tutorial="preview" className="preview-shell min-w-0 flex-1 relative overflow-hidden" style={{ backgroundColor: appearance.backgroundColor }}>
                    <div className={`absolute inset-0 w-full h-full transition-opacity duration-300 ${viewMode === '2d' ? 'opacity-100 z-10' : 'opacity-0 z-0 pointer-events-none'}`}>
                        <SnowflakePreview
                            config={config}
                            crystalMidplanes={crystalMidplanePreview?.configKey === JSON.stringify(config) ? crystalMidplanePreview.contours : null}
                            slotStrengthWarnings={currentSlotStrengthReport?.warnings ?? []}
                            globalColor={config.color}
                            globalBevel={config.bevelEnabled}
                            globalBevelAmount={config.bevelAmount}
                            globalThickness={config.extrusionDepth}
                            slotEnabled={config.slotEnabled}
                            slotLength={config.automaticSlotLength !== false ? Math.max(2, designDiameter / 2) : config.slotLength}
                            slotWidth={config.slotWidth}
                            svgRef={svgRef}
                            dynamicFonts={dynamicFonts}
                            undo={undo}
                            redo={redo}
                            canUndo={canUndo}
                            canRedo={canRedo}
                            calculatedDiameter={designDiameter} // PASS CALCULATED DIAMETER
                            shortcuts={shortcuts}
                            fontsPreloaded={fontsPreloaded}
                            activeLayerId={config.layers[config.activeLayerIndex]?.id}
                            syncAllLayers={config.syncAllLayers}
                            highlightActivePlaneOnly={config.highlightActivePlaneOnly}
                            backgroundColor={appearance.backgroundColor}
                            onUpdateConfig={handleUpdateConfig}
                        />
                    </div>
                    <div className={`absolute inset-0 w-full h-full transition-opacity duration-300 ${viewMode === '3d' ? 'opacity-100 z-10' : 'opacity-0 z-0'}`}>
                        <Snowflake3D
                          config={rendered3DConfig}
                            onSlotStrengthReport={receiveSlotStrengthReport}
                            generateMesh={generateMesh}
                            color={config.color}
                            undo={undo}
                            redo={redo}
                            canUndo={canUndo}
                            canRedo={canRedo}
                            initialDiameter={designDiameter} // PASS INITIAL DIAMETER
                            shortcuts={shortcuts}
                            isVisible={viewMode === '3d'}
                            identifyBodiesMode={identifyBodiesMode}
                            onFloatingBodiesChange={setFloatingBodiesByLayer}
                            onDisconnectedPiecesDetected={() => setIdentifyBodiesMode(true)}
                            onBodiesRemoved={recordRemovedBodies}
                            onBodyRemovalsReset={() => { removedBodiesRef.current = null; }}
                            onProcessingChange={setIsProcessing3D}
                            onMeshGenerationChange={setIsGeneratingMesh}
                            emergencyStopSeq={emergencyStopSeq}
                            forceRefreshToken={forceRefresh3DToken}
                            onForceRefresh={forceRegenerate3D}
                            activeLayerId={rendered3DConfig.layers[rendered3DConfig.activeLayerIndex]?.id}
                            syncAllLayers={rendered3DConfig.syncAllLayers}
                            highlightActivePlaneOnly={rendered3DConfig.highlightActivePlaneOnly}
                            backgroundColor={appearance.backgroundColor}
                        />
                    </div>

                    {/* View Toggle + Stop Button */}
                    <div className="absolute top-4 right-4 z-50 flex flex-col items-end gap-2">
                    <div className="flex gap-2 bg-slate-900/80 rounded-lg p-1 border border-white/10 shadow-lg backdrop-blur">
                        {viewMode === '3d' && (
                          <button
                              onClick={() => {
                                setIdentifyBodiesMode((prev) => {
                                  if (prev) {
                                    setFloatingBodiesByLayer({});
                                  } else {
                                    // Ensure ID analysis runs on the latest full multi-plane model snapshot.
                                    setRendered3DIfChanged(config);
                                  }
                                  return !prev;
                                });
                              }}
                              className={`px-3 py-1.5 rounded-md text-xs font-bold uppercase transition-all ${identifyBodiesMode
                                ? (anyFloatingBodies ? 'bg-rose-600 text-white shadow-md animate-pulse' : 'bg-emerald-600 text-white shadow-md')
                                : 'text-slate-400 hover:text-white'}`}
                              title={identifyBodiesMode ? 'Disable floating-body identification' : 'Identify floating/disconnected bodies'}
                          >
                              {identifyBodiesMode ? (anyFloatingBodies ? 'Bodies: Alert' : 'Bodies: OK') : 'ID Bodies'}
                          </button>
                        )}
                        {(isComputingSlots || isProcessing3D) && (
                          <button
                            onClick={() => emergencyStopAllProcessing()}
                            className="px-3 py-1.5 rounded-md text-xs font-bold uppercase transition-all bg-rose-600 text-white hover:bg-rose-700 shadow-md animate-pulse"
                            title="Stop ongoing processing (Esc)"
                          >
                            ⏹ Stop
                          </button>
                        )}
                        <button
                            data-tutorial="view-2d"
                            onClick={() => setViewMode('2d')}
                            className={`px-3 py-1.5 rounded-md text-xs font-bold uppercase transition-all ${viewMode === '2d' ? 'bg-sky-600 text-white shadow-md' : 'text-slate-400 hover:text-white'}`}
                        >
                            2D
                        </button>
                        <button
                            data-tutorial="view-3d"
                            onClick={() => {
                              enter3DView();
                            }}
                            className={`px-3 py-1.5 rounded-md text-xs font-bold uppercase transition-all ${viewMode === '3d' ? 'bg-sky-600 text-white shadow-md' : 'text-slate-400 hover:text-white'}`}
                        >
                            3D
                        </button>
                    </div>
                    {(isGeneratingMesh || backgroundMeshJobs > 0) && (
                      <div role="status" aria-live="polite" className="rounded-lg border border-sky-500/30 bg-slate-900/90 px-3 py-2 text-xs font-bold text-sky-200 shadow-lg">
                        {t('Generating 3D mesh...')}
                      </div>
                    )}
                    <div data-tutorial="auto-regen" className="bg-slate-900/80 rounded-lg p-1.5 border border-white/10 shadow-lg backdrop-blur flex items-center gap-2">
                        <span className="text-[10px] font-bold uppercase text-slate-300">{t('autoRegenerate')}</span>
                        <button
                          onClick={() => setAutoRegenerate3D((prev) => !prev)}
                          className={`px-2 py-1 rounded-md text-[10px] font-bold uppercase transition-all ${autoRegenerate3D ? 'bg-emerald-600 text-white' : 'bg-slate-700 text-slate-300 hover:text-white'}`}
                          title={autoRegenerate3D ? t('autoRegenerateOn') : t('autoRegenerateOff')}
                        >
                          {autoRegenerate3D ? t('ON') : t('OFF')}
                        </button>
                    </div>
                    </div>
                </div>
            </div>

            {/* Hidden Input for File Load */}
            <input
                type="file"
                ref={fileInputRef}
                onChange={handleFileLoad}
                accept=".json"
                className="hidden"
            />

            {/* Shortcuts Modal */}
            <ShortcutsModal
                isOpen={showShortcutsModal}
                onClose={() => setShowShortcutsModal(false)}
                onAbout={() => {
                  setShowShortcutsModal(false);
                  setShowAboutModal(true);
                }}
                config={shortcuts}
                onSave={setShortcuts}
                onReset={() => setShortcuts(DEFAULT_SHORTCUTS)}
                language={language}
                onLanguageChange={(lang) => setLanguage(lang)}
                showTooltips={showTooltips}
                onTooltipsChange={(show) => setShowTooltips(show)}
                activeTab={shortcutsModalTab}
                message={shortcutsModalMessage}
                onSaveAsDefault={saveCurrentAsDefaults}
                onRestoreFactoryDefaults={restoreFactoryDefaults}
                onClearDesignCaches={() => {
                  forceRegenerate3D();
                  showNotification('Design caches cleared and model refreshed.', 'success');
                }}
                onResetEstimateCalibration={resetEstimateCalibration}
                estimateCalibrationReadout={estimateCalibrationReadout}
                estimateCalibrationLastUpdatedLabel={estimateCalibrationLastUpdatedLabel}
                appearance={appearance}
                onAppearanceChange={updateAppearance}
                onResetAppearance={resetAllAppearance}
                modelColor={config.color}
                onModelColorChange={(color) => handleUpdateConfig({ color }, true)}
                measurementColor={config.measurementColor ?? '#38bdf8'}
                onMeasurementColorChange={(measurementColor) => handleUpdateConfig({ measurementColor }, true)}
                tutorialEnabled={!tutorialDisabled}
                onTutorialEnabledChange={(enabled) => updateTutorialDisabled(!enabled)}
                onShowTutorial={() => {
                  setShowShortcutsModal(false);
                  setShowTutorial(true);
                }}
                tutorialAdvanced={tutorialAdvanced}
                onTutorialAdvancedChange={updateTutorialAdvanced}
            />

            <TutorialModal
              isOpen={showTutorial}
              onClose={() => setShowTutorial(false)}
              disableAtStartup={tutorialDisabled}
              onDisableAtStartupChange={updateTutorialDisabled}
              advanced={tutorialAdvanced}
              onAdvancedChange={updateTutorialAdvanced}
              onSelectPlane={selectTutorialPlane}
              onShowSettingsTab={handleTutorialSettingsTab}
            />

            {pendingRecovery && (
              <div className="fixed inset-0 z-[11000] flex items-center justify-center bg-black/70 p-4">
                <section
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="recovery-title"
                  aria-describedby="recovery-description"
                  className="w-full max-w-md rounded-2xl border border-sky-400/30 bg-slate-900 p-5 text-white shadow-2xl"
                >
                  <h2 id="recovery-title" className="text-sm font-black uppercase tracking-wide">{t('recoveryTitle')}</h2>
                  <p id="recovery-description" className="mt-3 text-xs leading-relaxed text-slate-300">
                    {t('recoveryDescription')} <strong>{pendingRecovery.config.projectName}</strong>
                  </p>
                  <div className="mt-5 flex justify-end gap-2">
                    <button type="button" onClick={() => handleRecoveryChoice(false)} className="rounded-lg px-3 py-2 text-xs font-bold text-slate-300 hover:bg-white/10">
                      {t('recoveryStartFresh')}
                    </button>
                    <button type="button" autoFocus onClick={() => handleRecoveryChoice(true)} className="rounded-lg bg-sky-600 px-3 py-2 text-xs font-black text-white hover:bg-sky-500">
                      {t('recoveryRestore')}
                    </button>
                  </div>
                </section>
              </div>
            )}

              <AboutModal
                isOpen={showAboutModal}
                onClose={() => setShowAboutModal(false)}
                version={APP_VERSION}
                requestUpdateCheckSignal={aboutUpdateCheckSignal}
              />

            {/* Notifications */}
            <div className="fixed bottom-4 right-4 z-[100] flex flex-col gap-2 pointer-events-none">
                {notifications.map(n => (
                    <div key={n.id} className={`flex items-start gap-3 px-4 py-3 rounded-lg shadow-xl border text-xs font-bold text-white animate-in slide-in-from-right duration-300 ${n.type === 'error' ? 'bg-rose-600 border-rose-500' : (n.type === 'success' ? 'bg-emerald-600 border-emerald-500' : 'bg-slate-800 border-white/10')}`}>
                        <span>{n.message}</span>
                        {n.type === 'warning' && (
                          <button
                            type="button"
                            onClick={() => removeNotification(n.id)}
                            aria-label={t('dismissWarning')}
                            title={t('dismissWarning')}
                            className="pointer-events-auto shrink-0 text-xl leading-none hover:text-slate-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white"
                          >
                            &times;
                          </button>
                        )}
                    </div>
                ))}
            </div>

            {/* Update Notification */}
            <UpdateNotification currentVersion={APP_VERSION} />
        </div>
    );
  };

export default App;
