import type * as React from 'react';
import { useEffect, useState } from 'react';
import { useUiState } from '../state/store.ts';
import { commandById, runCommand } from '../state/commands/index.ts';
import { phaseMessage } from '../state/status.ts';
import { useUi } from '../state/uiContext.ts';

/** Seconds since the loading began. Short loads show nothing. */
function LoadingTime(): React.JSX.Element | null {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const from = performance.now();
    const timer = setInterval(() => setSeconds(Math.floor((performance.now() - from) / 1000)), 1000);
    return () => clearInterval(timer);
  }, []);
  return seconds < 3 ? null : <span className="loading-time">{`${seconds} s`}</span>;
}

/** Back to the list of the launcher. A browser has none. */
function DemosButton(): React.JSX.Element | null {
  const ui = useUi();
  const demos = commandById('demos');
  return demos ? <button type="button" className="btn" title={demos.label} onClick={() => runCommand(ui, 'demos')}>Demos</button> : null;
}

/** Card until the first picture of a demo is there. */
export function Welcome(): React.JSX.Element {
  const ui = useUi();
  const card = useUiState(s => s.phase === 'open' || s.phase === 'error' ? s.phase : 'loading');
  const message = useUiState(s => s.statusMessage);
  // The world is still on its way when the playback has its first words.
  const loading = useUiState(s => s.phase === 'loading' && s.statusMessage !== '' ? s.statusMessage : phaseMessage('loading'));
  if (card === 'loading') {
    return (
      <div className="welcome-overlay loading" role="dialog" aria-modal="true" aria-label="Loading">
        <div className="panel welcome-card">
          <div className="spinner" />
          <p><span role="status">{loading}</span><LoadingTime /></p>
          <DemosButton />
        </div>
      </div>
    );
  }
  // The scene adds a reason here, for example a failed model catalog.
  const reason = message !== '' && message !== phaseMessage(card) ? message : '';
  return (
    <div className="welcome-overlay" role="dialog" aria-modal="true" aria-label="Open a demo">
      <div className="panel welcome-card">
        <h1>{card === 'error' ? 'This demo could not open' : 'Open a demo'}</h1>
        {card === 'error' ? null : <p>Choose a .dem or .rustpack file, or drop it here.</p>}
        {reason ? <p className="welcome-reason">{reason}</p> : null}
        <div className="welcome-buttons">
          <button type="button" className="btn btn-primary" onClick={() => runCommand(ui, 'open-file')} autoFocus>Open a file</button>
          <DemosButton />
        </div>
      </div>
    </div>
  );
}
