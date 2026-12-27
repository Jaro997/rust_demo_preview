import type * as React from 'react';
import type { StateWord } from '../state/players.ts';

/** The state of a player in its colour. */
export function StateText({ word, children }: { word: StateWord; children: string }): React.JSX.Element {
  const calm = word === 'asleep' || word === 'offline' || word === 'out of range';
  return <span className={calm ? 'state' : 'state hurt'}>{children}</span>;
}
