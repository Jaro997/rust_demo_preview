import type * as React from 'react';

/** Shows or hides the second level of a panel. It stands in the title line. `marked`:
 * something in there leaves a part of the panel out. */
export function MoreButton({ open, marked = false, onClick }: { open: boolean; marked?: boolean; onClick: () => void }): React.JSX.Element {
  return <button type="button" className={`more-btn${open ? ' on' : ''}${marked ? ' marked' : ''}`} aria-expanded={open} onClick={onClick}>More</button>;
}
