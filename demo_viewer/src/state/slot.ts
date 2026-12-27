// The one line above the play bar. It shows one message at a time and never a button.

import { leafStore } from './leafStore.ts';

/** `answer`: what a key did. `error`: a refusal or something that failed. `clean`: an
 * answer that also shows while the picture is clean. */
export type MessageKind = 'answer' | 'error' | 'clean';

/** Time that a message stands (ms). */
export const MESSAGE_MS: Readonly<Record<MessageKind, number>> = { answer: 2500, clean: 2500, error: 5000 };

export interface SlotState {
  message: { readonly text: string; readonly kind: MessageKind } | null;
}

export const slot = leafStore<SlotState>({ message: null });

/** Show a message. An answer does not push an error away. */
export function say(text: string, kind: MessageKind = 'answer'): void {
  if (kind === 'answer' && slot.get().message?.kind === 'error') return;
  slot.set({ message: { text, kind } });
}

export function clearMessage(): void { slot.set({ message: null }); }
