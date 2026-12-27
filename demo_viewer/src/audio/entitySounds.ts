import type { EntityKey, EntityState, Vec3 } from '../replay/types.ts';
import type { Agenda } from './clock.ts';
import type { PrefabPlayer } from './prefabPlayer.ts';
import { textSeed } from './random.ts';
import type { PrefabSounds, SoundDefinition, SoundWorld, SwitchStep } from './types.ts';
import type { Follow, Voice } from './voicePool.ts';

/** Bits of the recorded entity flags. */
const ON = 2, OPEN = 8, STARTING = 1024;
/** Flags that own classes of the game use: the horn of cars and trains, the horn of the
 * tugboat, and a missile that seeks or has found a helicopter. */
const HORN = 65536, TUG_HORN = 1 << 30, RADAR_WARNING = 2097152, RADAR_LOCK = 4194304;
/** Loops start inside this share of their farthest distance, and end outside of it. */
const START_WITHIN = 0.95;
/** Loops of one entity that sound at the same time. */
const MAX_LOOPS = 6;
/** Longest time in seconds for which a far thing is left out, and the speed in metres per
 * second at which it and the listener come nearer at most. */
const REST = 1.5, FASTEST = 120;
/** Most new sources that one picture looks at. */
const MOST_NEW = 32;
/** Seconds after which a loop starts again that gave way to louder sounds. */
const PAUSE = 1.5;
/** Seconds until the next try for a loop that was too quiet or found no voice. */
const AGAIN = 0.4;
/** Seconds over which the speed of a vehicle is smoothed. */
const SMOOTH = 0.4;
/** Speed in metres per second at which an engine turns fastest. An estimate: the
 * recording does not hold how fast it turns. */
const FULL_SPEED = 14;
/** Speed at which a rolling or rattling sound is at its full level. An estimate. */
const ROLL_SPEED = 8;

/** Loops that code of the game starts, by the name of their field, and when they play. */
const LOOPS: Readonly<Record<string, 'always' | 'on' | 'moving'>> = {
  flightEngineSoundDef: 'always', flightThwopsSoundDef: 'always', rotorWashSoundDef: 'always',
  ambientLoopDef: 'on', engineLoopDef: 'on', rotorLoopDef: 'on', loopDefinition: 'on', engineActiveLoopDef: 'on', onLoopSoundDef: 'on',
  engineHumSoundDef: 'always', idleWaveSoundDef: 'always', musicLoopSoundDef: 'always', waterIdleDef: 'always',
  waveSoundDef: 'moving', sternWakeSoundDef: 'moving', waterSternMovementDef: 'moving', waterSideMovementSlowDef: 'moving', movementLoopSoundDef: 'moving',
  treadLoopDef: 'moving', movementLoopDef: 'moving', tyreRollingSoundDef: 'moving', trackClatterLoopDef: 'moving',
};
/** Loops of players that wait for the code of the game, by the name of the definition, and
 * when they play. All others stay silent: the shots of a minigun, a chainsaw, brakes. */
const WAITING: readonly { readonly name: RegExp; readonly when: 'always' | 'on' }[] = [
  { name: /^(smoke_loop|xmas-firework-cracker-loop|windmill_|cargo-ship-ambience-|TEMP water wheel )/, when: 'always' },
  { name: /^(quarry|pumpjack)-/, when: 'on' },
];
/** Loops that play while a flag is on. */
const HELD: Readonly<Record<string, number>> = { hornLoop: HORN, radarWarningDef: RADAR_WARNING, radarLockDef: RADAR_LOCK };
/** Loops of wheels and skis by the ground under them. The first one stands for the rest. */
const ROLLING: readonly { readonly field: string; readonly grounds: readonly string[] }[][] = [
  [{ field: 'tireDirtSoundDef', grounds: ['dirt'] }, { field: 'tireGrassSoundDef', grounds: ['grass', 'forest'] }, { field: 'tireSnowSoundDef', grounds: ['snow'] }],
  [{ field: 'skiSlideSoundDef', grounds: ['dirt'] }, { field: 'skiSlideGrassSoundDef', grounds: ['grass', 'forest'] }, { field: 'skiSlideSandSoundDef', grounds: ['sand'] }, { field: 'skiSlideSnowSoundDef', grounds: ['snow'] }],
];
/** Sounds when a thing starts to move and when it stops. */
const STARTS = ['movementStartDef', 'movementStartSoundDef'], STOPS = ['movementStopDef', 'movementStopSoundDef'];
/** Speeds at which a thing starts to move and has stopped, in metres per second. */
const MOVES = 0.6, RESTS = 0.25;
/** Sounds when a flag goes on and off. The first field that a prefab has is used. */
const CHANGES: readonly { readonly flag: number; readonly on: readonly string[]; readonly off: readonly string[] }[] = [
  { flag: OPEN, on: ['openSound', 'openSoundDef'], off: ['closeSound', 'closeSoundDef'] },
  { flag: ON, on: ['turnOnSoundDef'], off: ['turnOffSoundDef', 'engineStopDef', 'engineStopSoundDef', 'engineStopSound'] },
  { flag: HORN, on: ['hornStart'], off: [] },
  { flag: STARTING, on: ['engineStartDef', 'engineStartSoundDef', 'startDefinition', 'engineStartSound'], off: [] },
];

interface Loop {
  readonly definition: SoundDefinition;
  readonly within: number;
  readonly offset: Readonly<Vec3>;
  voice: Voice | null;
  /** Level and rate that it should have now; a level of 0 ends it. */
  gain: number;
  rate: number;
  /** Audio time before which it does not start again. */
  rests: number;
}

interface Source {
  readonly entity: EntityKey;
  readonly sounds: PrefabSounds;
  readonly seed: number;
  flags: number;
  /** For each player of the prefab, whether its object is there now. */
  readonly shown: boolean[];
  readonly loops: (Loop | null)[];
  /** Loops that the code starts, with the rule of each. */
  readonly rules: { loop: Loop; when: 'always' | 'on' | 'moving' | 'engine' | 'water' | 'held' | 'rolling'; flag?: number; grounds?: readonly string[]; others?: readonly string[]; engine?: { start: number; full: number; fade: number; stop: number; rate: number; range: readonly [number, number] }; step?: number }[];
  /** Metres up to which any of its loops is heard. */
  readonly reach: number;
  /** Some of its loops may sound now. */
  near: boolean;
  /** Audio time before which it is too far away to matter. */
  rests: number;
  /** Time of the replay from which it is as it is now. */
  sinceMs: number;
  /** The next look does not wait for its turn. */
  fresh: boolean;
  readonly place: Vec3;
  speed: number;
  timeMs: number;
  mounted: string | null;
  moves: boolean;
  /** What the ground under it is made of. */
  ground: string;
}

/** Level of one loop of an engine at a number of turns. */
export function engineLevel(turns: number, { start, full, fade, stop }: { start: number; full: number; fade: number; stop: number }): number {
  if (turns <= start || turns >= stop) return 0;
  if (turns < full) return (turns - start) / Math.max(1, full - start);
  return turns <= fade ? 1 : (stop - turns) / Math.max(1, stop - fade);
}

/** Sounds of the things of the world: what their flags switch, doors, engines. */
export class EntitySounds {
  private readonly sources = new Map<EntityKey, Source>();
  /** The sources that have loops, and the place in this list for the next look. */
  private readonly looping: Source[] = [];
  private next = 0;
  /** Sources that are new or have other flags. */
  private readonly changed: Source[] = [];
  private readonly world: SoundWorld;
  private readonly player: PrefabPlayer;
  private readonly agenda: Agenda;

  /** Tells what the ground is made of at a place in renderer space. */
  groundOf: (place: Readonly<Vec3>) => string = () => 'dirt';

  constructor(world: SoundWorld, player: PrefabPlayer, agenda: Agenda) {
    this.world = world;
    this.player = player;
    this.agenda = agenda;
  }

  get size(): number { return this.sources.size; }

  clear(): void { this.sources.clear(); this.looping.length = 0; this.changed.length = 0; }

  /** The entity is gone at a time of the replay. */
  remove(entity: EntityKey, tMs = -Infinity): void {
    const source = this.sources.get(entity);
    if (!source) return;
    this.sources.delete(entity);
    const index = this.looping.indexOf(source);
    if (index >= 0) { this.looping[index] = this.looping[this.looping.length - 1]; this.looping.pop(); }
    const from = this.player.time(tMs);
    for (const loop of source.loops) this.end(loop, from);
    for (const { loop } of source.rules) this.end(loop, from);
  }

  /** Take over a new or changed row whose prefab has sounds. */
  see(row: EntityState, sounds: PrefabSounds, tMs: number): void {
    const known = this.sources.get(row.entity);
    const flags = row.components.flags?.entity ?? 0;
    const mounted = row.components.baseMountable?.mountedId ?? null;
    if (!known) {
      const source = this.create(row, sounds, flags);
      if (!source) return;
      source.mounted = mounted;
      source.sinceMs = tMs;
      this.sources.set(row.entity, source);
      if (source.rules.length > 0 || source.loops.some(Boolean)) { this.looping.push(source); this.renew(source); }
      return;
    }
    if (mounted !== known.mounted) {
      const none = mounted === null || mounted === '0';
      known.mounted = mounted;
      this.once(known, none ? ['dismountSoundDef'] : ['mountSoundDef'], tMs);
    }
    if (flags !== known.flags) this.change(known, flags, tMs);
  }

  /** Look at a source with the next picture: a rocket is gone after a second. */
  private renew(source: Source): void {
    if (source.fresh || (source.rules.length === 0 && !source.loops.some(Boolean))) return;
    source.fresh = true;
    source.rests = 0;
    this.changed.push(source);
  }

  private create({ entity }: EntityState, sounds: PrefabSounds, flags: number): Source | null {
    const seed = textSeed(entity);
    const rules: Source['rules'] = [];
    const loops = sounds.players.map(({ definition, immediate, within, offset }, index): Loop | null => {
      const known = sounds.definitions[definition];
      if (!known?.loop) return null;
      const loop: Loop = { definition: known, within: within ?? Infinity, offset, voice: null, gain: 1, rate: 1, rests: 0 };
      if (immediate || within !== undefined || sounds.switches.some(({ on, off }) => [...on, ...off].some(({ player }) => player === index))) return loop;
      const when = WAITING.find(({ name }) => name.test(known.name))?.when;
      if (when) rules.push({ loop, when });
      return null;
    });
    const loopOf = (id: string | undefined): Loop | null => {
      const definition = id === undefined ? undefined : sounds.definitions[id];
      return definition?.loop ? { definition, within: Infinity, offset: [0, 0, 0], voice: null, gain: 0, rate: 1, rests: 0 } : null;
    };
    for (const [field, when] of Object.entries(LOOPS)) for (const id of sounds.fields[field] ?? []) {
      const loop = loopOf(id);
      if (loop) rules.push({ loop, when });
    }
    for (const [field, flag] of Object.entries(HELD)) {
      const loop = loopOf(sounds.fields[field]?.[0]);
      // The tugboat has a flag of its own, and is the only one whose horn has an end.
      if (loop) rules.push({ loop, when: 'held', flag: flag === HORN && sounds.fields.hornStop ? TUG_HORN : flag });
    }
    for (const set of ROLLING) {
      const known = set.filter(({ field }) => sounds.fields[field] !== undefined);
      known.forEach(({ field, grounds }, index) => {
        const loop = loopOf(sounds.fields[field][0]);
        if (loop) rules.push({ loop, when: 'rolling', grounds, others: index === 0 ? known.slice(1).flatMap(other => other.grounds) : undefined });
      });
    }
    // Four loops for the water at a boat: standing, slow, medium, and fast.
    const water = sounds.fields.soundDef ?? [];
    if (water.length === 4) water.forEach((id, step) => { const loop = loopOf(id); if (loop) rules.push({ loop, when: 'water', step }); });
    for (const engine of sounds.engines) for (const { definition, start, full, fade, stop, rate } of engine.loops) {
      const loop = loopOf(definition);
      if (loop) rules.push({ loop, when: 'engine', engine: { start, full, fade, stop, rate, range: engine.range } });
    }
    const speaks = loops.some(Boolean) || rules.length > 0 || sounds.switches.length > 0 || sounds.effects.openStart !== undefined || sounds.effects.closeEnd !== undefined
      || CHANGES.some(({ on, off }) => [...on, ...off].some(field => sounds.fields[field] !== undefined)) || sounds.fields.mountSoundDef !== undefined;
    if (!speaks) return null;
    const reach = Math.max(0, ...loops.map(loop => loop ? reachOf(loop) : 0), ...rules.map(({ loop }) => reachOf(loop)));
    const source: Source = { entity, sounds, seed, reach, near: false, rests: 0, sinceMs: -Infinity, fresh: false, flags, shown: sounds.players.map(({ active }) => active), loops, rules, place: [0, 0, 0], speed: 0, timeMs: NaN, mounted: null, moves: false, ground: 'dirt' };
    for (const change of sounds.switches) {
      for (const step of holds(flags, change.flag, change.not) ? change.on : change.off) source.shown[step.player] = shows(step, source.shown[step.player]);
    }
    return source;
  }

  private change(source: Source, flags: number, tMs: number): void {
    const { sounds, flags: before } = source;
    source.flags = flags;
    source.sinceMs = tMs;
    this.renew(source);
    for (const change of sounds.switches) {
      const on = holds(flags, change.flag, change.not);
      if (on === holds(before, change.flag, change.not)) continue;
      for (const step of on ? change.on : change.off) {
        const was = source.shown[step.player], now = shows(step, was);
        source.shown[step.player] = now;
        const { definition } = sounds.players[step.player] ?? {};
        // An object that appears plays its sound once; a loop follows below.
        if (now && (!was || step.run === 'play') && definition) this.play(source, sounds.definitions[definition], tMs, step.player);
      }
    }
    if (sounds.fields.hornStop && ((flags ^ before) & TUG_HORN) !== 0) this.once(source, [(flags & TUG_HORN) !== 0 ? 'hornStart' : 'hornStop'], tMs);
    if (((flags ^ before) & OPEN) !== 0) this.door(source, (flags & OPEN) !== 0, tMs);
    for (const { flag, on, off } of CHANGES) if (((flags ^ before) & flag) !== 0 && (flag !== HORN || !sounds.fields.hornStop)) this.once(source, (flags & flag) !== 0 ? on : off, tMs);
  }

  /** The leaf of a door starts to move and arrives. */
  private door(source: Source, opens: boolean, tMs: number): void {
    const { sounds: { effects, door }, entity } = source;
    for (const field of opens ? ['openStart', 'openEnd'] : ['closeStart', 'closeEnd']) {
      const prefab = effects[field]?.[0];
      if (!prefab) continue;
      this.agenda.add(tMs + (door[field] ?? 0) * 1000, time => {
        // A door that turned around on the way does not arrive.
        if (((source.flags & OPEN) !== 0) !== opens) return;
        const place = this.world.place(entity);
        if (place) this.player.effect(prefab, { tMs: time, place: [...place], seed: source.seed + Math.round(time) });
      });
    }
  }

  private once(source: Source, fields: readonly string[], tMs: number): void {
    const field = fields.find(name => source.sounds.fields[name] !== undefined);
    if (field) this.play(source, source.sounds.definitions[source.sounds.fields[field][0]], tMs, 100);
  }

  private play(source: Source, definition: SoundDefinition | undefined, tMs: number, part: number): void {
    const place = this.world.place(source.entity);
    if (!definition || definition.loop || !place) return;
    this.player.sound(definition, { tMs, place: [...place], seed: source.seed + Math.round(tMs), follow: this.follower(source.entity, [0, 0, 0]) }, part);
  }

  private follower(entity: EntityKey, offset: Readonly<Vec3>): Follow {
    return out => {
      const place = this.world.place(entity);
      if (!place) return false;
      out[0] = place[0] - offset[0]; out[1] = place[1] + offset[1]; out[2] = place[2] + offset[2];
      return true;
    };
  }

  /** Look at the sources that are new or changed. Runs with each picture. */
  react(poseMs: number, at: number): void {
    for (let i = 0; i < this.changed.length && i < MOST_NEW; i++) {
      const source = this.changed[i];
      source.fresh = false;
      if (this.sources.get(source.entity) === source) this.look(source, poseMs, at);
    }
    this.changed.splice(0, MOST_NEW);
  }

  /** Start and end loops near the listener. Each call looks at a share of them. */
  update(poseMs: number, at: number, share = 1): void {
    const count = Math.ceil(this.looping.length * share);
    for (let k = 0; k < count; k++) {
      if (this.next >= this.looping.length) this.next = 0;
      const source = this.looping[this.next++];
      if (at >= source.rests) this.look(source, poseMs, at);
    }
  }

  private look(source: Source, poseMs: number, at: number): void {
    const place = this.world.place(source.entity);
    if (!place) return;
    const distance = this.player.pool.distance(place);
    const near = distance < source.reach * 1.1;
    // The first look after it went away ends its loops.
    if (!near && !source.near) { source.rests = at + Math.min(REST, (distance - source.reach) / FASTEST); return; }
    source.near = near;
    if (source.rules.length > 0) this.rule(source, place, poseMs);
    for (let i = 0; i < source.loops.length; i++) {
      const loop = source.loops[i];
      if (loop) this.hold(source, loop, source.shown[i] && loop.gain > 0, place, distance, at, i);
    }
    let sounding = 0;
    for (let i = 0; i < source.rules.length; i++) {
      const { loop } = source.rules[i];
      this.hold(source, loop, loop.gain > 0 && sounding < MAX_LOOPS, place, distance, at, 20 + i);
      if (loop.voice) sounding++;
    }
  }

  /** Levels of the loops of a vehicle from its speed. */
  private rule(source: Source, place: Readonly<Vec3>, poseMs: number): void {
    const seconds = (poseMs - source.timeMs) / 1000;
    if (seconds > 0 && seconds < 2) {
      const speed = Math.hypot(place[0] - source.place[0], place[1] - source.place[1], place[2] - source.place[2]) / seconds;
      if (speed < 120) source.speed += (speed - source.speed) * (1 - Math.exp(-seconds / SMOOTH));
    } else if (seconds !== 0) source.speed = 0;
    source.timeMs = poseMs;
    source.place[0] = place[0]; source.place[1] = place[1]; source.place[2] = place[2];
    const { speed, flags } = source;
    if (speed > MOVES !== source.moves && (speed > MOVES || speed < RESTS)) {
      source.moves = speed > MOVES;
      if (source.rules.some(({ when }) => when === 'moving')) this.once(source, source.moves ? STARTS : STOPS, poseMs);
    }
    if (speed > 0.4 && source.rules.some(({ when }) => when === 'rolling')) source.ground = this.groundOf(place);
    const runs = (flags & ON) !== 0;
    for (const { loop, when, engine, step, flag, grounds, others } of source.rules) {
      if (when === 'always') loop.gain = 1;
      else if (when === 'on') loop.gain = runs ? 1 : 0;
      else if (when === 'held') loop.gain = flag !== undefined && (flags & flag) !== 0 ? 1 : 0;
      else if (when === 'moving') loop.gain = speed < 0.4 ? 0 : Math.min(1, speed / ROLL_SPEED);
      else if (when === 'rolling') loop.gain = speed < 0.4 || !(grounds?.includes(source.ground) || (others && !others.includes(source.ground))) ? 0 : Math.min(1, speed / ROLL_SPEED);
      else if (when === 'water') loop.gain = Math.max(0, 1 - Math.abs(Math.min(speed / 4, 3) - (step ?? 0)));
      else if (engine) {
        const [idle, most] = engine.range;
        const turns = idle + (most - idle) * Math.min(1, speed / FULL_SPEED);
        loop.gain = runs ? engineLevel(turns, engine) : 0;
        loop.rate = turns / engine.rate;
      }
    }
  }

  private hold(source: Source, loop: Loop, wanted: boolean, place: Readonly<Vec3>, distance: number, at: number, part: number): void {
    const farthest = reachOf(loop);
    const near = distance < farthest * (loop.voice ? 1.05 : START_WITHIN);
    // Louder sounds took its place. It comes back after a while, and not at once, because
    // a loop that breaks off again and again is worse than none.
    if (loop.voice?.ended) { loop.voice = null; loop.rests = at + PAUSE; }
    if (!wanted || !near) { this.end(loop); return; }
    if (loop.voice) {
      loop.voice.gain = loop.gain;
      loop.voice.rate = loop.definition.pitch * loop.rate;
      return;
    }
    if (at < loop.rests) return;
    // The state is a little ahead of the picture.
    const start = Math.max(at, this.player.time(source.sinceMs)), { offset } = loop;
    loop.voice = this.player.pool.play(loop.definition, {
      at: start, place: [place[0] - offset[0], place[1] + offset[1], place[2] + offset[2]], follow: this.follower(source.entity, offset),
      seed: source.seed + part, gain: loop.gain, rate: loop.rate, event: source.seed + part,
    });
    if (!loop.voice) loop.rests = at + AGAIN;
  }

  private end(loop: Loop | null, from = 0): void {
    if (!loop?.voice) return;
    this.player.pool.stop(loop.voice, 0.2, from);
    loop.voice = null;
  }
}

const reachOf = ({ within, definition }: Loop): number => Math.min(within, definition.sources[0]?.max ?? 0);

const holds = (flags: number, flag: number, not: number): boolean => (flags & flag) === flag && (flags & not) === 0;

function shows({ run }: SwitchStep, now: boolean): boolean {
  if (run === 'show' || run === 'play' || run === 'fadeIn') return true;
  return run === 'hide' || run === 'stop' || run === 'fadeOut' ? false : now;
}
