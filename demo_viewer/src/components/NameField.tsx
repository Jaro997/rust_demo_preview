import type * as React from 'react';
import { useEffect, useRef } from 'react';

/** Field for an own name in place of the usual one. Enter and a click elsewhere keep what
 * is typed, Escape does not. */
export function NameField({ label, usual, own, maxLength, onName, onClose }: {
  label: string;
  /** Name without an own one. */
  usual: string;
  own: string;
  maxLength: number;
  onName: (name: string) => void;
  onClose: () => void;
}): React.JSX.Element {
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => { field.current?.select(); }, []);
  return (
    <input
      ref={field}
      type="text"
      className="own-name"
      aria-label={label}
      placeholder={usual}
      maxLength={maxLength}
      defaultValue={own}
      onKeyDown={event => {
        if (event.key !== 'Enter' && event.key !== 'Escape') return;
        event.stopPropagation();
        if (event.key === 'Escape') event.currentTarget.value = own;
        event.currentTarget.blur();
      }}
      onBlur={event => { onName(event.currentTarget.value); onClose(); }}
    />
  );
}
