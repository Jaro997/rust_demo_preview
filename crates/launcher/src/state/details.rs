//! Details of each recording, read in the background.
//!
//! A child process with low priority decodes one demo at a time. It writes a
//! small file into the settings folder, so each demo is read once. Nothing runs
//! while a demo plays or a job of the person runs.

use std::collections::hash_map::DefaultHasher;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::ffi::OsString;
use std::fs;
use std::hash::{Hash as _, Hasher as _};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use base64::Engine as _;
use base64::prelude::BASE64_STANDARD;
use serde_json::{Value, json};

use crate::args::{cli_command, map_picture_args, summary_args};
use crate::jobs::{JobEvent, JobHandle, OutputFolder, spawn_quiet_job};

/// Part of the file name of the details. A new number reads all demos again.
const FORMAT: &str = "v2";
/// Details of the version before. They count only some of the deaths, so they are
/// shown without them until the demo is read again.
const OLD_FORMAT: &str = "v1";
/// Part of the file name of the map pictures.
const PICTURE_FORMAT: &str = "v1";
/// Files that the folder keeps before it drops those that no demo uses.
const MAX_FILES: usize = 500;

/// Starts the child for these arguments of the command line tool.
type Start = Box<dyn Fn(&[OsString]) -> Box<dyn JobHandle>>;

/// One demo or converted demo of the page.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Recording {
    id: String,
    path: PathBuf,
    /// Its file in the details folder.
    file: PathBuf,
    /// The file of the version before.
    old_file: PathBuf,
}

impl Recording {
    /// A recording with this file of details.
    #[cfg(test)]
    pub(crate) fn with_details(file: PathBuf) -> Self {
        Self {
            id: String::new(),
            path: PathBuf::new(),
            old_file: file.with_extension("old"),
            file,
        }
    }

    /// The details, or the old ones until the demo is read again.
    fn file_in_use(&self) -> &PathBuf {
        if self.file.is_file() {
            &self.file
        } else {
            &self.old_file
        }
    }

    /// Explosions and deaths over time. `None` when the demo was not read yet, or
    /// when the file does not hold the recorded demo.
    pub(crate) fn events(&self) -> Option<Value> {
        let read = |file: &Path| serde_json::from_slice(&fs::read(file).ok()?).ok();
        let details: Option<Value> = read(&self.file).or_else(|| old_details(&self.old_file));
        details?
            .get_mut("events")
            .map(Value::take)
            .filter(Value::is_object)
    }
}

/// Map file of a demo and its picture in the details folder.
#[derive(Debug, Clone, PartialEq, Eq)]
struct MapFile {
    path: PathBuf,
    picture: PathBuf,
}

/// The child that runs now.
struct Reading {
    /// Row that it works for.
    id: String,
    /// File that it writes.
    file: PathBuf,
    job: Box<dyn JobHandle>,
    /// Last error message of the child.
    error: Option<String>,
}

/// Details of every row, and the child that reads them.
pub(super) struct Details {
    dir: PathBuf,
    start: Start,
    recordings: Vec<Recording>,
    maps: HashMap<String, MapFile>,
    /// Row that the page shows in full. It comes first.
    selected: Option<String>,
    /// Files whose content the page has, or that cannot be made.
    sent: HashSet<PathBuf>,
    /// Files that cannot be made, until the program starts again.
    failed: HashMap<PathBuf, String>,
    reading: Option<Reading>,
}

/// Name for the details of a file, without the format. A changed file gets another
/// name.
fn details_name(path: &Path) -> Option<String> {
    let metadata = fs::metadata(path).ok()?;
    let modified = metadata.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
    let mut hash = DefaultHasher::new();
    path.to_string_lossy().to_lowercase().hash(&mut hash);
    metadata.len().hash(&mut hash);
    modified.as_nanos().hash(&mut hash);
    Some(format!("{:016x}.json", hash.finish()))
}

/// Details of the version before, without the numbers that are wrong there.
fn old_details(file: &Path) -> Option<Value> {
    let mut details: Value = serde_json::from_slice(&fs::read(file).ok()?).ok()?;
    if let Some(events) = details["events"].as_object_mut() {
        for wrong in ["deaths", "recorderDeaths", "deathTimeline"] {
            events.remove(wrong);
        }
    }
    Some(details)
}

impl Details {
    /// Details in a folder below `data_dir`, read by this program itself.
    pub(super) fn new(data_dir: &Path, project_dir: &Path) -> Self {
        let dir = data_dir.join("details");
        let (cwd, output) = (project_dir.to_path_buf(), dir.clone());
        let start = move |args: &[OsString]| {
            let exe = std::env::current_exe().unwrap_or_default();
            let folder = OutputFolder {
                path: output.clone(),
                nested: false,
            };
            spawn_quiet_job(&cli_command(&exe, args), &cwd, vec![folder])
        };
        Self::with_start(dir, Box::new(start))
    }

    fn with_start(dir: PathBuf, start: Start) -> Self {
        Self {
            dir,
            start,
            recordings: Vec::new(),
            maps: HashMap::new(),
            selected: None,
            sent: HashSet::new(),
            failed: HashMap::new(),
            reading: None,
        }
    }

    /// Take the rows of the page, as ID and file. They are read in this order.
    pub(super) fn set_files(&mut self, files: Vec<(String, PathBuf)>) {
        let recordings = files.into_iter().filter_map(|(id, path)| {
            let name = details_name(&path)?;
            let in_format = |format| self.dir.join(format!("{format}-{name}"));
            Some(Recording {
                id,
                path,
                file: in_format(FORMAT),
                old_file: in_format(OLD_FORMAT),
            })
        });
        self.recordings = recordings.collect();
        self.drop_unused();
    }

    /// The recording of a row.
    pub(super) fn recording(&self, id: &str) -> Option<&Recording> {
        self.recordings.iter().find(|row| row.id == id)
    }

    /// Send everything again, because the page is new.
    pub(super) fn send_again(&mut self) {
        self.sent.clear();
    }

    /// Take the map file of a row. `key` names the map.
    pub(super) fn set_map(&mut self, id: &str, key: &str, path: &str) {
        let map = MapFile {
            path: PathBuf::from(path),
            picture: self.dir.join(format!(
                "{PICTURE_FORMAT}-map-{}.png",
                key.get(..16).unwrap_or(key)
            )),
        };
        self.maps.insert(id.to_owned(), map);
    }

    /// Read this row next. A child that works for another row stops.
    pub(super) fn select(&mut self, id: &str) {
        self.selected = Some(id.to_owned());
        let next = self.next().map(|(row, ..)| row);
        if next.as_deref() == Some(id) && self.reading.as_ref().is_some_and(|child| child.id != id)
        {
            self.stop();
        }
    }

    /// Stop the child. Its demo is read again later.
    pub(super) fn stop(&mut self) {
        if let Some(mut child) = self.reading.take() {
            child.job.kill();
        }
    }

    /// Row, output file, and arguments of the next child.
    pub(super) fn next(&self) -> Option<(String, PathBuf, Vec<OsString>)> {
        let missing = |file: &Path| !self.failed.contains_key(file) && !file.is_file();
        let picture = |id: &str| {
            let map = self.maps.get(id).filter(|map| missing(&map.picture))?;
            let args = map_picture_args(&map.path, &map.picture);
            Some((id.to_owned(), map.picture.clone(), args))
        };
        let summary = |row: &Recording| {
            let args = summary_args(&row.path, &row.file);
            missing(&row.file).then(|| (row.id.clone(), row.file.clone(), args))
        };
        let selected = self
            .recordings
            .iter()
            .find(|row| Some(&row.id) == self.selected.as_ref());
        selected
            .and_then(|row| picture(&row.id).or_else(|| summary(row)))
            .or_else(|| self.recordings.iter().find_map(summary))
    }

    /// Finish the running child and start the next one. Nothing starts, and a
    /// running child stops, while `paused`.
    ///
    /// Returns the details that the page does not have yet, by row.
    pub(super) fn poll(&mut self, paused: bool) -> BTreeMap<String, Value> {
        if paused {
            self.stop();
        }
        if let Some(child) = &mut self.reading {
            for event in child.job.drain_events() {
                if let JobEvent::Error { message, .. } = event {
                    child.error = Some(message);
                }
            }
            if child.job.is_done() {
                // A child that left no file fails the same way again.
                if !child.file.is_file() {
                    let reason = child.error.take();
                    let reason = reason.unwrap_or_else(|| "The demo cannot be read.".to_owned());
                    self.failed.insert(child.file.clone(), reason);
                }
                self.reading = None;
            }
        }
        if !paused
            && self.reading.is_none()
            && fs::create_dir_all(&self.dir).is_ok()
            && let Some((id, file, args)) = self.next()
        {
            self.reading = Some(Reading {
                id,
                file,
                job: (self.start)(&args),
                error: None,
            });
        }
        self.take_new()
    }

    fn take_new(&mut self) -> BTreeMap<String, Value> {
        let mut new = BTreeMap::new();
        for row in &self.recordings {
            if self.sent.contains(&row.file) {
                continue;
            }
            let details = if let Ok(text) = fs::read(&row.file) {
                // A damaged file is as good as none.
                let Ok(details) = serde_json::from_slice(&text) else {
                    let _ = fs::remove_file(&row.file);
                    continue;
                };
                details
            } else {
                // The old details stay on the page until the new ones are there, and
                // the row still counts as one that is left.
                if !self.sent.contains(&row.old_file)
                    && let Some(details) = old_details(&row.old_file)
                {
                    self.sent.insert(row.old_file.clone());
                    new.insert(row.id.clone(), details);
                }
                let Some(reason) = self.failed.get(&row.file) else {
                    continue;
                };
                if self.sent.contains(&row.old_file) {
                    self.sent.insert(row.file.clone());
                    continue;
                }
                json!({ "error": reason })
            };
            self.sent.insert(row.file.clone());
            new.insert(row.id.clone(), details);
        }
        new
    }

    /// What the reader does, for the page.
    pub(super) fn status(&self, paused: bool) -> Value {
        let left = self.recordings.iter();
        let left = left.filter(|row| !self.sent.contains(&row.file)).count();
        json!({
            "reading": self.reading.as_ref().map(|child| &child.id),
            "left": left,
            "paused": paused,
        })
    }

    /// Map picture of a row as an image address, when it is drawn.
    pub(super) fn picture(&self, id: &str) -> Option<String> {
        let png = fs::read(&self.maps.get(id)?.picture).ok()?;
        Some(format!(
            "data:image/png;base64,{}",
            BASE64_STANDARD.encode(png)
        ))
    }

    /// Delete old files when there are many.
    fn drop_unused(&self) {
        let files = fs::read_dir(&self.dir).into_iter().flatten().flatten();
        let files: Vec<PathBuf> = files.map(|entry| entry.path()).collect();
        if files.len() <= MAX_FILES {
            return;
        }
        let used = self.recordings.iter().map(Recording::file_in_use);
        let used: HashSet<&PathBuf> = used.collect();
        for file in files.iter().filter(|file| !used.contains(file)) {
            // A file that stays costs a few kilobytes.
            let _ = fs::remove_file(file);
        }
    }
}

impl Drop for Details {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;
    use std::rc::Rc;

    use super::*;

    /// A child that ends when the test says so.
    struct Child {
        done: Rc<RefCell<bool>>,
        killed: Rc<RefCell<u32>>,
    }

    impl JobHandle for Child {
        fn drain_events(&mut self) -> Vec<JobEvent> {
            Vec::new()
        }

        fn is_done(&mut self) -> bool {
            *self.done.borrow()
        }

        fn exit_code(&mut self) -> Option<i32> {
            Some(0)
        }

        fn kill(&mut self) {
            *self.killed.borrow_mut() += 1;
        }
    }

    struct Setup {
        dir: tempfile::TempDir,
        details: Details,
        done: Rc<RefCell<bool>>,
        killed: Rc<RefCell<u32>>,
        /// Input file name of each child.
        started: Rc<RefCell<Vec<String>>>,
    }

    fn setup() -> Setup {
        let dir = tempfile::tempdir().expect("temp dir");
        let (done, killed) = (Rc::new(RefCell::new(false)), Rc::new(RefCell::new(0)));
        let started = Rc::new(RefCell::new(Vec::new()));
        let (child_done, child_killed) = (Rc::clone(&done), Rc::clone(&killed));
        let names = Rc::clone(&started);
        let start = move |args: &[OsString]| -> Box<dyn JobHandle> {
            let input = Path::new(&args[1]).file_name().expect("input");
            names
                .borrow_mut()
                .push(input.to_string_lossy().into_owned());
            Box::new(Child {
                done: Rc::clone(&child_done),
                killed: Rc::clone(&child_killed),
            })
        };
        let mut details = Details::with_start(dir.path().join("details"), Box::new(start));
        let files = ["a.dem", "b.dem"].map(|name| {
            let path = dir.path().join(name);
            fs::write(&path, b"x").expect("demo");
            (name.to_owned(), path)
        });
        details.set_files(files.to_vec());
        Setup {
            dir,
            details,
            done,
            killed,
            started,
        }
    }

    #[test]
    fn explosions_come_from_the_newest_details() {
        let test = setup();
        let recording = test.details.recording("a.dem").expect("row");
        assert!(test.details.recording("other.dem").is_none());
        assert_eq!(recording.events(), None, "not read yet");
        fs::create_dir_all(&test.details.dir).expect("folder");
        let details = br#"{"events":{"stepMs":10000,"raidTimeline":[1,2],"deaths":1}}"#;
        fs::write(&recording.old_file, details).expect("old details");
        let old = json!({ "stepMs": 10_000, "raidTimeline": [1, 2] });
        assert_eq!(recording.events(), Some(old), "the old deaths are wrong");
        fs::write(&recording.file, details).expect("details");
        assert_eq!(recording.events().expect("events")["deaths"], 1);
        fs::write(&recording.file, br#"{"events":null}"#).expect("details");
        assert_eq!(recording.events(), None, "a file without the demo");
    }

    #[test]
    fn demos_are_read_one_at_a_time_and_only_once() {
        let mut test = setup();
        assert!(test.details.poll(false).is_empty());
        assert!(test.details.poll(false).is_empty());
        assert_eq!(*test.started.borrow(), ["a.dem"]);
        assert_eq!(test.details.status(false)["reading"], "a.dem");
        let file = test.details.recordings[0].file.clone();
        fs::write(&file, br#"{"players":3}"#).expect("details");
        *test.done.borrow_mut() = true;
        assert_eq!(test.details.poll(false)["a.dem"]["players"], 3);
        assert_eq!(*test.started.borrow(), ["a.dem", "b.dem"]);
        // The second child leaves no file, so its demo is not tried again.
        assert!(test.details.poll(false)["b.dem"]["error"].is_string());
        assert!(test.details.poll(false).is_empty());
        assert_eq!(test.started.borrow().len(), 2);
        assert_eq!(test.details.status(false)["left"], 0);
        // A new page gets everything again without a new child.
        test.details.send_again();
        assert_eq!(test.details.poll(false).len(), 2);
        assert_eq!(test.started.borrow().len(), 2);
    }

    #[test]
    fn old_details_show_without_deaths_until_the_demo_is_read_again() {
        let mut test = setup();
        let old = br#"{"players":3,"events":{"deaths":1,"recorderDeaths":1,"deathTimeline":[1],"raidTimeline":[7]}}"#;
        fs::create_dir_all(&test.details.dir).expect("folder");
        for row in &test.details.recordings {
            let name = row.old_file.file_name().expect("name").to_string_lossy();
            assert!(name.starts_with("v1-"), "{name}");
            fs::write(&row.old_file, old).expect("old details");
        }
        let shown = test.details.poll(false);
        assert_eq!(
            shown["a.dem"],
            json!({ "players": 3, "events": { "raidTimeline": [7] } })
        );
        assert_eq!(test.details.status(false)["left"], 2, "both are read again");
        assert!(test.details.poll(false).is_empty(), "sent once");
        assert_eq!(*test.started.borrow(), ["a.dem"]);
        let file = test.details.recordings[0].file.clone();
        fs::write(&file, br#"{"events":{"deaths":4}}"#).expect("new details");
        *test.done.borrow_mut() = true;
        assert_eq!(test.details.poll(false)["a.dem"]["events"]["deaths"], 4);
        // The second child leaves no file. An error would take the old details away.
        assert!(test.details.poll(false).is_empty());
        assert_eq!(test.details.status(false)["left"], 0);
        // The pictures of the maps stay as they are.
        test.details
            .set_map("a.dem", "0123456789abcdef0123", "a.map");
        let picture = &test.details.maps["a.dem"].picture;
        assert!(picture.ends_with("v1-map-0123456789abcdef.png"));
    }

    #[test]
    fn the_reader_stops_while_something_else_runs() {
        let mut test = setup();
        test.details.poll(false);
        test.details.poll(true);
        assert_eq!(*test.killed.borrow(), 1);
        test.details.poll(true);
        assert_eq!(test.started.borrow().len(), 1, "nothing starts in a pause");
        test.details.poll(false);
        assert_eq!(*test.started.borrow(), ["a.dem", "a.dem"]);
    }

    #[test]
    fn the_selected_row_comes_first_with_its_map() {
        let mut test = setup();
        test.details.poll(false);
        let map = test.dir.path().join("island.map");
        test.details
            .set_map("b.dem", "0123456789abcdef0123", &map.to_string_lossy());
        test.details.select("b.dem");
        assert_eq!(*test.killed.borrow(), 1, "the other demo waits");
        test.details.poll(false);
        assert_eq!(*test.started.borrow(), ["a.dem", "island.map"]);
        assert_eq!(test.details.picture("b.dem"), None);
        let picture = test.details.maps["b.dem"].picture.clone();
        fs::write(&picture, b"png").expect("picture");
        *test.done.borrow_mut() = true;
        test.details.poll(false);
        assert_eq!(
            test.started.borrow().last().map(String::as_str),
            Some("b.dem")
        );
        let shown = test.details.picture("b.dem").expect("picture");
        assert_eq!(shown, "data:image/png;base64,cG5n");
    }

    #[test]
    fn a_changed_demo_gets_new_details() {
        let dir = tempfile::tempdir().expect("temp dir");
        let demo = dir.path().join("a.dem");
        fs::write(&demo, b"x").expect("demo");
        let first = details_name(&demo);
        assert!(first.is_some());
        assert_eq!(first, details_name(&demo));
        fs::write(&demo, b"xy").expect("longer demo");
        assert_ne!(first, details_name(&demo));
        assert_eq!(details_name(&dir.path().join("missing.dem")), None);
    }
}
