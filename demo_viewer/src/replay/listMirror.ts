// The lists of a playback reply that hardly change: the last messages and player events,
// and the movements under way. Each step of the playback has them all, and unpacking them
// again for every picture costs the page more than the rows that changed. The worker and
// the client therefore keep the last list, and a reply only points to what stayed.

import type { ActivityEvent, ChatEvent, PoseEndpoint } from './types.ts';

/** A list as the change of the one before: new values, and the start and number of values
 * that follow each other in both lists. */
export type PackedList<T extends object> = (T | readonly [start: number, count: number])[];

class ListMirror<T extends object> {
  private last: readonly T[] = [];

  reset(list: readonly T[]): void { this.last = list; }

  /** Worker side. A value that stayed is the same object. */
  pack(list: readonly T[]): PackedList<T> {
    const before = new Map(this.last.map((value, position) => [value, position])), packed: PackedList<T> = [];
    let start = 0, count = 0;
    const close = (): void => { if (count) packed.push([start, count]); count = 0; };
    for (const value of list) {
      const position = before.get(value);
      if (count && position === start + count) { count++; continue; }
      close();
      if (position === undefined) packed.push(value);
      else { start = position; count = 1; }
    }
    close();
    this.last = list;
    return packed;
  }

  /** Client side. Values that stayed keep their object. */
  unpack(packed: PackedList<T>): T[] {
    const list: T[] = [];
    for (const part of packed) {
      if (Array.isArray(part)) for (let i = part[0]; i < part[0] + part[1]; i++) list.push(this.last[i]);
      else list.push(part as T);
    }
    this.last = list;
    return list;
  }
}

interface Lists { chat: ChatEvent[]; endpoints: PoseEndpoint[]; activity: ActivityEvent[] }
interface PackedLists { chat: PackedList<ChatEvent>; endpoints: PackedList<PoseEndpoint>; activity: PackedList<ActivityEvent> }
/** A reply with packed lists. */
export type Packed<T extends Lists> = Omit<T, keyof Lists> & PackedLists;

/** The lists of all replies, in the order in which they are sent. */
export class ReplyLists {
  private readonly chat = new ListMirror<ChatEvent>();
  private readonly endpoints = new ListMirror<PoseEndpoint>();
  private readonly activity = new ListMirror<ActivityEvent>();

  /** Start with the lists of the first snapshot. */
  reset({ chat, endpoints, activity }: Lists): void {
    this.chat.reset(chat);
    this.endpoints.reset(endpoints);
    this.activity.reset(activity);
  }

  pack<T extends Lists>(reply: T): Packed<T> {
    return { ...reply, chat: this.chat.pack(reply.chat), endpoints: this.endpoints.pack(reply.endpoints), activity: this.activity.pack(reply.activity) };
  }

  unpack<T extends Lists>(reply: Packed<T>): T {
    return { ...reply, chat: this.chat.unpack(reply.chat), endpoints: this.endpoints.unpack(reply.endpoints), activity: this.activity.unpack(reply.activity) } as unknown as T;
  }
}
