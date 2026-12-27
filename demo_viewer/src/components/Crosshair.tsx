import type * as React from 'react';
import { useLayoutEffect, useRef } from 'react';
import { useUiState } from '../state/store.ts';
import { aim, type AimState } from '../state/aim.ts';
import { aimText } from '../state/aimText.ts';
import { useLeaf } from '../state/leafStore.ts';

/** Name, item, and state of the highlighted player, as one text with line ends. A string
 * stays the same while nothing changes, so the demo renders nothing here. */
function useAimText(target: AimState): string | null {
  return useUiState(s => {
    const words = aimText(s, target);
    return words && [words.name ?? '', words.item ?? '', words.state ?? ''].join('\n');
  });
}

function AimWords({ text }: { text: string }): React.JSX.Element {
  const [name, item, state] = text.split('\n');
  return (
    <>
      {name || item ? <p>{name ? <b>{name}</b> : null}{item ? <span>{item}</span> : null}</p> : null}
      {state ? <p className="aim-state">{state}</p> : null}
    </>
  );
}

/** The dot in the middle: where a click hits, or where the watched player aims. A sight has
 * a mark of its own. */
export function Crosshair(): React.JSX.Element | null {
  const looks = useUiState(s => s.hand === 'look');
  const show = useUiState(s => !s.uiHidden && (s.hand === 'look' || (s.mode === 'eyes' && !s.looking && s.targetSteamId !== null && s.active.has(s.targetSteamId))));
  const sighted = useLeaf(aim, s => s.sighted);
  const target = useLeaf(aim, s => s);
  const text = useAimText(target);
  if (!show || (!looks && sighted)) return null;
  return <div className="crosshair" aria-hidden="true">{text && !target.at ? <div className="aim-text"><AimWords text={text} /></div> : null}</div>;
}

/** Gap between the pointer and the words about the player under it, in pixels. */
const POINTER_GAP = 16;

function PointerText({ text, at }: { text: string; at: NonNullable<AimState['at']> }): React.JSX.Element {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const { style, offsetWidth, offsetHeight } = box.current!;
    const right = at.x + POINTER_GAP + offsetWidth < window.innerWidth;
    style.left = `${right ? at.x + POINTER_GAP : at.x - POINTER_GAP - offsetWidth}px`;
    style.top = `${Math.min(at.y + POINTER_GAP, window.innerHeight - offsetHeight)}px`;
  });
  return <div className="aim-text at-pointer" ref={box}><AimWords text={text} /></div>;
}

/** Words beside the free pointer. A name that the picture shows is not written again. */
export function PointerAim(): React.JSX.Element | null {
  const target = useLeaf(aim, s => s);
  const text = useAimText(target);
  return text && target.at ? <PointerText text={text} at={target.at} /> : null;
}
