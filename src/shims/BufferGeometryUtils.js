// Vite aliases 'three/examples/jsm/utils/BufferGeometryUtils' to this file.
// three's mergeVertices keys its hash lookup on a plain object, which throws
// "RangeError: Too many properties to enumerate" once a mesh has millions of unique
// vertices. This version uses a Map and a typed index buffer instead.
import { BufferAttribute } from 'three';
import * as original from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export * from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const GETTERS = ['getX', 'getY', 'getZ', 'getW'];
const SETTERS = ['setX', 'setY', 'setZ', 'setW'];

export function mergeVertices(geometry, tolerance = 1e-4) {
  const attributeNames = Object.keys(geometry.attributes);
  if (attributeNames.some((name) => geometry.morphAttributes[name])) {
    return original.mergeVertices(geometry, tolerance);
  }

  tolerance = Math.max(tolerance, Number.EPSILON);
  const hashToIndex = new Map();
  const indices = geometry.getIndex();
  const positions = geometry.getAttribute('position');
  const vertexCount = indices ? indices.count : positions.count;

  const attributes = attributeNames.map((name) => geometry.getAttribute(name));
  const tmpAttributes = attributes.map((attr) =>
    new BufferAttribute(new attr.array.constructor(attr.count * attr.itemSize), attr.itemSize, attr.normalized)
  );
  const newIndices = new Uint32Array(vertexCount);

  const hashMultiplier = Math.pow(10, Math.log10(1 / tolerance));
  const hashAdditive = tolerance * 0.5 * hashMultiplier;
  let nextIndex = 0;

  for (let i = 0; i < vertexCount; i++) {
    const index = indices ? indices.getX(i) : i;

    let hash = '';
    for (let j = 0; j < attributes.length; j++) {
      const attribute = attributes[j];
      for (let k = 0; k < attribute.itemSize; k++) {
        hash += `${~~(attribute[GETTERS[k]](index) * hashMultiplier + hashAdditive)},`;
      }
    }

    const existing = hashToIndex.get(hash);
    if (existing !== undefined) {
      newIndices[i] = existing;
      continue;
    }

    for (let j = 0; j < attributes.length; j++) {
      const attribute = attributes[j];
      for (let k = 0; k < attribute.itemSize; k++) {
        tmpAttributes[j][SETTERS[k]](nextIndex, attribute[GETTERS[k]](index));
      }
    }
    hashToIndex.set(hash, nextIndex);
    newIndices[i] = nextIndex;
    nextIndex++;
  }

  const result = geometry.clone();
  attributeNames.forEach((name, j) => {
    const tmp = tmpAttributes[j];
    result.setAttribute(
      name,
      new BufferAttribute(tmp.array.slice(0, nextIndex * tmp.itemSize), tmp.itemSize, tmp.normalized)
    );
  });
  result.setIndex(new BufferAttribute(newIndices, 1));
  return result;
}
