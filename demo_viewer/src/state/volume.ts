// The speaker of the play bar: sound on and off, and its volume.

import type { ViewerSettings } from './settings.ts';

/** One notch of the wheel. */
const WHEEL_STEP = 5, WHEEL_NOTCH_PX = 100;

export function isAudible({ sound, volume }: Pick<ViewerSettings, 'sound' | 'volume'>): boolean { return sound && volume > 0; }

/** Collects the small steps of a touchpad. Returns the change of the volume. */
export function volumeWheel(): (deltaY: number) => number {
  let rest = 0;
  return deltaY => {
    rest += deltaY;
    const notches = Math.trunc(rest / WHEEL_NOTCH_PX);
    rest -= notches * WHEEL_NOTCH_PX;
    return notches === 0 ? 0 : -notches * WHEEL_STEP;
  };
}
