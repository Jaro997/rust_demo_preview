//! What a movement triggers on its way: a step, the sound of a reload.

use serde::Serialize;

use crate::GameAssets;
use crate::bytes::{Section, array, f32_at, index_at, u16_at, u32_at};
use crate::error::{GameFilesError, Result};
use crate::store::{Entry, Guid, Kind, hex};

const VERSION: u16 = 2;
const EVENT_BYTES: usize = 32;
/// An asset that an event hands over: the number of the event, a type, a file id, and the GUID.
const ASSET_BYTES: usize = 32;

/// One call that a movement makes.
#[derive(Debug, PartialEq, Serialize)]
pub(super) struct Moment {
    /// Seconds from the start of the movement at normal speed.
    pub(super) time: f32,
    /// What is called, for example `LeftFoot`.
    pub(super) name: String,
    text: String,
    number: i32,
    /// The asset that the call hands over, such as a sound.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) asset: Option<String>,
}

#[derive(Debug, Serialize)]
pub(super) struct Moments {
    duration: f32,
    pub(super) moments: Vec<Moment>,
}

impl Moments {
    /// Seconds after which a movement at this speed calls `name`. One with a negative
    /// speed runs backwards.
    pub(super) fn time(&self, name: &str, speed: f64) -> Option<f64> {
        let moment = self.moments.iter().find(|moment| moment.name == name)?;
        let time = if speed < 0.0 {
            self.duration - moment.time
        } else {
            moment.time
        };
        Some(f64::from(time) / speed.abs().max(0.01))
    }

    pub(super) fn is_empty(&self) -> bool {
        self.moments.is_empty()
    }
}

pub(super) fn read(game: &GameAssets, entry: &Entry) -> Result<Moments> {
    if entry.kind != Some(Kind::Clip) {
        return Err(GameFilesError::Missing);
    }
    let data = game.store.read(entry)?;
    if data.get(..4) != Some(b"FCLP".as_slice()) || u16_at(&data, 4) != Some(VERSION) {
        return Err(GameFilesError::Damaged("a movement has another type"));
    }
    parse(&data).ok_or(GameFilesError::Damaged("the events of a movement"))
}

/// When a foot comes down in a movement, as a share of its length, and whether it is the
/// right one.
pub(crate) fn steps(data: &[u8]) -> Vec<(f32, bool)> {
    let Some(Moments { duration, moments }) = parse(data) else {
        return Vec::new();
    };
    let feet = moments.iter().filter_map(|moment| {
        let right = match moment.name.as_str() {
            "LeftFoot" => false,
            "RightFoot" => true,
            _ => return None,
        };
        Some(((moment.time / duration.max(1e-3)).clamp(0.0, 1.0), right))
    });
    feet.collect()
}

fn parse(data: &[u8]) -> Option<Moments> {
    let events = Section::read(data, 0x50, EVENT_BYTES)?;
    let names = Section::read(data, 0x60, 1)?;
    let names = data.get(names.start..names.start.checked_add(names.count)?)?;
    let text = |at| {
        let (from, length) = (index_at(data, at)?, index_at(data, at + 4)?);
        let bytes = names.get(from..from.checked_add(length)?)?;
        Some(String::from_utf8_lossy(bytes).into_owned())
    };
    // A file without this table has no such assets.
    let assets = Section::read(data, 0x78, ASSET_BYTES).unwrap_or_default();
    let asset_of = |event: usize| {
        (0..assets.count).find_map(|index| {
            let at = assets.record(index, ASSET_BYTES)?;
            let guid: Guid = array(data, at + 16)?;
            (index_at(data, at)? == event).then(|| hex(&guid))
        })
    };
    let moments = (0..events.count).map(|index| {
        let at = events.record(index, EVENT_BYTES)?;
        Some(Moment {
            time: f32_at(data, at)?,
            number: u32_at(data, at + 8)?.cast_signed(),
            name: text(at + 16)?,
            text: text(at + 24)?,
            asset: asset_of(index),
        })
    });
    Some(Moments {
        duration: f32_at(data, 0x18)?,
        moments: moments.collect::<Option<_>>()?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn events_have_a_time_a_name_and_arguments() {
        let mut data = vec![0_u8; 0x90 + EVENT_BYTES + ASSET_BYTES];
        let mut put =
            |at: usize, value: u32| data[at..at + 4].copy_from_slice(&value.to_le_bytes());
        put(0x18, 0.5_f32.to_bits());
        put(0x50, 0x90);
        put(0x58, 1);
        put(0x60, 0xd0);
        put(0x68, 12);
        put(0x78, 0xb0);
        put(0x80, 1);
        put(0x90, 0.25_f32.to_bits());
        put(0x98, 3);
        put(0xa4, 8);
        put(0xa8, 8);
        put(0xac, 4);
        put(0xc0, 0xab);
        data.extend_from_slice(b"LeftFootak47");
        let found = parse(&data).expect("events");
        assert!((found.duration - 0.5).abs() < f32::EPSILON);
        let expected = Moment {
            time: 0.25,
            name: "LeftFoot".to_owned(),
            text: "ak47".to_owned(),
            number: 3,
            asset: Some(format!("ab{}", "0".repeat(30))),
        };
        assert_eq!(found.moments, [expected]);
        assert_eq!(steps(&data), [(0.5, false)]);
        // The text ends before the name does.
        data.truncate(data.len() - 1);
        assert!(parse(&data).is_none());
        assert_eq!(steps(&data), []);
    }
}
