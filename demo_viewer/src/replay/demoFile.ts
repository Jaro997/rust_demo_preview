// The first bytes of a file say what it is, whatever its name ends with.

/** Starts of a .dem, a .rustpack, and a .rustreplay. */
const STARTS = ['\x10RUST DEMO FORMAT', 'RUSTPACK', 'PK\x03\x04'];
const LONGEST_START = Math.max(...STARTS.map(start => start.length));

/** True when a file looks like a demo. A folder and an unreadable file do not. */
export async function isDemoFile(file: Blob): Promise<boolean> {
  try {
    const bytes = new Uint8Array(await file.slice(0, LONGEST_START).arrayBuffer());
    const text = String.fromCharCode(...bytes);
    return STARTS.some(start => text.startsWith(start));
  } catch { return false; }
}
