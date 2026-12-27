//! Viewer server control, viewer status, and the viewer log buffer.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant, SystemTime};

use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use serde_json::Value;

use crate::limits::DEFAULT_VIEWER_PORT;
use crate::rpc::failure;
use crate::viewer_server::{ViewerLog, ViewerServer};

use super::{BoundedLog, LauncherState, watchable_name};

/// Ports that the viewer tries first. The same address keeps the settings of the
/// viewer page.
const VIEWER_PORTS: std::ops::Range<u16> = DEFAULT_VIEWER_PORT..DEFAULT_VIEWER_PORT + 10;

/// How long a page in the browser counts as watched. Nobody can tell when it is
/// closed, and no demo is longer.
const BROWSER_WATCH: Duration = Duration::from_mins(45);

/// Shown when no source of models is there.
const NO_MODELS: &str =
    "The viewer needs models. Choose your Rust folder in Settings, or download the models there.";

/// Pages of the running viewer server.
#[derive(Debug, Default)]
pub(super) struct ViewerPages {
    /// The viewer window is open.
    pub(super) window: bool,
    /// A page was opened in the browser. Nobody can tell when it is closed.
    pub(super) browser: bool,
    /// Time when the browser opened the last page.
    browser_since: Option<Instant>,
    /// File that the viewer window got last.
    file: Option<FileState>,
}

/// One state of a file. The game can write a new demo with an old name.
#[derive(Debug, Clone, PartialEq, Eq)]
struct FileState {
    path: PathBuf,
    bytes: u64,
    modified: Option<SystemTime>,
}

impl FileState {
    fn of(path: &Path) -> Option<Self> {
        let metadata = std::fs::metadata(path).ok()?;
        Some(Self {
            path: path.to_path_buf(),
            bytes: metadata.len(),
            modified: metadata.modified().ok(),
        })
    }
}

/// The page that the viewer shall show.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct WatchTarget {
    /// File name of the demo or converted demo.
    pub(crate) name: String,
    /// Time where the demo starts to play, in milliseconds. Without one it starts at
    /// the beginning, and a demo that is open already plays on.
    pub(crate) start_ms: Option<u64>,
    /// The viewer window got this very file last.
    pub(crate) again: bool,
    /// Viewer page that plays it.
    pub(crate) url: String,
    /// Open the page in the default browser.
    pub(crate) in_browser: bool,
    /// Something that the person did not choose, such as another port.
    pub(crate) note: Option<String>,
}

impl LauncherState {
    /// Start the viewer server unless it runs. Returns a note when the chosen port
    /// was not free.
    fn start_viewer(&mut self) -> Result<Option<String>, String> {
        if self.viewer_running() {
            return Ok(None);
        }
        if !self.viewer_index().is_file() {
            return Err(
                "The viewer files are missing. Extract the whole ZIP file again.".to_owned(),
            );
        }
        self.drain_assets();
        if self.fetch_active {
            return Err("Wait until the models are downloaded.".to_owned());
        }
        if self.folders.model_source().is_none() {
            match self.assets_ok {
                Some(true) => {}
                None => return Err("Checking the models. Try again in a moment.".to_owned()),
                Some(false) => return Err(NO_MODELS.to_owned()),
            }
        }
        let mut last = None;
        // The page offers the port only together with the browser.
        let chosen = self.folders.viewer_port();
        let chosen = chosen.filter(|_| self.folders.viewer_in_browser());
        // Another program can hold a port. Zero takes any free one.
        for port in chosen.into_iter().chain(VIEWER_PORTS).chain([0]) {
            let logs = std::sync::Arc::clone(&self.viewer_logs);
            let log = ViewerLog::new(move |line| push_viewer_log(&logs, line));
            let mut server = ViewerServer::new(
                self.viewer_paths.public.clone(),
                self.viewer_paths.dist.clone(),
                port,
                log,
                std::sync::Arc::clone(&self.live),
            )
            .with_local(std::sync::Arc::clone(&self.local));
            match server.start() {
                Ok(()) => {
                    self.viewer = Some(server);
                    let taken = chosen.filter(|chosen| *chosen != port);
                    return Ok(taken.map(|taken| {
                        format!("Port {taken} could not be used. The viewer took a free one.")
                    }));
                }
                Err(error) => last = Some(error),
            }
        }
        let reason = last.map_or_else(String::new, |error| format!(": {error}"));
        Err(format!("Cannot start the viewer{reason}."))
    }

    /// Prepare the viewer for one demo or converted demo, from `start_ms` on.
    pub(crate) fn watch_demo(
        &mut self,
        name: &str,
        start_ms: Option<u64>,
    ) -> Result<WatchTarget, Value> {
        let Some(path) = self.find_file(name) else {
            return Err(failure(format!("File not found: {name}.")));
        };
        let target = self.prepare_viewer(name, &path, start_ms)?;
        self.live.set_opened(None);
        Ok(target)
    }

    /// Prepare the viewer for a file of any folder, which a person has chosen.
    pub(crate) fn open_file(&mut self, path: &Path) -> Result<WatchTarget, Value> {
        let Some(name) = watchable_name(path) else {
            return Err(failure("Only .dem and .rustpack files can be opened."));
        };
        let same = |known: &PathBuf| {
            let real = |path: &Path| std::fs::canonicalize(path).ok();
            real(known).is_some_and(|known| real(path) == Some(known))
        };
        // A demo of the list keeps its place and its details.
        if self.find_file(name).as_ref().is_some_and(same) {
            return self.watch_demo(name, None);
        }
        if !path.is_file() {
            return Err(failure(format!("File not found: {name}.")));
        }
        let target = self.prepare_viewer(name, path, None)?;
        self.live.set_opened(Some(path.to_path_buf()));
        Ok(target)
    }

    /// Start the viewer server and make the page address of a file.
    fn prepare_viewer(
        &mut self,
        name: &str,
        path: &Path,
        start_ms: Option<u64>,
    ) -> Result<WatchTarget, Value> {
        let note = self.start_viewer().map_err(failure)?;
        self.details.stop();
        let in_browser = self.folders.viewer_in_browser();
        self.viewer_pages.browser |= in_browser;
        let mut again = false;
        if in_browser {
            self.viewer_pages.browser_since = Some(Instant::now());
        } else {
            let file = FileState::of(path);
            again = self.viewer_pages.window && file == self.viewer_pages.file;
            self.viewer_pages.file = file;
        }
        let root = self.viewer.as_ref().map(ViewerServer::url);
        let page = utf8_percent_encode(name, NON_ALPHANUMERIC);
        let mut url = format!("{}?demo={page}", root.unwrap_or_default());
        if let Some(start_ms) = start_ms.filter(|start_ms| *start_ms > 0) {
            url = format!("{url}&start={start_ms}");
        }
        Ok(WatchTarget {
            name: name.to_owned(),
            start_ms,
            again,
            url,
            in_browser,
            note,
        })
    }

    /// True while the viewer server runs.
    pub(crate) fn viewer_running(&self) -> bool {
        self.viewer.as_ref().is_some_and(ViewerServer::is_running)
    }

    /// True while a demo is probably watched.
    pub(super) fn is_watching(&self) -> bool {
        let pages = &self.viewer_pages;
        let recent = |since: Instant| since.elapsed() < BROWSER_WATCH;
        pages.window || (pages.browser && pages.browser_since.is_some_and(recent))
    }

    /// True while the viewer window has a server.
    pub(crate) fn viewer_window_open(&self) -> bool {
        self.viewer_pages.window
    }

    /// Record that the viewer window opened.
    pub(crate) fn viewer_window_opened(&mut self) {
        self.viewer_pages.window = true;
    }

    /// Stop the viewer server after its window closed. A page in the browser keeps
    /// it; nobody can tell when that page is gone.
    pub(crate) fn viewer_window_closed(&mut self) {
        self.viewer_pages.window = false;
        if !self.viewer_pages.browser {
            self.stop_viewer();
        }
    }

    pub(super) fn stop_viewer(&mut self) {
        self.viewer_pages.browser = false;
        if let Some(mut server) = self.viewer.take() {
            server.stop();
        }
    }

    /// New viewer log lines since the last call.
    pub(super) fn take_viewer_logs(&mut self) -> Vec<String> {
        let mut logs = self
            .viewer_logs
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        logs.take_new()
    }

    /// Built viewer entry file.
    pub(super) fn viewer_index(&self) -> PathBuf {
        self.viewer_paths.dist.join("index.html")
    }
}

/// Append one line to the viewer log.
pub(super) fn push_viewer_log(logs: &Mutex<BoundedLog>, line: String) {
    match logs.lock() {
        Ok(mut guard) => guard.push(line),
        Err(poisoned) => poisoned.into_inner().push(line),
    }
}

#[cfg(test)]
mod tests {
    use super::{LauncherState, NO_MODELS};

    fn state_with_viewer() -> (tempfile::TempDir, LauncherState) {
        let dir = tempfile::tempdir().expect("temp dir");
        let index = dir
            .path()
            .join("demo_viewer")
            .join("dist")
            .join("index.html");
        std::fs::create_dir_all(index.parent().expect("dist folder")).expect("dist folder");
        std::fs::write(&index, b"<html></html>").expect("index");
        let state = LauncherState::new(dir.path(), &dir.path().join("data"), &[]);
        std::fs::write(state.demo_dir.join("a.dem"), b"x").expect("demo");
        (dir, state)
    }

    #[test]
    fn watch_needs_a_file_and_models() {
        let (_dir, mut state) = state_with_viewer();
        for name in ["../a.dem", "missing.dem"] {
            let error = state.watch_demo(name, None).expect_err("no file");
            assert_eq!(error["error"], format!("File not found: {name}."));
        }
        state.assets_rx = None;
        let mut error = |fetching, ok| {
            state.fetch_active = fetching;
            state.assets_ok = ok;
            let error = state.watch_demo("a.dem", None).expect_err("not ready");
            error["error"].as_str().expect("text").to_owned()
        };
        assert!(error(true, None).starts_with("Wait until"));
        assert!(error(false, None).starts_with("Checking"));
        assert_eq!(error(false, Some(false)), NO_MODELS);
        assert!(!state.viewer_running());
    }

    #[test]
    fn the_viewer_takes_another_port_when_one_is_used() {
        let (_dir, mut state) = state_with_viewer();
        std::fs::write(state.demo_dir.join("a b.dem"), b"x").expect("demo");
        state.assets_rx = None;
        state.assets_ok = Some(true);
        let (_other_dir, mut other) = state_with_viewer();
        std::fs::write(other.demo_dir.join("a b.dem"), b"x").expect("demo");
        other.assets_rx = None;
        other.assets_ok = Some(true);
        let first = state.watch_demo("a b.dem", None).expect("first");
        let second = other.watch_demo("a b.dem", None).expect("second");
        assert!(first.url.ends_with("/?demo=a%20b%2Edem"), "{}", first.url);
        assert_ne!(first.url, second.url);
        assert!(!first.in_browser);
        assert_eq!(state.watch_demo("a b.dem", None).expect("again"), first);
        let raid = state
            .watch_demo("a b.dem", Some(90_000))
            .expect("at a raid");
        assert_eq!(raid.url, format!("{}&start=90000", first.url));
        state.viewer_window_opened();
        state.viewer_window_closed();
        assert!(!state.viewer_running());
    }

    #[test]
    fn the_viewer_plays_on_only_with_the_same_file() {
        let (_dir, mut state) = state_with_viewer();
        state.assets_rx = None;
        state.assets_ok = Some(true);
        let demo = state.demo_dir.join("a.dem");
        std::fs::write(state.demo_dir.join("b.dem"), b"x").expect("demo");
        let mut again = |name: &str, open: bool| {
            if open {
                state.viewer_window_opened();
            }
            state.watch_demo(name, None).expect("target").again
        };
        assert!(!again("a.dem", false), "no window yet");
        assert!(again("a.dem", true));
        assert!(!again("b.dem", true));
        assert!(!again("a.dem", true));
        std::fs::write(&demo, b"a new recording").expect("demo");
        assert!(!again("a.dem", true), "the game wrote it again");
        assert!(again("a.dem", true));
        state.viewer_window_closed();
        let target = state.watch_demo("a.dem", None).expect("target");
        assert!(!target.again, "a new window loads everything");
        state.stop_viewer();
    }

    #[test]
    fn a_file_of_any_folder_wins_until_the_next_watch() {
        let (dir, mut state) = state_with_viewer();
        state.assets_rx = None;
        state.assets_ok = Some(true);
        state.list_files();
        let other = dir.path().join("elsewhere").join("a.dem");
        let error = state.open_file(&other).expect_err("no file");
        assert_eq!(error["error"], "File not found: a.dem.");
        std::fs::create_dir(other.parent().expect("folder")).expect("folder");
        std::fs::write(&other, b"other").expect("demo");
        state
            .watch_demo("a.dem", None)
            .expect("the demo of the list");
        state.viewer_window_opened();
        let target = state.open_file(&other).expect("the chosen file");
        assert_eq!(target.name, "a.dem");
        assert!(!target.again, "another file with the same name");
        assert!(target.url.ends_with("/?demo=a%2Edem"), "{}", target.url);
        assert!(state.live.is_opened("a.dem"));
        state.set_place("a.dem", 60_000);
        assert_eq!(
            state.watched.take_new().len(),
            0,
            "not the demo of the list"
        );
        assert!(state.open_file(&other).expect("once more").again);
        state
            .watch_demo("a.dem", None)
            .expect("the demo of the list");
        assert!(!state.live.is_opened("a.dem"));
        state.open_file(&other).expect("the chosen file");
        let own = state.demo_dir.join(".").join("a.dem");
        state.open_file(&own).expect("a demo of the list");
        assert!(!state.live.is_opened("a.dem"), "it is in the list");
        for wrong in ["notes.txt", "old.rustreplay", "folder"] {
            let error = state.open_file(&dir.path().join(wrong));
            let error = error.expect_err("another kind of file");
            assert_eq!(
                error["error"],
                "Only .dem and .rustpack files can be opened."
            );
        }
        state.stop_viewer();
    }

    #[test]
    fn a_page_in_the_browser_keeps_the_server_after_the_window_closed() {
        let (_dir, mut state) = state_with_viewer();
        state.assets_rx = None;
        state.assets_ok = Some(true);
        assert!(!state.watch_demo("a.dem", None).expect("window").in_browser);
        state.viewer_window_opened();
        state.set_viewer_in_browser(true);
        assert!(state.watch_demo("a.dem", None).expect("browser").in_browser);
        // The setting can change back while the page is still open.
        state.set_viewer_in_browser(false);
        state.viewer_window_closed();
        assert!(state.viewer_running());
        state.stop_viewer();
        assert!(!state.viewer_running());
    }

    #[test]
    fn a_chosen_port_is_used_in_the_browser_and_a_taken_one_is_reported() {
        let (_dir, mut state) = state_with_viewer();
        state.assets_rx = None;
        state.assets_ok = Some(true);
        let taken = std::net::TcpListener::bind(("127.0.0.1", 0)).expect("a port");
        let port = taken.local_addr().expect("address").port();
        state.set_viewer_port(Some(port));
        assert_eq!(state.watch_demo("a.dem", None).expect("window").note, None);
        state.stop_viewer();
        state.set_viewer_in_browser(true);
        let target = state.watch_demo("a.dem", None).expect("another port");
        assert!(target.note.expect("a note").contains(&port.to_string()));
        state.stop_viewer();
        drop(taken);
        let target = state.watch_demo("a.dem", None).expect("the chosen port");
        assert_eq!(target.note, None);
        assert!(target.url.contains(&format!(":{port}/")), "{}", target.url);
    }
}
