import { Shape } from 'three';
import type { TextGroupConfig } from '../types';

/** Builds the filled outline of a mirrored, capped underline without touching holes. */
export function createCappedUnderline(group: TextGroupConfig, halfWidth: number, thickness: number): Shape {
  const { underline } = group;
  const startX = group.textX + underline.startXOffset;
  const endX = startX + underline.length;
  const centerY = group.mirrorOffset / 2 + underline.yOffset;
  const top = Math.abs(centerY);
  const outerTop = top + halfWidth;
  const outerBottom = -outerTop;
  const innerTop = top - halfWidth;
  const innerBottom = -innerTop;
  const capOuterX = endX + underline.capWidth;
  const capInnerX = Math.max(endX, capOuterX - (thickness * 1.5));
  const shape = new Shape();

  shape.moveTo(startX, outerTop);
  shape.lineTo(endX, outerTop);
  if (underline.capType === 'round') {
    shape.absellipse(endX, 0, Math.max(0.001, underline.capWidth), outerTop,
      Math.PI / 2, -Math.PI / 2, true);
  } else if (underline.capType === 'square') {
    shape.lineTo(capOuterX, outerTop);
    shape.lineTo(capOuterX, outerBottom);
    shape.lineTo(endX, outerBottom);
  } else {
    shape.lineTo(capOuterX, 0);
    shape.lineTo(endX, outerBottom);
  }
  shape.lineTo(startX, outerBottom);

  const hasInner = innerTop > 0.0001 && (
    underline.length > 0.0001
    || (underline.capType !== 'round' && capInnerX > startX + 0.0001)
    || (underline.capType === 'round' && underline.capWidth > halfWidth + 0.0001)
  );
  if (hasInner) {
    shape.lineTo(startX, innerBottom);
    shape.lineTo(endX, innerBottom);
    if (underline.capType === 'round') {
      shape.absellipse(endX, 0, Math.max(0.001, underline.capWidth - halfWidth), innerTop,
        -Math.PI / 2, Math.PI / 2, false);
    } else if (underline.capType === 'square' && capInnerX > endX + 0.0001) {
      shape.lineTo(capInnerX, innerBottom);
      shape.lineTo(capInnerX, innerTop);
      shape.lineTo(endX, innerTop);
    } else if (underline.capType === 'chevron' && capInnerX > endX + 0.0001) {
      shape.lineTo(capInnerX, 0);
      shape.lineTo(endX, innerTop);
    } else {
      shape.lineTo(endX, innerTop);
    }
    shape.lineTo(startX, innerTop);
  }
  shape.closePath();
  return shape;
}
