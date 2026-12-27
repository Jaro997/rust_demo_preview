// Boxes with the items of a player, for the card and for the belt in the picture.

import * as React from 'react';
import { useMemo, useState } from 'react';
import { update } from '../state/store.ts';
import { containerKey, itemImageUrl } from '../utils.ts';
import type { InventoryContainer, InventoryItem } from '../replay/types.ts';

function showTooltip(cx: number, cy: number, name: string, short: string, id: string): void {
  update(s => { s.tip = { cx, cy, name, short, id }; });
}

function hideTooltip(): void {
  update(s => { s.tip = null; });
}

/** React must own image removal so later inventory updates can replace it safely. */
export function ItemIcon({ shortname }: { shortname: string }): React.JSX.Element | null {
  const [failed, setFailed] = useState(false);
  return failed ? null : (
    <img className="item-icon" loading="lazy" decoding="async" alt=""
      src={itemImageUrl(shortname)} onError={() => setFailed(true)} />
  );
}

/** One inventory slot. Memoized on item refs: the parent passes value-stable
 * container refs (see useStableContainer), so slots bail out when the entity
 * moved but its inventory did not change. */
export const SlotBox = React.memo(function SlotBox({ item, heldItem }: {
  item: InventoryItem;
  heldItem: InventoryItem | null;
}): React.JSX.Element {
  const name = item.displayName ?? item.shortname ?? 'Unknown item';
  const isHeld = heldItem !== null && item.uid === heldItem.uid;
  const letter = (Array.from(item.displayName ?? item.shortname ?? '?')[0] ?? '?').toUpperCase();
  const itemId = item.itemId === null ? 'unknown' : String(item.itemId);
  return (
    <div
      className={isHeld ? 'slot-box held' : 'slot-box'}
      role="img"
      aria-label={name}
      onMouseEnter={(event) => showTooltip(event.clientX, event.clientY, name, item.shortname ?? '', itemId)}
      onMouseLeave={hideTooltip}
    >
      <span className="ch">{letter}</span>
      {item.shortname ? <ItemIcon key={item.uid ?? item.shortname} shortname={item.shortname} /> : null}
      {item.amount !== null && item.amount !== undefined && item.amount > 1 ? (
        <span className="qty">{`x${item.amount}`}</span>
      ) : null}
    </div>
  );
});

/** Value-stable inventory container: keeps the previous box while its content
 * key is unchanged, so entity patches that only move the player do not
 * invalidate the memoized inventory grids below. */
export function useStableContainer(box: InventoryContainer | null): InventoryContainer | null {
  const key = containerKey(box);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- containerKey covers every InventoryContainer field
  return useMemo(() => box, [key]);
}
