// The packets of the voice chat: a Steam ID, parts with sound or silence, and a CRC.
// docs/live-playback.md describes them.

/** One recorded packet of a speaker. */
export interface VoiceRecord {
  readonly tMs: number;
  /** Network ID of the speaker. */
  readonly speaker: number;
  readonly payload: Uint8Array;
}

/** Records of one reply of the launcher, and where the next one starts. */
export function parseVoiceReply(bytes: Uint8Array): { next: number; last: boolean; records: VoiceRecord[] } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 8) throw new Error('A voice reply is too short.');
  const records: VoiceRecord[] = [];
  let at = 8;
  while (at < bytes.length) {
    const length = at + 12 <= bytes.length ? view.getUint32(at + 8, true) : Infinity;
    if (at + 12 + length > bytes.length) throw new Error('A voice record is cut off.');
    records.push({ tMs: view.getUint32(at, true), speaker: view.getUint32(at + 4, true), payload: bytes.subarray(at + 12, at + 12 + length) });
    at += 12 + length;
  }
  return { next: view.getUint32(0, true), last: view.getUint32(4, true) === 1, records };
}

let table: Uint32Array | null = null;

export function crc32(bytes: Uint8Array): number {
  if (!table) {
    table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let value = i;
      for (let bit = 0; bit < 8; bit++) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
      table[i] = value;
    }
  }
  let crc = 0xffffffff;
  for (const byte of bytes) crc = table[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** A piece of a packet: an Opus frame with its number, some silence, or the end of what
 * somebody said, after which the numbers start again. */
export type VoicePart =
  | { readonly kind: 'frame'; readonly number: number; readonly data: Uint8Array }
  | { readonly kind: 'silence'; readonly samples: number }
  | { readonly kind: 'end' };

export interface VoicePacket { readonly rate: number; readonly parts: readonly VoicePart[] }

const RATE = 11, OPUS = 6, SILENCE = 0;

/** Null for a packet that is damaged or of another kind. */
export function parseVoicePacket(payload: Uint8Array): VoicePacket | null {
  const end = payload.length - 4;
  if (end < 8) return null;
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  if (view.getUint32(end, true) !== crc32(payload.subarray(0, end))) return null;
  const parts: VoicePart[] = [];
  let rate = 24000, at = 8;
  while (at < end) {
    const type = payload[at++];
    if (at + 2 > end) return null;
    const value = view.getUint16(at, true);
    at += 2;
    if (type === RATE) rate = value;
    else if (type === SILENCE) parts.push({ kind: 'silence', samples: value });
    else if (type === OPUS) {
      const stop = at + value;
      if (stop > end) return null;
      while (at + 2 <= stop) {
        const length = view.getUint16(at, true);
        at += 2;
        if (length === 0xffff) { parts.push({ kind: 'end' }); continue; }
        if (at + 2 + length > stop) return null;
        parts.push({ kind: 'frame', number: view.getUint16(at, true), data: payload.subarray(at + 2, at + 2 + length) });
        at += 2 + length;
      }
      at = stop;
    } else return null;
  }
  return { rate, parts };
}

/** Index of the first record at or after a time. */
export function firstAt(records: readonly VoiceRecord[], tMs: number): number {
  let low = 0, high = records.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (records[middle].tMs < tMs) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Length of an Opus packet in seconds, from its first bytes (RFC 6716, section 3.1). */
export function opusSeconds(data: Uint8Array): number {
  if (data.length === 0) return 0;
  const config = data[0] >> 3, code = data[0] & 3;
  const frame = config < 12 ? [10, 20, 40, 60][config & 3] : config < 16 ? [10, 20][config & 1] : [2.5, 5, 10, 20][config & 3];
  const count = code === 0 ? 1 : code < 3 ? 2 : (data[1] ?? 0) & 63;
  return frame * count / 1000;
}
