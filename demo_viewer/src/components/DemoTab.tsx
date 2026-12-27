import * as React from 'react';
import type { Manifest } from '../replay/types.ts';
import { playerDeaths } from '../state/deathMarks.ts';
import { inAppWindow, openLink, showLauncherSettings } from '../state/host.ts';
import { playerName } from '../state/replayUi.ts';
import { useUiState } from '../state/store.ts';
import { plainProblem, technicalDetails, technicalText } from '../state/techDetails.ts';
import { useUi } from '../state/uiContext.ts';
import { clockLabel } from '../utils.ts';

const PROJECT = 'https://github.com/jxtt-dev';

/** Terrain state that the reader must know about. The exporter marks a terrain that it
 * rebuilt from the recording with a coverage warning that starts with this text. */
function terrainText(manifest: Manifest): string {
  if (manifest.terrain === null) return 'Map not found';
  return manifest.coverage.warnings.some(warning => warning.startsWith('Approximate terrain:')) ? 'Rebuilt from the recording' : 'Real map';
}

function mapText({ map: { name, sizeMetres, seed } }: Manifest): string {
  return [name, sizeMetres ? `size ${sizeMetres}` : null, seed !== null && seed !== undefined ? `seed ${seed}` : null].filter(Boolean).join(', ');
}

/** One fact. A click copies it. */
function Fact({ name, value }: { name: string; value: string }): React.JSX.Element {
  const ui = useUi();
  return (
    <button type="button" className="fact" title="Copy" onClick={() => ui.copy(name, value)}>
      <span className="fact-name">{name}</span><span className={value.includes(' ') ? 'fact-value' : 'fact-value is-word'}>{value}</span>
    </button>
  );
}

function DemoFacts({ manifest }: { manifest: Manifest }): React.JSX.Element {
  const fileName = useUiState(s => s.fileName);
  const recorder = useUiState(s => s.recorderId ? `${playerName(s, s.recorderId)}  ${s.recorderId}` : '');
  const seconds = useUiState(s => s.settings.seconds);
  const kinds = useUiState(s => s.kinds);
  const activity = useUiState(s => s.activity);
  const reading = useUiState(s => s.reading);
  const players = [...kinds.values()].filter(kind => kind === 'player').length;
  const map = mapText(manifest);
  return (
    <section>
      <Fact name="File name" value={fileName} />
      <Fact name="Length" value={clockLabel(manifest.durationMs, seconds)} />
      {map ? <Fact name="Map" value={map} /> : null}
      <Fact name="Terrain" value={terrainText(manifest)} />
      {recorder ? <Fact name="Recorder" value={recorder} /> : null}
      <Fact name="Players" value={reading ? 'Still loading' : String(players)} />
      <Fact name="Deaths" value={reading ? 'Still loading' : String(playerDeaths(activity).length)} />
    </section>
  );
}

/** Facts, problems, and format notes for technical readers. */
function TechnicalFacts({ manifest }: { manifest: Manifest }): React.JSX.Element {
  const ui = useUi();
  const fileName = useUiState(s => s.fileName);
  const warnings = useUiState(s => s.warnings);
  const reading = useUiState(s => s.reading);
  const { facts, format, problems } = technicalDetails(manifest, warnings, reading);
  return (
    <section>
      <details className="group">
        <summary>Technical details{problems.length === 0 ? null : <span className="count">{problems.length === 1 ? '1 problem' : `${problems.length} problems`}</span>}</summary>
        {facts.map(([name, value]) => <Fact key={`${name}:${value}`} name={name} value={value} />)}
        {problems.length === 0 ? null : <h3>Problems</h3>}
        {problems.map((message, index) => <p className="demo-note" key={`${message}:${index}`}>{plainProblem(message)}</p>)}
        {reading ? <p className="demo-note">Still loading the demo.</p> : problems.length === 0 ? <p className="demo-note">No problems found.</p> : null}
      </details>
      <details className="group">
        <summary>About the format</summary>
        <p className="demo-note">These notes are the same for almost every demo.</p>
        {format.map((message, index) => <p className="demo-note" key={`${message}:${index}`}>{message}</p>)}
      </details>
      <div className="demo-links">
        <button type="button" className="link" onClick={() => ui.copy('Technical details', technicalText(manifest, fileName, warnings, reading))}>Copy all</button>
        <button type="button" className="link" onClick={() => openLink(PROJECT)}>Rust Demo Preview by jxtt-dev</button>
      </div>
    </section>
  );
}

/** The open demo and its files. It holds no settings. */
export function DemoTab(): React.JSX.Element | null {
  const ui = useUi();
  const manifest = useUiState(s => s.manifest);
  if (!manifest) return null;
  return (
    <>
      <DemoFacts manifest={manifest} />
      <div className="demo-files">
        <button type="button" className="btn" onClick={() => ui.file.click()}>Open a file</button>
        {inAppWindow() ? <button type="button" className="link" onClick={() => showLauncherSettings()}>Folders, maps, and models</button> : null}
      </div>
      <TechnicalFacts manifest={manifest} />
    </>
  );
}
