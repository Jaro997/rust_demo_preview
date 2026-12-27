import type * as React from 'react';
import { inAppWindow, showLauncherSettings } from '../state/host.ts';
import { NEEDS_RUST } from '../state/settingsCatalog/make.ts';

/** Why something of the game is missing, with the way to the launcher in the app. */
export function NeedsRust(): React.JSX.Element {
  if (!inAppWindow()) return <>{`${NEEDS_RUST} Choose the Rust folder.`}</>;
  return <>{`${NEEDS_RUST} `}<button type="button" className="link" onClick={() => showLauncherSettings()}>Choose the Rust folder</button>. Then close this window and open the demo again.</>;
}
