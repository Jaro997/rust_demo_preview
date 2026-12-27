import type * as React from 'react';
import { useEffect, useState } from 'react';
import { useUiState } from '../state/store.ts';
import { useLeaf } from '../state/leafStore.ts';
import { aim } from '../state/aim.ts';
import { hintsOf, stepText, type HintLine, type Step } from '../state/hints.ts';
import { panels } from '../state/panels.ts';
import { UNKNOWN_NAME } from '../state/players.ts';
import { playerName } from '../state/replayUi.ts';
import { clearMessage, MESSAGE_MS, slot } from '../state/slot.ts';
import { FLOWN_MS, Teacher } from '../state/teacher.ts';
import { useUi } from '../state/uiContext.ts';
import { isGone, stateNote } from '../state/watched.ts';
import { useTable } from './wide.ts';

/** Time between two looks at the place of the camera (ms). */
const FLOWN_STEP_MS = 250;

/** Time that the camera has flown, while `on`. */
function useFlown(on: boolean): number {
  const ui = useUi();
  const [flown, setFlown] = useState(0);
  useEffect(() => {
    if (!on) return;
    let before = ui.live().position.join();
    const timer = setInterval(() => {
      const now = ui.live().position.join();
      if (now !== before) setFlown(ms => Math.min(FLOWN_MS, ms + FLOWN_STEP_MS));
      before = now;
    }, FLOWN_STEP_MS);
    // The user can start the steps again.
    return () => { clearInterval(timer); setFlown(0); };
  }, [ui, on]);
  return flown;
}

/** First steps and lines with keys. `hidden` while something else has the place. */
function Lessons({ hidden }: { hidden: boolean }): React.JSX.Element | null {
  const level = useUiState(s => s.settings.hintLevel);
  const mode = useUiState(s => s.mode);
  const look = useUiState(s => s.hand === 'look');
  const looking = useUiState(s => s.looking);
  const playing = useUiState(s => s.playing);
  const gone = useUiState(s => s.targetSteamId !== null && isGone(stateNote(s, s.targetSteamId)));
  const name = useUiState(s => {
    const steamId = s.targetSteamId ?? s.recorderId;
    const known = steamId === null ? '' : playerName(s, steamId);
    return known === UNKNOWN_NAME ? '' : known;
  });
  const players = useLeaf(panels, s => s.players);
  const aimed = useLeaf(aim, s => s.steamId === null ? null : s.at ? 'pointer' : 'crosshair');
  const aimsWatched = useLeaf(aim, s => s.steamId);
  const watched = useUiState(s => s.mode !== 'free' && s.targetSteamId !== null && s.targetSteamId === aimsWatched);
  const [teacher] = useState(() => new Teacher());
  const [step, setStep] = useState<Step | null>(null);
  const [line, setLine] = useState<HintLine | null>(null);
  const flownMs = useFlown(step === 'fly' && mode === 'free');
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = (): void => {
      const now = performance.now();
      const lesson = teacher.next(now, { level: hidden ? 'off' : level, mode, look, looking, playing, gone, aim: aimed, players, flownMs });
      setStep(lesson.step);
      setLine(lesson.line);
      if (lesson.at < Infinity) timer = setTimeout(ask, lesson.at - now + 1);
    };
    ask();
    return () => clearTimeout(timer);
  }, [teacher, hidden, level, mode, look, looking, playing, gone, aimed, players, flownMs]);
  if (step) {
    return <p className="slot-line step">{stepText(step).map((part, index) => typeof part === 'string' ? part : <kbd key={index}>{part.keys}</kbd>)}</p>;
  }
  if (!line) return null;
  return <p className="slot-line hints">{hintsOf(line, name, mode === 'eyes', watched).map(({ keys, text }) => <span key={text}><kbd>{keys}</kbd>{text}</span>)}</p>;
}

/** The one place above the play bar that speaks: a message, a first step, or keys. It
 * never holds a button. */
export function Slot(): React.JSX.Element {
  const message = useLeaf(slot, s => s.message);
  const clean = useUiState(s => s.uiHidden);
  const pictured = useUiState(s => s.pictured);
  const finding = useLeaf(panels, s => s.find);
  const right = useLeaf(panels, s => s.events || s.settings);
  const card = useUiState(s => s.selectedSteamId !== null);
  const left = useLeaf(panels, s => s.players);
  const table = useTable();
  useEffect(() => {
    if (!message) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = (): void => { timer = setTimeout(clearMessage, MESSAGE_MS[message.kind]); };
    const stop = new AbortController();
    // Nobody reads it while the window is hidden.
    if (document.hidden) document.addEventListener('visibilitychange', run, { signal: stop.signal, once: true });
    else run();
    return () => {
      stop.abort();
      clearTimeout(timer);
    };
  }, [message]);
  const shown = !finding && message && (!clean || message.kind === 'clean') ? message : null;
  const sides = [left && (table ? 'beside-table' : 'beside-left'), right && 'beside-panel', (right || card) && 'beside-right'].filter(Boolean).join(' ');
  return (
    <div className={`speech ${sides}`} role="status">
      {shown ? <p className={shown.kind === 'error' ? 'slot-line message error' : 'slot-line message'}>{shown.text}</p> : null}
      {pictured ? <Lessons hidden={clean || finding || shown !== null} /> : null}
    </div>
  );
}
