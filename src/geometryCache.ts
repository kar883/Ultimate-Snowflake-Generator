import * as THREE from 'three';
import type { AbstractConfig } from './types';

export interface GeometryCache {
  text: Map<string, THREE.BufferGeometry>;
  hubs: Map<string, THREE.BufferGeometry>;
  slots: Map<string, THREE.BufferGeometry>;
  abstracts: Map<string, THREE.BufferGeometry>;
}

export const geometryCache: GeometryCache = {
  text: new Map(),
  hubs: new Map(),
  slots: new Map(),
  abstracts: new Map(),
};

// Model-level caches for complete 2D and 3D models
export const modelCache3D = new Map<string, THREE.Group>();
export const modelCache2D = new Map<string, string>(); // SVG string cache

// Cache for pre-computed slot-cut geometries per layer
export const slotCutCache = new Map<string, THREE.BufferGeometry>();

// Simple hash function for config objects
export function hashConfig(config: any): string {
  // Create a deterministic string representation of the config
  const relevantConfig = {
    layers: config.layers.filter((l: any) => l.enabled),
    extrusionDepth: config.extrusionDepth,
    inPlaneScale: config.inPlaneScale ?? 1,
    bevelEnabled: config.bevelEnabled,
    bevelType: config.bevelType,
    bevelAmount: config.bevelAmount,
    bevelSegments: config.bevelSegments,
    slotEnabled: config.slotEnabled,
    slotBridgesEnabled: config.slotBridgesEnabled !== false,
    crystalSlotReinforcement: config.crystalSlotReinforcement === true,
    manifoldExact: config.manifoldExact ?? false,
    slotLength: config.slotLength,
    automaticSlotLength: config.automaticSlotLength !== false,
    slotWidth: config.slotWidth,
    slotMode: config.slotMode,
    quality: config.quality,
    syncAllLayers: config.syncAllLayers,
    globalStrokeWeight: config.globalStrokeWeight
  };
  return JSON.stringify(relevantConfig);
}

// Hash function for slot-cut specific parameters
export function hashSlotCut(layer: any, slotLength: number, slotWidth: number, extrusionDepth: number, bevelEnabled: boolean, bevelAmount: number, allLayers: any[], globalStrokeWeight: number = 0): string {
  const relevantData = {
    layerId: layer.id,
    layerConfig: layer,
    slotLength,
    slotWidth,
    extrusionDepth,
    bevelEnabled,
    bevelAmount,
    globalStrokeWeight,
    allLayers: allLayers.map(l => ({ id: l.id, enabled: l.enabled, rotation3D: l.rotation3D, slotType: l.slotType }))
  };
  return JSON.stringify(relevantData);
}

// Helper to generate cache key for text geometries
export function makeTextKey(
  layerId: string,
  textGroup: any,
  fontSize: number,
  extrusionDepth: number,
  bevelEnabled: boolean,
  bevelAmount: number,
  globalStrokeWeight: number,
  textStrokeWeight: number,
  bevelType?: string,
  bevelSegments?: number,
  curveSegments?: number,
): string {
  const underline = textGroup.underline;
  const underlineStr = underline ? `${underline.enabled}_${underline.thickness}_${underline.startXOffset}_${underline.length}_${underline.yOffset}_${underline.capType}_${underline.capWidth}` : 'none';
  const charOffsets = Array.isArray(textGroup.charOffsets) ? textGroup.charOffsets : [];
  const charOffsetsStr = charOffsets
    .map((offset: { x?: number; y?: number }) => `${offset?.x ?? 0},${offset?.y ?? 0}`)
    .join('|');
  return `${layerId}::text::${textGroup.text}::${textGroup.fontFamily}::${fontSize}::${extrusionDepth}::${bevelEnabled}::${bevelAmount}::${bevelType || 'none'}::${bevelSegments ?? 0}::${curveSegments ?? 0}::${textGroup.arms}::${textGroup.mirrorEnabled}::${textGroup.mirrorOffset}::${textGroup.textX}::${textGroup.letterSpacing}::${charOffsetsStr}::${underlineStr}::${globalStrokeWeight}::${textStrokeWeight}`;
}

// Helper to generate cache key for underline geometries
export function makeUnderlineKey(
  layerId: string,
  textGroup: any,
  extrusionDepth: number,
  bevelEnabled: boolean,
  bevelAmount: number,
  globalStrokeWeight: number = 0
): string {
  const underline = textGroup.underline;
  return `${layerId}::underline::${underline.thickness}_${underline.startXOffset}_${underline.length}_${underline.yOffset}_${underline.capType}_${underline.capWidth}::${extrusionDepth}::${bevelEnabled}::${bevelAmount}::${globalStrokeWeight}`;
}

// Helper to generate cache key for hub geometries
export function makeHubKey(layerId: string, hub: any, extrusionDepth: number, bevelEnabled: boolean, bevelAmount: number, globalStrokeWeight: number): string {
  return `${layerId}::hub::${hub.enabled}::${hub.outerRadius}::${hub.wallThickness}::${hub.starRatio}::${hub.oscillationAmplitude}::${hub.sides}::${hub.shape}::${hub.oscillationEnabled}::${hub.oscillationFrequency}::${hub.hollow}::${hub.rotationOffset}::${extrusionDepth}::${bevelEnabled}::${bevelAmount}::${globalStrokeWeight}`;
}

// Helper to generate cache key for abstract geometries
export function makeAbstractKey(layerId: string, abstract: AbstractConfig, extrusionDepth: number, bevelEnabled: boolean, bevelAmount: number, globalStrokeWeight: number): string {
  return `${layerId}::abstract::${JSON.stringify([abstract, extrusionDepth, bevelEnabled, bevelAmount, globalStrokeWeight])}`;
}

// Helper to generate cache key for slot geometries (already have makeCacheKey in slotGeometryCache.ts, but for consistency)
export function makeSlotKey(layerId: string, slotLength: number, slotWidth: number, extrusionDepth: number, bevelEnabled: boolean, bevelAmount: number): string {
  return `${layerId}::slots::len=${slotLength.toFixed(3)}::w=${slotWidth.toFixed(3)}::d=${extrusionDepth.toFixed(3)}::bevel=${bevelEnabled ? '1' : '0'}::b=${bevelAmount.toFixed(3)}`;
}

// Function to get or create geometry from cache
export function getOrCreateGeometry(cacheMap: Map<string, THREE.BufferGeometry>, key: string, creator: () => THREE.BufferGeometry): THREE.BufferGeometry {
  if (cacheMap.has(key)) {
    return cacheMap.get(key)!.clone(); // Clone to allow safe disposal
  }
  const geo = creator();
  cacheMap.set(key, geo.clone()); // Store clone
  return geo;
}

// Function to clear all caches
export function clearGeometryCache() {
  for (const map of Object.values(geometryCache)) {
    for (const geo of map.values()) {
      geo.dispose();
    }
    map.clear();
  }
  // Clear model caches
  for (const group of modelCache3D.values()) {
    group.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        child.geometry.dispose();
        if (Array.isArray(child.material)) {
          child.material.forEach(m => m.dispose());
        } else {
          child.material.dispose();
        }
      }
    });
  }
  modelCache3D.clear();
  modelCache2D.clear();
  // Clear slot cut cache
  for (const geo of slotCutCache.values()) {
    geo.dispose();
  }
  slotCutCache.clear();
}