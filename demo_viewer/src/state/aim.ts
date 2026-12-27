// The player under the pointer or under the crosshair. Only a highlighted player can be hit.

import { leafStore } from './leafStore.ts';

export interface AimState {
  steamId: string | null;
  /** His name is drawn in the picture, so it is not written a second time. */
  named: boolean;
  /** Place of the free pointer in the page, or null for the crosshair. */
  at: { readonly x: number; readonly y: number } | null;
  /** The pointer has been on him for a moment, so it did not only pass. */
  rested: boolean;
  /** The player of the player view looks through a sight, which has its own mark. */
  sighted: boolean;
}

export const aim = leafStore<AimState>({ steamId: null, named: false, at: null, rested: false, sighted: false });
