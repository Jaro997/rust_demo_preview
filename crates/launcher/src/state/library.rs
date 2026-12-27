//! Rows of the page: every demo together with its converted files.

use std::cmp::Ordering;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use demo_parser_core::replay::{PackFile, is_pack};
use serde_json::{Value, json};

use super::demos::{DemoEntry, demo_entries};

/// End of the file name stem of a file that holds the replay only.
const SHARING_SUFFIX: &str = "-replay";

/// One converted file.
struct Pack {
    name: String,
    stem: String,
    bytes: u64,
    /// Seconds since the Unix epoch, or `None` when the time is unreadable.
    mtime: Option<f64>,
    /// Name and size of the recorded demo inside.
    demo: Option<(String, u64)>,
    /// True for a file without the recorded demo.
    sharing: bool,
    playable: bool,
    /// The replay lists every death. Files of older versions do not.
    all_deaths: bool,
    /// Why the file cannot be opened.
    problem: Option<String>,
    duration_ms: Option<u64>,
}

impl Pack {
    fn open(name: String, path: &Path) -> Self {
        let metadata = fs::metadata(path).ok();
        let stem = name
            .rsplit_once('.')
            .map_or(name.as_str(), |(stem, _)| stem);
        let mut pack = Self {
            stem: stem.to_lowercase(),
            bytes: metadata.as_ref().map_or(0, fs::Metadata::len),
            mtime: metadata
                .and_then(|data| data.modified().ok())
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                .map(|time| time.as_secs_f64()),
            demo: None,
            sharing: stem.to_lowercase().ends_with(SHARING_SUFFIX),
            playable: false,
            all_deaths: false,
            problem: None,
            duration_ms: None,
            name,
        };
        match PackFile::open(path) {
            Ok(file) => {
                pack.demo = file.demo().map(|demo| (demo.name, demo.bytes));
                pack.sharing = pack.demo.is_none();
                pack.playable = file.is_playable();
                pack.all_deaths = file.lists_all_deaths();
                pack.duration_ms = file.duration_ms();
            }
            Err(error) => pack.problem = Some(error.to_string()),
        }
        pack
    }

    /// True when this file was made from `demo`.
    ///
    /// The game can write a new demo with an old name. The recorded size tells
    /// them apart; a file without the demo has only its name.
    fn is_from(&self, demo: &DemoEntry) -> bool {
        let stem = demo.name.rsplit_once('.').map_or("", |(stem, _)| stem);
        if let Some((name, bytes)) = &self.demo {
            return name.eq_ignore_ascii_case(&demo.name) && *bytes == demo.size_bytes;
        }
        let own = self.stem.strip_suffix(SHARING_SUFFIX);
        own.unwrap_or(&self.stem) == stem.to_lowercase()
    }

    fn json(&self) -> Value {
        json!({
            "name": self.name,
            "bytes": self.bytes,
            "mtime": self.mtime,
            // A file of another version holds a replay that this one cannot read.
            "outdated": self.problem.is_none() && !self.playable && self.duration_ms.is_some(),
            "incomplete": self.playable && !self.all_deaths,
            "original": self.demo.as_ref().map(|(_, bytes)| bytes),
            "problem": self.problem,
        })
    }
}

/// Pack files in `folder`. A folder that cannot be read has none; the
/// conversion reports that problem.
fn packs(folder: &Path) -> Vec<Pack> {
    let entries = fs::read_dir(folder).into_iter().flatten().flatten();
    entries
        .filter_map(|entry| Some((entry.file_name().to_str()?.to_owned(), entry.path())))
        .filter(|(_, path): &(String, PathBuf)| is_pack(path) && path.is_file())
        .map(|(name, path)| Pack::open(name, &path))
        .collect()
}

/// One row: a demo with its files, or a file whose demo is gone.
fn row(demo: Option<(&DemoEntry, bool)>, packs: &[&Pack]) -> Value {
    let full = packs.iter().find(|pack| !pack.sharing);
    let sharing = packs.iter().find(|pack| pack.sharing);
    let (demo, trimmed) = demo.map_or((None, false), |(demo, trimmed)| (Some(demo), trimmed));
    let first = packs.first();
    // A converted file opens faster than its demo. A sharing copy or a file that
    // misses deaths never takes the place of the demo, which has everything and the
    // voice chat too.
    let playable = |pack: &&&Pack| pack.playable;
    let watch = full
        .filter(|pack| pack.playable && pack.all_deaths)
        .map(|pack| &pack.name)
        .or(demo.map(|demo| &demo.name))
        .or(full
            .filter(playable)
            .or(sharing.filter(playable))
            .map(|pack| &pack.name));
    json!({
        "id": demo.map(|demo| &demo.name).or(first.map(|pack| &pack.name)),
        "demo": demo.map(|demo| &demo.name),
        "bytes": demo.map(|demo| demo.size_bytes),
        "mtime": demo.map_or(first.and_then(|pack| pack.mtime), |demo| demo.mtime),
        "trimmed": trimmed,
        "watch": watch,
        "pack": full.map(|pack| pack.json()),
        "sharing": sharing.map(|pack| pack.json()),
        "duration_ms": packs.iter().find_map(|pack| pack.duration_ms),
        "demo_gone": false,
    })
}

/// Places of the packs that the row of `demo` shows: one of each kind, a good one
/// first. Every other pack gets its own row, so no file is missing from the list.
fn shown_packs(demo: &DemoEntry, packs: &[Pack]) -> Vec<usize> {
    let best = |sharing| {
        let all = packs.iter().enumerate();
        all.filter(|(_, pack)| pack.sharing == sharing && pack.is_from(demo))
            .min_by_key(|(_, pack)| pack.problem.is_some())
            .map(|(index, _)| index)
    };
    [false, true].into_iter().filter_map(best).collect()
}

/// True when a file holds a demo that is in no folder any more. A second copy has
/// no own demo in its row either, but its demo is still there.
fn demo_gone<'a>(pack: &Pack, mut demos: impl Iterator<Item = &'a DemoEntry>) -> bool {
    pack.problem.is_none() && pack.demo.is_some() && !demos.any(|demo| pack.is_from(demo))
}

/// Every row of the two folders, the newest first.
///
/// A demo in the output folder was cut there by a trim.
pub(super) fn rows(demo_dir: &Path, output_dir: &Path) -> Result<Vec<Value>, String> {
    let demos = demo_entries(demo_dir)?;
    let trimmed = if demo_dir == output_dir {
        Vec::new()
    } else {
        // The conversion creates a missing output folder.
        demo_entries(output_dir).unwrap_or_default()
    };
    let packs = packs(output_dir);
    let mut used = vec![false; packs.len()];
    let mut rows = Vec::with_capacity(demos.len());
    let all = demos.iter().map(|demo| (demo, false));
    for (demo, is_trimmed) in all.chain(trimmed.iter().map(|demo| (demo, true))) {
        // The demo folder wins a name that is in both; every action uses names.
        if is_trimmed && demos.iter().any(|other| other.name == demo.name) {
            continue;
        }
        let own = shown_packs(demo, &packs);
        for index in &own {
            used[*index] = true;
        }
        let own: Vec<&Pack> = own.iter().map(|index| &packs[*index]).collect();
        rows.push(row(Some((demo, is_trimmed)), &own));
    }
    let alone = packs.iter().zip(&used).filter(|(_, used)| !**used);
    rows.extend(alone.map(|(pack, _)| {
        let mut row = row(None, &[pack]);
        row["demo_gone"] = json!(demo_gone(pack, demos.iter().chain(&trimmed)));
        row
    }));
    rows.sort_by(|left, right| {
        let time = |row: &Value| row["mtime"].as_f64().unwrap_or(0.0);
        let id = |row: &Value| row["id"].as_str().map(str::to_lowercase);
        time(right)
            .partial_cmp(&time(left))
            .unwrap_or(Ordering::Equal)
            .then_with(|| id(left).cmp(&id(right)))
    });
    Ok(rows)
}

/// ID of the row that shows each file name.
pub(super) fn row_ids(rows: &[Value]) -> HashMap<String, String> {
    let names = |row: &Value| {
        let id = row["id"].as_str()?.to_owned();
        let files = [&row["demo"], &row["pack"]["name"], &row["sharing"]["name"]];
        let names = files.map(|name| name.as_str().map(str::to_owned));
        Some(
            names
                .into_iter()
                .flatten()
                .map(move |name| (name, id.clone())),
        )
    };
    rows.iter().filter_map(names).flatten().collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn demo(name: &str, size_bytes: u64) -> DemoEntry {
        DemoEntry {
            name: name.to_owned(),
            sort_key: name.to_lowercase(),
            mtime: Some(1.0),
            size_bytes,
        }
    }

    fn pack(name: &str, demo: Option<(&str, u64)>) -> Pack {
        Pack {
            name: name.to_owned(),
            stem: name.trim_end_matches(".rustpack").to_lowercase(),
            bytes: 10,
            mtime: Some(2.0),
            demo: demo.map(|(name, bytes)| (name.to_owned(), bytes)),
            sharing: demo.is_none(),
            playable: true,
            all_deaths: true,
            problem: None,
            duration_ms: Some(61_000),
        }
    }

    #[test]
    fn a_pack_belongs_to_the_demo_that_it_was_made_from() {
        let recorded = demo("Raid-1.dem", 100);
        assert!(pack("Raid-1.rustpack", Some(("Raid-1.dem", 100))).is_from(&recorded));
        assert!(
            !pack("Raid-1.rustpack", Some(("Raid-1.dem", 90))).is_from(&recorded),
            "a new demo with an old name"
        );
        assert!(pack("raid-1-replay.rustpack", None).is_from(&recorded));
        assert!(!pack("raid-10-replay.rustpack", None).is_from(&recorded));
    }

    #[test]
    fn a_row_shows_the_good_file_and_leaves_copies_to_their_own_rows() {
        let recorded = demo("a.dem", 100);
        let mut broken = pack("a.rustpack", Some(("a.dem", 100)));
        broken.problem = Some("cut off".to_owned());
        let good = pack("copy of a.rustpack", Some(("a.dem", 100)));
        let sharing = pack("a-replay.rustpack", None);
        let other = pack("b.rustpack", Some(("b.dem", 100)));
        assert_eq!(
            shown_packs(&recorded, &[other, broken, good, sharing]),
            [2, 3]
        );
    }

    #[test]
    fn only_a_file_whose_demo_is_nowhere_says_that_the_demo_is_gone() {
        let dir = tempfile::tempdir().expect("temp dir");
        let demo = dir.path().join("a.dem");
        std::fs::write(&demo, [0_u8; 100]).expect("demo");
        let gone = |pack: &Pack, demos: &[DemoEntry]| demo_gone(pack, demos.iter());
        let demos = demo_entries(dir.path()).expect("demos");
        let own = pack("a.rustpack", Some(("a.dem", 100)));
        assert!(!gone(&own, &demos), "the demo is there");
        assert!(gone(&own, &[]));
        assert!(
            !gone(&pack("a-replay.rustpack", None), &[]),
            "nothing to restore"
        );
    }

    #[test]
    fn a_row_tells_what_is_converted_and_what_plays() {
        let recorded = demo("a.dem", 100);
        let full = pack("a.rustpack", Some(("a.dem", 100)));
        let sharing = pack("a-replay.rustpack", None);
        let both = row(Some((&recorded, false)), &[&sharing, &full]);
        assert_eq!(both["id"], "a.dem");
        assert_eq!(both["pack"]["name"], "a.rustpack");
        assert_eq!(both["sharing"]["name"], "a-replay.rustpack");
        assert_eq!(both["watch"], "a.rustpack");
        let mut stored = full;
        stored.playable = false;
        let row_of_stored = row(Some((&recorded, true)), &[&stored]);
        assert_eq!(row_of_stored["watch"], "a.dem", "it has no replay inside");
        assert_eq!(row_of_stored["pack"]["outdated"], true);
        assert_eq!(both["pack"]["outdated"], false);
        assert_eq!(both["pack"]["mtime"], 2.0);
        assert_eq!(row_of_stored["trimmed"], true);
        let alone = row(None, &[&sharing]);
        assert_eq!(alone["id"], "a-replay.rustpack");
        assert_eq!(alone["demo"], Value::Null);
        assert_eq!(row(None, &[&stored])["watch"], Value::Null);
        let ids = row_ids(&[both, alone]);
        assert_eq!(ids["a.dem"], "a.dem");
        assert_eq!(ids["a.rustpack"], "a.dem");
        assert_eq!(ids.len(), 3);
    }

    #[test]
    fn a_copy_that_misses_something_never_takes_the_place_of_the_demo() {
        let recorded = demo("a.dem", 100);
        let sharing = pack("a-replay.rustpack", None);
        let shared = row(Some((&recorded, false)), &[&sharing]);
        assert_eq!(shared["watch"], "a.dem", "the copy has no voice chat");
        assert_eq!(row(None, &[&sharing])["watch"], "a-replay.rustpack");
        let mut old = pack("a.rustpack", Some(("a.dem", 100)));
        old.all_deaths = false;
        let converted = row(Some((&recorded, false)), &[&old, &sharing]);
        assert_eq!(converted["watch"], "a.dem", "the old file misses deaths");
        assert_eq!(converted["pack"]["incomplete"], true);
        assert_eq!(converted["pack"]["outdated"], false);
        assert_eq!(converted["sharing"]["incomplete"], false);
        assert_eq!(
            row(None, &[&old])["watch"],
            "a.rustpack",
            "nothing else is there"
        );
    }

    #[test]
    fn rows_come_from_both_folders_and_keep_broken_files() {
        let dir = tempfile::tempdir().expect("temp dir");
        let (demos, output) = (dir.path().join("demos"), dir.path().join("output"));
        assert!(rows(&demos, &output).is_err(), "no demo folder");
        for folder in [&demos, &output] {
            fs::create_dir(folder).expect("folder");
        }
        for file in [
            demos.join("a.dem"),
            output.join("a.dem"),
            output.join("b-trim.dem"),
            output.join("c.rustpack"),
        ] {
            fs::write(file, b"x").expect("file");
        }
        let mut found = rows(&demos, &output).expect("rows");
        found.sort_by_key(|row| row["id"].to_string());
        let ids: Vec<&str> = found.iter().filter_map(|row| row["id"].as_str()).collect();
        assert_eq!(ids, ["a.dem", "b-trim.dem", "c.rustpack"]);
        assert_eq!(found[0]["trimmed"], false);
        assert_eq!(found[1]["trimmed"], true);
        assert!(found[2]["pack"]["problem"].is_string());
        assert_eq!(rows(&demos, &demos).expect("one folder").len(), 1);
    }
}
