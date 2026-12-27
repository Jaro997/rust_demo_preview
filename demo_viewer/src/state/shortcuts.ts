// Who gets a key: a text field or the viewer.

/** Input types that take letters. A focused checkbox or slider must not stop WASD. */
const TEXT_INPUTS: ReadonlySet<string> = new Set(['text', 'search', 'number', 'email', 'url', 'tel', 'password']);

/** True when a text field has the keyboard, so letters belong to it. */
export function isEditingTarget(target: unknown): boolean {
  if (typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target instanceof HTMLTextAreaElement) return true;
  return target instanceof HTMLInputElement && TEXT_INPUTS.has(target.type);
}
