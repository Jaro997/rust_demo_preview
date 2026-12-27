import type * as React from 'react';
import { useMemo } from 'react';
import { useUiState } from '../state/store.ts';
import { useLeaf } from '../state/leafStore.ts';
import { panels } from '../state/panels.ts';
import { orderedItems } from '../utils.ts';
import { SlotBox, useStableContainer } from './ItemBox.tsx';
import { useTable } from './wide.ts';

const BOXES = 6;
/** Health below which the line changes its colour. */
const HURT = 50, BAD = 20;

function HealthLine({ steamId }: { steamId: string }): React.JSX.Element {
  const share = useUiState(s => {
    const c = s.active.get(steamId)?.components;
    const health = c?.combat?.health ?? c?.metabolism?.health ?? 0;
    return Math.min(100, Math.round(health / (c?.combat?.maxHealth || 100) * 100));
  });
  return <div className="belt-health"><div className={share < BAD ? 'bad' : share < HURT ? 'hurt' : undefined} style={{ width: `${share}%` }} /></div>;
}

function BeltOf({ steamId }: { steamId: string }): React.JSX.Element | null {
  const belt = useStableContainer(useUiState(s => s.active.get(steamId)?.components.inventory?.belt ?? null));
  const held = useUiState(s => {
    const c = s.active.get(steamId)?.components;
    return c?.heldItem?.itemUid ?? c?.heldEntity?.itemUid ?? null;
  });
  const isRecorder = useUiState(s => s.recorderId === steamId);
  // Events or Settings, or the card of somebody else: a small window has no room for both.
  const panel = useLeaf(panels, s => s.events || s.settings);
  const card = useUiState(s => s.selectedSteamId !== null);
  const table = useTable();
  const placed = useMemo(() => orderedItems(belt, BOXES), [belt]);
  if (!belt) return null;
  const heldItem = held === null ? null : belt.items.find(item => item.uid === held) ?? null;
  return (
    <div className={['scene-belt', (panel || card) && 'beside-right', table && 'beside-table'].filter(Boolean).join(' ')} aria-label="Belt">
      {isRecorder ? <HealthLine steamId={steamId} /> : null}
      <div className="belt-boxes">
        {placed.map((item, index) => item ? <SlotBox key={item.uid ?? index} item={item} heldItem={heldItem} /> : <div className="slot-box empty" key={index} />)}
      </div>
    </div>
  );
}

/** What the watched player has at hand, as in the game. It goes when his card shows the
 * same boxes. */
export function Belt(): React.JSX.Element | null {
  const steamId = useUiState(s => s.mode === 'eyes' && !s.settings.infoHidden && s.selectedSteamId !== s.targetSteamId ? s.targetSteamId : null);
  const finding = useLeaf(panels, s => s.find);
  return steamId === null || finding ? null : <BeltOf steamId={steamId} />;
}
