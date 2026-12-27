import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { ConnectionLayer } from '../../src/scene/connectionLayer.ts';
import type { IOSlot } from '../../src/replay/types.ts';
import { entity, wall } from './sceneFixtures.ts';

function slot(index: number, connectedEntity: string, connectedToSlot: number): IOSlot {
  return {
    slot: index, niceName: null, rawType: 3, connectedId: connectedEntity.split(':')[0], connectedEntity, connectedToSlot,
    inUse: true, colour: 4, thickness: 0.05, origin: [0, 0, 0], points: [[1, 2, 3, 99]],
  };
}

test('the connection layer lists registry links and their endpoint geometry', () => {
  const group = new THREE.Group();
  const layer = new ConnectionLayer(group);
  const source = entity('1:0', wall, [1, 0, 0]);
  source.components.io = { inputs: [], outputs: [slot(0, '2:0', 1)] };
  const target = entity('2:0', wall, [4, 0, 0]);

  layer.add(source.entity, source);
  layer.add(target.entity, target);
  layer.rebuild();

  assert.equal(layer.connections.length, 1);
  assert.deepEqual([...layer.endpoints].sort(), ['1:0', '2:0']);
  assert.equal(layer.has('1:0'), true);

  layer.lay(new Map(), new Map(), () => false);
  assert.equal(layer.geometry.get(layer.connections[0].key), 'unavailable');

  layer.lay(new Map([
    ['1:0', new THREE.Matrix4()],
    ['2:0', new THREE.Matrix4()],
  ]), new Map(), () => false);
  assert.equal(layer.geometry.get(layer.connections[0].key), 'derived-entity-endpoints');

  const pose = { matrix: new THREE.Matrix4(), rotationKnown: true, spaceUnverified: false, composed: false };
  layer.lay(new Map([['1:0', new THREE.Matrix4()]]), new Map([['2:0', pose]]), key => key === '2:0');
  assert.equal(layer.geometry.get(layer.connections[0].key), 'unavailable', 'a row with a visual does not fall back to its pose');
  layer.lay(new Map([['1:0', new THREE.Matrix4()]]), new Map([['2:0', pose]]), () => false);
  assert.equal(layer.geometry.get(layer.connections[0].key), 'derived-entity-endpoints', 'a row with no visual uses its pose');

  const ends = layer.endpoints, places = new Map([['1:0', new THREE.Matrix4()], ['2:0', new THREE.Matrix4()]]);
  layer.relay(false, new Set(['1:0']), ends, places, new Map(), () => true);
  assert.equal(layer.geometry.get(layer.connections[0].key), 'derived-entity-endpoints', 'hidden lines are laid when somebody asks');
  const line = group.children[0] as THREE.LineSegments, end = (): number => line.geometry.getAttribute('position').getX(1);
  places.get('2:0')!.setPosition(7, 0, 0);
  layer.relay(false, new Set(['2:0']), ends, places, new Map(), () => true);
  assert.equal(end(), 0);
  layer.setEnabled(true);
  assert.equal(end(), 7, 'lines that come on are where the entities are now');
  places.get('2:0')!.setPosition(8, 0, 0);
  layer.relay(false, new Set(['2:0']), ends, places, new Map(), () => true);
  assert.equal(end(), 8, 'visible lines follow at once');

  layer.remove('1:0');
  layer.rebuild();
  assert.equal(layer.connections.length, 0);
  layer.dispose(group);
});
