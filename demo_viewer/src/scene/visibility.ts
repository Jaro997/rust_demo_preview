import type { AssetCatalog } from './assets.ts';
import type { EntityVisual } from './entityVisual.ts';
import { hiddenByToggles, inCategory, isDoorPrefab, type VisibilityToggles } from './prefabs.ts';
import type { RenderCategory } from '../viewTypes.ts';

/** The hide-toggle state and the rules that map a row onto its toggle. The
 * caller applies the state to its own visuals and batches. */
export class VisibilityController {
  private readonly state: VisibilityToggles = { players: true, buildings: true, doors: true, deployables: true, prefabs: true };
  private readonly catalog: AssetCatalog;

  constructor(catalog: AssetCatalog) {
    this.catalog = catalog;
  }

  /** The rows a toggle covers. Doors follow the prefab path list, not a category. */
  belongs(toggle: keyof VisibilityToggles): (view: EntityVisual) => boolean {
    return toggle === 'doors' ? view => this.isDoor(view.prefabId) : view => inCategory(toggle, view.category);
  }

  /** True when players are shown. */
  get playersVisible(): boolean {
    return this.state.players;
  }

  /** Record a new value. Returns false when nothing changed. */
  set(toggle: keyof VisibilityToggles, show: boolean): boolean {
    if (this.state[toggle] === show) return false;
    this.state[toggle] = show;
    return true;
  }

  /** True when any active hide toggle covers a row. */
  isHidden(prefabId: number | null | undefined, category: RenderCategory): boolean {
    return hiddenByToggles(this.state, category, this.isDoor(prefabId));
  }

  private isDoor(prefabId: number | null | undefined): boolean {
    return isDoorPrefab(this.catalog, prefabId);
  }
}
