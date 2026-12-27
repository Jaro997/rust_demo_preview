import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { compareBlended, compareOpaque, contentOrder, setDrawOrder } from '../../src/scene/drawOrder.ts';

type Item = Parameters<typeof compareOpaque>[0];
let id = 0;

/** A material and geometry created in the given order, as a load would do it. */
function item(content: string, material: THREE.Material, z = 0, renderOrder = 0): Item & { content: string } {
  const geometry = new THREE.BufferGeometry();
  setDrawOrder(geometry, content);
  return { content, groupOrder: 0, renderOrder, z, id: id++, material, geometry: geometry as THREE.RenderItem['geometry'] };
}

function material(content: string): THREE.Material {
  const made = new THREE.MeshBasicMaterial();
  setDrawOrder(made, content);
  return made;
}

test('the draw order does not depend on the order of loading', () => {
  const names = ['wall', 'floor', 'door', 'roof', 'box'];
  for (const compare of [compareOpaque, compareBlended]) {
    const drawn = [names, [...names].reverse()].map(loaded => {
      const materials = new Map(loaded.map(name => [name.length, material(`m${name.length}`)]));
      return loaded.map(name => item(name, materials.get(name.length)!)).sort(compare).map(entry => entry.content);
    });
    assert.deepEqual(drawn[0], drawn[1]);
  }
});

test('the render order and the depth come before the content', () => {
  const shared = material('m');
  const list = [item('late', shared, 0, 1), item('far', shared, 5), item('near', shared, 1)];
  assert.deepEqual([...list].sort(compareOpaque).map(entry => entry.content), ['near', 'far', 'late']);
  assert.deepEqual([...list].sort(compareBlended).map(entry => entry.content), ['far', 'near', 'late']);
});

test('equal text gives equal numbers', () => {
  assert.equal(contentOrder('models/wall.glb#0'), contentOrder('models/wall.glb#0'));
  assert.notEqual(contentOrder('models/wall.glb#0'), contentOrder('models/wall.glb#1'));
});

test('materials with the same shader draw one after the other', () => {
  const cut = (content: string): THREE.Material => Object.assign(material(content), { alphaTest: 0.5 });
  const list = ['a', 'b', 'c', 'd', 'e', 'f'].map((name, index) => item(name, index % 2 ? cut(name) : material(name)));
  const kinds = [...list].sort(compareOpaque).map(entry => entry.material.alphaTest > 0);
  assert.equal(kinds.filter((kind, index) => index > 0 && kind !== kinds[index - 1]).length, 1);
});

test('a texture that arrives later does not move a material', () => {
  const late = new THREE.MeshStandardMaterial();
  const list = [item('a', late), item('b', material('b')), item('c', new THREE.MeshStandardMaterial({ alphaTest: 0.5 }))];
  const before = [...list].sort(compareOpaque).map(entry => entry.content);
  late.map = new THREE.Texture();
  assert.deepEqual([...list].sort(compareOpaque).map(entry => entry.content), before);
});
