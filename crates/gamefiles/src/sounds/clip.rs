//! Recordings (`FACL` version 1): a short head and an Ogg Vorbis file.

use crate::GameAssets;
use crate::bytes::{Section, u16_at};
use crate::error::{GameFilesError, Result};
use crate::store::{Entry, Kind};

const VERSION: u16 = 1;
/// Place of the offset and the length of the Ogg file.
const FILE: usize = 0x38;

/// The Ogg file inside a recording.
pub(super) fn ogg(game: &GameAssets, entry: &Entry) -> Result<Vec<u8>> {
    if entry.kind != Some(Kind::Sound) {
        return Err(GameFilesError::Missing);
    }
    unpack(game.store.read(entry)?)
}

fn unpack(mut data: Vec<u8>) -> Result<Vec<u8>> {
    const DAMAGED: GameFilesError = GameFilesError::Damaged("a recording");
    if data.get(..4) != Some(b"FACL".as_slice()) {
        return Err(GameFilesError::Damaged("a recording has another type"));
    }
    let version = u16_at(&data, 4).unwrap_or_default();
    if version != VERSION {
        return Err(GameFilesError::Unsupported {
            what: "recording",
            version,
        });
    }
    let file = Section::read(&data, FILE, 1).ok_or(DAMAGED)?;
    if file.count == 0 {
        return Err(DAMAGED);
    }
    data.truncate(file.start + file.count);
    data.drain(..file.start);
    // Three of 11,390 hold something else.
    if data.starts_with(b"OggS") {
        Ok(data)
    } else {
        Err(GameFilesError::Missing)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn recording(version: u8, start: u8, body: &[u8]) -> Vec<u8> {
        let mut data = vec![0; 0x50];
        data[..4].copy_from_slice(b"FACL");
        data[4] = version;
        data[FILE] = start;
        data[FILE + 8] = u8::try_from(body.len()).expect("a short body");
        data.extend_from_slice(body);
        data
    }

    #[test]
    fn the_file_inside_is_cut_out() {
        let answer = unpack(recording(1, 0x50, b"OggS-body")).expect("a recording");
        assert_eq!(answer, b"OggS-body");
    }

    #[test]
    fn damaged_recordings_are_refused() {
        assert!(unpack(vec![]).is_err());
        assert!(unpack(recording(2, 0x50, b"OggS")).is_err());
        assert!(unpack(recording(1, 0xf0, b"OggS")).is_err());
        assert!(unpack(recording(1, 0x50, b"")).is_err());
        assert!(unpack(recording(1, 0x50, b"else")).is_err());
    }
}
