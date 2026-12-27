import type { AdvanceDelta, EffectEvent, EntityKey, EntityState, SignalEvent, Snapshot, Vec3 } from '../replay/types.ts';
import type { GroundData } from '../replay/groundTypes.ts';
import { BROKEN } from '../replay/effects.ts';
import { LANDS_MS, pieceEffect, upgradeEffect } from './breaking.ts';
import { Ambience, CALM } from './ambience.ts';
import { Buildings, hillBetween, soundSpot, wallBetween } from './buildings.ts';
import { Agenda, SoundClock } from './clock.ts';
import { EmoteSounds } from './emoteSounds.ts';
import { EntitySounds } from './entitySounds.ts';
import { Footsteps } from './footsteps.ts';
import { gameVolumes, Mixer, SHUT, type GameVolumes } from './mixer.ts';
import { PrefabPlayer } from './prefabPlayer.ts';
import { textSeed } from './random.ts';
import { Rooms } from './rooms.ts';
import { SoundFiles } from './soundFiles.ts';
import { GroundSurface } from './surface.ts';
import type { AmbientSounds, GestureSounds, PrefabSounds, SoundWorld } from './types.ts';
import { VoiceChat } from './voiceChat.ts';
import { MAX_VOICES, VoicePool } from './voicePool.ts';
import { WeaponSounds } from './weaponSounds.ts';

/** Above this speed nothing is heard, and from the lower one on fewer sounds are. */
const FASTEST = 4, THIN = 2;
/** Work that waits for a time is planned this far ahead, in milliseconds. The state is
 * ahead of the picture, so what it brings is planned at once, and a picture that takes
 * longer does not make a shot late. */
const AHEAD_MS = 250;
/** Milliseconds between two looks at the places of the sounds. */
const MOVE_MS = 50;
/** The pieces of broken things are heard up to here, the end of their template. */
const PIECES_REACH = 60;
/** Share of the loops that each look covers, so that all have a turn in 0.2 s. */
const LOOPS = 0.25;
/** Rows of a new state are read for this long in each picture, in milliseconds. */
const READ_MS = 1.5;
/** After a seek, a sound from before still plays when it started at most this long ago,
 * in milliseconds, and its recording is long enough. */
const PAST_MS = 6000;
/** Seconds in which a changed volume is reached. */
const GLIDE = 0.03;
/** Seconds of sound that the browser makes at once. The shortest pieces break off when
 * the PC is busy, and a shot may be this much behind its flash. */
const PIECE = 0.03;
/** Position of the main slider at which the replay is as loud as the game on this PC. */
const AS_LOUD = 50;
/** Seconds after which all sounds that were stopped have ended. */
const OVER = 0.06;
/** The ears are in a cave when they are this far below the ground, in metres. */
const CAVE = 1.5;
const HOUR_MS = 3_600_000;
/** Folders of the steps. */
const STEPS = /^(footstep|jump)/;
/** Explosions of the game, loaded before the first one happens. */
const EXPLOSIONS = [
  'assets/prefabs/tools/c4/effects/c4_explosion.prefab', 'assets/prefabs/weapons/satchelcharge/effects/satchel-charge-explosion.prefab',
  'assets/prefabs/weapons/rocketlauncher/effects/rocket_explosion.prefab', 'assets/prefabs/weapons/rocketlauncher/effects/rocket_explosion_hv.prefab',
  'assets/prefabs/weapons/rocketlauncher/effects/rocket_explosion_incendiary.prefab', 'assets/prefabs/weapons/f1 grenade/effects/f1grenade_explosion.prefab',
];
const PLAYER_PREFAB = 'assets/prefabs/player/player.prefab';

export interface SoundSettings {
  /** On or off, and levels from 0 to 100. */
  readonly sound: boolean;
  readonly volume: number;
  readonly gameVolume: number;
  readonly voiceVolume: number;
  readonly ambientVolume: number;
}

/** What the controller tells the sounds. */
export interface SoundSurface {
  open(session: string | null): void;
  setGround(ground: GroundData | null): void;
  setSnapshot(snapshot: Snapshot): void;
  applyDelta(delta: AdvanceDelta): void;
  /** One picture of the page at a time of the replay. */
  frame(poseMs: number, playing: boolean, speed: number): void;
  reset(): void;
  dispose(): void;
}

interface Parts {
  readonly context: AudioContext;
  readonly mixer: Mixer;
  readonly files: SoundFiles;
  readonly pool: VoicePool;
  readonly player: PrefabPlayer;
  readonly entities: EntitySounds;
  readonly weapons: WeaponSounds;
  readonly steps: Footsteps;
  readonly voices: VoiceChat;
  readonly rooms: Rooms;
  readonly ambience: Ambience | null;
  readonly emotes: EmoteSounds | null;
}

/** Loudness as the ear feels it: the game's own curve from a volume to a level. */
export const sliderLevel = (percent: number): number => (Math.max(0, Math.min(100, percent)) / 100) ** Math.log2(Math.sqrt(10));

/** The sounds of a replay. They are made from the installed game by the launcher of
 * this PC; without it, and before the first click, the page is silent. */
export class ReplaySound implements SoundSurface {
  parts: Parts | null = null;
  private readonly world: SoundWorld;
  private readonly makeContext: () => AudioContext;
  private settings: SoundSettings = { sound: true, volume: 100, gameVolume: 100, voiceVolume: 100, ambientVolume: 60 };
  private starting = false;
  private disposed = false;
  private readonly clock = new SoundClock();
  private readonly agenda = new Agenda();
  private readonly buildings = new Buildings();
  private readonly spot: Vec3 = [0, 0, 0];
  private volumes: GameVolumes = gameVolumes(null);
  private ground: GroundSurface | null = null;
  private session: string | null = null;
  /** Rows of the newest full state that are not read yet. */
  private unread: readonly EntityState[] = [];
  private readFrom = 0;
  /** Rows whose prefab is still loading. */
  private readonly later = new Map<string, Set<EntityKey>>();
  private readonly names = new Map<number, string>();
  private readonly expected = new Set<string>();
  private stateMs = 0;
  private speed = 1;
  private audible = false;
  /** A seek happened, so the next picture sets the clock. */
  private jumped = false;
  private moved = 0;
  private closing: ReturnType<typeof setTimeout> | undefined;
  /** Rows were read only for the walls, because nothing was to be heard. */
  private deaf = false;
  /** Movements that began before a seek. They need the rows, which are read first. */
  private begun: readonly SignalEvent[] = [];
  /** Milliseconds of work since the last reading, and the longest picture. */
  readonly cost = { frames: 0, sum: 0, most: 0, voices: 0 };

  constructor(world: SoundWorld, makeContext = (): AudioContext => new AudioContext({ latencyHint: PIECE })) {
    this.world = world;
    this.makeContext = makeContext;
  }

  /** Browsers start sound only after a click or a key; call this in its handler. */
  wake(): void {
    if (this.disposed || !this.settings.sound) return;
    if (this.parts) { if (this.audible) this.run(true); return; }
    if (!this.starting) { this.starting = true; void this.start(); }
  }

  private async start(): Promise<void> {
    const context = this.makeContext();
    const files = new SoundFiles(data => context.decodeAudioData(data));
    const [groups, surfaces, shoes, nature, gestures] = await Promise.all([
      files.mixer(), files.json<Record<string, string[]>>('surfaces'), files.json<Record<string, string>>('shoes'), files.json<AmbientSounds>('ambience'),
      files.json<GestureSounds>('gestures'),
    ]);
    if (this.disposed || !groups) {
      // No game is installed: the page stays silent.
      void context.close();
      return;
    }
    this.volumes = gameVolumes(groups.volumes ?? null);
    const mixer = new Mixer(context, groups.groups, context.destination, groups.underwater ?? undefined);
    const pool = new VoicePool(context, mixer, files, place => this.blocked(pool.listener.place, place));
    const at = (tMs: number): number => this.clock.at(tMs);
    const player = new PrefabPlayer(files, pool, at);
    const weapons = new WeaponSounds(this.world, player, this.agenda, this.buildings);
    const steps = new Footsteps(this.world, player, this.buildings, surfaces ?? {}, shoes ?? {});
    steps.weaponOf = row => weapons.prefabOf(weapons.weaponOf(row));
    const voices = new VoiceChat(context, mixer, pool, this.world, at);
    const entities = new EntitySounds(this.world, player, this.agenda);
    entities.groundOf = ([x, , z]) => this.ground?.at(-x, z) ?? 'dirt';
    const ambience = nature ? new Ambience(nature, pool) : null;
    ambience?.setGround(this.ground);
    const emotes = gestures ? new EmoteSounds(this.world, player, gestures) : null;
    this.parts = { context, mixer, files, pool, player, weapons, steps, voices, entities, ambience, emotes, rooms: new Rooms(this.world, files) };
    files.withPrefab(PLAYER_PREFAB, ({ voice }) => { if (voice) voices.setShape(voice.source, voice.output); });
    steps.setGround(this.ground);
    steps.prepare();
    // The explosions and hits of a raid come without a warning. The folder of the hits has
    // the steps as well, which are far too many.
    for (const effect of EXPLOSIONS) player.prepare(effect);
    for (const [kind, [effect]] of Object.entries(surfaces ?? {})) if (!STEPS.test(kind)) player.prepare(effect);
    this.applyVolumes(0);
    voices.open(this.session);
    this.jumped = true;
    this.audible = false;
    // Rows that came before are read again for their sounds.
    this.reread();
  }

  /** What the game counts as in the way and the page knows: building blocks and hills. */
  private blocked(ear: Readonly<Vec3>, place: Readonly<Vec3>): boolean {
    const spot = soundSpot(ear, place, this.spot);
    return wallBetween(this.buildings, ear, spot) || hillBetween((x, z) => this.world.groundAt(x, z), ear, spot);
  }

  /** True when a wall, a closed door, or a hill covers one place from the other, both in
   * renderer space. It also works without the sounds of the game. */
  covers(from: Readonly<Vec3>, to: Readonly<Vec3>): boolean {
    return wallBetween(this.buildings, from, to) || hillBetween((x, z) => this.world.groundAt(x, z), from, to);
  }

  private reread(): void {
    this.unread = this.world.rows();
    this.readFrom = 0;
    this.deaf = false;
  }

  configure(settings: SoundSettings): void {
    const was = this.settings.sound;
    this.settings = settings;
    this.applyVolumes(GLIDE);
    if (was && !settings.sound) this.quiet();
    // The clock and the voices of the players take their new place.
    if (!was && settings.sound) {
      this.jumped = true;
      if (this.deaf) this.reread();
    }
    if (this.parts) this.parts.pool.open = settings.sound;
  }

  private applyVolumes(glide: number): void {
    if (!this.parts) return;
    const { settings, volumes, parts: { mixer, context } } = this;
    const set = ({ gain }: GainNode, percent: number, level = 1): void => {
      const value = sliderLevel(percent) * level;
      if (glide > 0 && context.state === 'running') gain.setTargetAtTime(value, context.currentTime, glide);
      else gain.value = value;
    };
    set(mixer.master, settings.volume, volumes.master / sliderLevel(AS_LOUD));
    set(mixer.game, settings.gameVolume, volumes.game);
    set(mixer.voice, settings.voiceVolume, volumes.voices);
    set(mixer.ambience, settings.ambientVolume);
  }

  /** Nothing is heard from now on. What sounds now is over when it is heard again. */
  private quiet(): void {
    this.run(false, OVER);
    this.drop();
  }

  /** Let the audio run or stand still. */
  private run(on: boolean, seconds = SHUT): void {
    this.audible = on;
    if (!this.parts) return;
    const { context, mixer } = this.parts;
    clearTimeout(this.closing);
    mixer.shut(!on);
    if (on) void context.resume();
    else this.closing = setTimeout(() => { void context.suspend(); }, seconds * 1000);
  }

  /** End all sounds, and forget those that wait for their time. */
  private drop(): void {
    this.agenda.clear();
    this.begun = [];
    if (!this.parts) return;
    const { pool, mixer, weapons, ambience, voices } = this.parts;
    pool.stopAll();
    voices.silence();
    mixer.echoes.clear();
    weapons.stop();
    ambience?.clear();
  }

  // ---------------------- replay ----------------------

  open(session: string | null): void {
    this.session = session;
    // Another recording may not tell its time of the day.
    const { ambience } = this.parts ?? {};
    if (ambience) ambience.weather = { ...CALM };
    // The app's own window needs no click first. A browser waits for the next one.
    if (session !== null) this.wake();
    this.parts?.voices.open(session);
  }

  setGround(ground: GroundData | null): void {
    this.ground = ground ? new GroundSurface(ground) : null;
    this.parts?.steps.setGround(this.ground);
    this.parts?.ambience?.setGround(this.ground);
  }

  setSnapshot(snapshot: Snapshot): void {
    this.forget();
    this.stateMs = snapshot.tMs;
    this.unread = snapshot.entities;
    this.jumped = true;
    if (!this.parts) return;
    // The clock is set by the next picture; sounds from before the seek follow it.
    const past = (snapshot.effects ?? []).filter(({ tMs, type }) => type === 0 && snapshot.tMs - tMs < PAST_MS);
    this.agenda.add(snapshot.tMs, () => { for (const effect of past) this.effect(effect); });
    this.begun = snapshot.signals;
    // What was used here a moment ago is used again soon.
    for (const { type, prefab, prefabId } of snapshot.effects ?? []) if (type === 0) this.expect(prefab ?? `#${prefabId}`);
  }

  private forget(): void {
    this.drop();
    this.buildings.clear();
    this.later.clear();
    this.unread = [];
    this.readFrom = 0;
    this.deaf = false;
    if (!this.parts) return;
    const { entities, weapons, steps, emotes } = this.parts;
    emotes?.clear();
    entities.clear();
    weapons.clear();
    steps.clear();
  }

  applyDelta(delta: AdvanceDelta): void {
    const before = this.stateMs;
    this.stateMs = delta.tMs;
    for (const entity of delta.removed) this.buildings.remove(entity);
    if (!this.parts) {
      for (const row of delta.changed) this.seeWall(row);
      return;
    }
    const { context, entities, weapons, steps, emotes } = this.parts;
    if (this.audible && !this.jumped && context.state === 'running') this.clock.cover(before, context.currentTime);
    for (const entity of delta.removed) {
      entities.remove(entity, delta.tMs);
      weapons.remove(entity);
      steps.remove(entity);
      emotes?.remove(entity);
    }
    for (const row of delta.changed) this.see(row);
    if (!this.settings.sound || this.speed > FASTEST) { this.agenda.clear(); return; }
    // They wait for the picture that shows them. Until then, their files load.
    for (const effect of delta.effects ?? []) {
      if (effect.type === 0) this.expect(effect.prefab ?? `#${effect.prefabId}`);
      this.agenda.add(effect.tMs, () => this.effect(effect));
    }
    for (const signal of delta.signals) this.agenda.add(signal.tMs, () => weapons.signal(signal));
    // The picture is drawn next, and that can take longer than a shot may wait.
    if (this.audible && !this.jumped && context.state === 'running') this.agenda.run(delta.tMs);
  }

  /** Continue the reloads and other movements that began before a seek. */
  private goOn(): void {
    const { begun } = this;
    this.begun = [];
    for (const signal of begun) this.parts?.weapons.signal(signal);
  }

  /** Load the sounds of a prefab the first time that it is about to be used. */
  private expect(prefab: string): void {
    if (this.expected.has(prefab)) return;
    this.expected.add(prefab);
    this.parts?.player.prepare(prefab);
  }

  private effect(effect: EffectEvent): void {
    const { parts } = this;
    if (!parts) return;
    if (effect.type === 1) { parts.weapons.bullet(effect); return; }
    const { position, entity, local } = effect;
    let place: Vec3 | null = position ? [-position[0], position[1], position[2]] : null;
    if (!place && entity) { const at = this.world.place(entity); place = at ? [...at] : null; }
    if (!place) return;
    if (effect.type === BROKEN) { this.breakUp(effect, place); return; }
    if (effect.type !== 0) return;
    // An effect on something that moves goes along with it.
    const base = entity && local ? this.world.place(entity) : null;
    const dx = base ? place[0] - base[0] : 0, dy = base ? place[1] - base[1] : 0, dz = base ? place[2] - base[2] : 0;
    parts.player.effect(effect.prefab ?? `#${effect.prefabId}`, {
      tMs: effect.tMs, place, seed: effect.seq,
      follow: base && entity ? out => {
        const now = this.world.place(entity);
        if (now) { out[0] = now[0] + dx; out[1] = now[1] + dy; out[2] = now[2] + dz; }
        return true;
      } : null,
    });
  }

  /** A building block has a better grade now. The game tells it to the players in a way
   * that the demo does not give to the page, so the change of the grade stands for it. */
  private upgrade(entity: EntityKey, grade: number): void {
    const prefab = upgradeEffect(grade), tMs = this.stateMs;
    if (!prefab || !this.parts || !this.settings.sound || this.speed > FASTEST) return;
    this.expect(prefab);
    this.agenda.add(tMs, () => {
      const place = this.world.place(entity);
      if (place) this.parts?.player.effect(prefab, { tMs, place: [...place], seed: textSeed(entity) + Math.round(tMs) });
    });
  }

  /** The pieces of a broken entity land. */
  private breakUp({ prefabId, number, seq, tMs }: EffectEvent, place: Vec3): void {
    const { parts, agenda } = this;
    if (!parts || parts.pool.distance(place) > PIECES_REACH) return;
    const land = (materials: readonly string[]): void => {
      const effect = pieceEffect(this.world.prefabName(prefabId) ?? '', number, materials);
      if (!effect) return;
      parts.files.prefab(effect);
      const at = tMs + LANDS_MS;
      agenda.add(at, () => parts.player.effect(effect, { tMs: at, place, seed: seq }));
    };
    if (number !== null) land([]);
    else parts.files.withPrefab(`#${prefabId}`, sounds => land(sounds.materials));
  }

  /** Take over a building block or a door. */
  private seeWall(row: EntityState): void {
    const { network: { prefabId }, building, player } = row.components;
    if (prefabId === null || player) return;
    const name = this.world.prefabName(prefabId);
    if (!building) { this.buildings.door(row, name); return; }
    const grade = this.buildings.see(row, name);
    if (grade !== null) this.upgrade(row.entity, grade);
  }

  /** Take over a row for everything that needs it. */
  private see(row: EntityState): void {
    this.seeWall(row);
    const { parts } = this;
    const { components } = row;
    const id = components.network.prefabId;
    if (!parts || id === null || components.building) return;
    if (components.player) {
      parts.emotes?.see(row.entity, components.emote ?? null);
      parts.weapons.watch(row, this.stateMs);
      return;
    }
    if (components.environment && parts.ambience) parts.ambience.weather.hour = components.environment.dayMs / HOUR_MS;
    if (components.heldEntity) parts.weapons.see(row);
    let name = this.names.get(id);
    if (name === undefined) this.names.set(id, name = `#${id}`);
    const sounds = parts.files.prefab(name);
    if (sounds) this.take(row, sounds);
    else if (sounds === undefined) {
      const known = this.later.get(name);
      if (known) known.add(row.entity);
      else {
        const list = new Set([row.entity]);
        this.later.set(name, list);
        parts.files.withPrefab(name, loaded => {
          for (const entity of this.later.get(name) ?? []) {
            const now = this.world.row(entity);
            if (now) this.take(now, loaded);
          }
          this.later.delete(name);
        });
      }
    }
  }

  private take(row: EntityState, sounds: PrefabSounds): void {
    this.parts?.weapons.seePart(row, sounds);
    // The shot of a weapon that somebody has will soon be needed.
    if (row.components.heldEntity) for (const field of ['attackFX', 'silencedAttack', 'muzzleBrakeAttack']) for (const prefab of sounds.effects[field] ?? []) this.expect(prefab);
    for (const field of ['openStart', 'openEnd', 'closeStart', 'closeEnd']) for (const prefab of sounds.effects[field] ?? []) this.expect(prefab);
    const id = row.components.network.prefabId;
    if (id !== null) this.expect(`#${id}`);
    this.parts?.entities.see(row, sounds, this.stateMs);
  }

  frame(poseMs: number, playing: boolean, speed: number): void {
    const { parts } = this;
    const from = performance.now();
    if (!parts || !this.settings.sound) { this.read(from); return; }
    const { context, pool, mixer, entities, steps, voices, rooms, emotes } = parts;
    const audible = playing && speed <= FASTEST;
    if (audible !== this.audible) {
      this.audible = audible;
      if (audible) this.clock.reset();
      this.run(audible);
    }
    // Too fast for sounds. They start anew when the replay is slower again.
    if (speed !== this.speed && speed > FASTEST) { this.drop(); this.jumped = true; }
    pool.open = speed <= FASTEST;
    this.speed = speed;
    this.read(from);
    // The audio clock stands still until the sound runs.
    if (!audible || context.state !== 'running') return;
    this.clock.sync(poseMs, context.currentTime, speed);
    pool.speed = speed;
    pool.limit = speed >= THIN ? MAX_VOICES / 2 : MAX_VOICES;
    this.listen();
    if (this.jumped) { this.jumped = false; voices.seek(poseMs); }
    if (this.begun.length > 0 && this.unread.length === 0) this.goOn();
    this.agenda.run(poseMs + AHEAD_MS * speed);
    steps.update(poseMs);
    emotes?.update(poseMs + AHEAD_MS * speed);
    entities.react(poseMs, context.currentTime);
    voices.update(poseMs, speed);
    if (from - this.moved >= MOVE_MS) {
      this.moved = from;
      pool.update();
      voices.move();
      mixer.update();
      entities.update(poseMs, context.currentTime, LOOPS);
      this.surround(poseMs);
      mixer.echoes.set(rooms.at(pool.listener.place, from));
    }
    const spent = performance.now() - from;
    this.cost.frames++;
    this.cost.sum += spent;
    this.cost.most = Math.max(this.cost.most, spent);
    this.cost.voices = Math.max(this.cost.voices, pool.count);
  }

  /** Wind, waves, and caves around the ears. */
  private surround(poseMs: number): void {
    const { ambience, mixer, context, pool: { listener: { place: [x, y, z] } } } = this.parts!;
    const under = y < (this.ground?.waterAt(-x, z) ?? -Infinity);
    const ground = this.world.groundAt(x, z);
    const deep = ground !== null && y < ground - CAVE;
    mixer.dive(under && !deep);
    ambience?.update(poseMs, context.currentTime, under && !deep, deep);
  }

  /** The ears are where the camera is. */
  private listen(): void {
    const { place, right } = this.parts!.pool.listener;
    const { view } = this.world;
    for (let k = 0; k < 3; k++) { right[k] = view[k]; place[k] = view[12 + k]; }
  }

  /** Read some rows of the newest full state. */
  private read(from: number): void {
    const { unread } = this;
    if (this.world.empty || this.readFrom >= unread.length) return;
    this.deaf ||= !this.parts || !this.settings.sound;
    while (this.readFrom < unread.length) {
      const { entity } = unread[this.readFrom++];
      // The row may have changed since then.
      const row = this.world.row(entity);
      if (row) { if (this.deaf) this.seeWall(row); else this.see(row); }
      if ((this.readFrom & 63) === 0 && performance.now() - from > READ_MS) return;
    }
    this.unread = [];
    this.readFrom = 0;
  }

  reset(): void {
    this.forget();
    this.open(null);
    this.setGround(null);
    this.quiet();
  }

  dispose(): void {
    this.reset();
    clearTimeout(this.closing);
    this.disposed = true;
    void this.parts?.context.close();
    this.parts = null;
  }
}
