// How the way of a slider and its values belong together.

import type { SliderControl } from './types.ts';

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/** Distance of two round values in metres near a value. */
const metresApart = (metres: number): number => metres < 100 ? 5 : metres < 500 ? 10 : 50;

/** Round away the noise of a multiplication. */
const tidy = (value: number): number => Math.round(value * 100) / 100;

/** Place of a value on the slider, from 0 to 1. */
export function shareOf({ min, max, scale, steps = [] }: SliderControl, value: number): number {
  const inside = clamp(value, min, max);
  if (scale === 'metres') return Math.sqrt((inside - min) / (max - min));
  if (scale === 'linear') return (inside - min) / (max - min);
  // A value between two steps stands between them.
  const above = Math.max(1, steps.findIndex(step => step >= inside));
  const from = steps[above - 1]!, to = steps[above]!;
  return (above - 1 + (inside - from) / (to - from)) / (steps.length - 1);
}

/** Round value at a place of the slider. */
export function valueAt({ min, max, scale, step = 1, steps = [] }: SliderControl, share: number): number {
  if (scale === 'steps') return steps[Math.round(clamp(share, 0, 1) * (steps.length - 1))]!;
  const exact = min + (max - min) * (scale === 'metres' ? share * share : share);
  const apart = scale === 'metres' ? metresApart(exact) : step;
  return clamp(tidy(Math.round(exact / apart) * apart), min, max);
}

/** The next round value above or below, for the arrow keys. */
export function nextValue({ min, max, scale, step = 1, steps = [] }: SliderControl, value: number, direction: 1 | -1): number {
  if (scale === 'steps') return (direction > 0 ? steps.find(one => one > value) : steps.filter(one => one < value).at(-1)) ?? value;
  // Just below 500 the values are 10 apart, and not 50.
  const apart = scale === 'metres' ? metresApart(direction > 0 ? value : value - 0.01) : step;
  const next = direction > 0 ? Math.floor(value / apart + 1e-9) + 1 : Math.ceil(value / apart - 1e-9) - 1;
  return clamp(tidy(next * apart), min, max);
}

/** Read a typed value, with or without its unit. Null when it is no number. */
export function typedValue({ min, max }: SliderControl, text: string): number | null {
  const number = /^\s*(-?\d+(?:[.,]\d+)?)\s*(?:°|%|m|m\/s)?\s*$/.exec(text)?.[1];
  return number === undefined ? null : clamp(tidy(Number(number.replace(',', '.'))), min, max);
}
