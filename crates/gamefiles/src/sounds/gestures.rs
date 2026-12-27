//! What a player sounds like during a gesture.
//!
//! The movement of a gesture calls `PlaySound` with a sound definition. Only the first
//! movement has such calls: the ones that repeat, and all dances, have none.

use std::collections::BTreeMap;
use std::sync::Arc;

use serde::Serialize;

use super::definition::Definition;
use super::{moments, named};
use crate::GameAssets;
use crate::error::{GameFilesError, Result};
use crate::people::parse_hex;

#[derive(Serialize)]
struct Call {
    /// Seconds from the start of the gesture.
    time: f64,
    sound: String,
}

#[derive(Serialize)]
struct Gesture {
    /// Seconds after which it is over, or `None` when it goes on.
    end: Option<f64>,
    /// In the order of time.
    calls: Vec<Call>,
}

#[derive(Serialize)]
pub(super) struct Gestures {
    definitions: BTreeMap<String, Arc<Definition>>,
    /// By the number of the gesture.
    gestures: BTreeMap<u32, Gesture>,
}

pub(super) fn read(game: &GameAssets) -> Result<Gestures> {
    let mut definitions = BTreeMap::new();
    let mut gestures = BTreeMap::new();
    for start in game.gesture_clips()? {
        let found = named(game, &start.clip).and_then(|entry| moments::read(game, &entry));
        let moments = match found {
            Ok(moments) => moments.moments,
            Err(GameFilesError::Missing) => continue,
            Err(error) => return Err(error),
        };
        let mut calls = Vec::new();
        for moment in moments {
            let Some(sound) = moment.asset.filter(|_| moment.name == "PlaySound") else {
                continue;
            };
            let Some(guid) = parse_hex(&sound) else {
                continue;
            };
            let Some(definition) = game.definition(&guid)? else {
                continue;
            };
            definitions.insert(sound.clone(), definition);
            let time = f64::from(moment.time) / start.speed.max(0.01);
            calls.push(Call { time, sound });
        }
        if !calls.is_empty() {
            calls.sort_by(|a, b| a.time.total_cmp(&b.time));
            let end = start.end;
            gestures.insert(start.gesture, Gesture { end, calls });
        }
    }
    Ok(Gestures {
        definitions,
        gestures,
    })
}
