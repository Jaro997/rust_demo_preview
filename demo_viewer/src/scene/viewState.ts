import { MAX_LABEL_DISTANCE, PLAYER_FULL_LABEL_DISTANCE, PLAYER_LABEL_DISTANCE } from './labels.ts';
import type { LabelSettings } from './labels.ts';
import { DETAIL_PIXELS, defaultGraphics, type GraphicsSettings } from '../graphics.ts';
import type { InfoRules, PlayerLabelToggles, ViewToggles } from '../viewTypes.ts';
import type { TerrainOptions } from './terrainLayer.ts';

type ViewFields = Omit<ViewToggles, 'terrainMesh' | 'terrainWireframe' | 'terrainTexture'>;

function defaultView(): ViewFields {
  return {
    clan: true,
    labels: false,
    lookLines: false,
    showWiresPipes: false,
    showPlayers: true,
    realPlayers: true,
    showBuildings: true,
    showDoors: true,
    showDeployables: true,
    showPrefabs: true,
    earlyBases: true,
    overlayPlayers: false,
    smoothMovement: true,
  };
}

function defaultPlayerLabels(): PlayerLabelToggles {
  return { showPlayerLabels: true, playerGear: false, playerBelt: false };
}

/** The scene's view toggles and player label settings. Setters only store state;
 * the scene forwards each value to the systems it drives. */
export class ViewState {
  /** These belong to the page and outlive a replay. */
  graphics: GraphicsSettings = defaultGraphics();
  rules: InfoRules = { infoHidden: false, eyesNames: 'group', wallNames: true };
  /** In the clean picture this counts in place of the rule. Null without one. */
  cleanInfoHidden: boolean | null = null;
  private view = defaultView();
  private playerLabels = defaultPlayerLabels();
  private fullDistance = PLAYER_FULL_LABEL_DISTANCE;
  private labelDistance = PLAYER_LABEL_DISTANCE;
  private readonly settings: LabelSettings = {
    annotations: false, playerLabelsVisible: true,
    playerFullLabelDistance: PLAYER_FULL_LABEL_DISTANCE, playerLabelDistance: PLAYER_LABEL_DISTANCE,
    playerGearVisible: false, playerBeltVisible: false,
  };

  /** The detail limit of the view in pixels. Zero always draws full detail. */
  get detailLimit(): number { return DETAIL_PIXELS[this.graphics.detail]; }

  /** Nothing in the picture tells about players. */
  get infoHidden(): boolean { return this.cleanInfoHidden ?? this.rules.infoHidden; }
  get lookLines(): boolean { return this.view.lookLines && !this.infoHidden; }

  get realPlayers(): boolean { return this.view.realPlayers; }
  /** Bodies of players show through walls. */
  get playerOverlay(): boolean { return this.view.overlayPlayers && !this.infoHidden; }

  viewToggles(terrain: TerrainOptions): ViewToggles {
    return {
      ...this.view,
      terrainMesh: terrain.visible,
      terrainWireframe: terrain.wireframe,
      terrainTexture: terrain.material === 'surface',
    };
  }

  playerLabelToggles(): PlayerLabelToggles { return { ...this.playerLabels }; }

  get labelDistances(): { full: number; max: number } {
    return { full: this.fullDistance, max: this.labelDistance };
  }

  /** Per-frame label config rebuilt from the current toggles. */
  labelSettings(): LabelSettings {
    const settings = this.settings;
    settings.annotations = this.view.labels;
    settings.playerLabelsVisible = this.playerLabels.showPlayerLabels;
    settings.playerFullLabelDistance = this.fullDistance;
    settings.playerLabelDistance = this.labelDistance;
    settings.playerGearVisible = this.playerLabels.playerGear;
    settings.playerBeltVisible = this.playerLabels.playerBelt;
    return settings;
  }

  setClanColors(enabled: boolean): void { this.view.clan = enabled; }

  setLabelAnnotations(show: boolean): void { this.view.labels = show; }

  setLookLines(show: boolean): void { this.view.lookLines = show; }

  setWiresVisible(show: boolean): void { this.view.showWiresPipes = show; }

  setPlayersVisible(show: boolean): void { this.view.showPlayers = show; }

  setRealPlayers(enable: boolean): void { this.view.realPlayers = enable; }

  setBuildingsVisible(show: boolean): void { this.view.showBuildings = show; }

  setDoorsVisible(show: boolean): void { this.view.showDoors = show; }

  setDeployablesVisible(show: boolean): void { this.view.showDeployables = show; }

  setPrefabsVisible(show: boolean): void { this.view.showPrefabs = show; }

  setEarlyBases(show: boolean): void { this.view.earlyBases = show; }

  setPlayerOverlay(enable: boolean): void { this.view.overlayPlayers = enable; }

  setSmoothMovement(enable: boolean): void { this.view.smoothMovement = enable; }

  setPlayerLabelsVisible(show: boolean): void { this.playerLabels.showPlayerLabels = show; }

  setPlayerGearVisible(show: boolean): void { this.playerLabels.playerGear = show; }

  setPlayerBeltVisible(show: boolean): void { this.playerLabels.playerBelt = show; }

  /** Distance bands in metres for player labels: full labels inside `full`,
   * clan-color squares inside `max`. Both are clamped to 0..2000 and full never
   * exceeds max. Both may be 0, which hides every player label because no label
   * is 0 m from the camera. Non-player annotation labels are unaffected. */
  setPlayerLabelDistances(full: number, max: number): void {
    if (!Number.isFinite(full) || !Number.isFinite(max)) return;
    const clamp = (value: number): number => Math.max(0, Math.min(value, MAX_LABEL_DISTANCE));
    const f = clamp(full);
    const m = clamp(max);
    this.fullDistance = Math.min(f, m);
    this.labelDistance = m;
  }

  reset(): void {
    this.view = defaultView();
    this.playerLabels = defaultPlayerLabels();
    this.fullDistance = PLAYER_FULL_LABEL_DISTANCE;
    this.labelDistance = PLAYER_LABEL_DISTANCE;
  }
}
