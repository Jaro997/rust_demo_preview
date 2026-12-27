import { useMemo, useSyncExternalStore } from 'react';
import { WIDE } from '../state/layout.ts';
import { useLeaf } from '../state/leafStore.ts';
import { panels } from '../state/panels.ts';

/** There is room for both columns. */
export function useWide(): boolean {
  const query = useMemo(() => matchMedia(WIDE), []);
  return useSyncExternalStore(listener => { query.addEventListener('change', listener); return () => query.removeEventListener('change', listener); }, () => query.matches);
}

/** The open player panel is the wide table. */
export function useTable(): boolean {
  const wide = useWide();
  return useLeaf(panels, s => s.players && s.table) && wide;
}
