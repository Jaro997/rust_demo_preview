// The line at the top of the page: whose view it is.

import type { CameraMode } from './store.ts';
import { isGone, WAITING } from './watched.ts';

export interface ViewText {
  /** Words before and after the name. Only the name may be cut. */
  before: string;
  after: string;
  /** The words after the name are his state and not a part of the sentence. */
  state: boolean;
  /** Nothing moves in the picture, because he is not there. */
  gone: boolean;
}

/** Words of the line for a watched player. `note` is his state, see `stateNote`. */
export function viewText(mode: Exclude<CameraMode, 'free'>, looking: boolean, note: string | null): ViewText {
  if (note === WAITING) return { before: 'Waiting for', after: '', state: false, gone: false };
  if (note !== null) return { before: '', after: note, state: true, gone: isGone(note) };
  if (mode === 'follow') return { before: 'Following', after: '', state: false, gone: false };
  return looking
    ? { before: '', after: 'free look', state: true, gone: false }
    : { before: '', after: '\'s view', state: false, gone: false };
}
