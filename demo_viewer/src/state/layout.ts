// Sizes of the page that code must know. The rest stands in the style sheets.

/** From this width on, the player list and the right column both have room. */
const WIDE_PX = 1240;
export const WIDE = `(min-width: ${WIDE_PX}px)`;

export function isWide(): boolean { return globalThis.innerWidth >= WIDE_PX; }

/** Height of the page above and below the two columns, of the full card, and of the gap
 * between the card and the panel above it, in pixels. */
const OUTSIDE = 112, CARD = 270, GAP = 8;
/** Height that a panel above the card keeps. */
const LEAST = { events: 320, settings: 540 } as const;

/** The full card does not fit below the open panel, so the short one stands there. */
export function compactCard(above: keyof typeof LEAST | null, windowHeight: number): boolean {
  return above !== null && windowHeight - OUTSIDE - CARD - GAP < LEAST[above];
}
