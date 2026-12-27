import * as React from 'react';
import { memo, useEffect, useRef, useState } from 'react';
import { keyText } from '../state/commands/index.ts';
import type { RowValue, SettingRow, SliderControl } from '../state/settingsCatalog/index.ts';
import { backText, isChanged, nextLevel, valueText } from '../state/settingsCatalog/rows.ts';
import { nextValue, shareOf, typedValue, valueAt } from '../state/settingsCatalog/scales.ts';
import { useUiState } from '../state/store.ts';
import { useUi } from '../state/uiContext.ts';
import { SpeakerIcon } from './SpeakerIcon.tsx';

/** Places of a slider. The page rounds each of them to a value. */
const PLACES = 1000;
/** A drag longer than this clears the picture (ms). */
const CLEAR_AFTER_MS = 120;

/** Follows one drag from the press to the release, wherever the mouse is then. */
function useDrag(row: SettingRow): { press: () => void; slide: (value: number) => void; clears: boolean } {
  const ui = useUi();
  const [clears, setClears] = useState(false);
  const [drag] = useState<{ from: number | null; end: () => void }>({ from: null, end: () => undefined });
  useEffect(() => () => drag.end(), [drag]);
  // The other panels hide, so the picture shows what the slider changes.
  useEffect(() => {
    document.documentElement.classList.toggle('see-change', clears);
    return () => document.documentElement.classList.remove('see-change');
  }, [clears]);
  return {
    clears,
    press() {
      const over = new AbortController();
      drag.from = performance.now();
      drag.end = () => {
        if (drag.from === null) return;
        drag.from = null;
        over.abort();
        setClears(false);
        ui.endSlide(row);
      };
      for (const type of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(type, drag.end, { signal: over.signal });
    },
    slide(value) {
      ui.slideSetting(row, value);
      if (drag.from === null) ui.endSlide(row, true);
      else if (row.preview && performance.now() - drag.from > CLEAR_AFTER_MS) setClears(true);
    },
  };
}

function Slider({ row, control, value, base, press, slide }: {
  row: SettingRow;
  control: SliderControl;
  value: number;
  base: number;
  press: () => void;
  slide: (value: number) => void;
}): React.JSX.Element {
  return (
    <span className="setting-slider">
      <input type="range" data-control aria-label={row.label} aria-valuetext={valueText(row, value)} min={0} max={PLACES} value={Math.round(shareOf(control, value) * PLACES)}
        onPointerDown={event => {
          if (event.button !== 0) return;
          // Only this row stays when the page clears the picture, so all of it must show.
          event.currentTarget.closest('[data-setting]')?.scrollIntoView({ block: 'nearest' });
          press();
        }}
        onChange={event => slide(valueAt(control, event.currentTarget.valueAsNumber / PLACES))} />
      {value === base ? null : <i className="setting-base" style={{ '--base': shareOf(control, base) } as React.CSSProperties} />}
    </span>
  );
}

/** The exact value. Enter applies what was typed, and Esc throws it away. `leave` gives
 * the keys back to whoever had them. */
function ValueField({ row, control, value, field, leave }: {
  row: SettingRow;
  control: SliderControl;
  value: number;
  field: React.RefObject<HTMLInputElement | null>;
  leave: () => void;
}): React.JSX.Element {
  const ui = useUi();
  const [draft, setDraft] = useState<string | null>(null);
  const shown = valueText(row, value);
  return (
    <input type="text" className="setting-value" ref={field} tabIndex={-1} aria-label={`${row.label}, exact value`} value={draft ?? shown}
      onFocus={event => event.currentTarget.select()}
      onChange={event => setDraft(event.currentTarget.value)}
      onKeyDown={event => {
        if (event.key !== 'Enter' && event.key !== 'Escape') return;
        event.stopPropagation();
        if (event.key === 'Escape') event.currentTarget.value = shown;
        leave();
      }}
      onBlur={event => {
        const typed = typedValue(control, event.currentTarget.value);
        if (draft !== null && typed !== null) ui.setSetting(row, typed);
        setDraft(null);
      }} />
  );
}

/** One button for each level, so all of them show and one click is enough. */
function LevelButtons({ row, value }: { row: SettingRow; value: RowValue }): React.JSX.Element | null {
  const ui = useUi();
  if (row.control.kind !== 'levels') return null;
  return (
    <div className="setting-levels" role="radiogroup" tabIndex={0} data-control aria-label={row.label}>
      {row.control.levels.map(([level, name, short]) =>
        <button type="button" key={level} role="radio" tabIndex={-1} aria-checked={level === value} aria-label={name} title={short ? name : undefined}
          onClick={() => ui.setSetting(row, level)}>{short ?? name}</button>)}
    </div>
  );
}

function MuteButton(): React.JSX.Element {
  const ui = useUi();
  const on = useUiState(s => s.settings.sound && s.settings.volume > 0);
  return <button type="button" className="setting-mute" tabIndex={-1} title={on ? 'Mute' : 'Sound on'} aria-label="Sound" aria-pressed={on} onClick={() => ui.toggleSound(true)}><SpeakerIcon on={on} /></button>;
}

/** Label with the key that does the same, or with the switch for the sound. */
function Label({ row }: { row: SettingRow }): React.JSX.Element {
  const key = row.command ? keyText(row.command) : '';
  return <span className="setting-label">{row.label}{key ? <kbd>{key}</kbd> : null}{row.off && row.control.kind === 'slider' ? <MuteButton /> : null}</span>;
}

/** One setting: its label, its control, its value, and the way back to the standard. The
 * keys left and right change it one step, and Enter does it or opens the value. `active`:
 * the help on the page belongs to it. `faded`: it only keeps its place in a list. */
export const SettingLine = memo(function SettingLine({ row, active = false, faded = false }: { row: SettingRow; active?: boolean; faded?: boolean }): React.JSX.Element {
  const ui = useUi();
  const settings = useUiState(s => s.settings);
  const gameFiles = useUiState(s => s.gameFiles);
  const { press, slide, clears } = useDrag(row);
  const line = useRef<HTMLDivElement>(null), field = useRef<HTMLInputElement>(null);
  /** The keyboard opened the value field, so the focus goes back to the slider. */
  const byKey = useRef(false);
  const { control } = row;
  const value = row.get(settings);
  const idle = (row.needs?.(settings, { gameFiles }) ?? null) !== null;

  const step = (direction: 1 | -1): void => {
    if (control.kind === 'slider') { slide(nextValue(control, Number(value), direction)); return; }
    const next = control.kind === 'switch' ? direction > 0 : nextLevel(row, value, direction);
    if (next !== null && next !== value) ui.setSetting(row, next);
  };
  const leaveField = (): void => {
    if (byKey.current) line.current?.querySelector<HTMLElement>('[data-control]')?.focus();
    else field.current?.blur();
    byKey.current = false;
  };
  const onKeyDown = (event: React.KeyboardEvent<HTMLElement>): void => {
    if (event.target === field.current || event.ctrlKey || event.altKey || event.metaKey) return;
    switch (event.key) {
      case 'ArrowLeft':
      case 'ArrowRight':
        event.preventDefault();
        event.stopPropagation();
        step(event.key === 'ArrowRight' ? 1 : -1);
        return;
      case 'ArrowUp':
      case 'ArrowDown':
        // These two walk through the rows and do not change a slider.
        event.preventDefault();
        return;
      case 'Enter':
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        if (control.kind === 'slider') {
          byKey.current = true;
          field.current?.focus();
        } else if (control.kind === 'switch') ui.setSetting(row, value !== true);
        return;
      default:
        // After a click the keys belong to the picture again, so Space plays.
        if ((event.target as HTMLElement).matches(':focus-visible') && [' ', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) event.stopPropagation();
    }
  };

  const back = isChanged(row, settings) ? backText(row, settings) : null;
  return (
    <div ref={line} className={['setting', control.kind === 'levels' && control.wide && 'is-wide', active && 'active', idle && 'is-idle', faded && 'is-faded', clears && 'is-dragged'].filter(Boolean).join(' ')}
      data-setting={row.id} onKeyDown={onKeyDown}>
      {control.kind === 'switch' ? (
        <button type="button" className="setting-switch" role="switch" aria-checked={value === true} data-control onClick={() => ui.setSetting(row, value !== true)}>
          <Label row={row} /><span className="setting-box" aria-hidden="true" />
        </button>
      ) : <Label row={row} />}
      {back === null ? null : (
        <button type="button" className="setting-back" title={`Back to ${back}`} aria-label={`${row.label}: back to ${back}`} onClick={() => ui.resetRows([row], `${row.label} ${back}`)}>↺</button>
      )}
      {control.kind === 'slider' ? (
        <span className="setting-control">
          <Slider row={row} control={control} value={Number(value)} base={Number(row.base(settings))} press={press} slide={slide} />
          <ValueField row={row} control={control} value={Number(value)} field={field} leave={leaveField} />
        </span>
      ) : null}
      {row.state ? <span className="setting-state">{row.state(settings)}</span> : null}
      <LevelButtons row={row} value={value} />
    </div>
  );
});
