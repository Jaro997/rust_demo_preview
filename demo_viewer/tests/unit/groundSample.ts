import { readFileSync } from 'node:fs';

/** A small ground part, written by the Rust side in its own test. */
export const groundSample = (): Uint8Array<ArrayBuffer> => new Uint8Array(Buffer.from(readFileSync(new URL('../../../crates/core/tests/fixtures/ground.hex', import.meta.url), 'utf8').trim(), 'hex'));
