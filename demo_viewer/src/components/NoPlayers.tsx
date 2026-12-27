import type * as React from 'react';
import { LINK_WITHOUT_ID, parseSearch } from '../state/search.ts';

/** Stands in place of the players when there is none to show. */
export function NoPlayers({ query }: { query: string }): React.JSX.Element {
  const text = query.trim() === '' ? 'No players yet.' : parseSearch(query).linkWithoutId ? LINK_WITHOUT_ID : 'No player with this name or Steam ID.';
  return <p className="muted">{text}</p>;
}
