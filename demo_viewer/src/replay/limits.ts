// Viewer mirror of the replay-format limits in crates/core/src/limits.rs.
// tests/unit/limits.test.ts reads that file and checks every value here.

/** Largest accepted input demo size in bytes. */
export const MAX_INPUT_BYTES = 2_500_000_000;
/** Largest accepted replay duration in milliseconds, inclusive. */
export const MAX_DURATION_MS = 2_700_000;
/** Largest integer exactly representable in an f64. */
export const MAX_SAFE_INTEGER = Number.MAX_SAFE_INTEGER;
/** Largest accepted size of one JSON or JSONL record, excluding LF. */
export const MAX_RECORD_BYTES = 16 * 1024 * 1024;
/** Largest accepted decoded size of one archive entry. */
export const MAX_ENTRY_BYTES = 64 * 1024 * 1024;
/** Largest accepted decoded size of the player catalog (`aux/players.json`). */
export const MAX_PLAYER_CATALOG_BYTES = 64 * 1024 * 1024;
/** Largest accepted terrain surface side in pixels. */
export const MAX_TERRAIN_SURFACE = 8192;
/** Largest accepted heightfield side in terrain metadata. */
export const MAX_TERRAIN_HEIGHT_SIDE = 4096;
/** Largest accepted world size in metres. */
export const MAX_WORLD_SIZE = 100_000;
/** Largest accepted height side of the ground part. */
export const MAX_GROUND_HEIGHT_SIDE = 2049;
/** Largest accepted side of the ground weights. */
export const MAX_GROUND_SPLAT_SIDE = 2048;
/** Largest accepted side of the biome weights of the ground part. */
export const MAX_GROUND_BIOME_SIDE = 512;
/** Largest accepted side of the water grid of the ground part. */
export const MAX_GROUND_WATER_SIDE = 1025;
/** Largest accepted number of paths in the ground part. */
export const MAX_GROUND_PATHS = 4096;
/** Largest accepted number of path nodes in the ground part. */
export const MAX_GROUND_NODES = 200_000;
/** Largest accepted compact size of manifest.json. */
export const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
/** Largest accepted compressed replay file size. */
export const MAX_ARCHIVE_BYTES = 16 * 1024 * 1024 * 1024;
/** Largest accepted sum of decoded entry bytes, including the manifest. */
export const MAX_TOTAL_ENTRY_BYTES = 64 * 1024 * 1024 * 1024;
/** Largest accepted archive entry count, including the manifest. */
export const MAX_ENTRIES = 16_384;
/** Largest accepted members of one JSON object or array. */
export const MAX_COLLECTION = 100_000;
/** Largest accepted live entity count of one checkpoint. */
export const MAX_ACTIVE_ENTITIES = 300_000;
/** Largest accepted UTF-8 byte length of one text value. */
export const MAX_STRING_BYTES = 65_536;
/** Largest accepted JSON container nesting depth; the root container is depth 1. */
export const MAX_DEPTH = 32;
/** Target decoded size of one timeline chunk. */
export const CHUNK_TARGET_BYTES = 8 * 1024 * 1024;
/** Largest accepted time span of one timeline chunk in milliseconds. */
export const CHUNK_SPAN_MS = 5_000;
/** Interval between periodic checkpoints in milliseconds. */
export const CHECKPOINT_INTERVAL_MS = 30_000;
/** Largest accepted entry path length in bytes. */
export const MAX_ENTRY_PATH_BYTES = 128;
/** Chat lines and player events that one state carries. This is not a format limit,
 * so limits.rs does not hold it. */
export const LOG_WINDOW = 100;
/** ZIP central-directory read cap of the archive reader. This is not a format
 * limit, so limits.rs does not hold it. */
export const ZIP_METADATA_BYTES = 16 * 1024 * 1024;
