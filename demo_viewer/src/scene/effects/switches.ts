import type { EffectFile, Switch } from './effectFile.ts';

/** Systems and lamps of an effect by their number. */
export interface Selection {
  readonly systems: ReadonlySet<number>;
  readonly lamps: ReadonlySet<number>;
  /** The same for equal selections. */
  readonly key: string;
}

/** What a rule adds to the switches of the prefab. */
export interface Extra {
  /** Objects that only the code of the game shows, by their path. */
  readonly groups?: RegExp;
  /** Those of them that show now. */
  readonly shown?: RegExp | null;
  /** Systems that the code of the game does not play now. */
  readonly hidden?: RegExp | null;
}

const covers = (part: string, whole: string): boolean => whole === part || part === '' || whole.startsWith(`${part}/`);

function isSet({ flag, any, without }: Switch, flags: number): boolean {
  return (any ? (flags & flag) !== 0 : (flags & flag) === (flag | 0)) && (flags & (without ?? 0)) === 0;
}

/** What an entity with these flags shows. */
export function selectParts({ systems, lamps, switches = [], off = [] }: EffectFile, flags: number, { groups, shown, hidden }: Extra = {}): Selection {
  const on: string[] = [], gone: string[] = [];
  for (const one of switches) {
    const [show, hide] = isSet(one, flags) ? [one.shows, one.hides] : [one.hides, one.shows];
    on.push(...show);
    gone.push(...hide);
  }
  const inside = (group: RegExp | null | undefined, path: string): boolean => {
    for (let at = group ? path : ''; at; at = at.slice(0, Math.max(0, at.lastIndexOf('/')))) if (group!.test(at)) return true;
    return false;
  };
  const isOn = ({ path, active }: { readonly path: string; readonly active: boolean }): boolean =>
    !gone.some(part => covers(part, path)) && !hidden?.test(path) && (!inside(groups, path) || inside(shown, path)) &&
    (active || off.every(part => !covers(part, path) || on.includes(part) || (shown?.test(part) ?? false)));
  // What does not start by itself needs a reason.
  const plays = systems.flatMap((system, i) => isOn(system) && (system.auto || on.some(part => covers(part, system.path)) || inside(shown, system.path)) ? [i] : []);
  const shines = lamps.flatMap((lamp, i) => isOn(lamp) && !lamp.spot ? [i] : []);
  return { systems: new Set(plays), lamps: new Set(shines), key: `${plays.join()}|${shines.join()}` };
}
