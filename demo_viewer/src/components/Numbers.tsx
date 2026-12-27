import type * as React from 'react';
import { useEffect, useState } from 'react';
import { useUiState } from '../state/store.ts';
import { useUi } from '../state/uiContext.ts';
import type { LiveValues } from '../state/replayUi.ts';
import { dayLabel, fpsText, parsePosition, positionTexts } from '../utils.ts';

const EVERY_MS = 250;

/** Values of the picture, four times a second. */
function useLive(): LiveValues {
  const ui = useUi();
  const [live, setLive] = useState(() => ui.live());
  useEffect(() => {
    const timer = setInterval(() => setLive(ui.live()), EVERY_MS);
    return () => clearInterval(timer);
  }, [ui]);
  return live;
}

function Fps(): React.JSX.Element { return <div>{fpsText(useLive())}</div>; }

/** Place of the camera. A click turns it into a field, and Enter goes to the typed place. */
function Place({ position }: { position: LiveValues['position'] }): React.JSX.Element {
  const ui = useUi();
  const [typing, setTyping] = useState(false);
  const [x, y, z] = positionTexts(position);
  if (!typing) return <button type="button" title="Click to type a position" onClick={() => setTyping(true)}>{`x${x} y${y} z${z}`}</button>;
  return (
    <input type="text" aria-label="Go to position x y z" defaultValue={`${x} ${y} ${z}`} autoFocus
      onFocus={event => event.currentTarget.select()}
      onBlur={() => setTyping(false)}
      onKeyDown={event => {
        if (event.key !== 'Enter' && event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        const target = event.key === 'Enter' ? parsePosition(event.currentTarget.value) : null;
        if (target) ui.goToPlace(target);
        else if (event.key === 'Enter') { ui.say('Type three numbers, for example 120 35 -480.', 'error'); return; }
        event.currentTarget.blur();
      }} />
  );
}

function Everything(): React.JSX.Element {
  const live = useLive(), { fps, dayMs, position, players, entities } = live;
  return (
    <>
      <div>{`${fpsText(live)} ${fps > 0 ? (1000 / fps).toFixed(1) : '–'} ms`}</div>
      {dayMs === null ? null : <div>{`${dayLabel(dayMs)} time of day`}</div>}
      <Place position={position} />
      <div>{`${players} players ${entities} entities`}</div>
    </>
  );
}

/** Numbers at the bottom left, when they are switched on. */
export function Numbers(): React.JSX.Element | null {
  const shown = useUiState(s => s.settings.fps);
  const all = useUiState(s => s.settings.stats);
  return shown ? <div className="numbers">{all ? <Everything /> : <Fps />}</div> : null;
}
