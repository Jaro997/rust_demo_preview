import type * as React from 'react';
import { useEffect, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { commandById, keyText, runCommand } from '../state/commands/index.ts';
import type { ReplayUI } from '../state/replayUi.ts';
import { useUi } from '../state/uiContext.ts';

/** Smallest gap between the menu and the edge of the window, in pixels. */
const MARGIN = 8;
/** Keys that walk through a menu. */
const MENU_KEYS: ReadonlySet<string> = new Set(['ArrowDown', 'ArrowUp', 'Enter']);

export interface MenuEntry {
  label: string;
  /** Command whose key stands at the right. */
  command?: string;
  /** Another text at the right, such as a tick. */
  hint?: string;
  disabled?: boolean;
  /** Starts a new group. */
  group?: boolean;
  /** The menu stays open after a click. */
  stays?: boolean;
  /** The entry opens something that needs the arrow. */
  opens?: boolean;
  run: () => void;
}

/** Entry that runs a command. Nothing when the command does not exist here. It is dim while
 * the command has nothing to do. */
export function commandEntry(ui: ReplayUI, id: string, more: Partial<MenuEntry> = {}): MenuEntry[] {
  const command = commandById(id);
  return command ? [{ label: command.label, command: id, disabled: command.ready?.(ui) === false, run: () => runCommand(ui, id), ...more }] : [];
}

/** A list of actions at a point of the page. Arrow keys and Enter work here. There is no
 * layer over the page: every other key and a press beside the menu close it and still do
 * their work. The hand closes the menus of the store that way. */
export function Menu({ title, note, x, y, above = false, entries, footer, onClose, alone = false }: {
  title: string;
  /** Dim words after the title, which are never cut. */
  note?: string | null;
  x: number;
  y: number;
  /** `y` is the lower edge of the menu. */
  above?: boolean;
  entries: readonly MenuEntry[];
  /** Dim line at the end. */
  footer?: string;
  /** `keepCursor`: the arrow is still needed. */
  onClose: (keepCursor?: boolean) => void;
  /** The hand does not know this menu, so it closes by itself. */
  alone?: boolean;
}): React.JSX.Element {
  const ui = useUi();
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const top = above ? y - el.offsetHeight : y;
    el.style.left = `${Math.max(MARGIN, Math.min(x, window.innerWidth - el.offsetWidth - MARGIN))}px`;
    el.style.top = `${Math.max(MARGIN, Math.min(top, window.innerHeight - el.offsetHeight - MARGIN))}px`;
  }, [x, y, above]);
  // The keyboard goes back to where it was. After a click that is the scene.
  useLayoutEffect(() => {
    const el = box.current!;
    const before = document.activeElement;
    el.focus({ preventScroll: true });
    return () => {
      if (!el.contains(document.activeElement)) return;
      const back = before instanceof HTMLElement && before.isConnected && before.matches(':focus-visible') ? before : ui.canvas;
      back.focus({ preventScroll: true });
    };
  }, [ui]);

  const choose = (entry: MenuEntry): void => {
    // The menu is still open here, so the hand knows whom the entry is about.
    entry.run();
    if (!entry.stays) onClose(entry.opens);
  };
  const walk = (step: 1 | -1): void => {
    const rows = [...box.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    const at = rows.indexOf(document.activeElement as HTMLButtonElement);
    rows.at(at < 0 ? (step > 0 ? 0 : -1) : (at + step) % rows.length)?.focus();
  };
  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      walk(event.key === 'ArrowDown' ? 1 : -1);
    } else if (event.key !== 'Enter') return;
    else if (document.activeElement === box.current) {
      // Nothing is chosen, so Enter means the row that shows this key.
      const shows = entries.find(entry => entry.command && keyText(entry.command) === 'Enter');
      if (shows) choose(shows);
    }
    event.stopPropagation();
  };
  const latest = useRef(onClose);
  useLayoutEffect(() => { latest.current = onClose; });
  useEffect(() => {
    if (!alone) return;
    const stop = new AbortController();
    const options = { capture: true, signal: stop.signal };
    window.addEventListener('keydown', event => {
      if (MENU_KEYS.has(event.key)) return;
      if (!event.repeat) latest.current();
      if (!event.repeat && event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, options);
    window.addEventListener('pointerdown', event => {
      const target = event.target as Element;
      // The button that opened the menu closes it by itself.
      if (!box.current?.contains(target) && !target.closest('[aria-haspopup="menu"]')) latest.current();
    }, options);
    return () => stop.abort();
  }, [alone]);

  // Out of the panel that it belongs to, so nothing cuts it off.
  return createPortal(
    <div className="menu" role="menu" aria-label={title} tabIndex={-1} ref={box} onKeyDown={onKeyDown} onContextMenu={event => event.preventDefault()}>
      <div className="menu-title"><span className="name">{title}</span>{note ? <span className="menu-note">{note}</span> : null}</div>
      {entries.map(entry => {
        const key = entry.command ? keyText(entry.command) : '';
        return (
          <button key={entry.label} type="button" role="menuitem" className={entry.group ? 'group-start' : undefined} disabled={entry.disabled} onClick={() => choose(entry)}>
            {entry.label}
            {key ? <kbd>{key}</kbd> : entry.hint ? <span>{entry.hint}</span> : null}
          </button>
        );
      })}
      {footer ? <p className="menu-footer">{footer}</p> : null}
    </div>,
    document.body,
  );
}
