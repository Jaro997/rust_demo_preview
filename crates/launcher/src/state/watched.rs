//! Where the person was in each demo, kept over restarts.

use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use demo_parser_core::fsutil::write_atomic;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// Saved places in the settings folder.
const FILE: &str = "watched.json";

/// Demos whose place is kept. The one watched longest ago goes first.
const MAX_PLACES: usize = 500;

/// Somebody who only looks at the start of a demo again keeps the later place.
const START_MS: u64 = 30_000;

/// Place in one demo.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Place {
    /// Row of the demo.
    id: String,
    /// Last time in milliseconds.
    ms: u64,
    /// Last time after the start of the demo, where one can go on.
    go_on_ms: Option<u64>,
}

/// Places of all demos.
pub(super) struct Watched {
    file: PathBuf,
    /// The demo watched last is the last one.
    places: Vec<Place>,
    /// Rows whose place the page does not have yet.
    new: HashSet<String>,
}

impl Watched {
    /// Read the places in `data_dir`.
    pub(super) fn new(data_dir: &Path) -> Self {
        let file = data_dir.join(FILE);
        let places = fs::read(&file).ok();
        let places = places.and_then(|text| serde_json::from_slice(&text).ok());
        Self {
            file,
            places: places.unwrap_or_default(),
            new: HashSet::new(),
        }
    }

    /// Send all places again, because the page is new.
    pub(super) fn send_again(&mut self) {
        self.new = self.places.iter().map(|place| place.id.clone()).collect();
    }

    /// The viewer is at `ms` in the demo of this row.
    pub(super) fn set(&mut self, id: &str, ms: u64) {
        let known = self.places.iter().position(|place| place.id == id);
        let before = known.and_then(|index| self.places.remove(index).go_on_ms);
        self.places.push(Place {
            id: id.to_owned(),
            ms,
            go_on_ms: (ms >= START_MS).then_some(ms).or(before),
        });
        if self.places.len() > MAX_PLACES {
            self.places.remove(0);
        }
        self.new.insert(id.to_owned());
        // A failure only means that the place is forgotten with the program.
        if let Ok(text) = serde_json::to_vec(&self.places) {
            let _ = write_atomic(&self.file, &text);
        }
    }

    /// Places that the page does not have yet, by row.
    pub(super) fn take_new(&mut self) -> BTreeMap<String, Value> {
        let new = std::mem::take(&mut self.new);
        let places = self.places.iter().filter(|place| new.contains(&place.id));
        places
            .map(|place| {
                let times = json!({ "ms": place.ms, "go_on_ms": place.go_on_ms });
                (place.id.clone(), times)
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_place_survives_a_restart_and_a_look_at_the_start() {
        let dir = tempfile::tempdir().expect("temp dir");
        let mut watched = Watched::new(dir.path());
        assert!(watched.take_new().is_empty());
        watched.set("b.dem", 12_000);
        watched.set("a.dem", 754_000);
        watched.set("a.dem", 5_000);
        let new = watched.take_new();
        assert_eq!(
            new["a.dem"],
            json!({ "ms": 5_000, "go_on_ms": 754_000 }),
            "WATCH starts at 0:00 and must not lose the place"
        );
        assert_eq!(new["b.dem"]["go_on_ms"], Value::Null);
        assert!(watched.take_new().is_empty(), "sent once");
        let mut again = Watched::new(dir.path());
        assert!(again.take_new().is_empty());
        again.send_again();
        assert_eq!(again.take_new(), new);
    }

    #[test]
    fn the_demo_watched_longest_ago_is_forgotten() {
        let dir = tempfile::tempdir().expect("temp dir");
        let mut watched = Watched::new(dir.path());
        let place = |index: usize| Place {
            id: format!("{index}.dem"),
            ms: 40_000,
            go_on_ms: Some(40_000),
        };
        watched.places = (0..MAX_PLACES).map(place).collect();
        watched.set("0.dem", 50_000);
        watched.set("new.dem", 50_000);
        assert_eq!(watched.places.len(), MAX_PLACES);
        assert_eq!(watched.places[0].id, "2.dem");
        assert_eq!(watched.places[MAX_PLACES - 2].id, "0.dem");
    }

    #[test]
    fn a_damaged_file_starts_empty() {
        let dir = tempfile::tempdir().expect("temp dir");
        fs::write(dir.path().join(FILE), b"{").expect("file");
        let mut watched = Watched::new(dir.path());
        watched.set("a.dem", 31_000);
        assert_eq!(Watched::new(dir.path()).places, watched.places);
    }
}
