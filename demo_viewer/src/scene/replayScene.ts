import * as THREE from 'three';
import { AssetLibrary, loadCatalogs } from './assets.ts';
import { supportsLocalTextures } from './localMaterial.ts';
import { compareBlended, compareOpaque } from './drawOrder.ts';
import { LOAD_PRIORITY } from './loadQueue.ts';
import { createPool, cutPool, type DrawPool } from './drawPool.ts';
import { drawPoolRuns } from './poolRuns.ts';
import { GpuWarmup } from './gpuWarmup.ts';
import { commonModels, modelsOf } from './modelRequests.ts';
import type { AssetCatalog } from './assets.ts';
import { DecorObjects } from './decorObjects.ts';
import { EarlyBases } from './earlyBases.ts';
import { HIDE_COVERED, Occlusion } from './occlusion.ts';
import { SceneEffects, SMOKE_LEVELS } from './effects/sceneEffects.ts';
import { Blasts } from './blasts.ts';
import { FlyCamera } from './camera.ts';
import { CameraWalls } from './cameraWalls.ts';
import { CullView } from './cullView.ts';
import { bakeAirTextures, type AirTextures } from './world/airTextures.ts';
import { HAZE_DENSITY, installAtmosphere, type BiomeGrade } from './world/atmosphere.ts';
import { DynamicResolution, GpuClock } from './world/dynamicResolution.ts';
import { Frame, Front, type Layer } from './world/frame.ts';
import { InBetween } from './world/inBetween.ts';
import type { Shot } from './world/middle.ts';
import { sampled } from './materialAlpha.ts';
import { setAnisotropy } from './textureFilter.ts';
import { SunShadow } from './world/shadows.ts';
import { Sky } from './world/sky.ts';
import { setGroundCover } from './world/groundCover.ts';
import { railPlacements } from './world/rails.ts';
import { Vegetation } from './world/vegetation.ts';
import { biomeBlend, strongestBiome, USUAL_BLEND, type BiomeAt } from './world/biomes.ts';
import { WorldObjects } from './worldObjects.ts';
import type { EntityVisual, PlayerView, SceneWarning } from './worldObjects.ts';
import { EMPTY } from './worldDiff.ts';
import { MAX_SCENE_LABELS } from './labels.ts';
import { labelSample, LabelRenderer, type LabelHit } from './labelRenderer.ts';
import { PLAIN, type LabelSign } from './labelContent.ts';
import { builtinSamples } from './modelBatches.ts';
import { LabelRows } from './labelRows.ts';
import { TerrainLayer } from './terrainLayer.ts';
import type { TerrainOptions } from './terrainLayer.ts';
import { OwnView } from './players/ownView.ts';
import { PlayerFigures } from './players/playerFigures.ts';
import type { StepSink } from '../audio/footsteps.ts';
import { Shots } from './shots.ts';
import { SceneSounds } from './soundWorld.ts';
import { stateWord } from '../playerState.ts';
import { ViewState } from './viewState.ts';
import { SightLines } from './sightLines.ts';
import { castGround } from './solids/groundRay.ts';
import type { Hit } from './solids/solidShape.ts';
import { EDGE_SAMPLES, GRASS_SHARES, SHADOW_MAPS, TEXTURE_SHARES, TREE_PIXELS, type GraphicsSettings } from '../graphics.ts';
import type { InfoRules, PlayerLabelToggles, ViewToggles } from '../viewTypes.ts';
import type { AdvanceDelta, DecorPlacement, EarlyEntity, EntityState, Snapshot, EntityLook, Vec3 } from '../replay/types.ts';
import type { TerrainData } from '../replay/types.ts';

/** Coordinate scene systems and expose derived render information. The UI and
 * replay worker keep ownership of their state. */
export const WARN_CATALOG_LOADING = 'The asset catalog is loading. World models appear when it finishes.';
export const WARN_CATALOG_FAILED_PREFIX = 'The asset catalog could not load: ';
export const WARN_CATALOG_FAILED_SUFFIX = '. Download the models in the launcher: Settings > Models. Buildings, deployables, and players cannot render without them.';
export const WARN_LABELS_OVERFLOW = `Only the nearest ${MAX_SCENE_LABELS} visible scene labels are drawn. Current names and proxy information remain available through entities and players.`;

/** Background where the sky is not shown, such as below the ground, in sRGB. */
const BACKGROUND_HEX = 0x17191b;
/** First camera pose relative to the first player: high enough to see over a base. */
const START_CAMERA_OFFSET: readonly [number, number, number] = [12, 14, 12];
/** Pixels beside a name, a square, or a body that still hit the player. The crosshair
 * gets more, because nobody sees it as a pointer. */
const POINTER_SLACK = { name: 2, square: 6, body: 4 }, CROSSHAIR_SLACK = { name: 6, square: 8, body: 10 };
/** From the eyes down to the chest, in metres. */
const CHEST = 0.3;
const _chest = new THREE.Vector3();
const _ahead = new THREE.Vector3();
const _from = new THREE.Vector3();
const NOBODY: ReadonlySet<string> = new Set();
/** The follow camera stays this far above the ground, in metres. */
const GROUND_GAP = 0.3;
/** Camera offset from the terrain centre when no player positioned the camera. */
const TERRAIN_CAMERA_OFFSET: readonly [number, number, number] = [35, 25, 35];
const MAX_PIXEL_RATIO = 2;
/** Things move in every picture up to this distance in metres for each pixel that one
 * metre has at a distance of one metre: 150 m on a screen with 1440 lines. */
const NEARBY_SHARE = 0.12;
/** Time without a replay after which the common models load anyway. */
const PRELOAD_DELAY_MS = 1000;
const TERRAIN_WAIT_MS = 1500;
/** Pictures of the same moment after which the replay counts as resting. */
const STILL_PICTURES = 3;
/** The piece of `work` that draws the first half of a picture, and the one that completes it. */
export const RENDER = 'render', FINISH = 'finish';

export class ReplayScene {
  readonly controls: FlyCamera;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly objects = new THREE.Group();
  private readonly decorRoot = new THREE.Group();
  private readonly observer: ResizeObserver;
  private readonly catalogRequest = new AbortController();
  private catalog?: AssetCatalog;
  /** World and decor share the loaded models. They stay in memory when another
   * replay opens. */
  private assets?: AssetLibrary;
  /** The common models wait until they cannot delay a first picture. */
  private preload: 'waiting' | 'started' = 'waiting';
  private preloadTimer: ReturnType<typeof setTimeout> | undefined;
  /** Looks announced before the catalog or the first picture. */
  private pendingLooks: EntityLook[] = [];
  /** Settles when the one catalog request ends: null on success (or after
   * dispose), or the user-facing failure message. Never rejects. */
  readonly catalogLoad: Promise<string | null>;
  private world?: WorldObjects;
  private figures?: PlayerFigures;
  /** Who plays the steps of the drawn players. */
  feet: () => StepSink | null = () => null;
  /** Tells if a wall or a hill covers one place from the other. */
  covered: (from: Readonly<Vec3>, to: Readonly<Vec3>) => boolean = () => false;
  /** Tells if two players belong together. */
  mates: (a: EntityState | undefined, b: EntityState | undefined) => boolean = () => false;
  private readonly shots = new Shots(entity => this.world?.row(entity)?.components.baseProjectile !== undefined);
  private readonly blasts = new Blasts();
  private aimed: string | null = null;
  private readonly sign: LabelSign = { ...PLAIN };
  /** Moment of the replay on the screen. */
  private poseMs = 0;
  /** The moment of the picture before, and for how many pictures it is the same. */
  private lastPoseMs = 0;
  private still = 0;
  private early?: EarlyBases;
  /** Undefined without the files of the game. */
  private effects?: SceneEffects;
  /** Early objects that arrived before the catalog. */
  private pendingEarly: EarlyEntity[] = [];
  private decor?: DecorObjects;
  private decorPlacements: readonly DecorPlacement[] = [];
  private rails: readonly DecorPlacement[] = [];
  private biomeAt?: BiomeAt;
  private blendAt?: ReturnType<typeof biomeBlend>;
  private mapSeed: number | null = null;
  private vegetation?: Vegetation;
  private readonly resize: () => void;
  /** Pixels of the picture against those of the window, along each side. */
  private resolution = 1;
  /** The size of the picture without the changes that hold a frame rate. The detail of far
   * things follows it, so that these changes stay unseen. */
  private readonly picture = { width: 1, height: 1 };
  private readonly dynamic = new DynamicResolution();
  private readonly gpuClock: GpuClock;
  /** A picture for a file has all its pixels, whatever frame rate has to be held. */
  private whole = false;
  /** Milliseconds for one picture, or zero when no frame rate has to be held. */
  private budget = 0;
  /** The next picture gets another size. */
  private resizes = false;
  /** The last update has drawn a new picture. */
  drawn = false;
  /** Holds the names. They are in the world, or on top of a picture with fewer pixels. */
  private readonly signs = new THREE.Group();
  private readonly signScene = new THREE.Scene();
  /** Makes pictures between the drawn ones. Undefined unless the settings want them. */
  private between?: InBetween;
  /** The last picture. Its camera stays while the user turns the one of the scene. */
  private readonly shot: Shot = { camera: new THREE.PerspectiveCamera(), ms: 0, cut: 0 };
  private rig = '';
  /** Pictures wait for `show`. */
  private doubles = false;
  /** How often `show` still has something new. */
  private unseen = 0;
  /** Grows whenever something else than a step of `work` changes the scene. */
  changes = 0;
  private textureShare = 0;
  private snapshot: Snapshot = EMPTY;
  /** Deltas received before the catalog created the world; replayed on creation. */
  private pendingDeltas: AdvanceDelta[] = [];
  private assetError?: string;
  private disposed = false;
  private positioned = false;
  private selected: string | null = null;
  private readonly terrain: TerrainLayer;
  private readonly pickRay = new THREE.Raycaster();
  private readonly pickPoint = new THREE.Vector2();
  private concealed: string | null = null;
  /** The player whom the camera follows. */
  private watched: string | null = null;
  /** The walls end them, also those that wait for their first test at the moment. */
  private readonly sightLines = new SightLines((from, way, hit) => {
    this.castWalls(from, way, hit);
    castGround((x, z) => this.terrain.heightAt(x, z), from, way, hit);
  }, (player, out) => this.figures?.headPlace(player, out) ?? false);
  private readonly views = new ViewState();
  /** Graphics that the parts of the scene have now. */
  private appliedGraphics: GraphicsSettings | null = null;
  private readonly labels: LabelRenderer;
  private readonly playerLabels = new LabelRows();
  private readonly view = new CullView();
  /** The same without what Follow cuts away. */
  private readonly cutView = new CullView();
  private readonly canvas: HTMLCanvasElement;
  private readonly frame: Frame;
  /** Players that show through walls. */
  private readonly revealed: Front;
  /** The hands of the player through whose eyes the camera looks. */
  private readonly hands: Front;
  private own?: OwnView;
  private readonly fog: THREE.FogExp2;
  private readonly grade: BiomeGrade;
  private readonly shadow: SunShadow;
  private readonly pool?: DrawPool;
  private readonly occlusion?: Occlusion;
  private readonly air: AirTextures;
  private readonly sky: Sky;
  private readonly warmup: GpuWarmup;
  /** The first picture of the open replay is on screen. */
  private opened = false;
  /** Until this time, the terrain of a live demo may still arrive. */
  private terrainDue = 0;
  /** The next update must draw although the view did not change. */
  private stale = true;

  constructor(canvas: HTMLCanvasElement, isEditing: (target: unknown) => boolean, renderer?: THREE.WebGLRenderer) {
    this.canvas = canvas;
    // The picture gets its smooth edges and its exact depth in the frame.
    this.renderer = renderer ?? new THREE.WebGLRenderer({ canvas, antialias: false, depth: false, reversedDepthBuffer: true });
    this.frame = new Frame(this.renderer);
    this.gpuClock = new GpuClock(this.renderer.getContext() as WebGL2RenderingContext);
    this.revealed = new Front(this.scene);
    this.hands = new Front(this.scene);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setOpaqueSort(compareOpaque);
    this.renderer.setTransparentSort(compareBlended);
    this.scene.background = new THREE.Color().setHex(BACKGROUND_HEX, THREE.SRGBColorSpace);
    const { sun, fog, grade } = installAtmosphere(this.renderer, this.scene);
    this.fog = fog;
    this.grade = grade;
    // Before anything that builds shaders, which depend on it.
    this.pool = createPool(this.renderer, [this.objects, this.decorRoot]);
    if (this.pool) drawPoolRuns(this.renderer);
    if (HIDE_COVERED && this.pool && Occlusion.supported(this.renderer)) this.occlusion = new Occlusion(this.renderer, this.pool);
    this.shadow = new SunShadow(this.renderer, this.scene, sun, this.pool);
    this.air = bakeAirTextures(this.renderer);
    this.sky = new Sky(this.scene, this.air, grade);
    this.scene.add(this.objects, this.decorRoot, this.sightLines.root);
    if (this.pool) this.scene.add(this.pool.root);
    this.controls = new FlyCamera(isEditing);
    this.controls.setPosition([...START_CAMERA_OFFSET] as [number, number, number]);
    this.controls.camera.lookAt(0, 0, 0);
    const walls = new CameraWalls((from, way, hit) => { this.castWalls(from, way, hit); });
    this.controls.clearance = (focus, direction, distance) => this.aboveGround(focus, direction, distance);
    // Only a pool with this depth can cut walls away.
    if (this.pool && this.renderer.capabilities.reversedDepthBuffer) this.controls.walls = (focus, direction, distance) => walls.free(focus, direction, distance);
    this.controls.room = (focus, direction, distance, enough) => Math.min(walls.room(focus, direction, distance, enough), this.aboveGround(focus, direction, distance));
    this.controls.outside = (focus, direction, distance) => {
      const from = focus.clone().addScaledVector(direction, distance);
      if (from.y < (this.terrain.heightAt(from.x, from.z) ?? -Infinity) + GROUND_GAP) return 0;
      return Math.min(walls.outside(focus, direction, distance), this.aboveGround(from, direction.clone().negate(), distance));
    };
    this.warmup = new GpuWarmup(this.renderer, this.scene, this.controls.camera, work => this.frame.into(work), this.pool);
    for (const sample of [...builtinSamples(), labelSample()]) this.warmup.prepare(sample);
    this.terrain = new TerrainLayer(this.scene, this.renderer, this.air, center => {
      if (this.positioned) return;
      // The centre of a hilly map can lie inside the ground.
      const x = center.x + TERRAIN_CAMERA_OFFSET[0], z = center.z + TERRAIN_CAMERA_OFFSET[2];
      const ground = Math.max(center.y, this.terrain.heightAt(x, z) ?? center.y);
      this.controls.setPosition([x, ground + TERRAIN_CAMERA_OFFSET[1], z]);
      this.controls.camera.lookAt(center.x, ground, center.z);
    }, this.invalidate, object => this.frame.into(() => this.renderer.compileAsync(object, this.controls.camera, this.scene)));
    this.resize = () => {
      const width = Math.max(1, canvas.clientWidth);
      const height = Math.max(1, canvas.clientHeight);
      this.renderer.setPixelRatio(Math.min(devicePixelRatio, MAX_PIXEL_RATIO));
      this.renderer.setSize(width, height, false);
      this.picture.width = Math.max(1, Math.round(canvas.width * this.resolution));
      this.picture.height = Math.max(1, Math.round(canvas.height * this.resolution));
      this.sizePicture();
      this.controls.camera.aspect = width / height;
      this.controls.camera.updateProjectionMatrix();
      this.invalidate();
    };
    // A restored context starts with an empty canvas.
    canvas.addEventListener('webglcontextrestored', this.restore);
    this.observer = new ResizeObserver(this.resize);
    this.observer.observe(canvas);
    this.resize();
    this.catalogLoad = loadCatalogs(supportsLocalTextures(this.renderer), this.catalogRequest.signal).then(catalog => {
      if (this.disposed) return null;
      this.catalog = catalog;
      this.assets = new AssetLibrary(catalog, undefined, undefined, this.invalidate);
      this.assets.onLoaded = root => this.warmup.add(root);
      this.assets.onTexture = (texture, priority) => this.warmup.upload(texture, priority);
      if (this.assets.game) {
        this.figures = new PlayerFigures(this.renderer, this.assets.game, group => this.warmup.add(group), this.invalidate);
        this.figures.feet = () => this.feet();
        this.showFigures();
        this.shadow.bodies = this.figures;
        this.own = new OwnView(this.figures, this.hands, this.invalidate);
      }
      this.addEffects(catalog, this.assets);
      this.newWorld();
      this.preloadTimer = setTimeout(() => this.preloadCommon(), PRELOAD_DELAY_MS);
      return null;
    }, (error: unknown) => {
      if (this.disposed) return null;
      this.assetError = String(error);
      return `${WARN_CATALOG_FAILED_PREFIX}${this.assetError}${WARN_CATALOG_FAILED_SUFFIX}`;
    });
    this.labels = new LabelRenderer({
      scene: this.signs,
      renderer: this.renderer,
      canvas,
      camera: this.controls.camera,
      entities: annotations => this.views.infoHidden ? [] : annotations ? this.annotated() : [this.playerLabels.fill(this.world?.players ?? [])],
      hidden: row => this.rowHidden(row),
      sign: row => this.signOf(row),
      snapshotRow: entity => this.world?.row(entity),
      invalidate: this.invalidate,
    });
  }

  private addEffects(catalog: AssetCatalog, { game }: AssetLibrary): void {
    if (!game) return;
    const names = (prefabId: number): string | null => catalog.prefabs[prefabId]?.path.split('/').at(-1)?.replace(/\.prefab$/, '') ?? null;
    this.effects = new SceneEffects(game, names, texture => this.warmup.upload(texture), this.invalidate, (x, z) => this.terrain.heightAt(x, z));
    this.effects.setMuzzles({
      muzzle: (player, out) => (this.own?.muzzle(player, out) ?? false) || (this.figures?.muzzle(player, out) ?? false),
      heldPlace: (player, out) => this.figures?.heldPlace(player, out) ?? false,
    });
    this.scene.add(this.effects.player.root);
    const samples = this.effects.samples();
    void this.frame.into(() => this.renderer.compileAsync(samples, this.controls.camera, this.scene));
  }

  /** Draw on the next update. Every change that the view or a batch does not
   * report by itself must call this. */
  private readonly invalidate = (): void => { this.stale = true; this.changes++; };
  private readonly restore = (): void => {
    this.invalidate();
    if (this.between) {
      this.setBetween(false);
      this.setBetween(true);
    }
    // The shadows of leaves need the textures.
    void this.assets?.restore().then(() => { this.shadow.invalidate(); });
  };

  /** Load the models of entities that a replay is about to show. The first
   * picture has few of them, so it does not wait for the others. */
  prepareModels(looks: readonly EntityLook[]): void {
    if (this.disposed) return;
    if (!this.catalog || !this.assets || !this.opened) {
      if (!this.assetError) this.pendingLooks.push(...looks);
      return;
    }
    for (const model of modelsOf(this.catalog, looks)) this.assets.prepare(model, LOAD_PRIORITY.ahead);
  }

  /** Add objects that stood in the world before the recording delivers them. */
  addEarlyBases(rows: readonly EarlyEntity[]): void {
    if (this.disposed) return;
    if (this.early) this.early.add(rows);
    else if (!this.assetError) this.pendingEarly.push(...rows);
  }

  /** Shorten a way to the first wall or rock. */
  private castWalls(from: Readonly<THREE.Vector3>, way: Readonly<THREE.Vector3>, hit: Hit): void {
    this.world?.solids.cast(from, way, hit);
    this.early?.solids?.cast(from, way, hit);
    this.decor?.solids.cast(from, way, hit);
  }

  /** Shorten the way from a player to the camera so that it ends above the ground. */
  private aboveGround(focus: THREE.Vector3, direction: THREE.Vector3, distance: number): number {
    const steps = Math.max(1, Math.ceil(distance));
    const isBelow = (way: number): boolean => {
      const ground = this.terrain.heightAt(focus.x + direction.x * way, focus.z + direction.z * way);
      // A cave or tunnel is below the terrain; the player tells which side counts.
      return ground !== null && focus.y >= ground && focus.y + direction.y * way < ground + GROUND_GAP;
    };
    for (let step = 1; step <= steps; step++) {
      let low = distance * (step - 1) / steps, high = distance * step / steps;
      if (!isBelow(high)) continue;
      // Down to a few centimetres, so that the camera does not jump along a slope.
      for (let i = 0; i < 5; i++) {
        const middle = (low + high) / 2;
        if (isBelow(middle)) high = middle; else low = middle;
      }
      return low;
    }
    return distance;
  }

  private annotated(): LabelRows[] {
    return [this.world?.labelRows, this.early?.labelRows].filter(rows => rows !== undefined);
  }

  /** Request the models that wait for the first picture. */
  private loadAhead(): void {
    if (!this.assets || this.awaitsTerrain()) return;
    if (this.pendingLooks.length) {
      const looks = this.pendingLooks;
      this.pendingLooks = [];
      this.prepareModels(looks);
    }
    if (this.preload === 'waiting' && this.assets.loading === 0) this.preloadCommon();
  }

  /** Load the models that nearly every base needs. */
  private preloadCommon(): void {
    clearTimeout(this.preloadTimer);
    if (this.disposed || this.preload === 'started' || !this.catalog || !this.assets || this.awaitsTerrain()) return;
    this.preload = 'started';
    for (const model of commonModels(this.catalog)) this.assets.prepare(model, LOAD_PRIORITY.common, true);
    this.effects?.prepare();
  }

  /** Dispose the current world and decor. Their models stay in the library. */
  private clearWorld(): void {
    this.decor?.dispose();
    this.figures?.setWorld(undefined);
    this.own?.setWorld(undefined);
    this.world?.dispose();
    this.early?.dispose();
    this.early = undefined;
    this.decor = undefined;
    this.vegetation = undefined;
    this.world = undefined;
  }

  private newWorld(): void {
    this.invalidate();
    this.clearWorld();
    if (!this.catalog || !this.assets) return;
    this.world = new WorldObjects(this.objects, this.catalog, this.assets);
    this.world.onSettled = () => { this.invalidate(); };
    // From here on, a quick runner goes about a pixel in the time between two moves.
    this.world.setNearby(([x, y, z]) => Math.hypot(-x - this.view.x, y - this.view.y, z - this.view.z) < NEARBY_SHARE * this.view.pixels);
    this.early = new EarlyBases(this.objects, this.catalog, this.assets, this.viewToggleState());
    this.early.add(this.pendingEarly);
    this.pendingEarly = [];
    this.decor = new DecorObjects(this.decorRoot, this.catalog, this.assets);
    this.decor.setMaxDistance(this.views.graphics.treeDistance);
    this.decor.setBiomes(this.biomeAt);
    this.decor.setPlacements(this.decorPlacements);
    this.decor.setPlacements(this.rails, 'rail');
    this.vegetation = new Vegetation(this.catalog, this.decor, this.mapSeed);
    this.figures?.setWorld(this.world);
    this.own?.setWorld(this.world);
    this.world.setSelection(this.selected);
    this.world.setConcealed(this.concealed);
    this.applyViewToggles(this.viewToggleState(), this.playerLabelToggleState(), true);
    this.applyGraphics(null);
    const pending = this.pendingDeltas;
    this.pendingDeltas = [];
    this.effects?.setWorld(this.world);
    this.setSnapshot(this.snapshot);
    for (const delta of pending) this.applyDelta(delta);
  }

  /** Take over what differs from the present state, or everything for a new world. */
  applyViewToggles(view: ViewToggles, playerLabels: PlayerLabelToggles, all = false): void {
    const before = all ? null : { ...this.viewToggleState(), ...this.playerLabelToggleState() };
    const after = { ...view, ...playerLabels };
    const changed = (...keys: (keyof typeof after)[]): boolean => before === null || keys.some(key => before[key] !== after[key]);
    if (!changed(...Object.keys(after) as (keyof typeof after)[])) return;
    this.invalidate();
    if (changed('clan')) this.setClanColors(view.clan);
    if (changed('labels')) this.setLabelAnnotations(view.labels);
    if (changed('lookLines')) this.setLookLines(view.lookLines);
    if (changed('showWiresPipes')) this.setWiresVisible(view.showWiresPipes);
    if (changed('showPlayers')) this.setPlayersVisible(view.showPlayers);
    if (changed('showBuildings')) this.setBuildingsVisible(view.showBuildings);
    if (changed('showDoors')) this.setDoorsVisible(view.showDoors);
    if (changed('showDeployables')) this.setDeployablesVisible(view.showDeployables);
    if (changed('showPrefabs')) this.setPrefabsVisible(view.showPrefabs);
    if (changed('overlayPlayers')) this.setPlayerOverlay(view.overlayPlayers);
    if (changed('realPlayers')) this.setRealPlayers(view.realPlayers);
    if (changed('smoothMovement')) {
      this.views.setSmoothMovement(view.smoothMovement);
      this.world?.setSmoothMovement(view.smoothMovement);
    }
    if (changed('earlyBases')) this.views.setEarlyBases(view.earlyBases);
    this.early?.setView(view);
    if (changed('terrainMesh', 'terrainWireframe', 'terrainTexture')) {
      this.setTerrainOptions({ visible: view.terrainMesh, wireframe: view.terrainWireframe, material: view.terrainTexture ? 'surface' : 'gray' });
    }
    this.setPlayerLabelsVisible(playerLabels.showPlayerLabels);
    this.setPlayerGearVisible(playerLabels.playerGear);
    this.setPlayerBeltVisible(playerLabels.playerBelt);
  }

  setInfoRules(rules: InfoRules): void {
    this.views.rules = rules;
    this.applyInfo();
  }

  /** The clean picture hides everything about players, or only shows them. Null ends it. */
  setCleanInfo(hidden: boolean | null): void {
    if (hidden === this.views.cleanInfoHidden) return;
    this.views.cleanInfoHidden = hidden;
    this.applyInfo();
  }

  private applyInfo(): void {
    this.labels.throughWalls = this.sightLines.throughWalls = this.views.rules.wallNames;
    this.sizePicture();
    this.showOverlay();
  }

  setGraphics(graphics: GraphicsSettings): void {
    this.views.graphics = graphics;
    this.applyGraphics(this.appliedGraphics);
  }

  /** Take over what differs from `before`, or everything with null. */
  private applyGraphics(before: GraphicsSettings | null): void {
    const { graphics } = this.views;
    this.appliedGraphics = graphics;
    const changed = (...keys: (keyof GraphicsSettings)[]): boolean => before === null || keys.some(key => before[key] !== graphics[key]);
    if (!changed(...Object.keys(graphics) as (keyof GraphicsSettings)[])) return;
    this.invalidate();
    if (changed('edges', 'upscale', 'sharpen')) {
      this.frame.setFinish({ smooth: graphics.edges === 'fxaa', careful: graphics.upscale === 'fsr', sharpen: graphics.sharpen / 100 });
      this.sizePicture();
      this.frame.setSamples(EDGE_SAMPLES[graphics.edges]);
      sampled.value = EDGE_SAMPLES[graphics.edges] > 0 ? 1 : 0;
    }
    if (changed('frameGeneration')) this.setBetween(graphics.frameGeneration);
    this.setTargetFps(graphics.targetFps);
    this.setResolution(graphics.resolution / 100);
    this.setTextureShare(TEXTURE_SHARES[graphics.textures]);
    if (changed('filter')) setAnisotropy(this.renderer, parseInt(graphics.filter));
    if (changed('grass')) this.terrain.setGrass(GRASS_SHARES[graphics.grass]);
    if (changed('grassDistance')) this.terrain.setGrassDistance(graphics.grassDistance / 100);
    if (changed('water')) this.terrain.setWaterQuality(graphics.water);
    if (changed('shadowQuality', 'shadowDistance')) {
      this.shadow.enabled = graphics.shadowQuality !== 'off';
      if (graphics.shadowQuality !== 'off') this.shadow.setQuality({ ...SHADOW_MAPS[graphics.shadowQuality], distance: graphics.shadowDistance });
    }
    if (changed('treeDistance')) this.decor?.setMaxDistance(graphics.treeDistance);
    if (changed('trees')) this.decor?.setDeviation(TREE_PIXELS[graphics.trees]);
    if (this.figures) this.figures.quality = graphics.players;
    if (this.own) this.own.enabled = graphics.hands;
    if (changed('debris')) this.effects?.setPieces(graphics.debris);
    if (changed('particles')) {
      this.effects?.setParticles(graphics.particles);
      this.effects?.setSmoke(SMOKE_LEVELS[graphics.particles]);
    }
    if (!changed('effects') || !this.effects?.setAmount(graphics.effects) || !this.world) return;
    this.effects.setSnapshot({ ...this.snapshot, tMs: this.effects.time, entities: [...this.world.rows], endpoints: [], effects: [] });
  }

  private setBetween(on: boolean): void {
    if (on === (this.between !== undefined)) return;
    this.double = false;
    this.between?.dispose();
    this.between = on && this.pool && InBetween.supported(this.renderer) ? new InBetween(this.renderer, this.scene, this.pool) : undefined;
  }

  /** The settings want pictures between the drawn ones, and this PC can make them. */
  get canDouble(): boolean { return this.between?.ready ?? false; }

  /** From now on only `show` brings pictures to the window. */
  set double(on: boolean) {
    if (on === this.doubles) return;
    this.doubles = on;
    this.shot.cut++;
    this.unseen = 0;
    this.placeSigns();
    this.invalidate();
  }

  /** Change the size of all textures of the game, first of those on the screen. */
  private setTextureShare(share: number): void {
    if (!this.assets || share === this.textureShare) return;
    this.textureShare = share;
    const shown = this.pool?.shownMaterials ?? new Set<THREE.Material>();
    this.warmup.hurry = true;
    this.terrain.setTextureShare(share);
    this.effects?.player.files.setTextureShare(share);
    void this.assets.setTextureShare(share, shown).then(() => {
      if (share !== this.textureShare) return;
      this.warmup.hurry = false;
      this.invalidate();
    });
  }

  /** The files of the installed game are there. */
  get gameFiles(): boolean { return Boolean(this.assets?.game); }

  private viewToggleState(): ViewToggles {
    return this.views.viewToggles(this.terrain.options);
  }

  private playerLabelToggleState(): PlayerLabelToggles {
    return this.views.playerLabelToggles();
  }

  setSnapshot(snapshot: Snapshot): void {
    if (this.disposed) return;
    this.snapshot = snapshot;
    this.pendingDeltas = [];
    this.shot.cut++;
    this.invalidate();
    this.poseMs = snapshot.tMs;
    this.figures?.setSignals(snapshot.signals);
    this.world?.setSnapshot(snapshot);
    this.shots.add(snapshot.signals, true);
    this.blasts.add(snapshot.effects ?? [], snapshot.tMs, true);
    this.effects?.setSnapshot(snapshot);
    this.vegetation?.setSnapshot(snapshot.entities);
    if (snapshot !== EMPTY) this.early?.setCursor(snapshot.afterSeq);
    this.assets?.agePrepared();
    if (!this.positioned) {
      const player = this.world?.entities.find(row => row.category === 'player' && row.position);
      if (player?.position) {
        const [x, y, z] = player.position;
        this.controls.setPosition([x + START_CAMERA_OFFSET[0], y + START_CAMERA_OFFSET[1], z + START_CAMERA_OFFSET[2]]);
        this.controls.camera.lookAt(x, y, z);
        this.positioned = true;
      }
    }
  }

  // Incremental playback: recompute only changed entities + pose dependants.
  /** Draw the moving entities at `poseMs`, a time not later than the state. */
  movePoses(poseMs: number): void {
    this.poseMs = poseMs;
    if (this.disposed) return;
    if (this.world?.movePoses(poseMs)) this.invalidate();
    this.effects?.movePoses(poseMs);
  }

  applyDelta(delta: AdvanceDelta, poseMs?: number): void {
    if (this.disposed) return;
    if (!this.world) {
      // A failed catalog never creates a world; do not queue without bound.
      if (!this.assetError) this.pendingDeltas.push(delta);
      return;
    }
    this.invalidate();
    this.poseMs = poseMs ?? delta.tMs;
    this.figures?.addSignals(delta.signals);
    this.world.applyDelta(delta, poseMs);
    this.shots.add(delta.signals);
    this.blasts.add(delta.effects ?? [], delta.tMs);
    this.effects?.applyDelta(delta, poseMs ?? delta.tMs);
    this.vegetation?.applyDelta(delta);
    this.early?.setCursor(delta.afterSeq);
  }

  /** A live demo sends its terrain after the first picture. Models that are only
   * loaded ahead wait for it, but no longer than TERRAIN_WAIT_MS. */
  expectTerrain(): void { this.terrainDue = performance.now() + TERRAIN_WAIT_MS; }

  private awaitsTerrain(): boolean { return performance.now() < this.terrainDue; }

  /** The terrain is expected and not drawn yet, however long it takes. */
  get terrainMissing(): boolean { return this.terrainDue > 0; }

  async setTerrain(data: TerrainData | null): Promise<void> {
    this.invalidate();
    void setGroundCover(data?.ground ?? null).then(changed => { if (changed) this.invalidate(); });
    this.rails = railPlacements(data?.ground?.paths ?? []);
    this.biomeAt = data?.ground ? strongestBiome(data.ground) : undefined;
    this.blendAt = data?.ground ? biomeBlend(data.ground) : undefined;
    this.decor?.setBiomes(this.biomeAt);
    this.decor?.setPlacements(this.rails, 'rail');
    try {
      await this.terrain.set(data);
    } finally {
      this.terrainDue = 0;
    }
    this.invalidate();
  }

  setTerrainOptions(options: Partial<TerrainOptions>): void {
    this.invalidate();
    this.terrain.setOptions(options);
  }

  setDecor(placements: readonly DecorPlacement[] | null): void {
    this.invalidate();
    this.decorPlacements = placements ?? [];
    this.decor?.setPlacements(this.decorPlacements);
  }

  /** The seed of the map, which says how large each plant is. Set it before the world. */
  setMapSeed(seed: number | null): void {
    if (seed === this.mapSeed) return;
    this.mapSeed = seed;
    this.vegetation?.setSeed(seed);
  }

  private setResolution(share: number): void {
    if (share === this.resolution) return;
    this.resolution = share;
    this.resize();
  }

  /** Hold a frame rate with fewer pixels. Zero gives all of them back. */
  private setTargetFps(fps: number): void {
    const budget = fps > 0 ? 1000 / fps : 0;
    if (budget === this.budget) return;
    this.budget = budget;
    this.dynamic.reset();
    this.resizes = true;
    this.invalidate();
  }

  /** The followed player keeps his name in every state. */
  setWatched(entity: string | null): void {
    if (entity === this.watched) return;
    this.watched = entity;
    this.invalidate();
  }

  setSelection(entity: string | null): void {
    this.selected = entity;
    this.invalidate();
    this.world?.setSelection(entity);
  }

  /** Mark the player under the pointer or under the crosshair. */
  setAimed(entity: string | null): void {
    if (entity === this.aimed) return;
    this.aimed = entity;
    this.invalidate();
  }

  /** Hide the player whose eyes the camera uses; null shows everybody. */
  setConcealed(entity: string | null): void {
    if (this.concealed === entity) return;
    this.concealed = entity;
    this.shot.cut++;
    this.invalidate();
    this.world?.setConcealed(entity);
  }

  /** Hide bodies that surround the eyes of the player view; null shows them again. */
  clearAround(eye: Vec3 | null): void {
    if (this.world?.clearAround(eye)) this.invalidate();
  }

  setClanColors(enabled: boolean): void {
    this.views.setClanColors(enabled);
    this.world?.setClanColors(enabled);
  }

  setLabelAnnotations(show: boolean): void {
    this.views.setLabelAnnotations(show);
    if (show) return;
    this.world?.dropLabelRows();
    this.early?.dropLabelRows();
  }

  setPlayerLabelsVisible(show: boolean): void { this.views.setPlayerLabelsVisible(show); }

  setPlayerLabelDistances(full: number, max: number): void {
    this.invalidate();
    this.views.setPlayerLabelDistances(full, max);
  }

  setPlayerGearVisible(show: boolean): void { this.views.setPlayerGearVisible(show); }

  setPlayerBeltVisible(show: boolean): void { this.views.setPlayerBeltVisible(show); }

  get labelDistances(): { full: number; max: number } {
    return this.views.labelDistances;
  }

  setLookLines(show: boolean): void { this.views.setLookLines(show); }

  setWiresVisible(show: boolean): void {
    this.views.setWiresVisible(show);
    this.world?.setConnectionsVisible(show);
  }

  setPlayersVisible(show: boolean): void {
    this.views.setPlayersVisible(show);
    this.world?.setPlayersVisible(show);
  }

  setBuildingsVisible(show: boolean): void {
    this.views.setBuildingsVisible(show);
    this.world?.setBuildingsVisible(show);
  }

  setDoorsVisible(show: boolean): void {
    this.views.setDoorsVisible(show);
    this.world?.setDoorsVisible(show);
  }

  setDeployablesVisible(show: boolean): void {
    this.views.setDeployablesVisible(show);
    this.world?.setDeployablesVisible(show);
  }

  setPrefabsVisible(show: boolean): void {
    this.views.setPrefabsVisible(show);
    this.world?.setPrefabsVisible(show);
  }

  setPlayerOverlay(enable: boolean): void {
    this.views.setPlayerOverlay(enable);
    this.showOverlay();
  }

  private showOverlay(): void {
    this.world?.setPlayerOverlay(this.views.playerOverlay);
    this.showFigures();
  }

  setRealPlayers(enable: boolean): void {
    this.views.setRealPlayers(enable);
    this.showFigures();
  }

  private showFigures(): void {
    const { figures } = this;
    if (figures) {
      figures.enabled = this.views.realPlayers;
      const through = this.views.playerOverlay;
      if (through) figures.root.removeFromParent(); else this.scene.add(figures.root);
      this.revealed.fill(through ? [figures.root] : []);
    }
    this.invalidate();
  }

  /** What the label of a player may show, and its marks. */
  private signOf(row: EntityVisual): LabelSign {
    const { sign, views: { rules: { eyesNames } } } = this;
    sign.aimed = row.entity === this.aimed;
    sign.shoots = this.shots.shooting.has(row.entity);
    const known = this.controls.rig !== 'eyes' || this.concealed === null || eyesNames === 'all' ||
      (eyesNames === 'group' && this.mates(this.world?.row(this.concealed), this.world?.row(row.entity)));
    const state = row.category === 'player' ? this.world?.row(row.entity) : undefined;
    const word = state ? stateWord(state, false) : null;
    sign.state = word === null || word === 'downed' ? word : 'out';
    // Whoever takes no part in the fight has only a square, except the one that the user chose.
    const full = sign.state !== 'out' || row.selected || row.entity === this.watched;
    // In player view the square of a stranger comes only for a shot.
    sign.most = known ? full ? 'full' : 'distant' : sign.shoots ? 'distant' : 'none';
    return sign;
  }

  /** The players who fired a moment ago. Another set only when it changes. */
  get shooting(): ReadonlySet<string> { return this.views.infoHidden ? NOBODY : this.shots.shooting; }

  /** The picture looks through a sight. */
  get sighted(): boolean { return this.own?.sighted ?? false; }

  /** A hidden category is also excluded from scene labels and picking. The
   * world owns the toggle state for both labels and batches. */
  private rowHidden(row: EntityVisual): boolean {
    return row.entity === this.concealed || (this.world?.isHidden(row.prefabId, row.category) ?? false);
  }

  // Public prefab short name for an entity prefab id, or null.
  prefabName(prefabId: number): string | null {
    return this.catalog?.prefabs[prefabId]?.name ?? null;
  }

  get warnings(): readonly SceneWarning[] {
    const decorErrors = this.decor?.loadErrors ?? [];
    return [
      ...(this.world?.warnings ?? []),
      ...decorErrors.map(message => ({ code: 'decor', entity: null, message })),
      ...(!this.catalog ? [{ code: 'catalog', entity: null, message: this.assetError
        ? `${WARN_CATALOG_FAILED_PREFIX}${this.assetError}${WARN_CATALOG_FAILED_SUFFIX}`
        : WARN_CATALOG_LOADING }] : []),
      ...(this.labels.overflow ? [{ code: 'labels', entity: null, message: WARN_LABELS_OVERFLOW }] : []),
    ];
  }

  /** What the sounds read of the world. */
  readonly sounds = new SceneSounds({
    camera: () => this.controls.camera, world: () => this.world, eyesOf: () => this.concealed,
    prefabName: id => this.prefabName(id), groundAt: (x, z) => this.terrain.heightAt(x, z),
    landmarks: () => this.decorPlacements,
  });

  /** Position, eyes, and view direction of a player who is in the world now. */
  playerView(entity: string): PlayerView | null { return this.world?.playerView(entity) ?? null; }

  /** Middle of the most explosions of the last seconds, in renderer space, or null. */
  get explosions(): Vec3 | null {
    const { middle } = this.blasts;
    return middle && [-middle[0], middle[1], middle[2]];
  }

  /** The player whose label or body is at a point of the page. Only what one sees can be
   * hit. `except` does not count. */
  pickPlayer(clientX: number, clientY: number, crosshair: boolean, except: string | null = null): LabelHit | null {
    const slack = crosshair ? CROSSHAIR_SLACK : POINTER_SLACK;
    const { wallNames } = this.views.rules;
    const label = this.labels.pick(clientX, clientY, slack, entity => entity !== except && (wallNames || this.inSight(entity)));
    if (label || !this.world) return label;
    const bounds = this.canvas.getBoundingClientRect();
    this.pickPoint.set((clientX - bounds.left) / bounds.width * 2 - 1, -(clientY - bounds.top) / bounds.height * 2 + 1);
    const { camera } = this.controls;
    this.pickRay.setFromCamera(this.pickPoint, camera);
    const perPixel = 2 * Math.tan(THREE.MathUtils.degToRad(camera.getEffectiveFOV() / 2)) / Math.max(1, bounds.height);
    const entity = this.world.pickPlayer(this.pickRay.ray, perPixel * slack.body, except);
    return entity !== null && this.inSight(entity) ? { entity, named: this.labels.names(entity) } : null;
  }

  /** No wall in the picture stands between the camera and the chest of a player. */
  private inSight(entity: string): boolean {
    const eye = this.playerView(entity)?.eye;
    if (!eye) return false;
    const { camera, cut } = this.controls;
    const chest = _chest.set(eye[0], eye[1] - CHEST, eye[2]);
    const depth = camera.getWorldDirection(_ahead).dot(_from.copy(chest).sub(camera.position));
    if (depth <= cut) return true;
    return !this.covered(_from.lerpVectors(camera.position, chest, cut / depth).toArray(), chest.toArray());
  }

  reset(): void {
    if (this.disposed) return;
    // A replay opens now. Its own first picture comes before the common models.
    clearTimeout(this.preloadTimer);
    this.opened = false;
    this.snapshot = EMPTY;
    this.pendingDeltas = [];
    this.selected = null;
    this.concealed = this.watched = null;
    this.aimed = null;
    this.controls.free();
    this.positioned = false;
    this.terrain.clear();
    this.labels.remove();
    this.views.reset();
    this.decorPlacements = [];
    this.rails = [];
    this.biomeAt = undefined;
    this.blendAt = undefined;
    this.pendingLooks = [];
    this.pendingEarly = [];
    this.newWorld();
    this.assets?.releasePrepared();
  }

  update(dtSeconds: number): void {
    if (this.disposed) return;
    this.drawn = false;
    this.timed(() => { this.drawNow(dtSeconds); }, 1);
    this.prepareNext();
  }

  /** The same work in pieces. Between two of them another picture can show. */
  *work(dtSeconds: number): Generator<string, void> {
    if (this.disposed) return;
    this.drawn = false;
    yield* this.draw(dtSeconds);
    yield 'next';
    this.prepareNext();
  }

  /** Last, so that the graphics card has the time until the next picture for it. */
  private prepareNext(): void {
    this.still = this.poseMs === this.lastPoseMs ? this.still + 1 : 0;
    this.lastPoseMs = this.poseMs;
    this.warmup.step(this.still > STILL_PICTURES);
  }

  /** Bring the last picture to the window, or with `middle` the one before it that nobody has drawn. */
  show(middle: boolean): void {
    const { between, frame, signScene } = this;
    if (!between || !this.doubles || this.unseen === 0) return;
    this.unseen--;
    const half = middle && between.joined, { last } = between;
    frame.show(between, half);
    const camera = half ? between.camera : last.camera;
    this.labels.stand(camera, half ? 0.5 : 1, { depths: last.depths, camera: last.camera });
    frame.sign(signScene, camera);
  }

  /** Follow the time that the graphics card needs with the size of the picture. */
  private hold(ms: number, budget: number): void {
    if (!this.dynamic.add(ms, budget, performance.now())) return;
    this.resizes = true;
    this.invalidate();
  }

  /** Do a share of the work for a picture, and watch its time when a frame rate has to be kept. */
  private timed(work: () => void, share: number): void {
    if (this.budget === 0) work();
    else this.gpuClock.run(work, ms => { this.hold(ms, this.budget * share); });
  }

  /** Pixels of the 3D picture, after the resolution of the settings and of `Keep FPS at`. */
  get pictureSize(): { width: number; height: number } {
    const { picture: { width, height } } = this, share = this.whole ? 1 : this.dynamic.share;
    return { width: Math.max(1, Math.round(width * share)), height: Math.max(1, Math.round(height * share)) };
  }

  private sizePicture(): void {
    this.resizes = false;
    this.shot.cut++;
    const { width, height } = this.pictureSize;
    this.frame.setSize(this.canvas, width, height);
    this.sightLines.setSize(width, height);
    this.placeSigns();
  }

  private placeSigns(): void {
    // Text needs all pixels of the window, and no filter.
    // Only the world has the depth that hides names behind walls.
    (this.doubles || (this.frame.changesText && this.views.rules.wallNames) ? this.signScene : this.scene).add(this.signs);
  }

  /** The camera for this picture. */
  private aim(): THREE.PerspectiveCamera {
    const { shot, controls: { camera, rig } } = this;
    if (!this.doubles) return camera;
    camera.updateMatrixWorld();
    shot.camera.copy(camera, false);
    shot.ms = this.poseMs;
    if (rig !== this.rig) shot.cut++;
    this.rig = rig;
    return shot.camera;
  }

  /** All pieces of `draw` at once. */
  private drawNow(dtSeconds: number): void {
    const pieces = this.draw(dtSeconds);
    while (!pieces.next().done);
  }

  private *draw(dtSeconds: number): Generator<string, void> {
    if (this.resizes) this.sizePicture();
    if (this.opened) this.loadAhead();
    this.controls.update(dtSeconds);
    const handled = this.own?.update(this.controls.rig === 'eyes' ? this.concealed : null, this.poseMs) ?? false;
    let changed = this.own?.setAway(this.controls.awayFromPlayer) ?? false;
    this.controls.zoom = this.own?.zoom ?? 1;
    const camera = this.aim();
    this.own?.place(camera, this.controls.playerTurn);
    if (this.shots.update(this.poseMs) || handled) changed = true;
    const moved = this.view.update(camera, this.picture.height, this.views.detailLimit);
    const { view, cutView, controls: { cut } } = this;
    const opened = cutView.update(camera, this.picture.height, this.views.detailLimit, cut);
    if (cutPool(camera, cut)) changed = true;
    if (this.opened && this.early?.step(camera.position)) changed = true;
    const footprints = [this.world?.footprints, this.early?.footprints].filter(part => part !== undefined);
    this.vegetation?.keepClear(footprints);
    this.decor?.update(camera.position);
    this.occlusion?.collect(cutView);
    yield 'figures';
    if (this.figures?.update(view, this.poseMs, moved || this.stale)) changed = true;
    yield 'cull';
    if (this.world?.cull(cutView)) changed = true;
    if (this.early?.cull(cutView)) changed = true;
    if (this.decor?.cull(cutView)) changed = true;
    // Reading the answer waits for textures that are still on their way.
    if (this.warmup.uploadsDone()) this.occlusion?.fetch();
    yield 'shadow';
    if (this.shadow.update(view)) changed = true;
    yield 'effects';
    if (this.effects?.update(camera, cutView, opened)) changed = true;
    if (this.sightLines.update(this.views.lookLines ? this.world ?? null : null, this.watched)) changed = true;
    yield 'compose';
    this.pool?.compose();
    // An unchanged picture stays on the canvas, so a paused replay costs no GPU time.
    if (!moved && !changed && !this.stale) { this.askSight(camera); return; }
    this.stale = false;
    this.drawn = true;
    if (!this.doubles) this.labels.draw(this.views.labelSettings());
    this.terrain.keepClear(
      [...this.world?.players ?? []].flatMap(({ position }) => position ? [{ x: position[0], z: position[2] }] : []),
      footprints);
    this.terrain.update(camera, view);
    // Below the ground, and without it, objects are easier to see on a plain background.
    const outside = this.terrain.natural && !this.terrain.covers(camera.position);
    this.sky.mesh.visible = outside;
    this.fog.density = outside ? HAZE_DENSITY : 0;
    this.grade.show(this.blendAt?.(camera.position.x, camera.position.z) ?? USUAL_BLEND);
    const fronts = [{ front: this.revealed, camera, fixed: false }, { front: this.hands, camera: this.own?.camera ?? camera, fixed: true }];
    if (this.between && this.doubles) yield* this.keep(this.between, fronts);
    else this.frame.render(this.scene, camera, fronts, this.signs.parent === this.signScene ? this.signScene : undefined);
    this.askSight(camera);
    if (this.snapshot !== EMPTY) this.opened = true;
    if (this.opened) this.between?.prepare(this.figures);
  }

  /** The present picture as a PNG with the pixels of the window, without names, squares, and
   * lines. The clean picture stays as it is, also when it shows names. */
  savedPicture(): Promise<Blob | null> {
    const { views, selected, doubles } = this, clean = views.cleanInfoHidden;
    this.double = false;
    const draw = (whole: boolean, hidden: boolean | null, marked: string | null): void => {
      this.whole = whole;
      views.cleanInfoHidden = hidden;
      this.world?.setSelection(marked);
      this.applyInfo();
      this.drawNow(0);
    };
    draw(true, clean ?? true, clean === null ? null : selected);
    // The canvas holds a picture only until the end of the task that drew it.
    const saved = new Promise<Blob | null>(resolve => { this.canvas.toBlob(resolve); });
    draw(false, clean, selected);
    this.double = doubles;
    return saved;
  }

  /** Draw a picture that waits for `show`. */
  private *keep(between: InBetween, fronts: readonly Layer[]): Generator<string, void> {
    const { scene, shot, frame, figures } = this, root = this.pool!.root, { children } = scene, all = root.children;
    const glass = (object: THREE.Object3D): boolean => ((object as THREE.Mesh).material as THREE.Material).transparent;
    yield RENDER;
    // The solid models are about half of the work. What one can see through needs all that is behind it.
    scene.children = [...children.filter(object => object instanceof THREE.Light), root];
    root.children = all.filter(object => !glass(object));
    this.timed(() => { frame.begin(scene, shot.camera); }, 0.5);
    scene.children = children;
    root.children = all;
    yield FINISH;
    root.children = all.filter(glass);
    this.timed(() => { frame.keep(between, shot, scene, fronts); }, 0.5);
    root.children = all;
    between.end(this.view, figures);
    this.labels.choose(this.views.labelSettings(), shot.camera);
    this.unseen = 2;
    yield 'sight';
  }

  private askSight(camera: THREE.PerspectiveCamera): void { this.occlusion?.request(this.cutView, { camera, deepestCut: this.controls.deepestCut }, this.picture.width, this.picture.height); }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    clearTimeout(this.preloadTimer);
    this.catalogRequest.abort();
    this.terrain.dispose();
    this.labels.dispose();
    this.sightLines.dispose();
    this.clearWorld();
    this.own?.dispose();
    this.figures?.dispose();
    this.effects?.dispose();
    this.assets?.dispose();
    this.pendingDeltas = [];
    this.observer.disconnect();
    this.occlusion?.dispose();
    this.pool?.dispose();
    this.shadow.dispose();
    this.sky.dispose();
    this.air.dispose();
    this.between?.dispose();
    this.frame.dispose();
    this.renderer.dispose();
  }
}
