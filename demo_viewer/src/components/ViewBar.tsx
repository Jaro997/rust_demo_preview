import type * as React from 'react';
import { useUiState, type CameraMode } from '../state/store.ts';
import { useUi } from '../state/uiContext.ts';
import { playerName } from '../state/replayUi.ts';
import { UNKNOWN_NAME } from '../state/players.ts';
import { commandById, keyText } from '../state/commands/index.ts';
import { viewText } from '../state/viewLine.ts';
import { stateNote, WAITING } from '../state/watched.ts';
import { PlayerName } from './PlayerName.tsx';

/** Previous or next player. The place stays reserved, so the line never moves. */
function Neighbour({ step }: { step: 1 | -1 }): React.JSX.Element {
  const ui = useUi();
  const id = step < 0 ? 'previous-player' : 'next-player';
  const command = commandById(id);
  return (
    <span className="view-side fades">
      {command ? (
        <button type="button" title={`${command.label} (${keyText(id)})`} aria-label={command.label} onClick={() => ui.hand({ type: 'neighbour', step, by: 'click' })}>
          <svg width="7" height="12" viewBox="0 0 7 12" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
            <path d={step < 0 ? 'M6 1L1 6l5 5' : 'M1 1l5 5-5 5'} />
          </svg>
        </button>
      ) : null}
    </span>
  );
}

function Watched({ steamId, mode }: { steamId: string; mode: 'follow' | 'eyes' }): React.JSX.Element {
  const name = useUiState(s => playerName(s, steamId));
  const looking = useUiState(s => s.looking);
  const note = useUiState(s => stateNote(s, steamId));
  const { before, after, state, gone } = viewText(mode, looking, note);
  return (
    <div className={gone ? 'panel view-line gone' : 'panel view-line'}>
      <Neighbour step={-1} />
      <PlayerName steamId={steamId} className="view-text">
        {before ? <span className="view-word">{before}</span> : null}
        <span className="name">{note === WAITING && name === UNKNOWN_NAME ? 'the recorder' : name}</span>
        {after ? <span className={state ? 'view-word' : 'view-of'}>{after}</span> : null}
      </PlayerName>
      <Neighbour step={1} />
    </div>
  );
}

/** The free camera shows the way back to the player who was watched last. */
function Free({ steamId }: { steamId: string | null }): React.JSX.Element {
  const ui = useUi();
  const name = useUiState(s => steamId === null ? '' : playerName(s, steamId));
  return (
    <div className="panel view-line">
      {steamId === null ? <span className="view-text"><span className="name">Free camera</span></span> : (
        <button type="button" className="view-back" onClick={() => ui.hand({ type: 'view', view: 'eyes', by: 'click' })}>
          <span className="view-word">Back to</span><span className="name">{name}</span><kbd>{keyText('eyes')}</kbd>
        </button>
      )}
    </div>
  );
}

/** Changes the camera. Its key stands in the title, so the bar stays small. */
function CameraButton({ mode, label, id }: { mode: CameraMode; label: string; id: string }): React.JSX.Element {
  const ui = useUi();
  const active = useUiState(s => s.mode === mode && !(mode === 'eyes' && s.looking));
  const name = commandById(id)?.label ?? label, key = keyText(id);
  return (
    <button type="button" className="camera-button fades" aria-pressed={active} title={key ? `${name} (${key})` : name}
      onClick={() => ui.hand({ type: 'view', view: mode, by: 'click' })}>
      {label}
    </button>
  );
}

/** Whose view it is, at the top of the page, between the three cameras. Its size never
 * changes, and without the mouse only the middle is there. */
export function ViewBar(): React.JSX.Element {
  const mode = useUiState(s => s.mode);
  const steamId = useUiState(s => s.targetSteamId ?? s.recorderId);
  return (
    <div className="view-bar" role="group" aria-label="Camera">
      <CameraButton mode="free" label="Free camera" id="fly" />
      {mode === 'free' || steamId === null ? <Free steamId={steamId} /> : <Watched steamId={steamId} mode={mode} />}
      <CameraButton mode="follow" label="Follow" id="follow" />
      <CameraButton mode="eyes" label="View" id="eyes" />
    </div>
  );
}
