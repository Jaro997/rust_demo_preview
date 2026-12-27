import type * as React from 'react';

/** Title line of a panel. `children` stand between the title and the X. */
export function PanelHead({ title, name, onClose, children }: {
  title: React.ReactNode;
  /** Name of the panel for screen readers. */
  name: string;
  onClose: () => void;
  children?: React.ReactNode;
}): React.JSX.Element {
  return (
    <header className="panel-head">
      <h2>{title}</h2>
      {children}
      <button type="button" className="icon-btn" title="Close" aria-label={`Close ${name}`} onClick={onClose}>✕</button>
    </header>
  );
}
