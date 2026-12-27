import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import type { BoneRows } from '../../src/scene/players/boneRows.ts';
import { Crowd, type Kind, type Seat } from '../../src/scene/players/crowd.ts';
import type { Painter } from '../../src/scene/players/painter.ts';
import { emptyMerged } from '../../src/scene/players/pieces.ts';

const gl = new Proxy({ UNSIGNED_INT: 1, createBuffer: () => ({}) } as Record<string, unknown>, { get: (known, name: string) => known[name] ?? (() => null) });
const renderer = { getContext: () => gl } as unknown as THREE.WebGLRenderer;
const painter = { picture: () => new THREE.WebGLRenderTarget(1, 1, { count: 3 }) } as unknown as Painter;
const bones = { texture: new THREE.DataTexture() } as unknown as BoneRows;

test('a player gets a seat with room for all its vertices, also when the free ones lie in pieces', () => {
  const crowd = new Crowd(renderer, painter, bones);
  const kind: Kind = { side: 1, across: 2, vertices: 100, corners: 300 };
  const sit = (vertices: number): Seat => crowd.reserve(kind, vertices, vertices * 3);
  // Two groups with 60 free vertices each, in parts of 30.
  const seats = [30, 40, 30, 30, 40, 30].map(sit);
  assert.equal(new Set(seats.map(({ group }) => group)).size, 2);
  for (const i of [0, 2, 3, 5]) crowd.leave(seats[i]);
  const large = sit(50);
  assert.ok(!seats.some(({ group }) => group === large.group), 'it needs a group of its own');
  assert.equal(sit(30).group, seats[0].group, 'a small one still fits');
});

test('a seat is free again after its player has left', () => {
  const crowd = new Crowd(renderer, painter, bones);
  const kind: Kind = { side: 1, across: 1, vertices: 10, corners: 30 };
  const seat = crowd.reserve(kind, 10, 30);
  const member = crowd.join(seat, { geometry: emptyMerged(), fine: 0, coarse: 0 });
  assert.notEqual(crowd.reserve(kind, 10, 30).group, seat.group);
  member.dispose();
  member.dispose();
  assert.equal(seat.group.page.filled, 0);
  assert.equal(crowd.reserve(kind, 10, 30).group, seat.group);
});

test('a player with more vertices than a group has gets a larger group', () => {
  const crowd = new Crowd(renderer, painter, bones);
  const { group, place } = crowd.reserve({ side: 1, across: 1, vertices: 10, corners: 30 }, 25, 90);
  assert.equal(group.page.filled, 1);
  assert.deepEqual(place, { vertex: 0, index: 0 });
});
