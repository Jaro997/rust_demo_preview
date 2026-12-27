import type * as React from 'react';
import { useUi } from '../state/uiContext.ts';

/** A clickable player. A click opens his gear, a double click watches him in the present
 * view, and a right click opens his menu. */
export function PlayerName({ steamId, className, title, children }: {
  steamId: string;
  className: string;
  title?: string;
  children: React.ReactNode;
}): React.JSX.Element {
  const ui = useUi();
  return (
    <button
      type="button"
      className={className}
      title={title}
      data-player={steamId}
      onClick={() => ui.select(steamId)}
      onDoubleClick={() => ui.jump({ steamId })}
      onContextMenu={event => {
        event.preventDefault();
        ui.openMenu({ kind: 'player', steamId, ...menuPlace(event) });
      }}
    >
      {children}
    </button>
  );
}

/** Where a menu opens: at the pointer, or below the element for the menu key of the
 * keyboard, which has no place. */
export function menuPlace(event: React.MouseEvent): { x: number; y: number } {
  if (event.clientX !== 0 || event.clientY !== 0) return { x: event.clientX, y: event.clientY };
  const { left, bottom } = event.currentTarget.getBoundingClientRect();
  return { x: left, y: bottom };
}
