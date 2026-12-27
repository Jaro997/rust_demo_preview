//! Map lookup and the map status of each demo.
//!
//! The status check runs on its own thread, because the first look at a big
//! map folder reads every file once. It makes no network request.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, TryRecvError};

use demo_parser_assets::map::{MapLibrary, MapProof, MapSettings, MapSource, kept_maps, locate};
use demo_parser_core::demo::{Header, read_header};
use demo_parser_core::terrain::map_key;
use serde_json::{Value, json};

use crate::limits::above_limit;

/// Map lookup part of the launcher state.
pub(super) struct MapPanel {
    /// Folders with map files, in search order.
    folders: Vec<PathBuf>,
    /// Folder for downloaded maps and the folder index.
    cache_dir: PathBuf,
    /// Copy the maps of the game that a demo uses into the cache.
    keep_maps: bool,
    /// Status of one demo at a time from the check thread.
    results: Option<Receiver<(String, Value)>>,
    recheck: bool,
}

impl MapPanel {
    pub(super) fn new(cache_dir: &Path, folders: Vec<PathBuf>, keep_maps: bool) -> Self {
        Self {
            folders,
            cache_dir: cache_dir.to_path_buf(),
            keep_maps,
            results: None,
            recheck: false,
        }
    }

    pub(super) fn cache_dir(&self) -> &Path {
        &self.cache_dir
    }

    /// Folders with map files, in search order.
    pub(super) fn folders(&self) -> &[PathBuf] {
        &self.folders
    }

    pub(super) fn set_folders(&mut self, folders: Vec<PathBuf>) {
        self.folders = folders;
    }

    /// Every local place to look for a map, without a download.
    pub(super) fn lookup(&self) -> MapSettings {
        MapSettings {
            cache_dir: Some(self.cache_dir.clone()),
            maps_dirs: self.folders.clone(),
            detect_installs: true,
            keep_copies: self.keep_maps,
            ..MapSettings::default()
        }
    }

    pub(super) fn set_keep_maps(&mut self, keep: bool) {
        self.keep_maps = keep;
    }

    /// Folder and size of the kept maps, for the page.
    pub(super) fn kept_json(&self, note: &str) -> Value {
        let (count, bytes) = kept_maps(&self.cache_dir);
        json!({
            "keep": self.keep_maps,
            "folder": super::path_text(&self.cache_dir),
            "count": count,
            "bytes": bytes,
            "note": note,
        })
    }

    /// Look up the map of every demo on a new thread.
    ///
    /// A check that still runs stops at its next demo, because nobody
    /// receives its results any more.
    pub(super) fn check(&mut self, paths: Vec<(String, PathBuf)>) {
        self.results = None;
        let Some((_, first)) = paths.first() else {
            return;
        };
        // The demos of the demo folder come first. Its map folders fit all.
        let settings = self.lookup().for_demo(first);
        let (sender, receiver) = mpsc::channel();
        self.results = Some(receiver);
        std::thread::spawn(move || {
            let mut library = MapLibrary::open(&settings);
            for (name, path) in paths {
                let status = demo_status(&path, &settings, &mut library);
                if sender.send((name, status)).is_err() {
                    return;
                }
            }
        });
    }

    /// Check the maps again when the current run ends.
    pub(super) fn recheck_after_run(&mut self) {
        self.recheck = true;
    }

    /// True once after a run that asked for a new check.
    pub(super) fn take_recheck(&mut self) -> bool {
        std::mem::take(&mut self.recheck)
    }

    pub(super) fn is_checking(&self) -> bool {
        self.results.is_some()
    }

    /// Statuses that arrived since the last call, by demo name.
    pub(super) fn drain(&mut self) -> BTreeMap<String, Value> {
        let mut new = BTreeMap::new();
        while let Some(results) = &self.results {
            match results.try_recv() {
                Ok((name, status)) => {
                    new.insert(name, status);
                }
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => self.results = None,
            }
        }
        new
    }
}

/// Page status of one demo: state name, short text, and a longer explanation.
///
/// `path` is the map file when it is there. The other fields come from the header
/// of the demo.
fn demo_status(demo: &Path, settings: &MapSettings, library: &mut MapLibrary) -> Value {
    let header = match read_header(demo) {
        Ok(header) => header,
        Err(error) => {
            let message = error.to_string();
            let limit = above_limit(&message);
            return json!({
                "state": "error",
                "text": "Unreadable",
                "detail": limit.unwrap_or(&message),
                "limit": limit.is_some(),
            });
        }
    };
    let mut status = map_status(&header, settings, library);
    status["duration_ms"] = json!(header.duration_ms);
    status["level"] = json!(header.level);
    status["level_size"] = json!(header.level_size);
    status["level_seed"] = json!(header.level_seed);
    status["map_file"] = json!(header.level_url.as_deref().and_then(map_file_name));
    status["recorded_at"] = json!(header.recorded_unix());
    status["key"] = json!(map_key(&header));
    status
}

/// File name in the map address. Servers with an own map often name it after
/// themselves, and the demo names the server nowhere else.
fn map_file_name(url: &str) -> Option<&str> {
    let path = url.split(['?', '#']).next()?;
    path.rsplit('/').next().filter(|name| !name.is_empty())
}

/// Where the map of a demo is.
fn map_status(header: &Header, settings: &MapSettings, library: &mut MapLibrary) -> Value {
    let status = |state: &str, text: &str, detail: String| json!({ "state": state, "text": text, "detail": detail });
    match locate(header, settings, library) {
        Ok(Some(map)) => {
            let place = match map.source {
                MapSource::Cache => "In the map cache",
                MapSource::GameInstall => "In the Rust folder",
                MapSource::DemoFolder => "Beside the demos",
                _ => "In the maps folder",
            };
            let proof = match map.proof {
                MapProof::Checksum => "The checksum matches the demo.",
                MapProof::Name => "Matched by file name and world size.",
                _ => "The checksum could not be confirmed.",
            };
            let mut found = status("found", place, format!("{}\n{proof}", map.path.display()));
            found["path"] = json!(super::path_text(&map.path));
            found
        }
        Ok(None) => {
            let next = if header
                .level_url
                .as_deref()
                .is_some_and(|url| !url.is_empty())
            {
                ". Rust Demo Preview tries to download it. If that fails, it"
            } else {
                ", and the demo names no download. Rust Demo Preview"
            };
            status(
                "missing",
                "Not found",
                format!(
                    "The map of this demo is not on this PC{next} rebuilds the ground from the recording."
                ),
            )
        }
        Err(error) => status("error", "Unreadable", error.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_map_address_ends_with_the_file_name() {
        let name = map_file_name("https://files.example/a/vital.2x.eu.map?dl=1");
        assert_eq!(name, Some("vital.2x.eu.map"));
        assert_eq!(map_file_name(""), None);
    }

    #[test]
    fn every_demo_gets_a_status() {
        let dir = tempfile::tempdir().expect("temp dir");
        let demo = dir.path().join("a.dem");
        std::fs::write(&demo, b"x").expect("demo");
        let mut panel = MapPanel::new(&dir.path().join("cache"), Vec::new(), true);
        panel.check(vec![("a.dem".to_owned(), demo)]);
        let mut all = BTreeMap::new();
        while panel.is_checking() {
            all.extend(panel.drain());
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        assert_eq!(all["a.dem"]["state"], "error");
        assert_eq!(all["a.dem"]["text"], "Unreadable");
        assert_eq!(all["a.dem"]["limit"], false);
        panel.check(Vec::new());
        assert!(!panel.is_checking(), "an empty folder needs no check");
    }
}
