//! Archive validation: replays the timeline and compares every derived part.
//!
//! Validation streams: it reads one timeline chunk, one auxiliary log chunk,
//! and one checkpoint shard at a time. It keeps only the world, the derivation
//! counters, and the current log cursors, so the memory use does not grow with
//! the archive size.

use rustc_hash::FxHashSet;
use std::fs::File;
use zip::{CompressionMethod, ZipArchive};

use super::super::error::{ArchiveError, ReplayError};
use super::query::append_activity_chunk;
use super::{
    ReplayArchive, check_checkpoint_entities, open_entry, parse_timeline_chunk, read_entry_bounded,
};
use crate::contract::{
    self, ActivityEvent, Checkpoint, EntityKey, Event, JsonKind, Manifest, TimelineEntry,
};
use crate::limits::{MAX_TERRAIN_HEIGHT_SIDE, MAX_TERRAIN_SURFACE};
use crate::replay::players::PlayerCatalog;
use crate::state::{CheckpointRecord, DeathRule, World, derive_activity_by};
use crate::terrain::check_ground;

/// PNG file signature.
const PNG_SIGNATURE: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
/// Byte length of the signature plus a complete IHDR chunk (length, type, 13 data bytes, CRC).
const PNG_IHDR_END: usize = 33;
/// IHDR data length fixed by the PNG specification.
const IHDR_DATA_LEN: u32 = 13;
/// Bytes in a PNG chunk outside its data: length, type, and CRC.
const PNG_CHUNK_OVERHEAD: usize = 12;
/// Bytes per terrain height sample (one little-endian `f32`).
const HEIGHT_SAMPLE_BYTES: usize = std::mem::size_of::<f32>();

/// Surface rule helper that names the entry path.
fn surface_error(path: &str) -> ArchiveError {
    ArchiveError::new(
        "terrain surface",
        "is not an 8-bit RGB or RGBA PNG matching the metadata",
    )
    .at(path)
}

/// Check an 8-bit RGB/RGBA PNG against surface dimensions and chunk CRCs.
///
/// A surface is accepted only when every chunk CRC matches, at least one IDAT
/// chunk is present, and the IEND chunk ends exactly at the file end. A
/// truncated surface therefore fails validation instead of failing in the
/// viewer.
fn check_surface_png(data: &[u8], path: &str, width: u32, height: u32) -> Result<(), ReplayError> {
    if data.len() < PNG_IHDR_END || data.get(..8) != Some(PNG_SIGNATURE.as_slice()) {
        return Err(surface_error(path).into());
    }
    let length = u32::from_be_bytes([data[8], data[9], data[10], data[11]]);
    if &data[12..16] != b"IHDR" || length != IHDR_DATA_LEN {
        return Err(surface_error(path).into());
    }
    let actual_width = u32::from_be_bytes([data[16], data[17], data[18], data[19]]);
    let actual_height = u32::from_be_bytes([data[20], data[21], data[22], data[23]]);
    if (actual_width, actual_height) != (width, height)
        || data[24] != 8
        || (data[25] != 2 && data[25] != 6)
        || data[26..29] != [0, 0, 0]
    {
        return Err(surface_error(path).into());
    }
    let mut offset = 8;
    let mut saw_data = false;
    loop {
        let header = data
            .get(offset..offset + 8)
            .ok_or_else(|| surface_error(path))?;
        let length = u32::from_be_bytes([header[0], header[1], header[2], header[3]]) as usize;
        let kind = &header[4..8];
        let end = offset
            .checked_add(PNG_CHUNK_OVERHEAD)
            .and_then(|value| value.checked_add(length))
            .ok_or_else(|| surface_error(path))?;
        let chunk = data.get(offset..end).ok_or_else(|| surface_error(path))?;
        let stored_crc = u32::from_be_bytes([
            chunk[8 + length],
            chunk[9 + length],
            chunk[10 + length],
            chunk[11 + length],
        ]);
        if crc32fast::hash(&chunk[4..8 + length]) != stored_crc {
            return Err(surface_error(path).into());
        }
        match kind {
            b"IHDR" if offset != 8 || length != IHDR_DATA_LEN as usize => {
                return Err(surface_error(path).into());
            }
            b"IDAT" => saw_data = true,
            b"IEND" => {
                if length != 0 || end != data.len() || !saw_data {
                    return Err(surface_error(path).into());
                }
                return Ok(());
            }
            _ => {}
        }
        offset = end;
    }
}

/// Event log read one chunk at a time.
struct EventLog<'a> {
    /// Chunk index from the manifest.
    items: &'a [TimelineEntry],
    /// Index of the next unread chunk.
    next_item: usize,
    /// Records of the current chunk.
    chunk: Vec<Event>,
    /// Read position in `chunk`.
    position: usize,
    /// Recording duration for the field checks.
    duration_ms: u64,
    /// Event kind that the log must contain.
    kind: &'static str,
}

impl<'a> EventLog<'a> {
    fn new(items: &'a [TimelineEntry], duration_ms: u64, kind: &'static str) -> Self {
        Self {
            items,
            next_item: 0,
            chunk: Vec::new(),
            position: 0,
            duration_ms,
            kind,
        }
    }

    /// Borrow the next row, or `None` at the log end.
    fn next(&mut self, archive: &mut ZipArchive<File>) -> Result<Option<&Event>, ReplayError> {
        if self.position == self.chunk.len() {
            let Some(item) = self.items.get(self.next_item) else {
                return Ok(None);
            };
            self.next_item += 1;
            let values: Vec<Event> =
                ReplayArchive::read_records(archive, &item.path, item.bytes, item.records)?;
            let parsed = parse_timeline_chunk(values, item, self.duration_ms)?;
            for event in &parsed {
                if event.kind() != self.kind {
                    return Err(ArchiveError::new(
                        "auxiliary log",
                        "contains an event of the wrong kind",
                    )
                    .at(item.path.clone())
                    .detail(format!("expected {}", self.kind))
                    .into());
                }
            }
            self.chunk = parsed;
            self.position = 0;
        }
        let event = &self.chunk[self.position];
        self.position += 1;
        Ok(Some(event))
    }

    /// Consume and check the remaining chunks; true when any row remains.
    fn has_remaining(&mut self, archive: &mut ZipArchive<File>) -> Result<bool, ReplayError> {
        let found = self.next(archive)?.is_some();
        while self.next(archive)?.is_some() {}
        Ok(found)
    }
}

/// Activity log read one chunk at a time.
struct ActivityLog<'a> {
    /// Chunk index from the manifest.
    items: &'a [TimelineEntry],
    /// Index of the next unread chunk.
    next_item: usize,
    /// Rows of the current chunk.
    chunk: Vec<ActivityEvent>,
    /// Read position in `chunk`.
    position: usize,
    /// Recording duration for the field checks.
    duration_ms: u64,
}

impl<'a> ActivityLog<'a> {
    fn new(items: &'a [TimelineEntry], duration_ms: u64) -> Self {
        Self {
            items,
            next_item: 0,
            chunk: Vec::new(),
            position: 0,
            duration_ms,
        }
    }

    /// Borrow the next row and keep its place, or `None` at the log end.
    fn peek(
        &mut self,
        archive: &mut ZipArchive<File>,
    ) -> Result<Option<&ActivityEvent>, ReplayError> {
        if self.position == self.chunk.len() {
            let Some(item) = self.items.get(self.next_item) else {
                return Ok(None);
            };
            self.next_item += 1;
            let values: Vec<ActivityEvent> =
                ReplayArchive::read_records(archive, &item.path, item.bytes, item.records)?;
            let mut chunk = Vec::new();
            append_activity_chunk(values, item, self.duration_ms, None, &mut chunk)?;
            self.chunk = chunk;
            self.position = 0;
        }
        Ok(self.chunk.get(self.position))
    }

    /// Borrow the next row, or `None` at the log end.
    fn next(
        &mut self,
        archive: &mut ZipArchive<File>,
    ) -> Result<Option<&ActivityEvent>, ReplayError> {
        if self.peek(archive)?.is_none() {
            return Ok(None);
        }
        self.position += 1;
        Ok(self.chunk.get(self.position - 1))
    }

    /// Consume and check the remaining chunks; true when any row remains.
    fn has_remaining(&mut self, archive: &mut ZipArchive<File>) -> Result<bool, ReplayError> {
        let found = self.next(archive)?.is_some();
        while self.next(archive)?.is_some() {}
        Ok(found)
    }
}

/// Activity rows that one [`DeathRule`] gives.
struct Derivation {
    rule: DeathRule,
    died: FxHashSet<EntityKey>,
    disconnected: FxHashSet<EntityKey>,
    next_seq: u64,
}

impl Derivation {
    fn new(rule: DeathRule) -> Self {
        Self {
            rule,
            died: FxHashSet::default(),
            disconnected: FxHashSet::default(),
            next_seq: 0,
        }
    }

    fn rows(&mut self, world: &World, event: &Event) -> Vec<ActivityEvent> {
        derive_activity_by(
            self.rule,
            world.entities(),
            event,
            &mut self.died,
            &mut self.disconnected,
            &mut self.next_seq,
        )
    }
}

/// State kept across the validation stream.
struct ValidationRun<'a> {
    chat: EventLog<'a>,
    stats: EventLog<'a>,
    activity: ActivityLog<'a>,
    derived: Derivation,
    /// The rule of older files, until the log shows which rule it follows.
    older: Option<Derivation>,
    catalog: PlayerCatalog,
}

impl<'a> ValidationRun<'a> {
    fn new(archive: &'a ReplayArchive) -> Self {
        let manifest = archive.manifest();
        Self {
            chat: EventLog::new(&manifest.aux.chat, manifest.duration_ms, "chat.message"),
            stats: EventLog::new(&manifest.aux.stats, manifest.duration_ms, "stat.event"),
            activity: ActivityLog::new(&manifest.aux.activity, manifest.duration_ms),
            derived: Derivation::new(DeathRule::AllDeaths),
            older: Some(Derivation::new(DeathRule::ValueOnly)),
            // The manifest ID keeps its recorded source, which is not the
            // demo header for every archive.
            catalog: PlayerCatalog::from_manifest(manifest.demo.recorder_id.0.map(|id| id.0)),
        }
    }

    fn check_aux(
        &mut self,
        archive: &mut ZipArchive<File>,
        event: &Event,
    ) -> Result<(), ReplayError> {
        if matches!(event, Event::Chat(_)) {
            check_one_aux(&mut self.chat, archive, event, "chat log")?;
        }
        if matches!(event, Event::Stat(_)) {
            check_one_aux(&mut self.stats, archive, event, "stat log")?;
        }
        Ok(())
    }

    /// Compare the activity rows of `event` with the log. `world` is the state
    /// before the event.
    ///
    /// Where the two rules differ for the first time, the next row of the log
    /// tells which one holds. The other rule is dropped, so a log cannot mix them.
    fn check_activity(
        &mut self,
        archive: &mut ZipArchive<File>,
        world: &World,
        event: &Event,
    ) -> Result<(), ReplayError> {
        let mut rows = self.derived.rows(world, event);
        if let Some(mut older) = self.older.take() {
            let older_rows = older.rows(world, event);
            if older_rows == rows {
                self.older = Some(older);
            } else if self.activity.peek(archive)? != rows.first() {
                self.derived = older;
                rows = older_rows;
            }
        }
        for found in &rows {
            if self.activity.next(archive)? != Some(found) {
                return Err(aux_mismatch("activity log"));
            }
        }
        Ok(())
    }

    fn check_trailing(&mut self, archive: &mut ZipArchive<File>) -> Result<(), ReplayError> {
        let chat = self.chat.has_remaining(archive)?;
        let stats = self.stats.has_remaining(archive)?;
        let activity = self.activity.has_remaining(archive)?;
        if chat || stats || activity {
            return Err(ArchiveError::new(
                "auxiliary logs",
                "contain events that the timeline does not produce",
            )
            .into());
        }
        Ok(())
    }
}

/// Auxiliary log rule helper.
fn aux_mismatch(log: &'static str) -> ReplayError {
    ArchiveError::new(log, "differs from the timeline").into()
}

fn check_one_aux(
    log: &mut EventLog<'_>,
    archive: &mut ZipArchive<File>,
    event: &Event,
    kind: &'static str,
) -> Result<(), ReplayError> {
    let Some(next) = log.next(archive)? else {
        return Err(aux_mismatch(kind));
    };
    if *next != *event {
        return Err(aux_mismatch(kind));
    }
    Ok(())
}

impl ReplayArchive {
    /// Validate timeline, checkpoints, auxiliary logs, player catalog, and terrain.
    ///
    /// # Errors
    ///
    /// Returns [`ReplayError`] when any check differs from the timeline.
    pub fn validate(&self) -> Result<(), ReplayError> {
        let mut archive = self.open_zip()?;
        let mut world = World::new();
        let mut checkpoints = self.manifest.checkpoints.iter().skip(1).peekable();
        let mut run = ValidationRun::new(self);
        for item in &self.manifest.events {
            let values: Vec<Event> =
                Self::read_records(&mut archive, &item.path, item.bytes, item.records)?;
            let events = parse_timeline_chunk(values, item, self.manifest.duration_ms)?;
            for event in &events {
                // A checkpoint describes the world right after the event whose
                // sequence equals its cursor. The cursor may lie inside a
                // chunk that straddles the checkpoint time.
                while checkpoints
                    .peek()
                    .is_some_and(|pending| pending.after_seq < event.seq().cast_signed())
                {
                    let Some(pending) = checkpoints.next() else {
                        break;
                    };
                    Self::check_world_checkpoint_in(&mut archive, &world, pending)?;
                }
                run.check_activity(&mut archive, &world, event)?;
                world
                    .apply_validated(event)
                    .map_err(ReplayError::Contract)?;
                run.catalog.observe(event)?;
                run.check_aux(&mut archive, event)?;
            }
        }
        for pending in checkpoints {
            Self::check_world_checkpoint_in(&mut archive, &world, pending)?;
        }
        run.check_trailing(&mut archive)?;
        self.check_player_catalog(&mut archive, run.catalog)?;
        if self.manifest.terrain.0.is_some() {
            self.validate_terrain(&mut archive)?;
        }
        Ok(())
    }

    fn check_player_catalog(
        &self,
        archive: &mut ZipArchive<File>,
        catalog: PlayerCatalog,
    ) -> Result<(), ReplayError> {
        if catalog.into_values() != self.players_in(archive)? {
            return Err(
                ArchiveError::new("player catalog", "differs from the timeline")
                    .at(&self.manifest.aux.players.path)
                    .into(),
            );
        }
        Ok(())
    }

    fn check_world_checkpoint_in(
        archive: &mut ZipArchive<File>,
        world: &World,
        checkpoint: &Checkpoint,
    ) -> Result<(), ReplayError> {
        check_checkpoint_cursor(checkpoint, world)?;
        check_checkpoint_entities(checkpoint)?;
        let entities = world.entities();
        let actual_records: u64 = checkpoint.entries.iter().map(|entry| entry.records).sum();
        let mut seen = 0_usize;
        let mut previous: Option<EntityKey> = None;
        for entry in &checkpoint.entries {
            let actual: Vec<CheckpointRecord> =
                Self::read_records(archive, &entry.path, entry.bytes, entry.records)?;
            for record in actual {
                if previous.is_some_and(|key| record.entity <= key) {
                    return Err(checkpoint_state_error(actual_records, entities.len()));
                }
                let Some(expected) = entities.get(&record.entity) else {
                    return Err(checkpoint_state_error(actual_records, entities.len()));
                };
                if record.components != **expected {
                    return Err(checkpoint_state_error(actual_records, entities.len()));
                }
                previous = Some(record.entity);
                seen += 1;
            }
        }
        if seen != entities.len() {
            return Err(checkpoint_state_error(actual_records, entities.len()));
        }
        Ok(())
    }

    fn validate_terrain(&self, archive: &mut ZipArchive<File>) -> Result<(), ReplayError> {
        let Some(terrain) = self.manifest.terrain.0.as_ref() else {
            return Ok(());
        };
        let metadata = read_terrain_metadata(archive, terrain)?;
        check_terrain_heights(archive, terrain, &metadata)?;
        check_terrain_surface(archive, terrain, &metadata)?;
        check_terrain_ground(archive, terrain)
    }

    /// Validate and return a copy of the manifest.
    ///
    /// # Errors
    ///
    /// Returns [`ReplayError`] when validation fails.
    pub fn inspect(&self) -> Result<Manifest, ReplayError> {
        self.validate()?;
        Ok(self.manifest.clone())
    }
}

fn check_checkpoint_cursor(checkpoint: &Checkpoint, world: &World) -> Result<(), ReplayError> {
    if checkpoint.after_seq != world.after_seq()
        || checkpoint.entities != world.entities().len() as u64
    {
        return Err(ArchiveError::new(
            "checkpoint",
            "cursor or entity count does not match the timeline",
        )
        .value(format!(
            "afterSeq {}, entities {}",
            checkpoint.after_seq, checkpoint.entities
        ))
        .detail(format!(
            "the timeline has afterSeq {} and {} entities",
            world.after_seq(),
            world.entities().len()
        ))
        .into());
    }
    Ok(())
}

fn checkpoint_state_error(actual: u64, expected: usize) -> ReplayError {
    ArchiveError::new("checkpoint", "state differs from the timeline")
        .value(format!("{actual} records"))
        .detail(format!("the timeline has {expected} records"))
        .into()
}

fn read_terrain_metadata(
    archive: &mut ZipArchive<File>,
    terrain: &contract::TerrainIndex,
) -> Result<contract::TerrainMetadata, ReplayError> {
    let raw = read_entry_bounded(archive, &terrain.metadata.path, terrain.metadata.bytes)?;
    let metadata: contract::TerrainMetadata =
        match contract::from_slice_typed(&raw, JsonKind::Record, &terrain.metadata.path) {
            Ok(metadata) => metadata,
            Err(contract::JsonReadError::Contract(error)) => {
                return Err(ReplayError::Contract(error));
            }
            Err(contract::JsonReadError::Syntax(source)) => {
                return Err(ArchiveError::new("terrain metadata", "invalid JSON")
                    .at(&terrain.metadata.path)
                    .detail(source)
                    .into());
            }
        };
    if metadata.version != 1
        || !(2..=MAX_TERRAIN_HEIGHT_SIDE).contains(&metadata.width)
        || !(2..=MAX_TERRAIN_HEIGHT_SIDE).contains(&metadata.height)
        || !(1..=MAX_TERRAIN_SURFACE).contains(&metadata.surface_width)
        || !(1..=MAX_TERRAIN_SURFACE).contains(&metadata.surface_height)
    {
        return Err(ArchiveError::new(
            "terrain metadata",
            "has an unsupported version or dimensions",
        )
        .at(&terrain.metadata.path)
        .value(format!(
            "version {}, {}x{}, surface {}x{}",
            metadata.version,
            metadata.width,
            metadata.height,
            metadata.surface_width,
            metadata.surface_height
        ))
        .into());
    }
    Ok(metadata)
}

fn check_terrain_heights(
    archive: &mut ZipArchive<File>,
    terrain: &contract::TerrainIndex,
    metadata: &contract::TerrainMetadata,
) -> Result<(), ReplayError> {
    let heights = read_entry_bounded(archive, &terrain.heights.path, terrain.heights.bytes)?;
    let expected = metadata.width as usize * metadata.height as usize * HEIGHT_SAMPLE_BYTES;
    if heights.len() != expected {
        return Err(ArchiveError::new(
            "terrain heights",
            "byte count does not match the metadata dimensions",
        )
        .at(&terrain.heights.path)
        .value(format!("{} bytes", heights.len()))
        .detail(format!("expected {expected} bytes"))
        .into());
    }
    for (index, chunk) in heights
        .as_chunks::<HEIGHT_SAMPLE_BYTES>()
        .0
        .iter()
        .enumerate()
    {
        let value = f32::from_le_bytes(*chunk);
        if !value.is_finite() {
            return Err(
                ArchiveError::new("terrain heights", "contains a non-finite value")
                    .at(&terrain.heights.path)
                    .value(format!("sample {index}"))
                    .into(),
            );
        }
    }
    Ok(())
}

fn check_terrain_surface(
    archive: &mut ZipArchive<File>,
    terrain: &contract::TerrainIndex,
    metadata: &contract::TerrainMetadata,
) -> Result<(), ReplayError> {
    let stored =
        open_entry(archive, &terrain.surface.path)?.compression() == CompressionMethod::Stored;
    if !stored {
        return Err(
            ArchiveError::new("terrain surface", "must use the stored compression method")
                .at(&terrain.surface.path)
                .into(),
        );
    }
    let surface = read_entry_bounded(archive, &terrain.surface.path, terrain.surface.bytes)?;
    check_surface_png(
        &surface,
        &terrain.surface.path,
        metadata.surface_width,
        metadata.surface_height,
    )
}

fn check_terrain_ground(
    archive: &mut ZipArchive<File>,
    terrain: &contract::TerrainIndex,
) -> Result<(), ReplayError> {
    let Some(entry) = &terrain.ground else {
        return Ok(());
    };
    let ground = read_entry_bounded(archive, &entry.path, entry.bytes)?;
    check_ground(&ground).map_err(|reason| {
        ArchiveError::new("terrain ground", reason)
            .at(&entry.path)
            .into()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::replay::export::test_helpers::{
        ExportInputs, export_events, fixture_events, synthetic_terrain, temp_output,
    };
    use crate::replay::zip::{RawZipWriter, compress_entry};
    use crate::test_fixtures::test_header;
    use std::io::Read;
    use std::path::Path;
    use zip::ZipArchive;

    /// Rewrite every archive entry; `transform` changes the named entry only.
    fn rewrite_entry(path: &Path, target: &str, transform: impl Fn(Vec<u8>) -> Vec<u8>) {
        let mut entries: Vec<(String, Vec<u8>)> = Vec::new();
        {
            let file = File::open(path).expect("open works");
            let mut archive = ZipArchive::new(file).expect("zip opens");
            for index in 0..archive.len() {
                let mut item = archive.by_index(index).expect("entry opens");
                let name = item.name().to_owned();
                let mut data = Vec::new();
                item.read_to_end(&mut data).expect("read works");
                entries.push((name, data));
            }
        }
        let file = File::create(path).expect("rewrite works");
        let mut writer = RawZipWriter::create(file, path.to_path_buf());
        for (name, data) in entries {
            let data = if name == target {
                transform(data)
            } else {
                data
            };
            let prepared = compress_entry(name, &data, CompressionMethod::Stored, 0)
                .expect("entry compresses");
            writer.write_prepared(&prepared).expect("entry writes");
        }
        writer.finish().expect("zip finishes");
    }

    fn exported_archive() -> (tempfile::TempDir, std::path::PathBuf) {
        let (dir, output) = temp_output();
        let header = test_header(31_000, Some(9_007_199_254_740_995));
        export_events(ExportInputs {
            events: fixture_events(),
            header: &header,
            output: &output,
            input_bytes: 0,
            terrain: None,
        })
        .expect("export works");
        (dir, output)
    }

    fn spawn_player(seq: u64, t_ms: u64, step: u64) -> Event {
        serde_json::from_value(serde_json::json!({
            "tMs": t_ms,
            "seq": seq,
            "kind": "entity.spawn",
            "entity": format!("{}:0", 100 + step),
            "components": {
                "network": {"prefabId": 42, "group": 0},
                "player": {"steamId": (1_000_000 + step).to_string(), "name": format!("P{step}")},
                "combat": {"state": 0, "health": 100, "maxHealth": 100, "maxHealthOverride": null}
            }
        }))
        .expect("spawn decodes")
    }

    fn remove_player(seq: u64, t_ms: u64, step: u64) -> Event {
        serde_json::from_value(serde_json::json!({
            "tMs": t_ms,
            "seq": seq,
            "kind": "entity.remove",
            "entity": format!("{}:0", 100 + step),
            "rawMode": 0,
            "reason": "unknown"
        }))
        .expect("remove decodes")
    }

    fn chat_message(seq: u64, t_ms: u64, step: u64) -> Event {
        serde_json::from_value(serde_json::json!({
            "tMs": t_ms,
            "seq": seq,
            "kind": "chat.message",
            "channel": 0,
            "sender": {"steamId": (2_000_000 + step).to_string(), "name": format!("C{step}")},
            "text": format!("hello {step}")
        }))
        .expect("chat decodes")
    }

    fn stat_event(seq: u64, t_ms: u64, step: u64) -> Event {
        serde_json::from_value(serde_json::json!({
            "tMs": t_ms,
            "seq": seq,
            "kind": "stat.event",
            "name": "test.value",
            "subject": {"steamId": null, "name": "P0"},
            "value": {"type": "u64", "value": step.to_string()}
        }))
        .expect("stat decodes")
    }

    /// Timeline that spans several event, aux, and checkpoint chunks.
    ///
    /// Each step spans more than the chunk time limit, so every step starts a
    /// new event, chat, and stat chunk. The removals start at step two and
    /// follow the same spacing, so the activity log also has several chunks.
    fn chunked_events() -> Vec<Event> {
        let mut events = Vec::new();
        let mut seq = 0_u64;
        for step in 0..20_u64 {
            let t_ms = step * 6_000;
            events.push(spawn_player(seq, t_ms, step));
            seq += 1;
            events.push(chat_message(seq, t_ms + 1_000, step));
            seq += 1;
            events.push(stat_event(seq, t_ms + 2_000, step));
            seq += 1;
            if step >= 2 {
                events.push(remove_player(seq, t_ms + 3_000, step - 2));
                seq += 1;
            }
        }
        events
    }

    fn chunked_archive() -> (tempfile::TempDir, std::path::PathBuf) {
        let (dir, output) = temp_output();
        let header = test_header(120_000, None);
        export_events(ExportInputs {
            events: chunked_events(),
            header: &header,
            output: &output,
            input_bytes: 0,
            terrain: None,
        })
        .expect("export works");
        (dir, output)
    }

    /// Give the first line an `x` text value of the same byte length.
    fn scramble_first_line_text(data: &[u8]) -> Vec<u8> {
        let body = data
            .strip_suffix(b"\n")
            .expect("the entry is newline-terminated");
        let mut out = Vec::new();
        for (index, line) in body.split(|byte| *byte == b'\n').enumerate() {
            if index == 0 {
                let mut value: serde_json::Value =
                    serde_json::from_slice(line).expect("line decodes");
                let text_len = value["text"].as_str().expect("text is a string").len();
                value["text"] = serde_json::Value::String("x".repeat(text_len));
                out.extend(serde_json::to_vec(&value).expect("line encodes"));
            } else {
                out.extend_from_slice(line);
            }
            out.push(b'\n');
        }
        assert_eq!(
            out.len(),
            data.len(),
            "the replacement keeps the entry size"
        );
        out
    }

    /// Replace the first `left` activity kind with `died`; both have four bytes.
    fn turn_left_into_died(data: Vec<u8>) -> Vec<u8> {
        let needle = b"\"kind\":\"left\"";
        let found = data
            .windows(needle.len())
            .position(|window| window == needle)
            .expect("the activity row is a left row");
        let mut out = data;
        out[found..found + needle.len()].copy_from_slice(b"\"kind\":\"died\"");
        out
    }

    /// Change the first player name in a checkpoint shard to an equal-length name.
    fn scramble_checkpoint_name(data: Vec<u8>) -> Vec<u8> {
        let needle = b"\"name\":\"P";
        let found = data
            .windows(needle.len())
            .position(|window| window == needle)
            .expect("the checkpoint shard has a player name");
        let mut out = data;
        out[found + needle.len()] = b'Q';
        out
    }

    #[test]
    fn validate_accepts_several_chunks_and_checkpoints() {
        let (_dir, output) = chunked_archive();
        let archive = ReplayArchive::open(&output).expect("archive opens");
        let manifest = archive.manifest();
        for (log, chunks) in [
            ("events", manifest.events.len()),
            ("chat", manifest.aux.chat.len()),
            ("stats", manifest.aux.stats.len()),
            ("activity", manifest.aux.activity.len()),
        ] {
            assert!(chunks > 1, "the fixture gives several {log} chunks");
        }
        assert!(
            manifest.checkpoints.len() > 2,
            "the fixture gives several checkpoints"
        );
        assert!(
            manifest
                .checkpoints
                .iter()
                .skip(1)
                .all(|item| item.entities > 0),
            "each checkpoint holds visible entities"
        );
        archive.validate().expect("chunked archive validates");
    }

    #[test]
    fn validate_rejects_a_changed_chat_row_in_a_later_chunk() {
        let (_dir, output) = chunked_archive();
        let target = {
            let archive = ReplayArchive::open(&output).expect("archive opens");
            let manifest = archive.manifest();
            assert!(manifest.aux.chat.len() > 1, "chat has several chunks");
            manifest
                .aux
                .chat
                .last()
                .expect("chat chunks exist")
                .path
                .clone()
        };
        rewrite_entry(&output, &target, |data| scramble_first_line_text(&data));
        let archive = ReplayArchive::open(&output).expect("archive opens");
        let error = archive.validate().expect_err("changed chat must fail");
        let text = error.to_string();
        assert!(
            text.contains("chat log") && text.contains("differs from the timeline"),
            "the error names the log and the rule: {text}"
        );
    }

    #[test]
    fn validate_rejects_a_missing_activity_row() {
        let (_dir, output) = chunked_archive();
        let target = {
            let archive = ReplayArchive::open(&output).expect("archive opens");
            let manifest = archive.manifest();
            assert!(
                manifest.aux.activity.len() > 2,
                "activity has several chunks"
            );
            manifest.aux.activity[manifest.aux.activity.len() / 2]
                .path
                .clone()
        };
        // The row changes kind, so the left row that the timeline produces is
        // missing from this later chunk.
        rewrite_entry(&output, &target, turn_left_into_died);
        let archive = ReplayArchive::open(&output).expect("archive opens");
        let error = archive.validate().expect_err("changed activity must fail");
        let text = error.to_string();
        assert!(
            text.contains("activity log") && text.contains("differs from the timeline"),
            "the error names the log and the rule: {text}"
        );
    }

    /// Combat change of player 0; the game omits the state of a live player.
    fn combat_patch(seq: u64, state: Option<i32>) -> Event {
        serde_json::from_value(serde_json::json!({
            "tMs": seq * 100, "seq": seq, "kind": "entity.patch", "entity": "100:0",
            "set": {"combat": {"state": state, "health": 100, "maxHealth": null, "maxHealthOverride": null}},
            "clear": []
        }))
        .expect("patch decodes")
    }

    /// Validate an archive of one player that dies three times and then leaves
    /// the view, and of another one that leaves alive. The log keeps only the
    /// rows `keep` of the four rows, with new numbers.
    fn validate_with_rows(keep: &[usize]) -> Result<(), ReplayError> {
        let (_dir, output) = temp_output();
        let mut events = vec![spawn_player(0, 0, 0), spawn_player(1, 0, 1)];
        events.extend((2..7).map(|seq| combat_patch(seq, (seq % 2 == 0).then_some(1))));
        events.push(remove_player(7, 700, 0));
        events.push(remove_player(8, 800, 1));
        export_events(ExportInputs {
            events,
            header: &test_header(1_000, None),
            output: &output,
            input_bytes: 0,
            terrain: None,
        })
        .expect("export works");

        let mut manifest = ReplayArchive::open(&output)
            .expect("archive opens")
            .manifest()
            .clone();
        let mut entries = read_archive_entries(&output);
        let item = &mut manifest.aux.activity[0];
        let (_, data) = entries
            .iter_mut()
            .find(|(name, _)| *name == item.path)
            .expect("the log is an entry");
        let rows: Vec<ActivityEvent> = data
            .split(|byte| *byte == b'\n')
            .filter(|line| !line.is_empty())
            .map(|line| serde_json::from_slice(line).expect("row decodes"))
            .collect();
        assert_eq!(rows.len(), 4, "three deaths and one player that left");
        item.first_t_ms = rows[keep[0]].t_ms;
        data.clear();
        for (seq, index) in (0..).zip(keep) {
            let row = ActivityEvent {
                seq,
                ..rows[*index].clone()
            };
            data.extend(serde_json::to_vec(&row).expect("row encodes"));
            data.push(b'\n');
            item.last_seq = seq;
            item.last_t_ms = row.t_ms;
        }
        item.records = keep.len() as u64;
        item.bytes = data.len() as u64;
        write_manifest(&output, &manifest, entries);
        ReplayArchive::open(&output)
            .expect("edited archive opens")
            .validate()
    }

    #[test]
    fn validate_accepts_the_activity_log_of_either_death_rule() {
        validate_with_rows(&[0, 1, 2, 3]).expect("a log with all deaths");
        validate_with_rows(&[0, 3]).expect("a log of an older version");
    }

    #[test]
    fn validate_rejects_an_activity_log_that_mixes_the_death_rules() {
        for keep in [&[0, 1, 3][..], &[0, 2, 3], &[1, 2, 3], &[0, 1, 2], &[0]] {
            let error = validate_with_rows(keep).expect_err("a row is missing");
            assert!(error.to_string().contains("activity log"), "{error}");
        }
    }

    #[test]
    fn validate_rejects_a_changed_checkpoint_shard() {
        let (_dir, output) = chunked_archive();
        let target = {
            let archive = ReplayArchive::open(&output).expect("archive opens");
            let manifest = archive.manifest();
            let checkpoint = &manifest.checkpoints[1];
            assert!(!checkpoint.entries.is_empty(), "the checkpoint has a shard");
            checkpoint.entries[0].path.clone()
        };
        rewrite_entry(&output, &target, scramble_checkpoint_name);
        let archive = ReplayArchive::open(&output).expect("archive opens");
        let error = archive
            .validate()
            .expect_err("changed checkpoint must fail");
        let text = error.to_string();
        assert!(
            text.contains("checkpoint") && text.contains("state differs from the timeline"),
            "the error names the rule: {text}"
        );
    }

    fn read_archive_entries(path: &Path) -> Vec<(String, Vec<u8>)> {
        let file = File::open(path).expect("open works");
        let mut archive = ZipArchive::new(file).expect("zip opens");
        let mut entries = Vec::new();
        for index in 0..archive.len() {
            let mut item = archive.by_index(index).expect("entry opens");
            let name = item.name().to_owned();
            let mut data = Vec::new();
            item.read_to_end(&mut data).expect("read works");
            entries.push((name, data));
        }
        entries
    }

    fn write_archive_entries(path: &Path, entries: Vec<(String, Vec<u8>)>) {
        let file = File::create(path).expect("rewrite works");
        let mut writer = RawZipWriter::create(file, path.to_path_buf());
        for (name, data) in entries {
            let prepared = compress_entry(name, &data, CompressionMethod::Stored, 0)
                .expect("entry compresses");
            writer.write_prepared(&prepared).expect("entry writes");
        }
        writer.finish().expect("zip finishes");
    }

    /// One chat event per second, with a gap at the 30 s checkpoint and a jump
    /// at 40 s. The chunk after the checkpoint spans at most 4 s, so a test can
    /// merge it with the one-event boundary chunk.
    fn cursor_archive() -> (tempfile::TempDir, std::path::PathBuf) {
        let (dir, output) = temp_output();
        let header = test_header(60_000, None);
        let steps = (0..=34).chain(40..=60);
        let events = steps
            .enumerate()
            .map(|(seq, step)| {
                chat_message(u64::try_from(seq).expect("seq fits"), step * 1_000, step)
            })
            .collect();
        export_events(ExportInputs {
            events,
            header: &header,
            output: &output,
            input_bytes: 0,
            terrain: None,
        })
        .expect("export works");
        (dir, output)
    }

    struct CursorArchive {
        _dir: tempfile::TempDir,
        output: std::path::PathBuf,
        manifest: Manifest,
        entries: Vec<(String, Vec<u8>)>,
        cursor: u64,
        last: u64,
    }

    /// Merge the one-event boundary chunk into the next chunk, so a chunk
    /// straddles the 30 s checkpoint. Returns the first cursor inside it.
    fn merged_cursor_archive() -> CursorArchive {
        let (dir, output) = cursor_archive();
        let mut manifest = {
            let archive = ReplayArchive::open(&output).expect("archive opens");
            archive.manifest().clone()
        };
        let boundary = manifest.checkpoints[1].t_ms;
        let index = manifest
            .events
            .iter()
            .position(|item| item.first_t_ms == boundary && item.last_t_ms == boundary)
            .expect("the boundary chunk holds one event");
        let next = manifest.events.remove(index + 1);
        let mut entries = read_archive_entries(&output);
        let position = entries
            .iter()
            .position(|(name, _)| *name == next.path)
            .expect("the next chunk is an entry");
        let (_, next_data) = entries.remove(position);
        let position = entries
            .iter()
            .position(|(name, _)| *name == manifest.events[index].path)
            .expect("the boundary chunk is an entry");
        entries[position].1.extend_from_slice(&next_data);
        let merged = &mut manifest.events[index];
        merged.bytes += next.bytes;
        merged.records += next.records;
        merged.last_t_ms = next.last_t_ms;
        merged.last_seq = next.last_seq;
        let cursor = merged.first_seq + 1;
        let last = merged.last_seq;
        // The removed chunk leaves no gap in the `events/<position>` path roles.
        for (position, item) in manifest.events.iter_mut().enumerate().skip(index + 1) {
            let old = item.path.clone();
            let new = format!("events/{position:06}.jsonl");
            item.path = new.clone();
            if let Some((name, _)) = entries.iter_mut().find(|(name, _)| *name == old) {
                *name = new;
            }
        }
        CursorArchive {
            _dir: dir,
            output,
            manifest,
            entries,
            cursor,
            last,
        }
    }

    fn write_manifest(output: &Path, manifest: &Manifest, mut entries: Vec<(String, Vec<u8>)>) {
        let manifest_data = serde_json::to_vec(manifest).expect("manifest encodes");
        entries.retain(|(name, _)| name != "manifest.json");
        entries.push(("manifest.json".to_owned(), manifest_data));
        write_archive_entries(output, entries);
    }

    #[test]
    fn validate_accepts_a_cursor_inside_a_straddling_chunk() {
        let mut archive = merged_cursor_archive();
        assert!(
            archive.cursor < archive.last,
            "the fixture holds a later event in the chunk"
        );
        archive.manifest.checkpoints[1].after_seq =
            i64::try_from(archive.cursor).expect("cursor fits");
        write_manifest(&archive.output, &archive.manifest, archive.entries);
        let opened = ReplayArchive::open(&archive.output).expect("edited archive opens");
        opened
            .validate()
            .expect("a cursor inside a straddling chunk validates");
    }

    #[test]
    fn a_checkpoint_cursor_outside_its_chunk_is_rejected() {
        let mut archive = merged_cursor_archive();
        archive.manifest.checkpoints[1].after_seq =
            i64::try_from(archive.last).expect("cursor fits");
        write_manifest(&archive.output, &archive.manifest, archive.entries);
        let Err(error) = ReplayArchive::open(&archive.output) else {
            panic!("a cursor at the chunk end is accepted");
        };
        assert!(
            error
                .to_string()
                .contains("checkpoint includes known future last event"),
            "the error names the cursor rule: {error}"
        );
    }

    #[test]
    fn validate_accepts_an_exported_archive() {
        let (_dir, output) = exported_archive();
        let archive = ReplayArchive::open(&output).expect("archive opens");
        archive.validate().expect("exported archive validates");
    }

    #[test]
    fn validate_rejects_a_changed_chat_record() {
        let (_dir, output) = exported_archive();
        rewrite_entry(&output, &chat_path(&output), |data| {
            scramble_first_line_text(&data)
        });
        let archive = ReplayArchive::open(&output).expect("archive opens");
        let error = archive.validate().expect_err("changed chat must fail");
        let text = error.to_string();
        assert!(
            text.contains("chat log") && text.contains("differs from the timeline"),
            "the error names the log and the rule: {text}"
        );
    }

    #[test]
    fn the_ground_part_is_optional_and_checked() {
        let export = |ground: bool| {
            let (dir, output) = temp_output();
            let mut terrain = synthetic_terrain();
            terrain.ground = terrain.ground.filter(|_| ground);
            export_events(ExportInputs {
                events: fixture_events(),
                header: &test_header(31_000, None),
                output: &output,
                input_bytes: 0,
                terrain: Some(&terrain),
            })
            .expect("export works");
            (dir, output)
        };
        for ground in [false, true] {
            let (_dir, output) = export(ground);
            let archive = ReplayArchive::open(&output).expect("archive opens");
            archive.validate().expect("the archive validates");
            let index = archive.manifest().terrain.0.as_ref().expect("terrain");
            assert_eq!(index.ground.is_some(), ground);
        }
        let (_dir, output) = export(true);
        rewrite_entry(&output, "terrain/ground.bin", |mut data| {
            data[0] ^= 1;
            data
        });
        let archive = ReplayArchive::open(&output).expect("archive opens");
        let error = archive.validate().expect_err("a damaged part");
        assert!(error.to_string().contains("terrain/ground.bin"), "{error}");
    }

    fn chat_path(archive: &Path) -> String {
        let opened = ReplayArchive::open(archive).expect("archive opens");
        opened.manifest().aux.chat[0].path.clone()
    }

    fn png_chunk(kind: [u8; 4], data: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(&u32::try_from(data.len()).expect("size fits").to_be_bytes());
        out.extend_from_slice(&kind);
        out.extend_from_slice(data);
        let mut crc_input = kind.to_vec();
        crc_input.extend_from_slice(data);
        out.extend_from_slice(&crc32fast::hash(&crc_input).to_be_bytes());
        out
    }

    fn minimal_png() -> Vec<u8> {
        let mut ihdr = Vec::new();
        ihdr.extend_from_slice(&1_u32.to_be_bytes());
        ihdr.extend_from_slice(&1_u32.to_be_bytes());
        ihdr.extend_from_slice(&[8, 6, 0, 0, 0]);
        let mut out = PNG_SIGNATURE.to_vec();
        out.extend(png_chunk(*b"IHDR", &ihdr));
        out.extend(png_chunk(*b"IDAT", &[0]));
        out.extend(png_chunk(*b"IEND", &[]));
        out
    }

    #[test]
    fn surface_png_rejects_truncation_and_bad_crc() {
        let png = minimal_png();
        check_surface_png(&png, "terrain/surface.png", 1, 1).expect("minimal PNG is accepted");
        check_surface_png(&png[..png.len() - 1], "terrain/surface.png", 1, 1)
            .expect_err("truncated PNG is rejected");
        let mut corrupt = png.clone();
        // Flip the first IDAT data byte so the chunk CRC no longer matches.
        corrupt[PNG_IHDR_END + 8] ^= 0xFF;
        check_surface_png(&corrupt, "terrain/surface.png", 1, 1)
            .expect_err("bad chunk CRC is rejected");
        let mut no_data = PNG_SIGNATURE.to_vec();
        no_data.extend(png_chunk(
            *b"IHDR",
            &[0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0],
        ));
        no_data.extend(png_chunk(*b"IEND", &[]));
        check_surface_png(&no_data, "terrain/surface.png", 1, 1)
            .expect_err("a PNG without IDAT is rejected");
    }
}
