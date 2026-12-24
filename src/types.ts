
export interface CharOffset {
  x: number;
  y: number;
}

export interface HubConfig {
  id: string;
  enabled: boolean;
  shape: 'circle' | 'polygon' | 'star';
  sides: number;
  outerRadius: number;
  hollow: boolean;
  wallThickness: number;
  starRatio: number;
  rotationOffset: number;
  oscillationEnabled: boolean;
  oscillationAmplitude: number;
  oscillationFrequency: number;
}

export interface AbstractConfig {
  id: string;
  enabled: boolean;
  type: 'line' | 'sine' | 'zigzag' | 'fractal';
  arms: number;
  rotationOffset: number;
  innerRadius: number;
  outerRadius: number;
  amplitude: number;
  frequency: number;
  thickness: number;
  mirrorEnabled: boolean;
  mirrorOffset: number;

  // Fractal specific properties
  trunkLength?: number;
  branchesPerNode?: number;
  recursionDepth?: number;
  minBranchLength?: number;
  branchPattern?: 'symmetric' | 'alternating' | 'random';
  branchAngle?: number;
  initialLength?: number;
  lengthDecay?: number;
  randomSeed?: number;
  angleVariation?: number;
  lengthVariation?: number;
  thicknessDecay?: number;
  roundedTips?: boolean;
}

export type CrystalPreset = 'stellar' | 'fern' | 'plate';
export type CrystalGrowthZone = 'even' | 'inner' | 'outer';
export type CrystalCenterConfig = Omit<HubConfig, 'id' | 'enabled'>;

export interface CrystalConfig {
  id?: string;
  enabled: boolean;
  preset: CrystalPreset;
  secondaryEnabled?: boolean;
  radius: number;
  branchCount: number;
  growthZone: CrystalGrowthZone;
  variation: number;
  seed: number;
  minWidth: number;
  armCount?: number;
  armWidth?: number;
  branchWidth?: number;
  centerSize?: number;
  armInnerRadius?: number;
  armConnection?: 'stem' | 'limit';
  branchAngle?: number;
  branchLength?: number;
  center?: CrystalCenterConfig;
  sectorDepth?: number;
  edgeNotches?: number;
  secondaryCount?: number;
  secondaryDensity?: number;
  secondaryLength?: number;
  secondaryAngle?: number;
  secondaryBothSides?: boolean;
  secondaryWidth?: number;
  roundedTips?: boolean;
}

export interface UnderlineConfig {
  enabled: boolean;
  thickness: number;
  startXOffset: number;
  length: number;
  yOffset: number;
  capType: 'none' | 'square' | 'round' | 'chevron';
  capWidth: number;
}

export interface TextGroupConfig {
  id?: string;
  enabled: boolean;
  text: string;
  fontFamily: string;
  arms: number;
  textX: number;
  letterSpacing: number;
  thickness: number;
  fontSize: number;
  mirrorEnabled: boolean;
  mirrorOffset: number;
  rotationOffset: number;
  charOffsets: CharOffset[];
  underline: UnderlineConfig;
}

// ─────────────────────────────────────────────────────────────────────────────
// SVG Image Import
// ─────────────────────────────────────────────────────────────────────────────
export interface ImageConfig {
  id: string;
  /** Display name (usually the filename without extension) */
  name: string;
  enabled: boolean;
  /** Raw SVG path `d` strings extracted from the imported file */
  svgPaths: string[];
  /** Approximate viewBox of the original SVG, used for normalisation */
  svgWidth: number;
  svgHeight: number;
  // ── Arm layout ──────────────────────────────────────────────────────────
  arms: number;
  rotationOffset: number;
  mirrorEnabled: boolean;
  mirrorOffset: number;
  // ── SVG Transform ───────────────────────────────────────────────────────
  /** Flip the SVG horizontally (left/right) */
  flipEnabled: boolean;
  /** Rotate the SVG itself around its center (degrees) */
  svgRotation: number;
  // ── Placement ───────────────────────────────────────────────────────────
  /** Uniform scale – 1.0 means 1 SVG unit = 1 mm */
  scale: number;
  /** Distance from the snowflake centre to the left edge of the shape (mm) */
  innerRadius: number;
  /** Vertical offset from the arm centreline (mm) */
  yOffset: number;
  /** Line thickness/boldness for the SVG paths (mm) */
  thickness: number;
  /** Radial replicates around arms vs a single centered instance like a hub */
  layoutMode?: 'radial' | 'centered';
}

export interface HangingRingConfig {
  enabled: boolean;
  x: number;
  y: number;
  /** Legacy outer radius. New projects use innerDiameter and outerDiameter. */
  radius?: number;
  innerDiameter?: number;
  outerDiameter?: number;
}

export const getHangingRingDimensions = (
  ring?: HangingRingConfig,
): { innerDiameter: number; outerDiameter: number } => {
  const outerRadius = Math.max(
    1.5,
    Math.min(20, Number.isFinite(ring?.outerDiameter)
      ? (ring!.outerDiameter! / 2)
      : (ring?.radius ?? 6)),
  );
  const legacyTubeRadius = Math.max(0.8, Math.min(2.5, outerRadius * 0.25));
  const innerDiameter = Math.max(
    0.5,
    Math.min(
      (outerRadius * 2) - 1.6,
      Number.isFinite(ring?.innerDiameter)
        ? ring!.innerDiameter!
        : 2 * (outerRadius - legacyTubeRadius),
    ),
  );

  return {
    innerDiameter,
    outerDiameter: outerRadius * 2,
  };
};

export const createDefaultImage = (
  id: string,
  name: string,
  svgPaths: string[],
  svgWidth: number,
  svgHeight: number
): ImageConfig => ({
  id,
  name,
  enabled: true,
  svgPaths,
  svgWidth,
  svgHeight,
  arms: 6,
  rotationOffset: 0,
  mirrorEnabled: true,
  mirrorOffset: 0,
  flipEnabled: false,
  svgRotation: 0,
  scale: 1.0,
  innerRadius: 10,
  yOffset: 0,
  thickness: 0,
  layoutMode: 'radial',
});

export interface SlotBridgeConfig {
  id: string;
  enabled: boolean;
  // Position measured along the slot path from near end (0) to far end (100).
  positionPct: number;
  length: number;
  width: number;
  // Signed offset from the slot edge into the source plane face.
  edgeOffset: number;
  // Extra keep-out margin from mating slot envelope.
  clearanceMargin: number;
}

export interface LayerConfig {
  id: string;
  name: string;
  enabled: boolean;
  rotation3D: { x: number; y: number; z: number };
  primary: TextGroupConfig;
  secondary: TextGroupConfig;
  secondaryEnabled: boolean;
  textGroups?: TextGroupConfig[];
  abstracts: AbstractConfig[];
  crystal?: CrystalConfig;
  crystals?: CrystalConfig[];
  hubs: HubConfig[];
  slotType: 'none' | 'half-back' | 'half-front' | 'third-back' | 'third-middle' | 'third-front' | 'custom';
  slotLengthAdjustment?: number;
  slotWidthOffset?: number;
  slotCrossTipInLengthAdjustment?: number;
  slotTiltExtensionLengthAdjustment?: number;
  slotBridgeEnabled?: boolean;
  slotBridgeManualWidthEnabled?: boolean;
  slotBridgeManualWidth?: number;
  slotManualWidthEnabled?: boolean;
  slotBridgeCrossMainManualWidthEnabled?: boolean;
  slotBridgeCrossMainManualWidth?: number;
  slotBridgeCrossTipInManualWidthEnabled?: boolean;
  slotBridgeCrossTipInManualWidth?: number;
  slotBridgeTiltMainManualWidthEnabled?: boolean;
  slotBridgeTiltMainManualWidth?: number;
  slotBridgeTiltExtensionManualWidthEnabled?: boolean;
  slotBridgeTiltExtensionManualWidth?: number;
  slotWidthCrossMainOffsetEnabled?: boolean;
  slotWidthCrossMainOffset?: number;
  slotWidthCrossTipInOffsetEnabled?: boolean;
  slotWidthCrossTipInOffset?: number;
  slotWidthTiltMainOffsetEnabled?: boolean;
  slotWidthTiltMainOffset?: number;
  slotWidthTiltExtensionOffsetEnabled?: boolean;
  slotWidthTiltExtensionOffset?: number;
  protectMatingClearance?: boolean;
  slotBridges?: SlotBridgeConfig[];
  images: ImageConfig[];
  hangingRing?: HangingRingConfig;
}

export type DesignQuality = 'low' | 'med' | 'high';

export interface SnowflakeConfig {
  projectName: string;
  layers: LayerConfig[];
  activeLayerIndex: number;
  color: string;
  measurementColor?: string;
  extrusionDepth: number;
  /** Uniform XY-only scaling around the shared origin; 1 means 100%. */
  inPlaneScale?: number;
  bevelEnabled: boolean;
  bevelType: 'fillet' | 'chamfer';
  bevelAmount: number;
  bevelSegments: number;
  slotEnabled: boolean;
  slotBakedProfileEnabled?: boolean;
  /** Opt-in: build slotted layers purely with Manifold (2D union -> extrude -> subtract), no repair/fallbacks. */
  manifoldExact?: boolean;
  slotBridgesEnabled: boolean;
  /** Opt-in local reinforcement of weak crystal material beside slot cuts. */
  crystalSlotReinforcement?: boolean;
  slotLength: number;
  /** When enabled, derive the base slot reach from the generated model diameter. */
  automaticSlotLength?: boolean;
  slotWidth: number;
  slotMode: '2-plane' | '3-plane';
  quality: DesignQuality;
  syncAllLayers: boolean;
  highlightActivePlaneOnly: boolean;
  globalStrokeWeight: number;
  freeFloatingCheck: boolean;
}

export interface FontOption {
  name: string;
  family: string;
}

export interface ShortcutDef {
  key: string;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
}

export interface ShortcutConfig {
  undo: ShortcutDef;
  redo: ShortcutDef;
  toggleView: ShortcutDef;
  forceRegenerate: ShortcutDef;
  exportCombinedSTL: ShortcutDef;
  exportBasePlaneSTL: ShortcutDef;
  exportCrossPlaneSTL: ShortcutDef;
  exportTiltPlaneSTL: ShortcutDef;
  saveProject: ShortcutDef;
  loadProject: ShortcutDef;
  switchToGlobalTab: ShortcutDef;
  switchToTextTab: ShortcutDef;
  switchToLetterCtrlTab: ShortcutDef;
  switchToHubsTab: ShortcutDef;
  switchToAbstractTab: ShortcutDef;
  switchToPlanesTab: ShortcutDef;
  resetApp: ShortcutDef;
}

export interface AppearanceSettings {
  backgroundColor: string;
  panelColor: string;
  reduceMotion: boolean;
  highContrast: boolean;
}
