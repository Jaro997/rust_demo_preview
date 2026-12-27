import * as THREE from 'three';
import { PLACE_SIZE, type PrefabScene, type SceneGroup } from './sceneFile.ts';
import type { Shell } from './shell.ts';
import { USUAL_BIOME, type BiomeAt } from './biomes.ts';

const _place = new THREE.Matrix4();
const _center = new THREE.Vector3();

/** One model of a site with all its places there. */
export interface Member {
  readonly site: Site;
  readonly group: SceneGroup;
  /** Key of the shared batch. */
  readonly batch: string;
  /** Near enough to load and draw. */
  wanted: boolean;
  /** Its instances are in the batch. */
  placed: boolean;
}

/** One placement of a map prefab. */
export class Site {
  /** Starts the keys of its instances. */
  readonly key: string;
  readonly matrix: THREE.Matrix4;
  readonly scene: PrefabScene;
  /** The models of the scene that stand here. */
  groups: readonly SceneGroup[];
  /** Bounding sphere in renderer space. */
  readonly center = new THREE.Vector3();
  readonly radius: number;
  /** Largest scale of the placement. */
  readonly scale: number;
  members: Member[] = [];
  /** Its models are looked at one by one. */
  active = false;
  /** Every model that is near enough is on the screen. */
  ready = false;
  shell?: Shell;
  /** Finest level of the shell that was asked for. */
  shellLevel = -1;
  /** Distance from the camera up to which the shell is open. */
  reach = 0;
  removed = false;
  /** Centre and radius of each place in renderer space, once somebody asked. */
  private spheres?: Float32Array;

  constructor(key: string, matrix: THREE.Matrix4, scene: PrefabScene) {
    this.key = key;
    this.matrix = matrix;
    this.scene = scene;
    this.groups = scene.groups;
    this.scale = matrix.getMaxScaleOnAxis();
    this.center.fromArray(scene.center).applyMatrix4(matrix);
    this.radius = scene.radius * this.scale;
  }

  /** Leave out what belongs to another biome. */
  settle(biomeAt: BiomeAt): void {
    this.spheres = undefined;
    this.groups = this.scene.groups.flatMap(group => {
      const { biome, first, count } = group;
      if (biome === undefined) return [group];
      const runs: SceneGroup[] = [];
      let start = -1;
      for (let index = first; index <= first + count; index++) {
        const stands = index < first + count && biome === this.biomeOf(index, biomeAt);
        if (stands && start < 0) start = index;
        if (stands || start < 0) continue;
        runs.push({ ...group, first: start, count: index - start });
        start = -1;
      }
      return runs;
    });
  }

  private biomeOf(index: number, biomeAt: BiomeAt): number {
    // The caves and tunnels below the ground look the same everywhere.
    if (this.scene.path.includes('/autospawn/tunnel')) return USUAL_BIOME;
    const { elements } = this.place(index, _place);
    return biomeAt(elements[12], elements[14]);
  }

  /** Distance from the camera to the near side of the bounding sphere. */
  distance(camera: THREE.Vector3): number { return this.center.distanceTo(camera) - this.radius; }

  /** Transform of one place. */
  place(index: number, target: THREE.Matrix4): THREE.Matrix4 {
    const { places } = this.scene;
    const at = index * PLACE_SIZE;
    const to = target.elements;
    for (let column = 0; column < 4; column++) {
      for (let row = 0; row < 3; row++) to[column * 4 + row] = places[at + column * 3 + row];
      to[column * 4 + 3] = column === 3 ? 1 : 0;
    }
    return target.premultiply(this.matrix);
  }

  /** The smallest number of times that the radius of a place fits between it and
   * the camera, and the smallest distance and radius. The first says how large the
   * largest one is on the screen. */
  nearest(group: SceneGroup, camera: THREE.Vector3): { ratio: number; distance: number; least: number } {
    const spheres = this.spheres ??= this.placeSpheres();
    let ratio = Infinity, distance = Infinity, least = Infinity;
    for (let index = group.first; index < group.first + group.count; index++) {
      const at = index * 4;
      const radius = spheres[at + 3];
      const x = spheres[at] - camera.x, y = spheres[at + 1] - camera.y, z = spheres[at + 2] - camera.z;
      const away = Math.sqrt(x * x + y * y + z * z);
      ratio = Math.min(ratio, away / radius);
      distance = Math.min(distance, away - radius);
      least = Math.min(least, radius);
    }
    return { ratio, distance, least };
  }

  private placeSpheres(): Float32Array {
    const spheres = new Float32Array(this.scene.places.length / PLACE_SIZE * 4);
    for (const group of this.groups) {
      for (let index = group.first; index < group.first + group.count; index++) {
        this.place(index, _place);
        _center.fromArray(group.center).applyMatrix4(_place).toArray(spheres, index * 4);
        spheres[index * 4 + 3] = group.radius * _place.getMaxScaleOnAxis();
      }
    }
    return spheres;
  }
}
