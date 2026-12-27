import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { FlyCamera, wheelSpeed } from '../../src/scene/camera.ts';
import type { Vec3 } from '../../src/replay/types.ts';

/** Run with the few DOM objects the camera needs. `focus` sets the focused control. */
function withCamera(run: (camera: FlyCamera, focus: (control: object | null) => void) => void): void {
  const before = globalThis.document;
  const page = { activeElement: null as object | null };
  Object.assign(globalThis, { document: page });
  try {
    run(new FlyCamera(target => target !== null), control => { page.activeElement = control; });
  } finally {
    Object.assign(globalThis, { document: before });
  }
}

const run = (camera: FlyCamera, seconds: number): void => { for (let t = 0; t < seconds; t += 0.05) camera.update(0.05); };
const near = (value: number, wanted: number, message?: string): void => { assert.ok(Math.abs(value - wanted) < 1e-6, `${message ?? 'value'}: ${value} is not ${wanted}`); };
const degrees = (value: number): number => THREE.MathUtils.degToRad(value);
/** Angle between the directions of the camera before and after. */
function turned(camera: FlyCamera, change: () => void): number {
  const before = camera.camera.getWorldDirection(new THREE.Vector3());
  change();
  return camera.camera.getWorldDirection(new THREE.Vector3()).angleTo(before);
}
/** Turn to the horizon first, where a turn to the side is a turn of the direction. */
function level(camera: FlyCamera): void {
  camera.turn(0, -1000);
  camera.turn(0, -1000);
  camera.turn(0, (Math.PI / 2 - (camera.rig === 'orbit' ? 0.02 : 0.01)) / 0.0032);
}

const rigs: [name: string, take: (camera: FlyCamera) => void][] = [
  ['free', () => {}],
  ['orbit', camera => { camera.orbit([0, 0, 0]); }],
  ['eyes', camera => { camera.look([0, 0, 0], [0, 0, -1], { own: true, cut: true }); camera.update(0.016); }],
];

test('every camera turns 0.0032 rad for each pixel, and at most 90 degrees for one event', () => {
  for (const [name, take] of rigs) {
    withCamera(camera => {
      take(camera);
      level(camera);
      near(turned(camera, () => { camera.turn(100, 0); }), 0.32, name);
      near(turned(camera, () => { camera.turn(400, 0); }), 1.28, `${name}: a quick flick is no glitch`);
      near(turned(camera, () => { camera.turn(5000, 0); }), Math.PI / 2, `${name}: a glitch`);
      camera.sensitivity = 0.5;
      near(turned(camera, () => { camera.turn(100, 0); }), 0.16, `${name}: sensitivity`);
    });
  }
});

test('mouse forward looks up, or down when it is turned around', () => {
  withCamera(camera => {
    const height = (): number => camera.camera.getWorldDirection(new THREE.Vector3()).y;
    camera.turn(0, -100);
    assert.ok(height() > 0.3);
    camera.turn(0, 100);
    camera.invert = true;
    camera.turn(0, -100);
    assert.ok(height() < -0.3);
  });
});

test('following continues while a control has focus', () => {
  withCamera((camera, focus) => {
    camera.orbit([0, 0, 0]);
    const start = camera.position;
    focus({});
    camera.track([4, 0, 0]);
    run(camera, 10);
    assert.ok(Math.abs(camera.position[0] - start[0] - 4) < 1e-3, `the camera follows by 4 m, got ${camera.position[0] - start[0]}`);
  });
});

test('a followed player does not run away in a fast replay', () => {
  const lag = (pace: number): number => {
    let gap = 0;
    withCamera(camera => {
      camera.pace = pace;
      camera.orbit([0, 0, 0]);
      const [x] = camera.position;
      camera.track([5, 0, 0]);
      camera.update(0.1);
      gap = x + 5 - camera.position[0];
    });
    return gap;
  };
  assert.ok(lag(4) < lag(1) / 10);
  near(lag(0.25), lag(1));
});

test('rising ground brings the follow camera closer, and it moves back afterwards', () => {
  withCamera(camera => {
    let free = 1.5;
    camera.clearance = (_focus, _direction, distance) => Math.min(free, distance);
    camera.orbit([0, 0, 0]);
    camera.update(0.016);
    near(Math.hypot(...camera.position), 1.5);
    free = Infinity;
    run(camera, 5);
    assert.ok(Math.hypot(...camera.position) > 3.9);
  });
});

test('the follow camera never shows a picture from below the ground', () => {
  withCamera(camera => {
    let ground = Infinity;
    camera.clearance = (_focus, _direction, distance) => Math.min(ground, distance);
    camera.orbit([0, 0, 0]);
    run(camera, 1);
    ground = 1.2;
    camera.update(0.004);
    assert.ok(Math.hypot(...camera.position) <= 1.2 + 1e-6, `got ${Math.hypot(...camera.position)}`);
    ground = 0.3;
    camera.update(0.004);
    assert.ok(Math.hypot(...camera.position) <= 0.3 + 1e-6, 'also when a slope is right behind the player');
  });
});

test('a wall leaves the follow camera where it is, and cuts away what hides the player', () => {
  withCamera(camera => {
    let wall = 3;
    camera.walls = (_focus, _direction, distance) => Math.min(wall, distance);
    camera.distance = 40;
    camera.orbit([0, 0, 0]);
    camera.update(0.016);
    near(camera.followDistance, 40);
    near(camera.cut, 37);
    near(camera.deepestCut, 39.6);
    wall = 1;
    run(camera, 0.2);
    assert.ok(camera.cut > 38.9, 'it follows quickly to a nearer wall');
    wall = Infinity;
    camera.update(0.016);
    assert.ok(camera.cut > 34, 'and goes back slowly');
    run(camera, 3);
    assert.equal(camera.cut, 0);
    camera.free();
    assert.deepEqual([camera.cut, camera.deepestCut], [0, 0]);
  });
});

test('in the open the wheel cuts nothing away', () => {
  withCamera(camera => {
    camera.walls = (_focus, _direction, distance) => distance;
    camera.orbit([0, 0, 0]);
    camera.changeDistance(12);
    for (let i = 0; i < 60; i++) { camera.update(0.016); assert.equal(camera.cut, 0); }
    camera.changeDistance(-12);
    for (let i = 0; i < 60; i++) { camera.update(0.016); assert.equal(camera.cut, 0); }
  });
});

/** Angle around the player and above the player, in degrees. */
function place(camera: FlyCamera): [around: number, above: number] {
  const [x, y, z] = camera.position;
  return [Math.round(THREE.MathUtils.radToDeg(Math.atan2(x, z))), Math.round(THREE.MathUtils.radToDeg(Math.asin(y / Math.hypot(x, y, z))))];
}

test('Follow keeps the present angle when there is room, else it takes the first open one', () => {
  const start = (room: (around: number, above: number) => number): { at: [number, number]; asked: number } => {
    let at: [number, number] = [0, 0], asked = 0;
    withCamera(camera => {
      camera.room = (_focus, { x, y, z }) => { asked++; return room(Math.round(THREE.MathUtils.radToDeg(Math.atan2(x, z))), Math.round(THREE.MathUtils.radToDeg(Math.asin(y)))); };
      camera.turn(0, degrees(30) / 0.0032);
      camera.orbit([0, 0, 0]);
      at = place(camera);
    });
    return { at, asked };
  };
  assert.deepEqual(start(() => 4), { at: [0, 30], asked: 1 });
  assert.deepEqual(start((around, above) => around === -70 && above === 20 ? 2.5 : 1).at, [-70, 20]);
  assert.deepEqual(start((around, above) => around === 110 && above === 45 ? 3 : 2.4).at, [110, 45]);
  assert.deepEqual(start((around, above) => around === 35 && above === 45 ? 1.2 : 0.4).at, [35, 45], 'nothing is open, so the one with the most room');
});

test('the view of the explosions is 35 m away and 20 m above, where nothing stands before them', () => {
  withCamera(camera => {
    const stand = (open: (around: number) => number): number => {
      camera.outside = (_focus, { x, z }) => open(Math.round(THREE.MathUtils.radToDeg(Math.atan2(x, z))));
      const { position: [x, y, z], direction } = camera.overlook([100, 10, 200]);
      assert.ok(Math.abs(Math.hypot(x - 100, z - 200) - 35) < 1e-6 && Math.abs(y - 30) < 1e-6);
      const [right, up, ahead] = direction.map(value => value * Math.hypot(35, 20));
      assert.ok(Math.hypot(right! + x - 100, up! + y - 10, ahead! + z - 200) < 1e-6, 'it looks at them');
      return Math.round(THREE.MathUtils.radToDeg(Math.atan2(x - 100, z - 200)));
    };
    assert.equal(stand(() => 40), 0, 'the present direction');
    assert.equal(stand(around => around === 70 ? 32 : 20), 70, 'the base around them does not count');
    assert.equal(stand(around => around === 180 ? 12 : 3), 180, 'nothing is open, so the one with the most room');
    assert.deepEqual(camera.position, new FlyCamera(() => false).position, 'the camera itself stays');
  });
});

test('a kept angle of Follow comes back as it was, also from below and without room', () => {
  withCamera(camera => {
    camera.room = () => 0.1;
    camera.turn(0, degrees(-20) / 0.0032);
    camera.orbit([0, 0, 0], true);
    assert.deepEqual(place(camera), [0, -20]);
  });
});

test('another followed player comes without a flight, at the same distance and angle', () => {
  withCamera(camera => {
    camera.distance = 10;
    camera.orbit([0, 0, 0]);
    camera.turn(200, 40);
    camera.update(0.016);
    const before = place(camera);
    camera.orbit([300, 5, -80]);
    camera.update(0.016);
    const [x, y, z] = camera.position;
    near(Math.hypot(x - 300, y - 5, z + 80), 10);
    camera.orbit([0, 0, 0]);
    assert.deepEqual(place(camera), before);
  });
});

test('one notch changes the follow distance by a fifth, from 1.5 to 60 m', () => {
  withCamera(camera => {
    assert.equal(camera.distance, 4);
    camera.changeDistance(1);
    near(camera.distance, 4.8);
    camera.changeDistance(-1);
    near(camera.distance, 4);
    camera.changeDistance(-20);
    assert.equal(camera.distance, 1.5);
    camera.changeDistance(50);
    assert.equal(camera.distance, 60);
  });
});

test('on a slope, a notch forward starts at the distance that one sees', () => {
  withCamera(camera => {
    camera.distance = 10;
    camera.clearance = (_focus, _direction, distance) => Math.min(3, distance);
    camera.orbit([0, 0, 0]);
    camera.update(0.016);
    near(camera.followDistance, 3);
    camera.changeDistance(-1);
    near(camera.distance, 2.5);
  });
});

test('the wheel goes through fixed fly speeds, also from a speed between two of them', () => {
  assert.equal(wheelSpeed(12, 1), 18);
  assert.equal(wheelSpeed(12, -1), 8);
  assert.equal(wheelSpeed(12, 3), 40);
  assert.equal(wheelSpeed(13, 1), 18);
  assert.equal(wheelSpeed(13, -1), 12);
  assert.equal(wheelSpeed(300, 1), 300);
  assert.equal(wheelSpeed(0.25, -1), 0.25);
});

test('held keys fly, and one that goes up or is forgotten does not', () => {
  withCamera(camera => {
    camera.setPosition([0, 0, 0]);
    camera.hold(['KeyW']);
    run(camera, 0.5);
    const [, , z] = camera.position;
    assert.ok(z < -1);
    camera.drop('KeyW');
    run(camera, 1);
    const rest = camera.position;
    run(camera, 0.2);
    assert.ok(Math.abs(camera.position[2] - rest[2]) < 1e-2);
    camera.hold(['KeyW']);
    camera.clearInput();
    const still = camera.position;
    run(camera, 0.5);
    assert.deepEqual(camera.position, still);
  });
});

test('Shift flies up, Ctrl and C fly down', () => {
  withCamera(camera => {
    camera.setPosition([0, 0, 0]);
    camera.hold(['ShiftLeft']);
    run(camera, 0.5);
    const [x, up] = camera.position;
    assert.ok(up > 1 && x === 0);
    camera.drop('ShiftLeft');
    for (const code of ['KeyC', 'ControlLeft', 'ControlRight']) {
      const from = camera.position[1];
      camera.hold([code]);
      run(camera, 1);
      camera.drop(code);
      assert.ok(camera.position[1] < from, code);
    }
  });
});

test('typing in a focused control does not fly the camera', () => {
  withCamera((camera, focus) => {
    camera.hold(['KeyW']);
    camera.update(0.1);
    const flown = camera.position;
    assert.ok(flown[2] < -0.5, 'W flies forward without a focused control');
    focus({});
    camera.update(0.1);
    assert.deepEqual(camera.position, flown);
  });
});

const AHEAD: Vec3 = [0, 0, -1], ASIDE: Vec3 = [1, 0, 0];
const look = (camera: FlyCamera, eye: Vec3, direction: Vec3 | null, own = false, cut = false): void => { camera.look(eye, direction, { own, cut }); camera.update(0.01); };
const direction = (camera: FlyCamera): THREE.Vector3 => camera.camera.getWorldDirection(new THREE.Vector3());

test('player view takes the place and direction of the player at once', () => {
  withCamera(camera => {
    look(camera, [1, 2, 3], ASIDE);
    assert.deepEqual(camera.position, [1, 2, 3]);
    camera.free();
    assert.deepEqual(camera.position, [1, 2, 3]);
  });
});

test('player view shows each recorded aim exactly on pause and in slow motion', () => {
  for (const [pace, exact] of [[0, true], [0.25, true], [0.5, true], [1, false], [4, false]] as const) {
    withCamera(camera => {
      camera.pace = pace;
      look(camera, [0, 0, 0], AHEAD);
      look(camera, [1, 0, 0], ASIDE);
      assert.equal(camera.position[0] === 1, exact, `${pace}x: place`);
      assert.equal(direction(camera).distanceTo(new THREE.Vector3(...ASIDE)) < 1e-6, exact, `${pace}x: direction`);
    });
  }
});

test('another player 3 m away is a cut, also at normal speed', () => {
  withCamera(camera => {
    camera.pace = 1;
    look(camera, [0, 0, 0], AHEAD);
    look(camera, [3, 0, 0], ASIDE, false, true);
    assert.deepEqual(camera.position, [3, 0, 0]);
    assert.ok(direction(camera).distanceTo(new THREE.Vector3(...ASIDE)) < 1e-6);
  });
});

test('looking around begins at the aim of the player, stays in the world, and goes along with the head', () => {
  withCamera(camera => {
    look(camera, [0, 0, 0], ASIDE);
    look(camera, [0, 0, 0], ASIDE, true);
    assert.ok(direction(camera).distanceTo(new THREE.Vector3(...ASIDE)) < 1e-6, 'no jump');
    assert.equal(camera.awayFromPlayer, false);
    camera.turn(degrees(2) / 0.0032, 0);
    assert.equal(camera.awayFromPlayer, false, 'the hands stay for a small turn');
    camera.turn(degrees(20) / 0.0032, 0);
    assert.equal(camera.awayFromPlayer, true);
    const own = direction(camera);
    look(camera, [0, 0, 5], AHEAD, true);
    assert.ok(direction(camera).distanceTo(own) < 1e-9);
    assert.deepEqual(camera.position, [0, 0, 5]);
    look(camera, [0, 0, 5], AHEAD, false, true);
    assert.ok(direction(camera).distanceTo(new THREE.Vector3(...AHEAD)) < 1e-6, 'back at the aim of the player');
    assert.equal(camera.awayFromPlayer, false);
  });
});

test('one can look around from a player whose aim is not recorded', () => {
  withCamera(camera => {
    look(camera, [0, 0, 0], ASIDE, true);
    look(camera, [2, 0, 0], null, true);
    assert.equal(camera.awayFromPlayer, true);
    assert.equal(camera.playerTurn, null);
    assert.deepEqual(camera.position, [2, 0, 0]);
  });
});
