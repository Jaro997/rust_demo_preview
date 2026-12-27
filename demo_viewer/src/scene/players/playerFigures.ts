import * as THREE from 'three';
import type { EntityKey, EntityState, SignalEvent, Vec3 } from '../../replay/types.ts';
import type { CullView } from '../cullView.ts';
import { LEAD_MS, type StepSink } from '../../audio/footsteps.ts';
import type { LocalModels } from '../localModels.ts';
import type { ShadowBodies } from '../world/shadows.ts';
import { BoneRows } from './boneRows.ts';
import { Crowd } from './crowd.ts';
import { COARSE_PIXELS, COARSE_SHADOW, Figure, Way, type PlayerSignal, type PlayerState } from './figure.ts';
import { placeOf } from './holster.ts';
import type { Outfit } from './look.ts';
import { PLAYER, POSE } from './motion.ts';
import { Painter } from './painter.ts';
import { buildTime, FIGURE_LIMITS, type FigureQuality } from './quality.ts';
import type { Item } from './rig.ts';
import { PlayerFiles, type Mod, type Thing } from './playerFiles.ts';
import { Skeletons } from './skeletons.ts';

/** What the figures ask the world for. */
export interface PlayerWorld {
  readonly playerKeys: Iterable<EntityKey>;
  row(entity: EntityKey): EntityState | undefined;
  childrenOf(entity: EntityKey): Iterable<EntityKey>;
  /** Lowercase path of a prefab. */
  prefabPath(prefabId: number): string | null;
  playerFeet(entity: EntityKey): Readonly<Vec3> | null;
  /** Feet and direction of the view in renderer space, and how the player goes over
   * what it stands on, when the recording tells it. */
  playerView(entity: EntityKey): { readonly feet: Vec3; readonly direction: Vec3 | null; readonly run: Vec3 | null } | null;
  /** The seat of a player, or undefined when nobody knows it. */
  seatPlace(entity: EntityKey): THREE.Matrix4 | undefined;
  /** Place of a drawn entity. */
  placeOf(entity: EntityKey): THREE.Matrix4 | undefined;
  playerHidden(entity: EntityKey): boolean;
  /** Leave out the plain bodies of these players. */
  setFigures(entities: ReadonlySet<EntityKey>): void;
}

/** A player smaller than this, in pixels, is a plain body. The larger value makes a
 * figure of it again, so a player at the limit does not flicker. */
const SMALL = 3, LARGE = 4;
/** Seconds until a figure that nobody sees gives back its memory. */
const KEEP = 20;
/** Metres from the camera within which players get their clothes before anybody looks.
 * They keep them up to the larger distance, so a player at the limit does not load again and again. */
const AHEAD = 40, AHEAD_END = 70;
/** Milliseconds after which a player whose clothes do not come shows as a plain body. */
const PATIENCE = 15_000;
/** Signals of one player that are kept. */
const MAX_SIGNALS = 64;
const HEIGHT = 1.8;
const FORWARD: Vec3 = [0, 0, 1];
/** What the game can hang on a body: the back, both thighs, and a tool or a shield. */
const HANGING = 4;

/** Clothes are looked at after this time, and those of so many players in one picture. When
 * nothing in the row tells of other ones, a part on a weapon still can. */
const DRESS_MS = 150, DRESSED = 3, SAME_MS = 1000;
/** The same for a player who was not in the picture yet. */
const DRESS_AHEAD_MS = 1000;
/** Players with the materials of the game only because their finer mesh is not made yet. All
 * others have the one for the distance until then. */
const INSTEAD = 2;
/** Players who may appear before they have any such mesh. After a jump in the replay there can
 * be sixty at once, each with a dozen draws, and then the meshes would come even later. The
 * others appear with theirs. Nobody who shows goes away again. */
const BARE = 8;
/** The nearest players keep their finer meshes until so many others are closer. */
const SLACK = 2;
/** A figure that only throws a shadow moves as if it had this share of its height. */
const UNSEEN = 0.3;

/** Where the clothes of a player come from. */
interface Seen { row: EntityState; uid: string | null | undefined; items: number; next: number }
interface Entry {
  readonly figure: Figure;
  /** When it was first in the picture. Until then it only has its clothes. */
  since: number | null;
  unseen: number;
  pixels: number;
  shown: boolean;
  /** It could show, but its mesh comes first. */
  waits: boolean;
  near: boolean;
  /** The last picture that knew the player. */
  turn: number;
  seen?: Seen;
  platform?: { entity: EntityKey; readonly inverse: THREE.Matrix4; readonly feet: Vec3 };
}
/** A player and the distance to the camera. */
interface Near { key: EntityKey; away: number }

const _point = new THREE.Vector3();
const _matrix = new THREE.Matrix4();
const _seat = new THREE.Quaternion();
const _run: Vec3 = [0, 0, 0];
const SILENT: readonly (PlayerSignal & { readonly seq: number })[] = [];

/** The players as the game draws them. */
export class PlayerFigures implements ShadowBodies {
  readonly root = new THREE.Group();
  readonly files: PlayerFiles;
  private readonly painter: Painter;
  /** It comes with the skeleton. */
  crowd?: Crowd;
  private readonly canvas: HTMLCanvasElement;
  private readonly changed: () => void;
  private readonly entries = new Map<EntityKey, Entry>();
  private skeletons?: Skeletons;
  /** The game has no skeleton for us, so plain bodies are all there is. */
  private plain = false;
  private world?: PlayerWorld;
  private time = NaN;
  private stirred = false;
  /** Figures in the picture. */
  count = 0;
  private news = true;
  private on = true;
  private disposed = false;
  private readonly signals = new Map<EntityKey, (PlayerSignal & { readonly seq: number })[]>();
  /** Grows with every picture. */
  private turn = 0;
  /** Grows with every item that becomes known. */
  private items = 0;
  /** Who plays the steps, once there is sound. */
  feet: () => StepSink | null = () => null;
  private readonly known = new Map<string, Item | null>();
  private limits = FIGURE_LIMITS.high;
  private level: FigureQuality = 'high';
  /** Players from near to far, with records that are used again. */
  private readonly order: Near[] = [];
  private readonly records: Near[] = [];
  /** Entries with meshes to work on, from near to far. */
  private readonly waiting: Entry[] = [];
  /** Players without a plain body, now and in the last picture. */
  private figures = new Set<EntityKey>();
  private lastFigures = new Set<EntityKey>();
  /** Players in this picture without a mesh that stands in. */
  private bare = 0;
  /** When `build` last ran, on the clock of the page. */
  private builtAt = 0;
  /** Players whose clothes this picture has looked at. */
  private dressed = 0;
  private readonly state: { -readonly [K in keyof PlayerState]: PlayerState[K] } = {
    feet: [0, 0, 0], look: FORWARD, platform: null, run: null, status: 0, flags: 0, poseType: 0, ladder: 0, water: 0, seat: null, emote: null,
  };

  /** `prepare` resolves when the shaders of a group are ready. `changed` asks for a new picture. */
  constructor(renderer: THREE.WebGLRenderer, game: LocalModels, prepare: (group: THREE.Group) => Promise<void> | undefined, changed: () => void) {
    this.changed = changed;
    this.painter = new Painter(renderer);
    this.canvas = renderer.domElement;
    this.canvas.addEventListener('webglcontextrestored', this.restore);
    this.files = new PlayerFiles(game, prepare, () => { this.news = true; changed(); });
    this.root.matrixAutoUpdate = this.root.matrixWorldAutoUpdate = false;
    this.files.rig.then(rig => {
      if (!this.disposed) {
        this.skeletons = new Skeletons(rig);
        this.crowd = new Crowd(renderer, this.painter, new BoneRows(renderer, rig.bones.length));
      }
      this.news = true;
      changed();
    }, (error: unknown) => {
      console.warn('Players keep their plain bodies:', error);
      this.plain = true;
      this.world?.setFigures(new Set());
      changed();
    });
  }

  private readonly restore = (): void => {
    this.painter.warm();
    for (const { figure } of this.entries.values()) figure.forget();
    this.crowd?.clear();
    this.crowd?.bones.restore();
  };

  /** How much work the figures may be. */
  get quality(): FigureQuality { return this.level; }
  set quality(level: FigureQuality) {
    if (level === this.level) return;
    this.level = level;
    this.limits = FIGURE_LIMITS[level];
    this.news = this.stirred = true;
    this.changed();
  }

  get enabled(): boolean { return this.on; }
  set enabled(on: boolean) {
    if (on === this.on) return;
    this.on = on;
    this.news = true;
    if (!on) this.clear();
  }

  /** Another replay, or none. */
  setWorld(world: PlayerWorld | undefined): void {
    this.clear();
    this.world = world;
  }

  private clear(): void {
    const feet = this.feet();
    for (const [key, { figure }] of this.entries) { figure.dispose(); feet?.drive(key, false); }
    this.entries.clear();
    this.crowd?.clear();
    this.root.children = [];
    this.count = 0;
    this.world?.setFigures(this.lastFigures = new Set());
    this.signals.clear();
    this.time = NaN;
    this.stirred = true;
  }

  /** Take the signals of a step. They come before the moment at which they show. */
  addSignals(events: readonly SignalEvent[]): void {
    for (const { player, seq, tMs, signal, text } of events) {
      if (player === null) continue;
      let list = this.signals.get(player);
      if (!list) this.signals.set(player, list = []);
      // A seek repeats those of the last seconds.
      const last = list.at(-1);
      if (last && seq <= last.seq) continue;
      list.push({ seq, tMs, signal, text });
      if (list.length > MAX_SIGNALS) list.shift();
    }
  }

  /** The world jumps to another moment. */
  setSignals(events: readonly SignalEvent[]): void {
    this.signals.clear();
    this.addSignals(events);
  }

  /** The newest signals of a player, oldest first. */
  signalsOf(entity: EntityKey): readonly (PlayerSignal & { readonly seq: number })[] { return this.signals.get(entity) ?? []; }

  /** Where shots of a player leave the weapon, with z along the barrel. False when the
   * player has no figure now. */
  muzzle(entity: EntityKey, out: THREE.Matrix4): boolean {
    const entry = this.entries.get(entity);
    return entry?.shown === true && entry.figure.muzzle(out);
  }

  /** The same for the thing in the hands, with the axes of its prefab. */
  heldPlace(entity: EntityKey, out: THREE.Matrix4): boolean {
    const entry = this.entries.get(entity);
    return entry?.shown === true && entry.figure.heldPlace(out);
  }

  /** Where the head of a player is. False when he has no figure now. */
  headPlace(entity: EntityKey, out: THREE.Vector3): boolean {
    const entry = this.entries.get(entity);
    if (!entry?.shown) return false;
    entry.figure.headPlace(out);
    return true;
  }

  /** Move and choose the figures for this picture. True when the picture has changed. */
  update(view: CullView, timeMs: number, moved: boolean): boolean {
    const { world, skeletons, crowd } = this;
    if (!this.on || !world || this.disposed) return false;
    if (!skeletons || !crowd) {
      // Nobody shall see plain bodies that turn into players a moment later.
      if (!this.plain) world.setFigures(this.lastFigures = new Set(world.playerKeys));
      return false;
    }
    const seconds = Number.isNaN(this.time) ? 0 : (timeMs - this.time) / 1000;
    if (this.refresh(seconds === 0)) this.news = true;
    if (seconds === 0 && !moved && !this.news && !Number.isNaN(this.time)) return false;
    this.time = timeMs;
    this.news = false;
    this.turn++;
    this.dressed = this.bare = 0;
    this.figures.clear();
    this.waiting.length = 0;
    const { children } = this.root;
    children.length = 0;
    crowd.begin();
    let count = 0, full = 0, fine = 0, costly = 0;
    for (const { key, away } of this.nearest(world, view)) {
      const entry = this.follow(key, away, world, view, seconds, timeMs, skeletons, crowd);
      if (!entry) continue;
      const { figure, pixels } = entry;
      if (!entry.shown) {
        if (entry.waits && figure.unfinished) this.waiting.push(entry);
        continue;
      }
      // Ones that are out of the view must not take a place from those in it.
      const seen = entry.unseen === 0;
      const mayFull = seen && full < this.limits.most + (figure.way === Way.full ? SLACK : 0);
      const mayFine = seen && fine < this.limits.mostFine;
      const way = figure.draw(pixels, mayFull, mayFine, seen && costly < INSTEAD, this.limits);
      if (figure.unfinished) this.waiting.push(entry);
      if (!seen) continue;
      count++;
      if (pixels >= this.limits.full) full++;
      if (pixels >= this.limits.fine) fine++;
      if (figure.costly) { costly++; children.push(figure.group); }
      const { member } = figure;
      if (member) member.draw(member.group.mesh, way === Way.far && pixels < COARSE_PIXELS);
    }
    for (const [key, { turn }] of this.entries) if (turn !== this.turn) this.drop(key);
    crowd.collect(children);
    this.build();
    crowd.bones.upload();
    this.tellWorld(world);
    const changed = count > 0 || this.count > 0;
    this.count = count;
    return changed;
  }

  /** Follow one player. Undefined for one without a figure. */
  private follow(key: EntityKey, away: number, world: PlayerWorld, view: CullView, seconds: number, timeMs: number, skeletons: Skeletons, crowd: Crowd): Entry | undefined {
    const place = world.playerView(key), row = world.row(key);
    const steamId = row?.components.player?.steamId;
    if (!place || !row || !steamId) return undefined;
    let entry = this.entries.get(key);
    const pixels = HEIGHT * view.pixels / Math.max(away, 0.5);
    const visible = pixels >= (entry?.shown ? SMALL : LARGE) && !world.playerHidden(key);
    const inside = inView(view, place.feet);
    if (!entry) {
      if (!visible || (away > AHEAD && !inside)) return undefined;
      this.entries.set(key, entry = { figure: new Figure(this.files, skeletons, crowd), since: null, unseen: 0, pixels, shown: false, waits: false, near: false, turn: 0 });
    }
    entry.turn = this.turn;
    if (entry.since === null) {
      if (!visible || !inside) {
        if (visible && away <= AHEAD_END) this.dress(entry, row, steamId); else this.drop(key);
        return undefined;
      }
      entry.since = performance.now();
      delete entry.seen;
    }
    const { figure } = entry, { limits } = this;
    this.look(entry, world, row, place.feet, place.direction ?? FORWARD, place.run, seconds);
    figure.follow(this.state, seconds, this.signals.get(key) ?? SILENT, timeMs);
    const seen = visible && inside;
    entry.near = visible && away < limits.shadows;
    entry.pixels = pixels;
    entry.unseen = seen ? 0 : entry.unseen + Math.abs(seconds);
    if (!seen && entry.unseen === 0) entry.unseen = Number.MIN_VALUE;
    if (entry.unseen > KEEP) { this.drop(key); return undefined; }
    if (visible) this.dress(entry, row, steamId);
    const feet = this.feet();
    if (seen || entry.near) {
      const { revision } = figure, went = figure.animate(seen ? pixels : pixels * UNSEEN, limits);
      feet?.drive(key, true);
      if (feet && went) figure.steps(LEAD_MS / 1000, (foot, gait, ago) => { feet.step(key, foot, gait, timeMs + LEAD_MS - ago * 1000); });
      if (entry.near && (figure.revision !== revision || figure.moved)) this.stirred = true;
    } else feet?.drive(key, false);
    const { bare } = figure;
    const shown = visible && figure.ready && (entry.shown || !bare || this.bare < BARE);
    entry.waits = visible && figure.ready && !shown;
    if (shown && bare) this.bare++;
    if (shown !== entry.shown) this.stirred = true;
    entry.shown = shown;
    if (shown || (visible && !figure.failed && performance.now() - entry.since < PATIENCE)) this.figures.add(key);
    return entry;
  }

  /** Go on with the meshes that stand in for figures, the most needed first. */
  private build(): void {
    const { waiting, builtAt } = this, now = performance.now();
    this.builtAt = now;
    if (!waiting.length) return;
    this.news = this.stirred = true;
    if (!this.painter.ready) return;
    let bare = 0;
    for (const { figure } of waiting) if (figure.bare) bare++;
    const deadline = now + buildTime(now - builtAt, bare);
    for (const first of [true, false]) for (const { figure } of waiting) {
      if (first !== figure.bare) continue;
      figure.unfinished?.build(deadline);
      if (performance.now() >= deadline) return;
    }
  }

  /** Tell the world who needs no plain body, when that has changed. */
  private tellWorld(world: PlayerWorld): void {
    const { figures, lastFigures } = this;
    let same = figures.size === lastFigures.size;
    if (same) for (const key of figures) if (!lastFigures.has(key)) { same = false; break; }
    if (same) return;
    world.setFigures(figures);
    this.figures = lastFigures;
    this.lastFigures = figures;
  }

  /** Have pictures painted again when better textures have come. To look at all of them takes
   * time, so it is one figure in each picture, and all only in a pause, which may bring no
   * other picture. */
  private refresh(all: boolean): boolean {
    const turn = this.turn % Math.max(this.entries.size, 1);
    let number = 0, found = false;
    for (const { figure } of this.entries.values()) {
      if ((number++ === turn || all) && figure.refresh()) found = true;
    }
    return found;
  }

  private drop(key: EntityKey): void {
    this.entries.get(key)?.figure.dispose();
    this.entries.delete(key);
    this.feet()?.drive(key, false);
    this.stirred = true;
  }

  /** Players, the ones close to the camera first. */
  private nearest(world: PlayerWorld, view: CullView): readonly Near[] {
    const { order, records } = this;
    const reach = HEIGHT * view.pixels / SMALL;
    order.length = 0;
    for (const key of world.playerKeys) {
      const feet = world.playerFeet(key);
      if (!feet) continue;
      const x = feet[0] - view.x, y = feet[1] + 1 - view.y, z = feet[2] - view.z, away = Math.sqrt(x * x + y * y + z * z);
      if (away > reach + 2) continue;
      const record = records[order.length] ??= { key, away };
      record.key = key;
      record.away = away;
      order.push(record);
    }
    order.sort(byDistance);
    if (order.length > this.limits.figures) order.length = this.limits.figures;
    return order;
  }

  /** Put what the recording says about a player into `state`. */
  private look(entry: Entry, world: PlayerWorld, { entity, components }: EntityState, feet: Vec3, look: Vec3, run: Vec3 | null, seconds: number): void {
    const { state } = this, { modelState, parent, equipment, emote } = components;
    const host = parent?.entity ?? null;
    const place = host === null ? undefined : world.placeOf(host);
    // Speed of the floor under the feet, such as the deck of a boat.
    state.platform = null;
    if (host !== null && place) {
      const last = entry.platform;
      if (last?.entity === host && seconds > 0) {
        const { feet: before } = last;
        _point.set(before[0], before[1], before[2]).applyMatrix4(last.inverse).applyMatrix4(place);
        _run[0] = (_point.x - before[0]) / seconds; _run[1] = (_point.y - before[1]) / seconds; _run[2] = (_point.z - before[2]) / seconds;
        state.platform = _run;
      }
      if (seconds !== 0 || last?.entity !== host) {
        const now = entry.platform ??= { entity: host, inverse: new THREE.Matrix4(), feet: [0, 0, 0] };
        now.entity = host;
        now.inverse.copy(place).invert();
        for (let k = 0; k < 3; k++) now.feet[k] = feet[k];
      }
    } else delete entry.platform;
    const seat = world.seatPlace(entity) ?? world.placeOf(equipment?.mountedEntity ?? host ?? '');
    state.status = components.flags?.player ?? 0;
    entry.figure.sleeps = (state.status & PLAYER.sleeping) !== 0;
    state.feet = feet;
    state.look = look;
    state.run = run;
    state.flags = modelState ? modelState.flags ?? 0 : POSE.onGround;
    state.poseType = modelState?.poseType ?? 0;
    state.ladder = modelState?.ladderType ?? 0;
    state.water = modelState?.waterLevel ?? 0;
    state.seat = seat ? _seat.setFromRotationMatrix(_matrix.extractRotation(seat)) : null;
    state.emote = emote ?? null;
  }

  /** Look at the clothes of a player. Rows are new with every step of the replay, but
   * clothes seldom are, so only another thing in the hands counts at once. */
  private dress(entry: Entry, row: EntityState, steamId: string): void {
    const { seen } = entry;
    if (seen?.row === row && seen.items === this.items) return;
    const uid = row.components.heldItem?.itemUid, now = performance.now(), ahead = entry.since === null;
    if (seen && (ahead || (seen.uid === uid && seen.items === this.items)) && (now < seen.next || this.dressed >= DRESSED)) { this.news ||= !ahead; return; }
    if (seen && seen.uid === uid && seen.items === this.items && now < seen.next + SAME_MS && sameThings(seen.row, row)) return;
    this.dressed++;
    entry.seen = { row, uid, items: this.items, next: now + (ahead ? DRESS_AHEAD_MS : DRESS_MS) };
    entry.figure.wear(this.outfit(row, steamId));
  }

  /** The parts on the weapons that a player carries, by the number of the item. */
  modsOn(player: EntityKey): Map<string, Mod[]> {
    const { world } = this, all = new Map<string, Mod[]>();
    for (const thing of world?.childrenOf(player) ?? []) {
      const uid = world?.row(thing)?.components.heldEntity?.itemUid;
      if (!world || !uid) continue;
      const mods = [...world.childrenOf(thing)].flatMap((part): Mod[] => {
        const { network, parent } = world.row(part)?.components ?? {};
        const prefab = network?.prefabId == null ? null : world.prefabPath(network.prefabId);
        return prefab !== null && parent?.bone ? [{ prefab: prefab.replace(/\.prefab$/, ''), socket: parent.bone }] : [];
      });
      if (mods.length) all.set(uid, mods.sort((a, b) => a.prefab.localeCompare(b.prefab)));
    }
    return all;
  }

  private outfit({ entity, components }: EntityState, steamId: string): Outfit {
    const chosen = components.player?.appearance ?? null;
    const { inventory, heldItem, equipment } = components;
    const parts = this.modsOn(entity);
    const things = (items: readonly { uid?: string | null; shortname: string | null; skinId: string | null }[] | undefined): Thing[] => (items ?? []).flatMap(({ uid: own, shortname, skinId }) => {
      const mods = parts.get(own ?? '');
      return shortname === null ? [] : { name: shortname, skin: skinId ?? '0', ...(mods && { mods }) };
    });
    const belt = inventory?.belt?.items ?? [];
    const uid = heldItem?.itemUid;
    const held = uid && uid !== '0' ? things(belt.filter(item => item.uid === uid))[0] ?? null : null;
    const others = things(belt.filter(item => item.uid !== uid).sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0)));
    const worn = things(inventory?.wear?.items).sort((a, b) => a.name.localeCompare(b.name));
    const backpack = worn.some(({ name }) => this.itemOf(name)?.wear?.backpack);
    // The first item of each place on the body shows.
    const taken = new Set<number>();
    const hanging: Thing[] = [];
    for (const thing of others) {
      const item = this.itemOf(thing.name)?.held;
      if (!item?.holster || taken.size >= HANGING) continue;
      const slot = placeOf(item, backpack);
      if (taken.has(slot)) continue;
      taken.add(slot);
      hanging.push(thing);
    }
    return { steamId, chosen: chosen && { packed: chosen.packed, extra: chosen.extra }, underwear: equipment?.underwear || null, worn, held, belt: hanging };
  }

  /** An item, or null while it is not known yet. */
  private itemOf(name: string): Item | null {
    const known = this.known.get(name);
    if (known !== undefined) return known;
    this.known.set(name, null);
    void this.files.item(name).then(item => {
      if (item) { this.known.set(name, item); this.items++; this.news = true; }
    });
    return null;
  }

  moved(): boolean {
    const { stirred } = this;
    this.stirred = false;
    return stirred;
  }

  casters(material: THREE.Material, passes: (x: number, y: number, z: number) => boolean): readonly THREE.Object3D[] {
    const { crowd } = this;
    if (!this.on || !crowd) return [];
    crowd.beginShadow();
    for (const { figure, shown, near, pixels } of this.entries.values()) {
      if (!shown || !near) continue;
      const { caster, world: { elements } } = figure;
      if (caster && passes(elements[12], elements[13] + HEIGHT / 2, elements[14])) crowd.cast(caster, material, pixels < COARSE_SHADOW);
    }
    return crowd.casters;
  }

  shown(material: THREE.Material): readonly THREE.Object3D[] {
    const { crowd } = this;
    if (!this.on || !crowd) return [];
    crowd.beginShadow();
    for (const { figure, shown, unseen } of this.entries.values()) {
      const member = shown && unseen === 0 ? figure.member ?? figure.caster : undefined;
      if (member) crowd.trace(member, material);
    }
    return crowd.casters;
  }

  dispose(): void {
    if (this.disposed) return;
    this.clear();
    this.disposed = true;
    this.canvas.removeEventListener('webglcontextrestored', this.restore);
    this.painter.dispose();
    this.crowd?.bones.dispose();
    this.root.removeFromParent();
  }
}

/** A ball around a player touches the picture. */
function inView({ planes }: CullView, [x, y, z]: Vec3): boolean {
  for (let i = 0; i < 24; i += 4) if (planes[i] * x + planes[i + 1] * (y + 0.9) + planes[i + 2] * z + planes[i + 3] < -1.6) return false;
  return true;
}

const byDistance = (a: Near, b: Near): number => a.away - b.away;

/** Nothing that a player has on or holds differs between two rows. */
const sameThings = ({ components: a }: EntityState, { components: b }: EntityState): boolean =>
  a.inventory === b.inventory && a.equipment === b.equipment && a.player === b.player;
