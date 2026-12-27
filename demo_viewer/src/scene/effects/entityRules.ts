import type { EntityState } from '../../replay/types.ts';
import type { Extra } from './switches.ts';

// Which entities play particles by themselves. The demo says only that they exist and
// what is switched on; the particles are in their prefabs.

const ON = 2, ON_FIRE = 4;

export interface EntityRule {
  /** True while the entity shows its particles. */
  readonly when: (row: EntityState) => boolean;
  /** Which of its systems play. All that start by themselves without it. */
  readonly only?: RegExp;
  /** Name of the prefab that the entity uses in place of its own, as the field of its script. */
  readonly link?: string;
  /** It flies, so its smoke stays behind it. */
  readonly flies?: boolean;
  /** It shows only while it moves at least this fast, in metres per second. */
  readonly speed?: number;
  /** Time in seconds that it has probably played when the page first sees it. */
  readonly age: number;
  /** What shows follows the switches of its prefab, and this, for the share of its
   * health that is left. */
  readonly parts?: (row: EntityState, health: number) => Extra;
  /** It shows in the hand of the player who holds it. */
  readonly held?: boolean;
  /** Dust that its rotor lifts from the ground. */
  readonly wash?: { readonly systems: RegExp; readonly when: (row: EntityState) => boolean; readonly lift: number };
  /** Simple graphics show it too. */
  readonly large?: boolean;
}

const always = (): boolean => true;
const isOn = ({ components }: EntityState): boolean => ((components.flags?.entity ?? 0) & ON) !== 0;

const byPrefab = (): Extra => ({});

/** Below these shares of its health a helicopter smokes and burns. The game has the
 * numbers in its code, so these are a guess. */
const LIGHT = 0.8, MEDIUM = 0.5, HEAVY = 0.25;
const DAMAGE = /\/Damage (Light|Medium|Heavy)$/;
const damaged = (_: EntityState, health: number): Extra =>
  ({ groups: DAMAGE, shown: health < HEAVY ? /Damage Heavy$/ : health < MEDIUM ? /Damage Medium$/ : health < LIGHT ? /Damage Light$/ : null });
/** The large helicopter has one group for each rotor. Which one the game takes is not
 * in the demo, so the main one burns. */
const carrierDamaged = (_: EntityState, health: number): Extra =>
  ({ groups: /DamageEffects\/Damage [^/]+$/, shown: health < HEAVY ? /Damage Main Heavy$/ : health < MEDIUM ? /Damage Main Light$/ : null });
/** The weak spots of the patrol helicopter: the main rotor and the one at the tail. */
const SPOTS = [['Main', 900], ['Tail', 500]] as const;
function weakSpots({ components }: EntityState): Extra {
  const states = SPOTS.flatMap(([name, whole], i) => {
    const health = components.helicopter?.weakSpotHealths[i] ?? whole;
    // The heavy group of the main rotor has lights only, so the light one stays.
    return health <= 0 ? [`${name} Light`, `${name} Heavy`] : health <= whole / 2 ? [`${name} Light`] : [];
  });
  return { groups: /DamageEffects\/Damage [^/]+$/, shown: states.length ? new RegExp(`Damage (${states.join('|')})$`) : null };
}

/** Things whose prefab says what each flag shows. */
const SWITCHED = new RegExp(`^(${[
  // Fires, ovens, and lights.
  'campfire', 'skull_fire_pit', String.raw`furnace(\.large)?`, 'legacy_furnace', String.raw`industrial\.furnace\.large`, String.raw`electricfurnace\.deployed`, String.raw`bbq(\.deployed|\.campermodule)?`,
  'refinery_small_deployed', String.raw`fireplace\.deployed`, String.raw`(cursedcauldron\.deployed|cursed_cauldron)`, String.raw`lantern\.deployed`, 'tunalight.*', '(large|small)candleset(_static)?',
  String.raw`jackolantern\.(angry|happy)`, String.raw`carvable\.pumpkin`, String.raw`skullspikes\.candles\.deployed`, String.raw`hobobarrel\.deployed`, String.raw`cookingworkbench\.deployed`, String.raw`apartment\.stove_small`, 'skylantern.*',
  // Machines.
  String.raw`small_fuel_generator\.(deployed|static)`, String.raw`biofuel_generator\.deployed`, 'fogmachine', 'snowmachine', String.raw`teslacoil\.deployed`, String.raw`electric\.sprinkler\.deployed`, String.raw`igniter\.deployed`,
  String.raw`industrial(crafter|conveyor)\.deployed`, String.raw`waterpurifier\.deployed`, 'waterbarrel', 'waterwellstatic', String.raw`hopper\.deployed`, 'fusebox', 'gearbox', String.raw`(large|medium)\.rechargable\.battery\.deployed`,
  String.raw`carshredder\.entity`, 'excavator_yaw', String.raw`smallengine\.deployed`, String.raw`batteringram\.head`, 'ziplinemountable', String.raw`cctv\.static`, String.raw`discoball\.deployed`, String.raw`lightupframe\..*`,
  // Weapons that stand.
  String.raw`(industrial_)?autoturret_deployed`, 'sam_site_turret_deployed', 'sam_static', '(explosive|flammable)siegedeployable', String.raw`beehive\.deployed`,
  // Fireworks.
  'mortar(blue|champagne|green|orange|pattern|red|violet|white)', 'romancandle.*', 'volcanofirework.*', String.raw`confetticannon\.deployed`, 'stocking_(large|small)_deployed',
].join('|')})$`);

const RULES: readonly (readonly [RegExp, EntityRule])[] = [
  [/^(rocket_(?!launcher)|mlrs_rocket|40mm_grenade_(he|smoke)|torpedo_|cannonball)/, { when: always, flies: true, age: 2, large: true }],
  [/^(fireball|napalm|oilfireball|flamethrower_fireball|fire_v)/, { when: always, age: 3, large: true }],
  [/^grenade\.smoke\.deployed$/, { when: isOn, link: 'smokeEffectPrefab', age: 10, large: true }],
  [/^grenade\.supplysignal\.deployed$/, { when: isOn, link: 'smokeEffectPrefab', age: 20, large: true }],
  // The swarm has more systems for the ways in which it dies.
  [/^bee(master)?swarm$/, { when: always, only: /Bee Particles$/, age: 3 }],
  [/^chineselantern\.deployed$/, { when: isOn, age: 6 }],
  [SWITCHED, { when: always, parts: byPrefab, age: 6 }],
  [/^hotairballoon$/, { when: always, parts: byPrefab, age: 2, large: true }],
  [/^flameturret\.deployed$/, { when: always, parts: byPrefab, age: 3, large: true }],
  // The code of the game drives the dust of the tracks and the exhaust.
  [/^bradleyapc$/, { when: always, parts: () => ({ hidden: /Tread|\/Dust$|^Exhaust/ }), flies: true, age: 4, large: true }],
  [/^(minicopter|attackhelicopter)\.entity$/, { when: always, parts: damaged, flies: true, age: 4, large: true, wash: { systems: /RotorWash/, when: isOn, lift: -0.4 } }],
  [/^scraptransporthelicopter$/, { when: always, parts: carrierDamaged, flies: true, age: 4, large: true, wash: { systems: /RotorWash/, when: isOn, lift: -0.4 } }],
  [/^patrolhelicopter$/, { when: always, parts: weakSpots, flies: true, age: 4, large: true, wash: { systems: /^RotorWash/, when: always, lift: -0.4 } }],
  [/^ch47(scientists)?\.entity$/, { when: always, parts: () => ({ hidden: /groundeffect/ }), flies: true, age: 4, large: true, wash: { systems: /groundeffect/, when: always, lift: 2 } }],
  [/^((skull)?torch|industrial_torch|diver_torch)\.entity$/, { when: isOn, parts: byPrefab, held: true, age: 3 }],
  // The file says neither when the burner fires nor when its pilot flame burns.
  [/^flamethrower\.entity$/, { when: always, parts: ({ components }) => {
    const flags = components.flags?.entity ?? 0;
    return { hidden: flags & ON_FIRE ? null : flags & ON ? /flameblast/ : /./ };
  }, held: true, age: 1, large: true }],
  // What the chain hits is not in the demo.
  [/^(chainsaw|krieg_chainsword)\.entity$/, { when: isOn, parts: () => ({ hidden: /Hitting|chainlink_hit/ }), held: true, age: 1 }],
  [/^(hobobarrel_static_alwayson|small_refinery_static|bbq\.static)$/, { when: always, age: 6 }],
  [/^(rowboat|rhib(\.deepsea)?)$/, { when: always, only: /Wakes\/Forward\//, speed: 3, age: 1 }],
];

/** The rule for a prefab, by the last part of its path without the ending. */
export function ruleOf(name: string): EntityRule | null {
  return RULES.find(([pattern]) => pattern.test(name))?.[1] ?? null;
}

/** Parts that a player builds. One without a grade is still of twigs. */
const BLOCK = /^(wall(\.(doorway|window|low|half|frame))?|floor(\.(frame|triangle(\.frame)?))?|foundation(\.(steps|triangle(\.steps)?))?|roof(\.triangle)?|ramp|block\.stair\..+)$/;

/** Dust that the game hangs on the pieces of a broken entity. */
export interface BreakEffect {
  readonly prefab: string;
  /** Height of the entity over its place in metres. Its pieces fall from there. */
  readonly height: number;
  /** How far they fall below its place, when no ground is in the way. */
  readonly below: number;
}

/** Things that end in their own explosion or are no thing at all. */
const NO_PIECES = /^(rocket|grenade|explosive|survey|fireball|debris|player|bee|drone|.*(helicopter|copter|berry|corpse))/;

/** How far pieces fall below the place of an entity, when no ground is in the way. */
const below = (name: string): number => /^(floor|roof)/.test(name) ? 3 : 0;

/** What the name of a file with pieces ends with, and how far they fall. Null for an
 * entity that has none. */
export function piecesOf(name: string, grade: number | null): { readonly ending: string; readonly below: number } | null {
  if (name === '' || NO_PIECES.test(name)) return null;
  const material = grade ?? (BLOCK.test(name) ? 0 : null);
  return { ending: material === null ? '' : `.${material}`, below: below(name) };
}

/** Effect that the game plays where an entity breaks, by what it is made of, or null
 * for one that has its own explosion. */
export function breakEffect(name: string, grade: number | null): BreakEffect | null {
  const stands = /^(wall|door|gates|shutter|barricade|block)/.test(name);
  const at = (material: string, height: number): BreakEffect => ({ prefab: `assets/bundled/prefabs/fx/building/${material}_gib.prefab`, height, below: below(name) });
  const height = stands ? 2.6 : 0.8;
  if (grade !== null || BLOCK.test(name)) return at(['thatch', 'wood', 'stone', 'metal_sheet', 'fort_metal'][grade ?? 0] ?? 'stone', height);
  if (NO_PIECES.test(name)) return null;
  if (/toptier/.test(name)) return at('fort_metal', height);
  if (/stone/.test(name)) return at('stone', height);
  if (/wood|box|ladder|chair|bed|shelf/.test(name)) return at('wood', height);
  if (/metal|garage|embrasure|turret|sam_site|furnace|barrel|locker|reinforced|cupboard|sheet/.test(name)) return at('metal_sheet', height);
  return null;
}
