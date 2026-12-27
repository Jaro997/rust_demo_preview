// Small stores for values that change often and that few parts show. A change here
// does not wake up the parts that listen to the store of the page.

import { useCallback, useSyncExternalStore } from 'react';

export interface LeafStore<T extends object> {
  get(): T;
  /** Take over the given values. Nobody is told when nothing changed. */
  set(change: Partial<T>): void;
  subscribe(listener: () => void): () => void;
}

export function leafStore<T extends object>(initial: T): LeafStore<T> {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set(change) {
      const keys = Object.keys(change) as (keyof T)[];
      if (keys.every(key => Object.is(state[key], change[key]))) return;
      state = { ...state, ...change };
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

/** Read one value of a small store. The same rule as in useUiState: return a field or
 * a stored reference, never a new object. */
export function useLeaf<T extends object, R>(store: LeafStore<T>, selector: (state: T) => R): R {
  const get = useCallback(() => selector(store.get()), [store, selector]);
  return useSyncExternalStore(store.subscribe, get, get);
}
