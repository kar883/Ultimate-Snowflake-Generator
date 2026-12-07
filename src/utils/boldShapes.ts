import * as THREE from 'three';
import ClipperLib from 'clipper-lib';

export function offsetBoldShapes(shapes: THREE.Shape[], strokeWidth: number, curveSegments: number): THREE.Shape[] {
  if (strokeWidth <= 0.1) return shapes;
  const scale = 100000;
  return shapes.flatMap(shape => {
    const points = shape.extractPoints(curveSegments);
    const paths = [points.shape, ...points.holes].map((contour, index) => {
      const path = contour.map(point => ({ X: Math.round(point.x * scale), Y: Math.round(point.y * scale) }));
      if (ClipperLib.Clipper.Orientation(path) !== (index === 0)) path.reverse();
      return path;
    }).filter(path => path.length >= 3);
    if (!paths.length) throw new Error('Cannot apply boldness to an empty shape');
    const offset = new ClipperLib.ClipperOffset();
    offset.AddPaths(paths, ClipperLib.JoinType.jtRound, ClipperLib.EndType.etClosedPolygon);
    const result = new ClipperLib.PolyTree();
    offset.Execute(result, strokeWidth * scale / 2);
    const polygons = ClipperLib.JS.PolyTreeToExPolygons(result);
    if (!polygons.length) throw new Error('Unable to apply text boldness');
    return polygons.map(polygon => {
      const toPoints = (path: typeof polygon.outer) => path.map(({ X, Y }) => new THREE.Vector2(X / scale, Y / scale));
      const boldShape = new THREE.Shape(toPoints(polygon.outer));
      boldShape.holes = polygon.holes.map(hole => new THREE.Path(toPoints(hole)));
      return boldShape;
    });
  });
}
