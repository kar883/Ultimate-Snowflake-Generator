import * as THREE from 'three';
import ClipperLib from 'clipper-lib';
import type { CrystalCenterConfig, CrystalConfig, CrystalPreset, HubConfig, LayerConfig } from '../types';
import { simplifyStraightSegments } from './simplifyStraightSegments';
import { getHubOutlinePoints } from './hubGeometry';

export const createCrystalPreset = (preset: CrystalPreset): CrystalConfig => ({
  enabled: true,
  preset,
  radius: 60,
  branchCount: preset === 'fern' ? 5 : 3,
  growthZone: 'even',
  variation: 10,
  seed: 1234,
  minWidth: 1.2,
  armCount: 6,
  armWidth: 3.3,
  branchWidth: 1.2,
  centerSize: 17,
  sectorDepth: 18,
  edgeNotches: 8,
  secondaryCount: 2,
  secondaryDensity: 100,
  secondaryLength: 100,
  secondaryAngle: 0,
  secondaryBothSides: false,
  roundedTips: false,
});

export const getDefaultCrystalCenter = (crystal: CrystalConfig): CrystalCenterConfig => {
  const armAngle = 2 * Math.PI / (crystal.armCount ?? 6);
  const width = Math.max(crystal.minWidth, crystal.branchWidth ?? crystal.minWidth);
  const stemWidth = Math.max(crystal.minWidth, crystal.armWidth ?? crystal.radius * 0.055);
  return {
    shape: 'circle',
    sides: 6,
    outerRadius: Math.max(crystal.radius * (crystal.centerSize ?? 17) / 100, width * 2, stemWidth / (2 * Math.tan(armAngle / 2)) * 1.02),
    hollow: false,
    wallThickness: 1.2,
    starRatio: 0.5,
    rotationOffset: 0,
    oscillationEnabled: false,
    oscillationAmplitude: 5,
    oscillationFrequency: 6,
  };
};

export const validateCrystalConfig = (crystal: CrystalConfig): void => {
  if (!crystal || typeof crystal !== 'object'
    || typeof crystal.enabled !== 'boolean'
    || !['stellar', 'fern', 'plate'].includes(crystal.preset)
    || !['even', 'inner', 'outer'].includes(crystal.growthZone)
    || !Number.isFinite(crystal.radius) || crystal.radius < 40 || crystal.radius > 100
    || !Number.isInteger(crystal.branchCount) || crystal.branchCount < 2 || crystal.branchCount > 5
    || !Number.isFinite(crystal.variation) || crystal.variation < 0 || crystal.variation > 50
    || !Number.isInteger(crystal.seed) || crystal.seed < 1 || crystal.seed > 9999
    || !Number.isFinite(crystal.minWidth) || crystal.minWidth < 0.6 || crystal.minWidth > 3
    || (crystal.armCount !== undefined && (!Number.isInteger(crystal.armCount) || crystal.armCount < 3 || crystal.armCount > 12))
    || (crystal.armWidth !== undefined && (!Number.isFinite(crystal.armWidth) || crystal.armWidth < 0.6 || crystal.armWidth > 15))
    || (crystal.branchWidth !== undefined && (!Number.isFinite(crystal.branchWidth) || crystal.branchWidth < 0.6 || crystal.branchWidth > 8))
    || (crystal.centerSize !== undefined && (!Number.isFinite(crystal.centerSize) || crystal.centerSize < 1 || crystal.centerSize > 45))
    || (crystal.armInnerRadius !== undefined && (!Number.isFinite(crystal.armInnerRadius) || crystal.armInnerRadius < 0 || crystal.armInnerRadius >= crystal.radius))
    || (crystal.armConnection !== undefined && !['stem', 'limit'].includes(crystal.armConnection))
    || (crystal.branchAngle !== undefined && (!Number.isFinite(crystal.branchAngle) || crystal.branchAngle < 20 || crystal.branchAngle > 85))
    || (crystal.branchLength !== undefined && (!Number.isFinite(crystal.branchLength) || crystal.branchLength < 0 || crystal.branchLength > 300))
    || (crystal.center !== undefined && (!crystal.center || typeof crystal.center !== 'object'
      || !['circle', 'polygon', 'star'].includes(crystal.center.shape)
      || !Number.isInteger(crystal.center.sides) || crystal.center.sides < 3 || crystal.center.sides > 24
      || !Number.isFinite(crystal.center.outerRadius) || crystal.center.outerRadius < 0.1 || crystal.center.outerRadius > 200
      || typeof crystal.center.hollow !== 'boolean'
      || !Number.isFinite(crystal.center.wallThickness) || crystal.center.wallThickness < 0.1 || crystal.center.wallThickness > 200
      || !Number.isFinite(crystal.center.starRatio) || crystal.center.starRatio < 0.1 || crystal.center.starRatio > 0.9
      || !Number.isFinite(crystal.center.rotationOffset) || crystal.center.rotationOffset < -180 || crystal.center.rotationOffset > 180
      || typeof crystal.center.oscillationEnabled !== 'boolean'
      || !Number.isFinite(crystal.center.oscillationAmplitude) || crystal.center.oscillationAmplitude < 0 || crystal.center.oscillationAmplitude > 100
      || !Number.isFinite(crystal.center.oscillationFrequency) || crystal.center.oscillationFrequency < 0.1 || crystal.center.oscillationFrequency > 24))
    || (crystal.sectorDepth !== undefined && (!Number.isFinite(crystal.sectorDepth) || crystal.sectorDepth < 0 || crystal.sectorDepth > 85))
    || (crystal.edgeNotches !== undefined && (!Number.isFinite(crystal.edgeNotches) || crystal.edgeNotches < 0 || crystal.edgeNotches > 60))
    || (crystal.secondaryCount !== undefined && (!Number.isInteger(crystal.secondaryCount) || crystal.secondaryCount < 0 || crystal.secondaryCount > 5))
    || (crystal.secondaryDensity !== undefined && (!Number.isFinite(crystal.secondaryDensity) || crystal.secondaryDensity < 50 || crystal.secondaryDensity > 200))
    || (crystal.secondaryLength !== undefined && (!Number.isFinite(crystal.secondaryLength) || crystal.secondaryLength < 0 || crystal.secondaryLength > 300))
    || (crystal.secondaryAngle !== undefined && (!Number.isFinite(crystal.secondaryAngle) || crystal.secondaryAngle < -60 || crystal.secondaryAngle > 60))
    || (crystal.secondaryBothSides !== undefined && typeof crystal.secondaryBothSides !== 'boolean')
    || (crystal.secondaryEnabled !== undefined && typeof crystal.secondaryEnabled !== 'boolean')
    || (crystal.secondaryWidth !== undefined && (!Number.isFinite(crystal.secondaryWidth) || crystal.secondaryWidth < 0.6 || crystal.secondaryWidth > 8))
    || (crystal.roundedTips !== undefined && typeof crystal.roundedTips !== 'boolean')) {
    throw new Error('Invalid natural crystal settings in project');
  }
};

export const getLayerCrystals = (layer: LayerConfig): CrystalConfig[] =>
  layer.crystals ?? (layer.crystal ? [layer.crystal] : []);

const createSeededRandom = (seed: number) => {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
};

export const randomizeCrystalSettings = (crystal: CrystalConfig, seed: number): CrystalConfig => {
  validateCrystalConfig({ ...crystal, seed });
  const random = createSeededRandom(seed);
  const integer = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
  const tenths = (min: number, max: number) => integer(min * 10, max * 10) / 10;
  const growthZones: CrystalConfig['growthZone'][] = ['even', 'inner', 'outer'];
  const radius = integer(40, 100);
  return {
    ...crystal,
    seed,
    radius,
    ...(crystal.armInnerRadius !== undefined ? { armInnerRadius: Math.min(crystal.armInnerRadius, radius - 0.1) } : {}),
    armCount: integer(3, 12),
    armWidth: tenths(0.6, 15),
    branchWidth: tenths(0.6, 3),
    minWidth: tenths(0.6, 3),
    centerSize: integer(1, 45),
    branchCount: integer(2, 5),
    growthZone: growthZones[integer(0, growthZones.length - 1)],
    variation: integer(0, 50),
    roundedTips: integer(0, 1) === 1,
    secondaryCount: integer(0, 5),
    secondaryWidth: tenths(0.6, 3),
    secondaryDensity: integer(10, 40) * 5,
    secondaryLength: integer(0, 60) * 5,
    secondaryAngle: integer(-60, 60),
    secondaryBothSides: integer(0, 1) === 1,
    sectorDepth: integer(0, 85),
    edgeNotches: integer(0, 60),
  };
};

type Point = [number, number];

const centerOutline = (center: CrystalCenterConfig, radius: number): Point[] => {
  const hub: HubConfig = { ...center, id: 'crystal-center', enabled: true };
  const rotation = center.rotationOffset * Math.PI / 180;
  const cosine = Math.cos(rotation), sine = Math.sin(rotation);
  return getHubOutlinePoints(hub, radius, 128).map(({ x, y }) => [
    x * cosine - y * sine,
    x * sine + y * cosine,
  ]);
};

const radialBoundary = (outline: Point[], angle: number): number => {
  const dx = Math.cos(angle), dy = Math.sin(angle);
  let nearest = Infinity;
  for (let index = 0; index < outline.length; index++) {
    const [x, y] = outline[index];
    const [nextX, nextY] = outline[(index + 1) % outline.length];
    const sx = nextX - x, sy = nextY - y;
    const denominator = dx * sy - dy * sx;
    if (Math.abs(denominator) < 1e-10) continue;
    const distance = (x * sy - y * sx) / denominator;
    const segment = (x * dy - y * dx) / denominator;
    if (distance >= 0 && segment >= -1e-9 && segment <= 1 + 1e-9) nearest = Math.min(nearest, distance);
  }
  if (!Number.isFinite(nearest)) throw new Error('Unable to find the crystal center boundary');
  return nearest;
};

const combineCrystalPolygons = (outlines: Point[][], hole?: Point[]): Point[][] => {
  const scale = 100000;
  const asPath = (polygon: Point[]) => {
    const path = polygon.map(([x, y]) => ({ X: Math.round(x * scale), Y: Math.round(y * scale) }));
    if (!ClipperLib.Clipper.Orientation(path)) path.reverse();
    return path;
  };
  const clipper = new ClipperLib.Clipper();
  const solution = new ClipperLib.PolyTree();
  if (!clipper.AddPaths(outlines.map(asPath), ClipperLib.PolyType.ptSubject, true)
    || (hole && !clipper.AddPath(asPath(hole), ClipperLib.PolyType.ptClip, true))
    || !clipper.Execute(hole ? ClipperLib.ClipType.ctDifference : ClipperLib.ClipType.ctUnion, solution,
      ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero)) {
    throw new Error('Unable to combine crystal center and arms');
  }
  const polygons = ClipperLib.JS.PolyTreeToExPolygons(solution);
  if (polygons.length !== 1) throw new Error('Crystal center and arms are not connected');
  return [polygons[0].outer, ...polygons[0].holes]
    .map(contour => contour.map(({ X, Y }) => [X / scale, Y / scale]));
};

const tipPoints = (from: Point, to: Point, direction: Point, length: number, rounded: boolean, before?: Point, after?: Point): Point[] => {
  if (!rounded) return [from, to];
  const projection = (tip: Point, adjacent: Point) =>
    (tip[0] - adjacent[0]) * direction[0] + (tip[1] - adjacent[1]) * direction[1];
  const available = Math.min(length, before ? projection(from, before) : length, after ? projection(to, after) : length);
  if (available <= 1e-8) return [from, to];
  const depth = Math.min(Math.hypot(to[0] - from[0], to[1] - from[1]) / 2, available * 0.45);
  const retreat = (tip: Point, adjacent?: Point): Point => adjacent
    ? [tip[0] + (adjacent[0] - tip[0]) * depth / projection(tip, adjacent),
      tip[1] + (adjacent[1] - tip[1]) * depth / projection(tip, adjacent)]
    : [tip[0] - direction[0] * depth, tip[1] - direction[1] * depth];
  const start = retreat(from, before);
  const end = retreat(to, after);
  const centerX = (start[0] + end[0]) / 2;
  const centerY = (start[1] + end[1]) / 2;
  const halfX = (start[0] - end[0]) / 2;
  const halfY = (start[1] - end[1]) / 2;
  return Array.from({ length: 9 }, (_, i) => {
    const angle = Math.PI * i / 8;
    return [
      centerX + halfX * Math.cos(angle) + direction[0] * depth * Math.sin(angle),
      centerY + halfY * Math.cos(angle) + direction[1] * depth * Math.sin(angle),
    ];
  });
};

// Reserve some clearance at 100% so longer settings can grow toward the safe limit.
const lengthLimitFraction = (percent: number): number =>
  percent <= 100 ? 0.75 * percent / 100 : 0.75 + 0.25 * (percent - 100) / 200;

export const createCrystalContours = (crystal: CrystalConfig, globalBoldness = 0): Point[][] => {
  validateCrystalConfig(crystal);
  const radius = crystal.radius;
  const boldness = Math.max(0, globalBoldness);
  const armCount = crystal.armCount ?? 6;
  const armAngle = 2 * Math.PI / armCount;
  const width = Math.max(crystal.minWidth, crystal.branchWidth ?? crystal.minWidth) + boldness;
  const secondaryWidth = Math.max(crystal.minWidth, crystal.secondaryWidth ?? crystal.branchWidth ?? crystal.minWidth) + boldness;
  const roundedTips = crystal.roundedTips ?? false;
  const secondaryEnabled = crystal.secondaryEnabled ?? crystal.preset === 'fern';
  const stemWidth = Math.max(crystal.minWidth, crystal.armWidth ?? radius * 0.055) + boldness;
  const legacyRoot = Math.max(radius * (crystal.centerSize ?? 17) / 100, width * 2, stemWidth / (2 * Math.tan(armAngle / 2)) * 1.02);
  const separateCenter = crystal.center !== undefined || crystal.armInnerRadius !== undefined || crystal.armConnection === 'limit'
    || (crystal.branchAngle !== undefined && crystal.branchAngle !== 60)
    || (crystal.branchLength !== undefined && crystal.branchLength !== 100);
  const legacyCenter: Point[] = [];
  for (let arm = 0; arm < armCount; arm++) {
    const angle = arm * armAngle;
    for (const y of [-stemWidth / 2, stemWidth / 2]) {
      legacyCenter.push([legacyRoot * Math.cos(angle) - y * Math.sin(angle), legacyRoot * Math.sin(angle) + y * Math.cos(angle)]);
    }
  }
  const center = crystal.center;
  const centerPoints = center
    ? centerOutline(center, center.outerRadius + (center.hollow ? 0 : boldness / 2))
    : legacyCenter;
  const centerInnerRadius = center?.hollow ? center.outerRadius - center.wallThickness - boldness : 0;
  const centerHole = center && centerInnerRadius > 0.0001 ? centerOutline(center, centerInnerRadius) : undefined;
  const centerLimit = crystal.armConnection === 'limit'
    ? Math.max(0, Math.min(...Array.from({ length: armCount }, (_, arm) => radialBoundary(centerPoints, arm * armAngle))) - 0.0001)
    : Infinity;
  const root = separateCenter
    ? Math.max(0, Math.min(crystal.armInnerRadius ?? legacyRoot, centerLimit, radius - 0.1))
    : legacyRoot;
  const tipWidth = Math.max(width, stemWidth * 0.6);
  const stemHalf = (x: number) => (stemWidth + (tipWidth - stemWidth) * Math.max(0, Math.min(1, (x - root) / (radius - root)))) / 2;
  const start = Math.max(root + width * 1.3, radius * 0.3);
  const end = radius - Math.max(width * 2, radius * 0.18);
  const span = Math.max(0, end - start);
  const primaryAngle = (crystal.branchAngle ?? 60) * Math.PI / 180;
  const primaryLength = crystal.branchLength ?? 100;
  const legacyAngle = (crystal.branchAngle ?? 60) === 60;
  const axisX = legacyAngle ? 0.5 : Math.cos(primaryAngle);
  const axisY = legacyAngle ? Math.sqrt(3) / 2 : Math.sin(primaryAngle);
  const branchSpacing = crystal.branchAngle === undefined || crystal.branchAngle === 60
    ? width * 1.9
    : Math.max(width * 1.9, width * 1.175 / axisY * 1.02);
  const count = end < start ? 0 : Math.min(crystal.branchCount, Math.floor(span / branchSpacing) + 1);
  const random = createSeededRandom(crystal.seed);
  const points: Point[] = [];
  const offshootPolygons: Point[][] = [];
  const armPolygons: Point[][] = [];

  if (crystal.preset === 'plate') {
    const plateRadius = radius + boldness / 2;
    const sectorDepth = (crystal.sectorDepth ?? 0) / 100;
    const notchDepth = (crystal.edgeNotches ?? 0) / 100;
    if (sectorDepth === 0 && notchDepth === 0) {
      const plate: Point[] = Array.from({ length: armCount }, (_, index) => {
        const angle = index * armAngle;
        return [Math.cos(angle) * plateRadius, Math.sin(angle) * plateRadius];
      });
      return center ? combineCrystalPolygons([plate, centerPoints], centerHole) : [plate];
    }
    const plateCenter = Math.min(root, plateRadius * 0.9);
    const halfAngle = armAngle / 2;
    const tipAngle = Math.min(halfAngle * 0.35, Math.atan2(stemWidth / 2, plateRadius));
    const spacing = (halfAngle - tipAngle) / (crystal.branchCount + 1);
    const notchHalfWidth = Math.max(spacing * 0.06, spacing * 0.42 - width / (2 * plateRadius));
    for (let arm = 0; arm < armCount; arm++) {
      const baseAngle = arm * armAngle;
      const addPoint = (angle: number, notch: number, variation: number) => {
        const boundary = plateRadius * Math.cos(halfAngle) / Math.cos(angle - halfAngle);
        const sector = Math.sin(Math.PI * angle / armAngle);
        const r = Math.max(plateCenter, boundary - (boundary - plateCenter) * Math.min(0.95, sectorDepth * sector + notch * variation));
        points.push([r * Math.cos(baseAngle + angle), r * Math.sin(baseAngle + angle)]);
      };
      addPoint(0, 0, 1);
      addPoint(tipAngle, 0, 1);
      for (let side = 0; side < 2; side++) {
        for (let index = 0; index < crystal.branchCount; index++) {
          const localIndex = side === 0 ? index : crystal.branchCount - index - 1;
          const centerAngle = tipAngle + spacing * (localIndex + 1);
          const angle = side === 0 ? centerAngle : armAngle - centerAngle;
          const position = (localIndex + 1) / (crystal.branchCount + 1);
          const zone = crystal.growthZone === 'inner' ? 0.55 + position * 0.7
            : crystal.growthZone === 'outer' ? 1.25 - position * 0.7 : 1;
          addPoint(angle - notchHalfWidth, 0, 1);
          addPoint(angle, notchDepth * zone, 1 + (random() * 2 - 1) * crystal.variation / 100);
          addPoint(angle + notchHalfWidth, 0, 1);
        }
        if (side === 0) addPoint(halfAngle, 0, 1);
      }
      addPoint(armAngle - tipAngle, 0, 1);
    }
    return center ? combineCrystalPolygons([points, centerPoints], centerHole) : [points];
  }

  const sectorSlope = Math.tan(armAngle / 2) * (0.43 / Math.tan(Math.PI / 6));
  for (let arm = 0; arm < armCount; arm++) {
    const upper: Point[] = [[root, stemHalf(root)]];
    const lower: Point[] = [[root, -stemHalf(root)]];
    for (let index = 0; index < count; index++) {
      const position = count === 1 ? 0.5 : index / (count - 1);
      const x = count === 1 ? (start + end) / 2 : start + span * position;
      const half = stemHalf(x);
      const zone = crystal.growthZone === 'inner' ? 1.25 - position * 0.7
        : crystal.growthZone === 'outer' ? 0.55 + position * 0.7 : 1;
      const growthFactor = crystal.growthZone === 'inner' ? 1.65 - position * 1.3
        : crystal.growthZone === 'outer' ? 0.35 + position * 1.3 : 1;
      const branchWidth = Math.max(width, width * (0.8 + zone * 0.3));
      const baseHalfWidth = branchWidth / (2 * axisY) * 1.02;
      const sectorDenominator = axisY - sectorSlope * axisX;
      const maximum = Math.max(0, Math.min(
        sectorDenominator > 1e-8 ? (sectorSlope * x - half - branchWidth * 0.5) / sectorDenominator : Infinity,
        (radius - x - branchWidth) / axisX,
      ));
      const baseLength = Math.min(maximum, radius * (crystal.preset === 'fern' ? 0.35 : 0.27)) * growthFactor;
      for (const [side, target] of [[1, upper], [-1, lower]] as const) {
        const variation = 1 + (random() * 2 - 1) * crystal.variation / 100;
        const variedLength = baseLength * variation;
        const length = Math.min(maximum, primaryLength === 100 ? variedLength : variedLength * primaryLength / 100);
        if (length <= branchWidth * 0.4) continue;
        const tipX = x + length * axisX;
        const tipY = half + (legacyAngle ? length * Math.sqrt(3) / 2 : length * axisY);
        const outerX = tipX + branchWidth * axisY / 2;
        const outerY = tipY - branchWidth * axisX / 2;
        const baseX = x + baseHalfWidth;
        const baseY = stemHalf(baseX);
        const innerBaseX = x - baseHalfWidth;
        const innerBaseY = stemHalf(innerBaseX);
        const innerTipX = tipX - branchWidth * axisY / 2;
        const innerTipY = tipY + branchWidth * axisX / 2;
        if (secondaryEnabled && crystal.secondaryBothSides) {
          const normalX = axisY, normalY = -axisX;
          const stemSlope = (tipWidth - stemWidth) / (2 * (radius - root));
          const distanceToStem = (px: number, py: number) =>
            (py - stemHalf(px)) / (axisY - stemSlope * axisX);
          const innerLength = distanceToStem(innerTipX, innerTipY);
          const outerLength = distanceToStem(outerX, outerY);
          const branchSpan = Math.min(innerLength, outerLength);
          const radians = (crystal.secondaryAngle ?? 0) * Math.PI / 180;
          const cosine = Math.cos(radians), sine = Math.sin(radians);
          const outerDirection: Point = [normalX * cosine + axisX * sine, normalY * cosine + axisY * sine];
          const innerDirection: Point = [-normalX * cosine + axisX * sine, -normalY * cosine + axisY * sine];
          const halfAlong = secondaryWidth / (2 * cosine);
          const available = Math.max(0, branchSpan - 2 * halfAlong);
          const offshootCount = Math.min(crystal.secondaryCount ?? 2, Math.floor(available / (2 * halfAlong * 1.05)) + 1);
          const minSpacing = offshootCount > 1 ? 2 * halfAlong * 1.05 : 0;
          const maxSpacing = offshootCount > 1 ? available / (offshootCount - 1) : 0;
          const spacing = Math.max(minSpacing, Math.min(maxSpacing, branchSpan * 40 / (crystal.secondaryDensity ?? 100)));
          const lengthPercent = crystal.secondaryLength ?? 100;
          const requestedLength = length * 0.38 * lengthPercent / 100;
          let nearestInner: Point | undefined;
          let nearestOuter: Point | undefined;
          for (let i = 0; i < offshootCount; i++) {
            const distance = branchSpan / 2 + (i - (offshootCount - 1) / 2) * spacing;
            const point = (normalSide: number, along: number): Point => [
              tipX - axisX * along + normalSide * normalX * branchWidth / 2,
              tipY - axisY * along + normalSide * normalY * branchWidth / 2,
            ];
            const innerLow = point(-1, distance + halfAlong);
            const innerHigh = point(-1, distance - halfAlong);
            const outerHigh = point(1, distance - halfAlong);
            const outerLow = point(1, distance + halfAlong);
            const travel = requestedLength;
            if (travel <= 1e-5) continue;
            if (!nearestInner) {
              nearestInner = innerHigh;
              nearestOuter = outerHigh;
            }
            const move = (p: Point, v: Point): Point => [p[0] + v[0] * travel, p[1] + v[1] * travel];
            const overlap = Math.min(branchWidth * 0.1, 0.1);
            const inward = (p: Point, sign: number): Point => [p[0] + normalX * overlap * sign, p[1] + normalY * overlap * sign];
            const angle = arm * armAngle;
            const rotate = ([px, py]: Point): Point => [px * Math.cos(angle) - side * py * Math.sin(angle), px * Math.sin(angle) + side * py * Math.cos(angle)];
            offshootPolygons.push(
              [inward(innerLow, 1), ...tipPoints(move(innerLow, innerDirection), move(innerHigh, innerDirection), innerDirection, travel, roundedTips), inward(innerHigh, 1)].map(rotate),
              [inward(outerHigh, -1), ...tipPoints(move(outerHigh, outerDirection), move(outerLow, outerDirection), outerDirection, travel, roundedTips), inward(outerLow, -1)].map(rotate),
            );
          }
          const add = (point: Point) => target.push([point[0], side * point[1]]);
          const innerBase: Point = [innerTipX - axisX * innerLength, innerTipY - axisY * innerLength];
          const outerBase: Point = [outerX - axisX * outerLength, outerY - axisY * outerLength];
          add(innerBase);
          tipPoints([innerTipX, innerTipY], [outerX, outerY], [axisX, axisY], length, roundedTips,
            nearestInner ?? innerBase, nearestOuter ?? outerBase).forEach(add);
          add(outerBase);
          continue;
        }
        target.push([innerBaseX, side * innerBaseY]);
        if (secondaryEnabled) {
          // Keep the offshoots inside the gap to the next primary branch.
          const gap = count > 1
            ? span / (count - 1) - 2 * width * 1.175 / (2 * axisY) * 1.02
            : radius - x;
          const lengthPercent = crystal.secondaryLength ?? 100;
          const extension = Math.min(gap * 0.65, length * 0.38) * lengthPercent / 100;
          const edgeHeight = outerY - baseY;
          const angleSlope = Math.tan((crystal.secondaryAngle ?? 0) * Math.PI / 180);
          const edgeWidth = secondaryWidth * Math.hypot(1, angleSlope);
          const offshootCount = Math.min(crystal.secondaryCount ?? 2, Math.max(0, Math.floor(edgeHeight / (edgeWidth * 1.5))));
          const minimumSpacing = offshootCount > 1 ? edgeWidth * 1.05 / edgeHeight : 0;
          const maximumSpacing = offshootCount > 1 ? (0.95 - edgeWidth / edgeHeight) / (offshootCount - 1) : 0;
          const spacing = Math.max(minimumSpacing, Math.min(maximumSpacing, 40 / (crystal.secondaryDensity ?? 100)));
          const offshoots = Array.from({ length: offshootCount }, (_, index) =>
            0.5 + (index - (offshootCount - 1) / 2) * spacing
          );
          const tipIndex = target.length;
          target.push([innerTipX, side * innerTipY], [outerX, side * outerY]);
          const spacingLimit = offshootCount > 1 && angleSlope !== 0
            ? Math.max(0, spacing * edgeHeight - edgeWidth) * 0.45 / Math.abs(angleSlope)
            : Infinity;
          for (const position of offshoots) {
            if (angleSlope >= edgeHeight / (outerX - baseX)) continue;
            const halfT = edgeWidth / (2 * edgeHeight);
            const topT = position - halfT;
            const bottomT = position + halfT;
            const topX = outerX + (baseX - outerX) * topT;
            const bottomX = outerX + (baseX - outerX) * bottomT;
            const topY = outerY + (baseY - outerY) * topT;
            const bottomY = outerY + (baseY - outerY) * bottomT;
            const sectorLimit = angleSlope > sectorSlope
              ? Math.max(0, (sectorSlope * topX - topY) / (angleSlope - sectorSlope))
              : Infinity;
            const stemLimit = angleSlope < 0 ? Math.max(0, bottomY - Math.max(stemWidth, tipWidth) / 2 - secondaryWidth * 0.05) / -angleSlope : Infinity;
            const available = Math.max(0, Math.min(bottomX + gap * 0.7 - topX, radius - secondaryWidth / 2 - topX, sectorLimit, stemLimit, spacingLimit));
            const travel = Math.min(Math.max(0, extension), available * lengthLimitFraction(lengthPercent));
            if (travel <= 1e-5) continue;
            const endX = topX + travel;
            const rise = (endX - topX) * angleSlope;
            const directionLength = Math.hypot(1, angleSlope);
            target.push(
              [topX, side * topY],
              ...tipPoints(
                [endX, side * (topY + rise)],
                [endX, side * (bottomY + rise)],
                [1 / directionLength, side * angleSlope / directionLength],
                travel * directionLength,
                roundedTips,
              ),
              [bottomX, side * bottomY],
            );
          }
          if (roundedTips) {
            const from = target[tipIndex], to = target[tipIndex + 1];
            target.splice(tipIndex, 2, ...tipPoints(from, to, [axisX, side * axisY], length, true,
              target[tipIndex - 1], target[tipIndex + 2] ?? [baseX, side * baseY]));
          }
        } else {
          target.push(...tipPoints([innerTipX, side * innerTipY], [outerX, side * outerY], [axisX, side * axisY], length, roundedTips,
            target[target.length - 1], [baseX, side * baseY]));
        }
        target.push([baseX, side * baseY]);
      }
    }
    const armTip = tipPoints([radius, -tipWidth / 2], [radius, tipWidth / 2], [1, 0], radius - root, roundedTips,
      lower[lower.length - 1], upper[upper.length - 1]);
    const angle = arm * armAngle;
    const cosine = Math.cos(angle);
    const sine = Math.sin(angle);
    const rotate = ([x, y]: Point): Point => [x * cosine - y * sine, x * sine + y * cosine];
    const armOutline = [...lower, ...armTip, ...upper.reverse()].map(rotate);
    points.push(...armOutline);
    if (separateCenter) {
      armPolygons.push(armOutline);
      const overlapX = Math.min(radius, root + 0.01);
      const connectorHalfWidth = Math.min(stemWidth / 2, stemHalf(overlapX));
      const connector: Point[] = [
        [0, -connectorHalfWidth], [overlapX, -connectorHalfWidth],
        [overlapX, connectorHalfWidth], [0, connectorHalfWidth],
      ];
      armPolygons.push(connector.map(rotate));
    }
  }
  if (separateCenter) return combineCrystalPolygons([centerPoints, ...armPolygons, ...offshootPolygons], centerHole);
  if (!offshootPolygons.length) return [points];
  // Integer coordinates keep coincident branch intersections stable to 0.00001 mm.
  const scale = 100000;
  const paths = [points, ...offshootPolygons].map(polygon => {
    const path = polygon.map(([x, y]) => ({ X: Math.round(x * scale), Y: Math.round(y * scale) }));
    if (!ClipperLib.Clipper.Orientation(path)) path.reverse();
    return path;
  });
  const clipper = new ClipperLib.Clipper();
  const solution = new ClipperLib.PolyTree();
  if (!clipper.AddPaths(paths, ClipperLib.PolyType.ptSubject, true)
    || !clipper.Execute(ClipperLib.ClipType.ctUnion, solution,
      ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero)) {
    throw new Error('Unable to merge crystal offshoots');
  }
  const polygons = ClipperLib.JS.PolyTreeToExPolygons(solution);
  if (polygons.length !== 1) throw new Error('Crystal offshoot union did not produce one connected outline');
  return [polygons[0].outer, ...polygons[0].holes]
    .map(contour => contour.map(({ X, Y }) => [X / scale, Y / scale]));
};

export const createCrystalOutline = (crystal: CrystalConfig, globalBoldness = 0): Point[] =>
  createCrystalContours(crystal, globalBoldness)[0];

export const createCrystalShape = (crystal: CrystalConfig, globalBoldness = 0): THREE.Shape => {
  const [points, ...holes] = createCrystalContours(crystal, globalBoldness);
  const simplified = simplifyStraightSegments([...points, points[0]].map(([x, y]) => new THREE.Vector2(x, y)));
  const shape = new THREE.Shape();
  simplified.forEach(({ x, y }, index) => {
    if (index === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  });
  shape.closePath();
  holes.forEach(hole => {
    const path = new THREE.Path();
    const simplifiedHole = simplifyStraightSegments([...hole, hole[0]].map(([x, y]) => new THREE.Vector2(x, y)));
    simplifiedHole.forEach(({ x, y }, index) => {
      if (index === 0) path.moveTo(x, y);
      else path.lineTo(x, y);
    });
    path.closePath();
    shape.holes.push(path);
  });
  return shape;
};
