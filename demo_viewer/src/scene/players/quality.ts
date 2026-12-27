/** How much work the figures of players may be. */
export type FigureQuality = 'low' | 'medium' | 'high' | 'ultra';

export interface FigureLimits {
  /** Smallest height in pixels at which a player has the full materials of the game. */
  readonly full: number;
  /** Players with full materials at the same time. The nearest ones win. */
  readonly most: number;
  /** Smallest height in pixels for the finer one of the two meshes that stand in for them. */
  readonly fine: number;
  /** Players with that mesh. */
  readonly mostFine: number;
  /** Below this height in pixels a pose may last for more than one picture. */
  readonly smooth: number;
  /** Such a pose lasts until a limb would jump this far, in pixels. */
  readonly jump: number;
  /** Players at the same time. */
  readonly figures: number;
  /** Metres from the camera within which players throw a shadow. */
  readonly shadows: number;
}

export const FIGURE_LIMITS: Readonly<Record<FigureQuality, FigureLimits>> = {
  low: { full: 1100, most: 1, fine: 240, mostFine: 6, smooth: 420, jump: 5, figures: 80, shadows: 25 },
  medium: { full: 720, most: 3, fine: 180, mostFine: 10, smooth: 320, jump: 4, figures: 120, shadows: 45 },
  high: { full: 480, most: 6, fine: 135, mostFine: 16, smooth: 240, jump: 3, figures: 160, shadows: 70 },
  ultra: { full: 300, most: 24, fine: 110, mostFine: 24, smooth: 110, jump: 3, figures: 160, shadows: 70 },
};

/** Milliseconds of a picture for the meshes that stand in for figures: at least and at most,
 * and the share of the time between two pictures. A slow PC needs these meshes most, and
 * with a fixed time for each of its few pictures it would wait for them the longest. */
const BUILD = { least: 1.1, most: 8, share: 0.13 };
/** The same while many players have no such mesh at all, and may not even show. */
const BUILD_MANY = { least: 2.5, most: 12, share: 0.2 }, MANY = 4;

/** The time for these meshes in this picture, `passed` milliseconds after the last one, when
 * `bare` players are without any. */
export function buildTime(passed: number, bare: number): number {
  const { least, most, share } = bare > MANY ? BUILD_MANY : BUILD;
  return Math.min(Math.max(passed * share, least), most);
}
