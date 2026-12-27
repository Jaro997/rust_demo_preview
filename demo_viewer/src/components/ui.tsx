import * as React from 'react';
import { useLayoutEffect, useRef } from 'react';

/** Check box with its text, for the filters of a list. */
export function ToggleRow({ checked, label, title, disabled, onChange }: {
  checked: boolean;
  label: string;
  title?: string;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}): React.JSX.Element {
  return (
    <label className={disabled ? 'check is-disabled' : 'check'} title={title} aria-disabled={disabled || undefined}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.currentTarget.checked)} />
      {label}
    </label>
  );
}

/** Click that counts once, also when it is a double click. */
export const once = (run: () => void) => (event: React.MouseEvent): void => { if (event.detail < 2) run(); };

/** Label/value grid (`div.kv`). */
export function Kv({ children }: { children?: React.ReactNode }): React.JSX.Element {
  return <div className="kv">{children}</div>;
}

/** One `k`/`v` row inside a Kv. */
export function KvRow({ k, children }: { k: string; children: React.ReactNode }): React.JSX.Element {
  return <><span className="k">{k}</span><span className="v">{children}</span></>;
}

export interface InventoryTipData {
  cx: number;
  cy: number;
  name: string;
  short: string;
  id: string;
}

/** Gap between the cursor and the tooltip, and the viewport margin, in pixels. */
const TIP_OFFSET = 14;
const TIP_MARGIN = 4;

export function InventoryTip({ tip }: { tip: InventoryTipData | null }): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!tip || !el) return;
    el.hidden = false;
    const width = el.offsetWidth;
    const height = el.offsetHeight;
    let left = tip.cx + TIP_OFFSET;
    if (left + width > window.innerWidth - TIP_MARGIN) left = tip.cx - width - TIP_OFFSET;
    left = Math.max(TIP_MARGIN, left);
    let top = tip.cy + TIP_OFFSET;
    if (top + height > window.innerHeight - TIP_MARGIN) top = tip.cy - height - TIP_OFFSET;
    top = Math.max(TIP_MARGIN, top);
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }, [tip]);
  return (
    <div className="inv-tip" hidden={tip === null} ref={ref}>
      {tip ? (
        <>
          <div className="ti-name">{tip.name}</div>
          <div>{tip.short}</div>
          <div>{`ID: ${tip.id}`}</div>
        </>
      ) : null}
    </div>
  );
}
