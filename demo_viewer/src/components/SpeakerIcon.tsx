import type * as React from 'react';

/** A speaker, crossed out while there is no sound. */
export function SpeakerIcon({ on }: { on: boolean }): React.JSX.Element {
  return (
    <svg width="16" height="14" viewBox="0 0 16 14" fill="currentColor" aria-hidden="true">
      <path d="M1 5h3l4-4v12L4 9H1z" />
      <path d={on ? 'M10.5 4.2a4 4 0 0 1 0 5.6M12.6 2.2a6.8 6.8 0 0 1 0 9.6' : 'M10.5 4.5l5 5M15.5 4.5l-5 5'} fill="none" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}
