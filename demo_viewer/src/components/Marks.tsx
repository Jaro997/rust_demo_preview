import type * as React from 'react';
import { memo, useMemo, useState } from 'react';
import { useLeaf } from '../state/leafStore.ts';
import { markJump, marks, MAX_MARK_NAME, nameMark, removeMark, undoRemove, type MarkRow } from '../state/marks.ts';
import { useUi } from '../state/uiContext.ts';
import { useUiState } from '../state/store.ts';
import { clockLabel } from '../utils.ts';
import { NameField } from './NameField.tsx';
import { once } from './ui.tsx';

/** One own mark in the events: back to it, its name, and away with it. */
export const MarkLine = memo(function MarkLine({ row: { mark, text }, seconds }: { row: MarkRow; seconds: boolean }): React.JSX.Element {
  const ui = useUi();
  const [naming, setNaming] = useState(false);
  const { tMs, name } = mark;
  return (
    <div className="event mark">
      <button type="button" className="event-time" title="Only the time, the camera stays" onClick={once(() => ui.jump({ tMs }))}>{clockLabel(tMs, seconds)}</button>
      {naming ? <NameField label="Name of this mark" usual={text} own={name} maxLength={MAX_MARK_NAME} onName={typed => nameMark(mark, typed)} onClose={() => setNaming(false)} /> : (
        <button type="button" className="event-main" title="The time and the camera of this mark" onClick={once(() => ui.jump(markJump(mark)))}>
          {name ? <b>{text}</b> : text}
        </button>
      )}
      <button type="button" className="icon-btn" title="Name this mark" aria-label="Name this mark" onClick={() => setNaming(true)}>
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2" aria-hidden="true"><path d="M1.5 10.5l.6-2.6 6.4-6.4 2 2-6.4 6.4zM7 3l2 2" /></svg>
      </button>
      <button type="button" className="icon-btn" title="Remove this mark" aria-label="Remove this mark" onClick={() => removeMark(mark)}>✕</button>
    </div>
  );
});

/** The way back after removing a mark. */
export function MarksFoot(): React.JSX.Element | null {
  const removed = useLeaf(marks, s => s.removed);
  const seconds = useUiState(s => s.settings.seconds);
  if (!removed) return null;
  return (
    <footer className="marks-foot">
      <span>{`Mark at ${clockLabel(removed.tMs, seconds)} removed.`}</span>
      <button type="button" className="link" onClick={undoRemove}>Undo</button>
    </footer>
  );
}

/** Height of the lane below the track, and width and height of a mark, in pixels. */
export const MARK_LANE = 8;
const SIZE = 7;

/** Own marks, below the track. */
export const TrackMarks = memo(function TrackMarks({ durationMs, width }: { durationMs: number; width: number }): React.JSX.Element | null {
  const list = useLeaf(marks, s => s.list);
  const path = useMemo(() => list.map(({ tMs }) => `M${Math.floor(tMs / durationMs * width) + 0.5} 0l${SIZE / 2} ${SIZE}h${-SIZE}z`).join(''), [list, durationMs, width]);
  if (list.length === 0 || durationMs <= 0) return null;
  return <svg className="track-marks" width={width} height={MARK_LANE} fill="currentColor" aria-hidden="true"><path d={path} /></svg>;
});
