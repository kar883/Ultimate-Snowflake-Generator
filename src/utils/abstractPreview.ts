import type { SnowflakeConfig } from '../types';

type AbstractPreviewConfig = Pick<
  SnowflakeConfig,
  'globalStrokeWeight'
>;

export function getAbstractPreviewOutline(
  thickness: number,
  config: AbstractPreviewConfig,
): { profileThickness: number; outlineStrokeWidth: number } {
  const globalStrokeWeight = Math.max(0, config.globalStrokeWeight || 0);

  return {
    profileThickness: thickness + globalStrokeWeight,
    outlineStrokeWidth: globalStrokeWeight,
  };
}
