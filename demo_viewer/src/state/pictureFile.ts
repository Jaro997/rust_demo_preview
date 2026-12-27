// The files of saved pictures: their names, and what the page says about them.

import { exportBase } from '../replay/logExport.ts';
import { clockLabel } from '../utils.ts';

const TYPE = '.png';

/** `<demo>_<time>.png`. A file name cannot hold a colon. */
export function pictureName(fileName: string, tMs: number, seconds: boolean): string {
  return `${exportBase(fileName)}_${clockLabel(tMs, seconds).replace(':', '-')}${TYPE}`;
}

/** Message once the window has saved a file of the page. An export has its own message, so
 * it gets null. */
export function savedText(name: string, folder: string): string | null {
  return name.endsWith(TYPE) ? `Picture saved in ${folder}.` : null;
}
