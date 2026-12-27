import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { GRASS_RADIUS, GrassLayer, MAX_CLEARINGS, MAX_GRASS_FACTOR, grassShare, patchBlades, shareIndex } from '../../src/scene/world/grass.ts';
import { Footprints, GrassMask, MASK_SIDE, foundationFootprint } from '../../src/scene/world/grassMask.ts';

/** Every patch drawn, as `x,z`, and the number of draw calls. */
function drawn(scene: THREE.Scene): { patches: string[]; calls: number } {
  const patches: string[] = [];
  let calls = 0;
  scene.traverseVisible(object => {
    if (!(object instanceof THREE.Mesh)) return;
    const geometry = object.geometry as THREE.InstancedBufferGeometry;
    const places = geometry.getAttribute('patchPlace');
    calls++;
    for (let index = 0; index < geometry.instanceCount; index++) patches.push(`${places.getX(index)},${places.getY(index)}`);
  });
  return { patches, calls };
}

function lookingAt(from: [number, number, number], to: [number, number, number]): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1000);
  camera.position.set(...from);
  camera.lookAt(...to);
  camera.updateMatrixWorld();
  return camera;
}

interface Shader { uniforms: Record<string, THREE.IUniform>; vertexShader: string; fragmentShader: string }

/** The shader as the renderer would get it. */
function compiled(grass: GrassLayer): Shader {
  const { vertexShader, fragmentShader } = THREE.ShaderLib.lambert;
  const shader: Shader = { uniforms: {}, vertexShader, fragmentShader };
  grass.material.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, null as unknown as THREE.WebGLRenderer);
  return shader;
}

/** What the mask holds at a place in renderer space, from 0 to 1. */
function masked(mask: GrassMask, x: number, z: number): number {
  const column = Math.floor((x - mask.place.x) / mask.texel), row = Math.floor((z - mask.place.y) / mask.texel);
  return (mask.texture.image.data as Uint8Array)[row * MASK_SIDE + column] / 255;
}

test('the blades of a patch start inside it, sorted by rank', () => {
  const { root, blade, curved, straight } = patchBlades();
  const vertices = root.length / 4;
  assert.ok(vertices <= 65536);
  assert.ok(curved.every(index => index < vertices) && straight.every(index => index < vertices));
  let rank = 0;
  for (let vertex = 0; vertex < vertices; vertex++) {
    const [x, z, next, chance] = root.subarray(vertex * 4, vertex * 4 + 4);
    assert.ok(x > -0.2 && x < 8.2 && z > -0.2 && z < 8.2 && chance >= 0 && chance < 1);
    assert.ok(next >= rank && next <= 1);
    rank = next;
    const [, height, side, up] = blade.subarray(vertex * 4, vertex * 4 + 4);
    assert.ok(height > 0 && height < 0.5 && Math.abs(side) <= 1 && up >= 0 && up <= 1);
  }
  assert.equal(rank, 1);
});

test('the first blades are spread evenly over the patch', () => {
  const { root } = patchBlades();
  const cells = new Array<number>(16).fill(0);
  const vertices = 7, blades = 320;
  for (let index = 0; index < blades; index++) {
    const x = Math.min(3, Math.max(0, Math.floor(root[index * vertices * 4] / 2)));
    const z = Math.min(3, Math.max(0, Math.floor(root[index * vertices * 4 + 1] / 2)));
    cells[z * 4 + x]++;
  }
  assert.ok(cells.every(count => count >= 12 && count <= 28), cells.join());
});

test('a draw call has every blade that stands at its distance', () => {
  const scene = new THREE.Scene();
  const grass = new GrassLayer(scene);
  const meshes = scene.children[0].children as THREE.Mesh<THREE.InstancedBufferGeometry>[];
  const { curved, straight } = patchBlades();
  let last = 0;
  for (let away = 0; away <= GRASS_RADIUS * MAX_GRASS_FACTOR; away += 0.1) {
    const index = shareIndex(away);
    assert.ok(index >= last && index < meshes.length);
    last = index;
    const { geometry } = meshes[index];
    const bent = geometry.index!.count === curved.length;
    const blades = geometry.drawRange.count / (bent ? 15 : 3);
    assert.ok(blades >= Math.floor(grassShare(away) * straight.length / 3), `${away} m`);
    // Straight triangles only where the shader has made the blades straight.
    if (!bent) assert.ok(away >= 9.5);
  }
  assert.equal(last, meshes.length - 1);
  grass.dispose();
});

test('thin grass draws fewer blades at every distance', () => {
  for (const away of [0, 5, 20, 60]) assert.ok(shareIndex(away, 0.35) > shareIndex(away), `${away} m`);
  assert.equal(shareIndex(1000, 0.35), shareIndex(1000));
});

test('only patches in view and in reach are drawn', () => {
  const scene = new THREE.Scene();
  const grass = new GrassLayer(scene);
  const camera = lookingAt([4, 2, 4], [4, 1, 40]);
  grass.update(camera);
  assert.equal(drawn(scene).calls, 0, 'there is no ground yet');

  grass.setGround({}, () => 0);
  grass.update(camera);
  const ahead = drawn(scene);
  assert.ok(ahead.calls > 0 && ahead.calls <= 8);
  assert.equal(new Set(ahead.patches).size, ahead.patches.length);
  assert.ok(ahead.patches.includes('0,8'));
  for (const patch of ahead.patches) {
    const [x, z] = patch.split(',').map(Number);
    assert.ok(z >= -8, patch);
    assert.ok(Math.hypot(Math.max(x - 4, 0, -4 - x), Math.max(z - 4, 0, -4 - z)) < GRASS_RADIUS);
  }
  // The distance can change while the grass stands.
  const farthest = (): number => Math.max(...drawn(scene).patches.map(patch => Number(patch.split(',')[1])));
  assert.equal(farthest(), 72);
  grass.setDistance(0.5);
  grass.update(camera);
  assert.equal(farthest(), 32);
  grass.setDistance(1);
  grass.update(camera);
  assert.deepEqual(drawn(scene), ahead);
  // The same patches stay the same when the camera comes back.
  grass.update(lookingAt([300, 2, 4], [300, 1, 40]));
  grass.update(camera);
  assert.deepEqual(drawn(scene), ahead);

  grass.update(lookingAt([4, 200, 4], [5, 0, 5]));
  assert.equal(drawn(scene).calls, 0, 'the camera is too high');
  grass.setGround({}, x => x < 0 ? null : 0);
  grass.update(lookingAt([4, 2, 4], [4, 0, 40]));
  assert.ok(drawn(scene).patches.every(patch => Number(patch.split(',')[0]) >= -8));
  grass.dispose();
  assert.equal(scene.children.length, 0);
});

test('hidden grass stays hidden', () => {
  const scene = new THREE.Scene();
  const grass = new GrassLayer(scene);
  grass.visible = false;
  // Without heights only the sides of the view count.
  grass.setGround({});
  const camera = lookingAt([0, 2, 0], [0, 2, 40]);
  grass.update(camera);
  assert.equal(drawn(scene).calls, 0);
  grass.visible = true;
  grass.update(camera);
  assert.ok(drawn(scene).calls > 0);
  grass.dispose();
});

test('the wind does not jump after a pause', async () => {
  const grass = new GrassLayer(new THREE.Scene());
  const uniforms: Record<string, THREE.IUniform> = {};
  grass.setGround(uniforms, () => 0);
  const shader = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader: '', fragmentShader: '' };
  grass.material.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, null as unknown as THREE.WebGLRenderer);
  const camera = lookingAt([0, 2, 0], [0, 2, 40]);
  grass.update(camera);
  const before = shader.uniforms.windTime.value as number;
  await new Promise(resolve => { setTimeout(resolve, 120); });
  grass.update(camera);
  const step = shader.uniforms.windTime.value as number - before;
  assert.ok(step > 0 && step <= 0.0501);
  assert.deepEqual(Object.keys(uniforms), [], 'the maps of the caller are not changed');
  grass.dispose();
});

function footprintsOf(prefabName: string, matrix: THREE.Matrix4): Footprints {
  const footprints = new Footprints();
  footprints.put('a', prefabName, matrix);
  return footprints;
}

test('the nearest places stay clear, and none starts suddenly', () => {
  const grass = new GrassLayer(new THREE.Scene());
  grass.setGround({}, () => 0);
  const { uniforms } = compiled(grass);
  const places = uniforms.grassClearings.value as THREE.Vector3[];
  const camera = lookingAt([0, 2, 0], [0, 1, 40]);
  grass.update(camera);
  assert.equal(uniforms.grassClearingCount.value, 0);

  grass.setClearings([{ x: 9, z: 0 }, { x: 0, z: 3 }, { x: 0, z: GRASS_RADIUS + 5 }]);
  grass.update(camera);
  assert.equal(uniforms.grassClearingCount.value, 2, 'one is beyond the grass');
  assert.deepEqual(places[0].toArray(), [0, 3, 1]);
  assert.deepEqual(places[1].toArray(), [9, 0, 1]);

  // One more than there are slots: the last one in is almost as weak as the first one out.
  grass.setClearings(Array.from({ length: MAX_CLEARINGS + 1 }, (_, index) => ({ x: 0, z: 30 - index })));
  grass.update(camera);
  assert.equal(uniforms.grassClearingCount.value, MAX_CLEARINGS);
  assert.equal(places[0].y, 30 - MAX_CLEARINGS);
  assert.equal(places[0].z, 1);
  assert.equal(places[MAX_CLEARINGS - 1].y, 29);
  assert.ok(places[MAX_CLEARINGS - 1].z <= 0.25);
  grass.dispose();
});

test('the shader uses the air and the roads only when it gets them', () => {
  const grass = new GrassLayer(new THREE.Scene());
  grass.setGround({}, () => 0);
  const plain = grass.material.customProgramCacheKey();
  assert.doesNotMatch(compiled(grass).vertexShader, /#define GRASS_/);
  const airNoise = { value: null }, roadPieces = { value: null }, roadNodes = { value: null };
  grass.setGround({ airNoise, roadPieces, roadNodes }, () => 0);
  assert.notEqual(grass.material.customProgramCacheKey(), plain);
  const { vertexShader, uniforms } = compiled(grass);
  assert.match(vertexShader, /#define GRASS_AIR/);
  assert.match(vertexShader, /#define GRASS_ROADS/);
  assert.equal(uniforms.airNoise, airNoise, 'the uniforms stay shared');
  grass.dispose();
});

test('foundations keep the grass out in their own shape', () => {
  const turned = (yaw: number): THREE.Matrix4 => new THREE.Matrix4().makeRotationY(yaw).setPosition(20, 5, -30);
  assert.equal(foundationFootprint('floor', turned(0)), null);
  assert.equal(foundationFootprint(null, turned(0)), null);
  for (const yaw of [0, 0.6, 2.5, -1.9]) {
    const matrix = turned(yaw);
    const at = (mask: GrassMask, x: number, z: number): number => {
      const place = new THREE.Vector3(x, 0, z).applyMatrix4(matrix);
      return masked(mask, place.x, place.z);
    };
    const square = new GrassMask(56);
    square.set([footprintsOf('foundation', matrix)]);
    square.update(0, 0);
    for (const [x, z] of [[0, 0], [1.3, 1.3], [-1.3, 1.3], [1.3, -1.3]]) assert.equal(at(square, x, z), 1, `${yaw}: ${x}, ${z}`);
    for (const [x, z] of [[2.8, 0], [0, 2.8], [-2.8, 0], [0, -2.8]]) assert.equal(at(square, x, z), 0, `${yaw}: ${x}, ${z}`);

    const triangle = new GrassMask(56);
    triangle.set([footprintsOf('foundation.triangle', matrix)]);
    triangle.update(0, 0);
    for (const [x, z] of [[0, 0.9], [0, 2.3], [1.2, 0.2], [-1.2, 0.2]]) assert.equal(at(triangle, x, z), 1, `${yaw}: ${x}, ${z}`);
    for (const [x, z] of [[0, -1.3], [2, 2], [-2, 2], [0, 4.6]]) assert.equal(at(triangle, x, z), 0, `${yaw}: ${x}, ${z}`);
  }
});

test('the mask is written only when something has changed', () => {
  const mask = new GrassMask(56);
  let { version } = mask.texture;
  const written = (): boolean => { const changed = mask.texture.version !== version; version = mask.texture.version; return changed; };
  mask.update(0, 0);
  mask.update(500, 0);
  assert.equal(written(), false, 'an empty mask is the same everywhere');
  const placed = new THREE.Matrix4().setPosition(510, 2, 4);
  const bases = footprintsOf('foundation', placed);
  mask.set([bases]);
  mask.update(500, 0);
  assert.equal(written(), true);
  mask.update(501, 1);
  assert.equal(written(), false, 'the camera is still in the same cell');
  bases.put('a', 'foundation', placed.clone());
  bases.put('b', 'wall', placed);
  bases.remove('c');
  mask.set([bases]);
  mask.update(501, 1);
  assert.equal(written(), false, 'nothing about the foundations has changed');
  bases.put('b', 'foundation', new THREE.Matrix4().setPosition(490, 2, 4));
  mask.update(501, 1);
  assert.equal(written(), true);
  assert.equal(masked(mask, 490, 4), 1);
  bases.remove('b');
  mask.update(501, 1);
  assert.equal(written(), true);
  assert.equal(masked(mask, 490, 4), 0);
  mask.update(516, 1);
  assert.equal(written(), true);
  assert.equal(masked(mask, 510, 4), 1);
  // Parts at and beyond the edge do no harm.
  mask.update(510 + mask.place.z / 2, 0);
  assert.equal(written(), true);
  mask.update(5000, 0);
  assert.equal(written(), true, 'the old base goes away');
  assert.ok((mask.texture.image.data as Uint8Array).every(value => value === 0));
  bases.clear();
  mask.set([bases]);
  mask.update(5000, 0);
  assert.equal(written(), false);
  mask.dispose();
});
