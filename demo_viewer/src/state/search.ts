// The search of the player list and of the events: a name, a Steam ID, or a link to
// a Steam profile.

/** Every Steam ID starts with these digits, so they find nobody in particular. */
const ID_START = '7656119';
/** A shorter number is more likely a part of a name. */
const MIN_ID_DIGITS = 5;

export interface Search {
  /** Text to find in names, in lower case. Empty when there is no search. */
  text: string;
  /** Digits to find in Steam IDs, or null when the search is not a Steam ID. */
  id: string | null;
  /** The search is a profile link with a custom name, which holds no Steam ID. */
  linkWithoutId: boolean;
}

export function parseSearch(query: string): Search {
  const typed = query.trim().toLowerCase();
  const text = /steamcommunity\.com\/profiles\/(\d{17})/.exec(typed)?.[1] ?? typed;
  const id = /^\d+$/.test(text) && text.length >= MIN_ID_DIGITS && !ID_START.includes(text) ? text : null;
  return { text, id, linkWithoutId: /steamcommunity\.com\/id\//.test(typed) };
}

/** How a player matches the search, or null when the player does not. */
export function matchPlayer(search: Search, name: string, steamId: string | null): 'name' | 'id' | null {
  if (name.toLowerCase().includes(search.text)) return 'name';
  return search.id !== null && steamId?.includes(search.id) ? 'id' : null;
}

export const LINK_WITHOUT_ID = 'This link has no Steam ID. Use one with /profiles/.';
