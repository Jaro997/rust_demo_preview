//! Launcher backend state and operations.
//!
//! `LauncherState` owns the run, the asset fetch job, viewer logs, and
//! the viewer server. Methods that answer the page return the reply object
//! that the frontend consumes; `shutdown` and `browse_start_dir` are native
//! calls. `task_log` returns the buffered lines for the `get_task_log` page
//! request.

mod assets;
mod demos;
mod details;
mod folders;
mod library;
mod maps;
mod packs;
mod viewer;
mod viewer_store;
mod watched;

use std::collections::{HashMap, HashSet};
use std::fs;
use std::os::windows::process::CommandExt as _;
use std::path::{Path, PathBuf};
use std::sync::mpsc::Receiver;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use demo_parser_assets::{LocalSource, RustFolder};
use serde_json::{Value, json};

use demo_parser_core::demo::read_header;
use demo_parser_core::trim::{default_trim_output, trim_window};

use crate::args::{TrimWindow, cli_command, fetch_args, validate_trim_timestamps};
use crate::jobs::{DemoTask, ExportRun, JobHandle, OutputFolder, PerTaskJob, TaskKind, spawn_job};
use crate::limits::MAX_DEMOS;
use crate::live::LiveSessions;
use crate::paths::{ViewerPaths, absolute_path, extract_output_path};
use crate::rpc::{cancelled, failure};
use crate::viewer_server::ViewerServer;
use crate::wire::{ExtractKind, FolderKind, TrimStyle};

use self::assets::cache_file;
pub(crate) use self::demos::{WATCHABLE, find_demo, scan_demos, watchable_name};
use self::details::Details;
pub(crate) use self::details::Recording;
use self::folders::{Folders, default_output_dir};
use self::maps::MapPanel;
use self::viewer::ViewerPages;
pub(crate) use self::viewer::WatchTarget;
use self::viewer_store::ViewerStore;
use self::watched::Watched;

/// Lines a log keeps before it drops the oldest.
const MAX_LOG_LINES: usize = 4000;

/// Lines that remain after a log drops the oldest.
const LOG_KEEP_LINES: usize = 2000;

/// Largest total text that one log keeps.
const MAX_LOG_BYTES: usize = 1 << 20;

/// Bounded log buffer with an optional read cursor.
pub(crate) struct BoundedLog {
    lines: Vec<String>,
    bytes: usize,
    /// Read position of a log that the page drains.
    cursor: Option<usize>,
}

impl BoundedLog {
    /// Empty log without a read cursor.
    pub(crate) fn new() -> Self {
        Self {
            lines: Vec::new(),
            bytes: 0,
            cursor: None,
        }
    }

    /// Empty log that the page drains from a cursor.
    pub(crate) fn with_cursor() -> Self {
        Self {
            lines: Vec::new(),
            bytes: 0,
            cursor: Some(0),
        }
    }

    /// Append one line and drop the oldest when a limit is reached.
    pub(crate) fn push(&mut self, line: String) {
        if self.lines.len() >= MAX_LOG_LINES {
            self.drop_oldest(self.lines.len() - LOG_KEEP_LINES);
        }
        self.bytes = self.bytes.saturating_add(line.len());
        self.lines.push(line);
        while self.bytes > MAX_LOG_BYTES && self.lines.len() > 1 {
            self.drop_oldest(1);
        }
    }

    /// Lines that arrived since the last call. Empty without a cursor.
    pub(crate) fn take_new(&mut self) -> Vec<String> {
        let Some(cursor) = &mut self.cursor else {
            return Vec::new();
        };
        let new_lines = self
            .lines
            .get(*cursor..)
            .map_or_else(Vec::new, <[String]>::to_vec);
        *cursor = self.lines.len();
        new_lines
    }

    /// All buffered lines.
    pub(crate) fn lines(&self) -> &[String] {
        &self.lines
    }

    /// Drop the oldest `count` lines and move the cursor back.
    fn drop_oldest(&mut self, count: usize) {
        let count = count.min(self.lines.len());
        for line in self.lines.drain(..count) {
            self.bytes = self.bytes.saturating_sub(line.len());
        }
        if let Some(cursor) = &mut self.cursor {
            *cursor = cursor.saturating_sub(count);
        }
    }
}

impl Default for BoundedLog {
    fn default() -> Self {
        Self::new()
    }
}

/// Backend state for one launcher window.
pub(crate) struct LauncherState {
    project_dir: PathBuf,
    /// Folder of the saved settings.
    data_dir: PathBuf,
    demo_dir: PathBuf,
    output_dir: PathBuf,
    /// Rust folder and the folders that replace parts of it.
    folders: Folders,
    /// Models of the Rust folder, for the viewer server.
    local: Arc<LocalSource>,
    /// Map lookup and the map status of each demo.
    maps: MapPanel,
    /// Details of each recording, read in the background.
    details: Details,
    /// Row of every file name: the demo and its converted files.
    row_ids: HashMap<String, String>,
    /// Where the person was in each demo.
    watched: Watched,
    /// Copies of what the viewer page remembers.
    viewer_store: ViewerStore,
    viewer_paths: ViewerPaths,
    cache_file: PathBuf,
    run: Option<ExportRun>,
    fetch_job: Option<Box<dyn JobHandle>>,
    fetch_active: bool,
    fetch_failed: bool,
    fetch_progress: f64,
    viewer: Option<ViewerServer>,
    /// Demos that the viewer plays without an export.
    live: Arc<LiveSessions>,
    viewer_logs: Arc<Mutex<BoundedLog>>,
    /// Who uses the viewer server.
    viewer_pages: ViewerPages,
    task_logs: HashMap<String, BoundedLog>,
    assets_ok: Option<bool>,
    assets_status_text: String,
    assets_rx: Option<Receiver<Option<String>>>,
}

impl LauncherState {
    /// Build state for `project_dir` with real child processes.
    ///
    /// `data_dir` receives the asset check cache and the saved settings.
    /// `clients` are the installed Rust clients, the best one first.
    pub(crate) fn new(project_dir: &Path, data_dir: &Path, clients: &[RustFolder]) -> Self {
        let project_dir = absolute_path(project_dir);
        // A missing folder only means no demos; each write reports its own error.
        let _ = fs::create_dir_all(project_dir.join("demos"));
        let folders = Folders::new(&project_dir, data_dir, clients);
        let output_dir = folders
            .output_dir()
            .unwrap_or_else(|| default_output_dir(&project_dir, data_dir, clients));
        let demo_dir = folders.demo_dir();
        let maps = MapPanel::new(
            &project_dir.join("maps"),
            folders.maps_dirs(),
            folders.keeps_maps(),
        );
        let live = LiveSessions::new(demo_dir.clone(), maps.lookup());
        live.set_pack_dir(&output_dir);
        let local = LocalSource::default();
        local.set_root(folders.model_source().map(Path::to_path_buf));
        let mut state = Self {
            folders,
            local: Arc::new(local),
            maps,
            details: Details::new(data_dir, &project_dir),
            row_ids: HashMap::new(),
            watched: Watched::new(data_dir),
            viewer_store: ViewerStore::new(data_dir),
            viewer_paths: ViewerPaths::new(&project_dir),
            cache_file: cache_file(data_dir),
            data_dir: data_dir.to_path_buf(),
            project_dir,
            demo_dir,
            output_dir,
            run: None,
            fetch_job: None,
            fetch_active: false,
            fetch_failed: false,
            fetch_progress: 0.0,
            viewer: None,
            live: Arc::new(live),
            viewer_logs: Arc::new(Mutex::new(BoundedLog::with_cursor())),
            viewer_pages: ViewerPages::default(),
            task_logs: HashMap::new(),
            assets_ok: None,
            assets_status_text: String::new(),
            assets_rx: None,
        };
        state.start_asset_check();
        state
    }

    /// Page startup: folders, settings, and the first poll result.
    pub(crate) fn initial_state(&mut self) -> Value {
        self.check_maps();
        self.details.send_again();
        self.watched.send_again();
        let page = self.page();
        let mut state = self.poll_state();
        if let (Some(state), Value::Object(page)) = (state.as_object_mut(), page) {
            state.extend(page);
        }
        // A folder that cannot be read still opens the page, with the reason.
        state["ok"] = json!(true);
        state["setup_done"] = json!(self.folders.setup_done());
        state["keep_maps"] = json!(self.folders.keeps_maps());
        state["viewer_in_browser"] = json!(self.folders.viewer_in_browser());
        state["viewer_port"] = json!(self.folders.viewer_port());
        state["version"] = json!(env!("CARGO_PKG_VERSION"));
        state["cli_found"] = json!(
            std::env::current_exe().is_ok_and(|exe| exe.with_file_name("rdp-cli.exe").is_file())
        );
        state
    }

    /// Folders and rows, with `error` when the demo folder cannot be read.
    fn page(&mut self) -> Value {
        let mut page = json!({ "ok": true, "folders": self.folders_json(), "rows": [] });
        match library::rows(&self.demo_dir, &self.output_dir) {
            Ok(rows) => {
                self.details.set_files(self.recordings(&rows));
                self.row_ids = library::row_ids(&rows);
                self.live.set_recordings(self.recordings_by_name());
                page["rows"] = json!(rows);
            }
            Err(error) => {
                page["ok"] = json!(false);
                page["error"] = json!(error);
            }
        }
        page
    }

    /// Recording behind every file name that the viewer can open.
    fn recordings_by_name(&self) -> HashMap<String, Recording> {
        let known = self.row_ids.iter().filter_map(|(name, id)| {
            let recording = self.details.recording(id)?;
            Some((name.clone(), recording.clone()))
        });
        known.collect()
    }

    /// File of each row that holds its recording: the demo, or the converted file
    /// when the demo is gone.
    fn recordings(&self, rows: &[Value]) -> Vec<(String, PathBuf)> {
        let file = |row: &Value| {
            let id = row["id"].as_str()?;
            let folder = match row["demo"].as_str() {
                Some(_) if row["trimmed"] == false => &self.demo_dir,
                _ => &self.output_dir,
            };
            Some((id.to_owned(), folder.join(id)))
        };
        rows.iter().filter_map(file).collect()
    }

    /// Show the details of one row. They are read before those of other rows.
    pub(crate) fn select_demo(&mut self, id: &str) -> Value {
        self.details.select(id);
        json!({ "ok": true, "picture": self.details.picture(id) })
    }

    /// The viewer is at `ms` in this file. The place belongs to the row, so it is
    /// still there after the demo was converted.
    pub(crate) fn set_place(&mut self, name: &str, ms: u64) {
        // A file of another folder can have the name of a demo in the list.
        if let Some(id) = self
            .row_ids
            .get(name)
            .filter(|_| !self.live.is_opened(name))
        {
            self.watched.set(id, ms);
        }
    }

    /// Keep a copy of a value that the viewer page stores.
    pub(crate) fn keep_for_viewer(&mut self, key: &str, text: &str) {
        self.viewer_store.set(key, text);
    }

    /// Script that gives the kept values to a new viewer page.
    pub(crate) fn kept_script(&self) -> String {
        self.viewer_store.script()
    }

    /// Read the rows of both folders again.
    pub(crate) fn list_files(&mut self) -> Value {
        self.check_maps();
        self.page()
    }

    /// Save the folders of the first page. The page is not shown again.
    pub(crate) fn finish_setup(&mut self) -> Value {
        match self.folders.finish_setup(self.output_dir.clone()) {
            Ok(()) => self.use_folders(),
            Err(error) => failure(error),
        }
    }

    /// Go back to the folder that the Rust client or the launcher supplies.
    pub(crate) fn clear_folder(&mut self, kind: FolderKind) -> Value {
        let cleared = match kind {
            FolderKind::Rust => self.folders.set_rust(""),
            FolderKind::Demo => self.folders.set_demos(""),
            FolderKind::Maps => self.folders.set_maps(""),
            FolderKind::Output => Err("An output folder is needed.".to_owned()),
        };
        match cleared {
            Ok(()) => self.use_folders(),
            Err(error) => failure(error),
        }
    }

    /// Choose where demos open: in the viewer window or in the default browser.
    pub(crate) fn set_viewer_in_browser(&mut self, on: bool) -> Value {
        match self.folders.set_viewer_in_browser(on) {
            Ok(()) => json!({ "ok": true }),
            Err(error) => failure(error),
        }
    }

    /// Choose the port of the viewer in the browser, or `None` for a free one.
    /// `later` tells that a running viewer keeps its port.
    pub(crate) fn set_viewer_port(&mut self, port: Option<u16>) -> Value {
        match self.folders.set_viewer_port(port) {
            Ok(()) => json!({ "ok": true, "later": self.viewer_running() }),
            Err(error) => failure(error),
        }
    }

    /// Demo or converted demo of the two folders.
    fn find_file(&self, name: &str) -> Option<PathBuf> {
        find_demo(&self.demo_dir, name).or_else(|| find_demo(&self.output_dir, name))
    }

    /// Show a file in the Windows Explorer.
    pub(crate) fn show_file(&self, name: &str) -> Value {
        let Some(path) = self.find_file(name) else {
            return failure(format!("File not found: {name}."));
        };
        // Explorer reads its own command line, with the quotes around the path.
        let shown = std::process::Command::new("explorer.exe")
            .raw_arg(format!("/select,\"{}\"", path.display()))
            .spawn();
        match shown {
            Ok(_) => json!({ "ok": true }),
            Err(error) => failure(format!("Cannot open the folder: {error}.")),
        }
    }

    /// Open the output folder.
    pub(crate) fn open_output(&self) -> Value {
        // The first conversion creates the folder; an empty one is fine to show.
        let _ = fs::create_dir_all(&self.output_dir);
        match open::that(&self.output_dir) {
            Ok(()) => json!({ "ok": true }),
            Err(error) => failure(format!("Cannot open the output folder: {error}.")),
        }
    }

    /// Turn the copies of used maps on or off.
    pub(crate) fn set_keep_maps(&mut self, keep: bool) -> Value {
        if let Err(error) = self.folders.set_keep_maps(keep) {
            return failure(error);
        }
        self.maps.set_keep_maps(keep);
        self.live.set_folders(&self.demo_dir, self.maps.lookup());
        json!({ "ok": true })
    }

    /// Apply a folder chosen in a native dialog.
    pub(crate) fn apply_browsed_folder(
        &mut self,
        kind: FolderKind,
        picked: Option<PathBuf>,
    ) -> Value {
        let Some(path) = picked else {
            return cancelled();
        };
        let text = path_text(&path);
        let set = match kind {
            FolderKind::Rust => self.folders.set_rust(&text),
            FolderKind::Demo => self.folders.set_demos(&text),
            FolderKind::Maps => self.folders.set_maps(&text),
            FolderKind::Output => {
                self.output_dir.clone_from(&path);
                self.folders.set_output(path)
            }
        };
        match set {
            Ok(()) => self.use_folders(),
            Err(error) => failure(error),
        }
    }

    /// Point every part at the folders in use and read the demos again.
    fn use_folders(&mut self) -> Value {
        self.demo_dir = self.folders.demo_dir();
        self.maps.set_folders(self.folders.maps_dirs());
        self.live.set_folders(&self.demo_dir, self.maps.lookup());
        self.live.set_pack_dir(&self.output_dir);
        self.local
            .set_root(self.folders.model_source().map(Path::to_path_buf));
        self.list_files()
    }

    /// Folder fields of the page.
    fn folders_json(&self) -> Value {
        let mut folders = self.folders.page();
        folders["output_dir"] = json!(path_text(&self.output_dir));
        folders
    }

    /// Look up the map of every demo again.
    fn check_maps(&mut self) {
        let mut paths: Vec<(String, PathBuf)> = Vec::new();
        // Trimmed demos are in the output folder. The demo folder wins a name.
        for folder in [&self.demo_dir, &self.output_dir] {
            for demo in scan_demos(folder).unwrap_or_default() {
                if let Some(name) = demo["name"].as_str()
                    && !paths.iter().any(|(known, _)| known == name)
                {
                    paths.push((name.to_owned(), folder.join(name)));
                }
            }
        }
        self.maps.check(paths);
    }

    /// Folder where a native dialog starts.
    #[must_use]
    pub(crate) fn browse_start_dir(&self, kind: FolderKind, current_path: &str) -> PathBuf {
        let fallback = match kind {
            FolderKind::Rust => self.folders.browse_rust(),
            FolderKind::Demo => self.demo_dir.clone(),
            FolderKind::Output => self.output_dir.clone(),
            FolderKind::Maps => {
                let maps = self.maps.folders().first();
                maps.map_or_else(|| self.maps.cache_dir().to_path_buf(), PathBuf::clone)
            }
        };
        let current = Path::new(current_path);
        if current.is_dir() {
            current.to_path_buf()
        } else {
            fallback
        }
    }

    /// Start a chat or player extraction run.
    pub(crate) fn start_extract(&mut self, demo_names: &[String], extract_kind: &str) -> Value {
        let Some(kind) = ExtractKind::from_name(extract_kind) else {
            return failure(format!("Unknown extract kind: {extract_kind}."));
        };
        if let Some(error) = self.busy_error() {
            return error;
        }
        let demos = match self.batch_demos(demo_names, MAX_DEMOS) {
            Ok(demos) => demos,
            Err(error) => return error,
        };
        let jobs = demos
            .into_iter()
            .map(|(name, demo)| {
                let output = extract_output_path(&self.output_dir, &demo, kind);
                PerTaskJob::new(name, demo, TaskKind::Extract(kind), output)
            })
            .collect();
        self.start_per_task(jobs)
    }

    /// Start a trim run for one demo.
    pub(crate) fn start_trim(
        &mut self,
        demo_name: &str,
        start_sec: Option<&str>,
        end_sec: Option<&str>,
        style_name: &str,
    ) -> Value {
        let Some(style) = TrimStyle::from_name(style_name) else {
            return failure(format!("Unknown trim style: {style_name}."));
        };
        if let Some(error) = self.busy_error() {
            return error;
        }
        let demo = match self.resolve_demo(demo_name) {
            Ok(demo) => demo,
            Err(error) => return error,
        };
        let TrimWindow { start_ms, end_ms } = match validate_trim_timestamps(start_sec, end_sec) {
            Ok(window) => window,
            Err(error) => return failure(error),
        };
        // The same window can be cut twice. The launcher picks a name that is
        // free, so no earlier cut is replaced.
        let output = match self.trim_output(&demo, start_ms, end_ms, style) {
            Ok(output) => output,
            Err(error) => return failure(error),
        };
        let job = PerTaskJob::new(
            demo_name.to_owned(),
            demo,
            TaskKind::Trim {
                start_ms,
                end_ms,
                style,
            },
            output,
        );
        self.start_per_task(vec![job])
    }

    /// New file in the output folder for one trim of `demo`.
    ///
    /// The window is checked against the demo header, so a wrong one fails
    /// before a child starts.
    fn trim_output(
        &self,
        demo: &Path,
        start_ms: Option<u64>,
        end_ms: Option<u64>,
        style: TrimStyle,
    ) -> Result<PathBuf, String> {
        let header =
            read_header(demo).map_err(|error| format!("Cannot read this demo: {error}."))?;
        let bound = |value: u64| i64::try_from(value).map_err(|error| error.to_string());
        let window = trim_window(
            bound(start_ms.unwrap_or(0))?,
            end_ms.map(bound).transpose()?,
            header.duration_ms,
        )
        .map_err(|error| format!("Cannot trim: {error}."))?;
        let path = default_trim_output(
            Some(&self.output_dir),
            demo,
            window.start_ms,
            window.end_ms,
            style,
        );
        Ok(free_file(path, &self.demo_dir))
    }

    /// Poll all running work and return the frontend state.
    pub(crate) fn poll_state(&mut self) -> Value {
        self.drain_assets();
        let polled = self.run.as_mut().map_or_default(ExportRun::poll);
        let mut task_logs_new: HashMap<String, Vec<String>> = HashMap::new();
        for (name, message) in polled {
            self.task_logs
                .entry(name.clone())
                .or_default()
                .push(message.clone());
            task_logs_new.entry(name).or_default().push(message);
        }
        self.poll_fetch();
        // An export can have downloaded a map.
        if self.run.as_ref().is_none_or(ExportRun::is_finished) && self.maps.take_recheck() {
            self.check_maps();
        }
        let map_status_new = self.maps.drain();
        for (id, status) in &map_status_new {
            if let (Some(key), Some(path)) = (status["key"].as_str(), status["path"].as_str()) {
                self.details.set_map(id, key, path);
            }
        }
        let busy = self.is_busy();
        // A demo that plays needs the processor and the disk for itself.
        let paused = busy || self.is_watching();
        let details_new = self.details.poll(paused);
        let now = Instant::now();
        let tasks = self.run.as_ref().map_or_else(Vec::new, |run| {
            run.tasks()
                .iter()
                .map(|task| task_json(task, now))
                .collect()
        });
        let viewer_logs_new = self.take_viewer_logs();
        json!({
            "ok": true,
            "busy": busy,
            "tasks": tasks,
            "convert_summary": self.run.as_ref().and_then(|run| packs::summary(run.tasks())),
            "task_logs_new": task_logs_new,
            "assets": self.assets_json(),
            "viewer_logs_new": viewer_logs_new,
            "maps_checking": self.maps.is_checking(),
            "map_status_new": map_status_new,
            "details_new": details_new,
            "details": self.details.status(paused),
            "watched_new": self.watched.take_new(),
            "kept_maps": self.maps.kept_json(&self.live.copy_note()),
        })
    }

    /// Buffered log lines for one demo.
    #[must_use]
    pub(crate) fn task_log(&self, demo_name: &str) -> Vec<String> {
        self.task_logs
            .get(demo_name)
            .map_or_else(Vec::new, |log| log.lines().to_vec())
    }

    /// Start the viewer asset fetch child job.
    pub(crate) fn fetch_assets(&mut self) -> Value {
        if self.fetch_active {
            return failure("The download is already running.");
        }
        if self.assets_rx.is_some() {
            return failure("Checking the models. Try again in a moment.");
        }
        // The download replaces files that the server sends. The window host closes
        // a window that has no server any more.
        self.viewer_window_closed();
        self.stop_viewer();
        let Ok(exe) = std::env::current_exe() else {
            return failure("Cannot find the launcher executable.");
        };
        let args = cli_command(&exe, &fetch_args(&self.viewer_paths.assets));
        let outputs = vec![OutputFolder {
            path: self.viewer_paths.assets.clone(),
            nested: true,
        }];
        let job = spawn_job(&args, &self.project_dir, outputs);
        self.fetch_job = Some(job);
        self.mark_fetch_started();
        json!({ "ok": true })
    }

    /// Record that an asset fetch started.
    ///
    /// The folder is not known until the fetch ends. The viewer cannot start
    /// and the Fetch button stays disabled.
    fn mark_fetch_started(&mut self) {
        self.fetch_active = true;
        self.fetch_failed = false;
        self.fetch_progress = 0.0;
        self.assets_ok = None;
        self.assets_status_text = String::from("Downloading the models...");
    }

    /// Record that a fetch ended without a usable asset set.
    fn mark_fetch_incomplete(&mut self, status_text: &str) {
        self.assets_ok = Some(false);
        status_text.clone_into(&mut self.assets_status_text);
    }

    /// Stop the active run and the asset fetch.
    pub(crate) fn stop_run(&mut self) -> Value {
        if let Some(run) = self.run.as_mut() {
            run.stop();
        }
        if let Some(mut job) = self.fetch_job.take() {
            job.kill();
            self.fetch_active = false;
            self.mark_fetch_incomplete("The download was stopped.");
        }
        json!({ "ok": true })
    }

    /// True while a run or the asset fetch is active.
    #[must_use]
    pub(crate) fn is_busy(&self) -> bool {
        self.run.as_ref().is_some_and(|run| !run.is_finished()) || self.fetch_active
    }

    /// True while a child process runs, for the close request of the window.
    ///
    /// The page does not poll while it is hidden, so [`Self::is_busy`] can still
    /// report a job that ended since. This asks the children themselves.
    pub(crate) fn has_running_child(&mut self) -> bool {
        self.run.as_mut().is_some_and(ExportRun::has_running_child)
            || self.fetch_job.as_mut().is_some_and(|job| !job.is_done())
    }

    /// Stop the run, the fetch job, and the viewer server.
    pub(crate) fn shutdown(&mut self) {
        if let Some(run) = self.run.as_mut() {
            run.stop();
        }
        self.run = None;
        self.details.stop();
        if let Some(mut job) = self.fetch_job.take() {
            job.kill();
        }
        self.fetch_active = false;
        self.stop_viewer();
        self.live.stop_copies();
    }

    /// JSON block for the asset panel.
    fn assets_json(&self) -> Value {
        let status = if self.folders.model_source().is_some() && !self.fetch_active {
            "Optional. Your Rust folder already has the models. Downloaded ones fill gaps."
                .to_owned()
        } else {
            self.assets_status_text.clone()
        };
        json!({
            "ok": self.assets_ok,
            "local": self.folders.model_source().is_some(),
            "checking": self.assets_rx.is_some(),
            "status_text": status,
            "fetch_active": self.fetch_active,
            "fetch_progress": self.fetch_progress,
            // The download stops this viewer, so the page asks first.
            "in_use": self.viewer_running(),
        })
    }

    /// Error when a run is still active.
    fn busy_error(&self) -> Option<Value> {
        self.run
            .as_ref()
            .filter(|run| !run.is_finished())
            .map(|_| failure("A job is already running."))
    }

    /// Resolve one demo name to a file in the demo folder.
    fn resolve_demo(&self, name: &str) -> Result<PathBuf, Value> {
        if !is_bare_file_name(name) {
            return Err(failure(format!("Invalid demo name: {name}.")));
        }
        // Trimmed demos are in the output folder.
        [&self.demo_dir, &self.output_dir]
            .map(|folder| folder.join(name))
            .into_iter()
            .find(|path| path.is_file())
            .ok_or_else(|| failure(format!("Demo not found: {name}.")))
    }

    /// Check the demo count and resolve every demo path.
    fn batch_demos(
        &self,
        demo_names: &[String],
        limit: usize,
    ) -> Result<Vec<(String, PathBuf)>, Value> {
        if demo_names.is_empty() {
            return Err(failure("Select a demo."));
        }
        if demo_names.len() > limit {
            return Err(failure(format!("Select 1 to {limit} demos.")));
        }
        let mut seen = HashSet::with_capacity(demo_names.len());
        let mut demos = Vec::with_capacity(demo_names.len());
        for name in demo_names {
            if !seen.insert(name.as_str()) {
                return Err(failure(format!("Duplicate demo name: {name}.")));
            }
            demos.push((name.clone(), self.resolve_demo(name)?));
        }
        Ok(demos)
    }

    /// Start one child process for each per-task job.
    fn start_per_task(&mut self, jobs: Vec<PerTaskJob>) -> Value {
        let names: Vec<String> = jobs.iter().map(|job| job.name().to_owned()).collect();
        if let Some(error) = self.prepare_run(&names) {
            return error;
        }
        match ExportRun::per_task(jobs, &self.project_dir) {
            Ok(run) => {
                self.run = Some(run);
                json!({ "ok": true })
            }
            Err(error) => failure(error),
        }
    }

    /// Create the output folder and reset the task logs.
    fn prepare_run(&mut self, names: &[String]) -> Option<Value> {
        self.details.stop();
        if let Err(error) = fs::create_dir_all(&self.output_dir) {
            return Some(failure(format!("Cannot create output folder: {error}.")));
        }
        self.task_logs = names
            .iter()
            .map(|name| (name.clone(), BoundedLog::new()))
            .collect();
        None
    }
}

impl Drop for LauncherState {
    fn drop(&mut self) {
        self.shutdown();
    }
}

/// True when the text is a bare file name with no folder parts.
fn is_bare_file_name(name: &str) -> bool {
    if name.contains('\0') || name.ends_with(['/', '\\']) {
        return false;
    }
    let mut components = Path::new(name).components();
    matches!(components.next(), Some(std::path::Component::Normal(_)))
        && components.next().is_none()
}

/// Path text sent to the frontend.
fn path_text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

/// Frontend row for one task.
fn task_json(task: &DemoTask, now: Instant) -> Value {
    let elapsed = task.started.map_or_else(String::new, |started| {
        elapsed_text(started, task.ended.unwrap_or(now))
    });
    json!({
        "name": task.name,
        "state": task.state_name(),
        "fraction": task.fraction,
        "elapsed_text": elapsed,
        "status_text": task.status_text(),
    })
}

/// `path`, or the same name with a number, such that no file is there and no
/// demo of `demo_dir` has the name. The list hides a trimmed demo behind a
/// recorded demo with its name.
fn free_file(path: PathBuf, demo_dir: &Path) -> PathBuf {
    let taken = |path: &Path| {
        // `symlink_metadata` also sees a link whose target is gone.
        path.symlink_metadata().is_ok()
            || path
                .file_name()
                .is_some_and(|name| demo_dir.join(name).symlink_metadata().is_ok())
    };
    if !taken(&path) {
        return path;
    }
    let stem = path.file_stem().unwrap_or_default().to_os_string();
    let mut number = 2_u32;
    loop {
        let mut name = stem.clone();
        name.push(format!("-{number}.dem"));
        let next = path.with_file_name(name);
        if !taken(&next) {
            return next;
        }
        number += 1;
    }
}

/// Format a duration as `H:MM:SS`, or `MM:SS` below one hour.
fn elapsed_text(started: Instant, ended: Instant) -> String {
    let seconds = ended.saturating_duration_since(started).as_secs();
    let hours = seconds / 3600;
    let minutes = (seconds % 3600) / 60;
    let seconds = seconds % 60;
    if hours > 0 {
        format!("{hours}:{minutes:02}:{seconds:02}")
    } else {
        format!("{minutes:02}:{seconds:02}")
    }
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    use crate::jobs::{JobEvent, JobHandle};

    use super::{
        BoundedLog, FolderKind, LauncherState, elapsed_text, is_bare_file_name, path_text,
    };

    #[test]
    fn bounded_log_drops_the_oldest_and_keeps_the_cursor() {
        let mut log = BoundedLog::with_cursor();
        log.push("first".to_owned());
        log.push("second".to_owned());
        assert_eq!(
            log.take_new(),
            vec!["first".to_owned(), "second".to_owned()]
        );
        assert_eq!(log.take_new(), Vec::<String>::new());
        for line in ["third", "fourth"] {
            log.push(line.to_owned());
        }
        assert_eq!(
            log.take_new(),
            vec!["third".to_owned(), "fourth".to_owned()]
        );
    }

    #[test]
    fn bounded_log_without_a_cursor_keeps_every_line() {
        let mut log = BoundedLog::new();
        log.push("first".to_owned());
        log.push("second".to_owned());
        assert_eq!(log.take_new(), Vec::<String>::new());
        assert_eq!(log.lines(), ["first", "second"]);
    }

    #[test]
    fn bare_file_names_are_the_rpc_path_boundary() {
        for name in [
            "",
            ".",
            "..",
            "..\\",
            "../",
            "..\\a.dem",
            "/",
            "\\",
            "C:",
            "C:\\",
            "C:/x",
            "C:a.dem",
            "\\\\?\\C:\\x",
            "\\\\server\\share\\a.dem",
            "//server/share/a.dem",
            "matches\\a.dem",
            "matches/a.dem",
            "a.dem/",
            "a.dem\\",
            "a\0.dem",
        ] {
            assert!(!is_bare_file_name(name), "{name:?} must be rejected");
        }
        for name in ["a.dem", "Match One.dem", "a-b_c.123.dem", "...dem"] {
            assert!(is_bare_file_name(name), "{name:?} must be accepted");
        }
    }

    #[test]
    fn elapsed_text_adds_hours() {
        let start = Instant::now();
        assert_eq!(elapsed_text(start, start), "00:00");
        assert_eq!(
            elapsed_text(start, start + Duration::from_secs(65)),
            "01:05"
        );
        assert_eq!(
            elapsed_text(start, start + Duration::from_mins(75)),
            "1:15:00"
        );
    }

    fn state_with_demos() -> (tempfile::TempDir, LauncherState) {
        let dir = tempfile::tempdir().expect("temp dir");
        let state = LauncherState::new(dir.path(), &dir.path().join("data"), &[]);
        std::fs::write(state.demo_dir.join("a.dem"), b"x").expect("demo file");
        std::fs::write(state.demo_dir.join("b.dem"), b"x").expect("demo file");
        (dir, state)
    }

    #[test]
    fn the_confirmed_folders_are_kept() {
        let (dir, mut state) = state_with_demos();
        let page = state.initial_state();
        assert_eq!(page["setup_done"], false);
        assert_eq!(page["rows"].as_array().map(Vec::len), Some(2));
        let other = dir.path().join("other");
        let reply = state.apply_browsed_folder(FolderKind::Output, Some(other.clone()));
        assert_eq!(reply["folders"]["output_dir"], path_text(&other));
        assert_eq!(state.finish_setup()["ok"], true);
        assert_eq!(state.set_viewer_in_browser(true)["ok"], true);
        let mut again = LauncherState::new(dir.path(), &dir.path().join("data"), &[]);
        assert_eq!(again.output_dir, other);
        let page = again.initial_state();
        assert_eq!(page["setup_done"], true);
        assert_eq!(page["viewer_in_browser"], true);
    }

    #[test]
    fn a_demo_folder_that_is_gone_still_opens_the_page() {
        let (dir, mut state) = state_with_demos();
        let chosen = dir.path().join("chosen");
        std::fs::create_dir(&chosen).expect("folder");
        let reply = state.apply_browsed_folder(FolderKind::Demo, Some(chosen.clone()));
        assert_eq!(reply["folders"]["demo_chosen"], true);
        std::fs::remove_dir(&chosen).expect("remove");
        let page = state.initial_state();
        assert_eq!(page["ok"], true);
        assert!(page["error"].is_string());
        assert_eq!(state.list_files()["ok"], false);
        let back = state.clear_folder(FolderKind::Demo);
        assert_eq!(back["ok"], true);
        assert_eq!(back["rows"].as_array().map(Vec::len), Some(2));
        assert_eq!(state.clear_folder(FolderKind::Output)["ok"], false);
    }

    #[test]
    fn a_trimmed_demo_of_the_output_folder_can_be_used() {
        let (_dir, state) = state_with_demos();
        std::fs::create_dir_all(&state.output_dir).expect("output");
        let trimmed = state.output_dir.join("a-trim.dem");
        std::fs::write(&trimmed, b"x").expect("trimmed demo");
        assert_eq!(state.resolve_demo("a-trim.dem"), Ok(trimmed));
        assert_eq!(state.show_file("missing.dem")["ok"], false);
    }

    #[test]
    fn the_overview_belongs_to_the_demo_and_to_its_converted_file() {
        let (dir, mut state) = state_with_demos();
        std::fs::create_dir_all(&state.output_dir).expect("output");
        std::fs::write(state.output_dir.join("a.rustpack"), b"x").expect("converted");
        state.list_files();
        assert_eq!(state.live.overview("a.rustpack"), None);
        std::fs::create_dir_all(dir.path().join("data/details")).expect("folder");
        let (id, file, _) = state.details.next().expect("a demo to read");
        std::fs::write(file, br#"{"events":{"deaths":2}}"#).expect("details");
        let other = if id == "a.dem" { "b.dem" } else { "a.dem" };
        assert_eq!(state.live.overview(other), None);
        assert_eq!(state.live.overview(&id).expect("events")["deaths"], 2);
        let converted = state.live.overview("a.rustpack");
        assert_eq!(converted, state.live.overview("a.dem"));
    }

    #[test]
    fn the_place_in_a_demo_belongs_to_its_row() {
        let (_dir, mut state) = state_with_demos();
        std::fs::create_dir_all(&state.output_dir).expect("output");
        state.initial_state();
        state.set_place("a.dem", 40_000);
        std::fs::write(state.output_dir.join("a.rustpack"), b"x").expect("converted");
        state.list_files();
        state.set_place("a.rustpack", 60_000);
        state.set_place("somewhere else.dem", 60_000);
        let page = state.poll_state();
        assert_eq!(page["watched_new"]["a.dem"]["go_on_ms"], 60_000);
        assert_eq!(
            page["watched_new"].as_object().map(serde_json::Map::len),
            Some(1)
        );
        let page = state.initial_state();
        assert_eq!(page["watched_new"]["a.dem"]["ms"], 60_000, "a new page");
    }

    #[test]
    fn duplicate_demo_names_are_rejected() {
        let (_dir, mut state) = state_with_demos();
        let reply = state.start_export(&["a.dem".to_owned(), "a.dem".to_owned()], "full");
        assert_eq!(reply["ok"], false);
        assert_eq!(reply["error"], "Duplicate demo name: a.dem.");
        assert!(state.run.is_none());
    }

    /// Job handle with a fixed end state and no events.
    struct FinishedJob {
        code: Option<i32>,
    }

    impl JobHandle for FinishedJob {
        fn drain_events(&mut self) -> Vec<JobEvent> {
            Vec::new()
        }

        fn is_done(&mut self) -> bool {
            true
        }

        fn exit_code(&mut self) -> Option<i32> {
            self.code
        }

        fn kill(&mut self) {}
    }

    /// Job handle that is still running until it is killed.
    struct RunningJob;

    impl JobHandle for RunningJob {
        fn drain_events(&mut self) -> Vec<JobEvent> {
            Vec::new()
        }

        fn is_done(&mut self) -> bool {
            false
        }

        fn exit_code(&mut self) -> Option<i32> {
            None
        }

        fn kill(&mut self) {}
    }

    #[test]
    fn starting_a_fetch_clears_the_asset_result() {
        let (_dir, mut state) = state_with_demos();
        state.assets_rx = None;
        state.assets_ok = Some(true);
        state.mark_fetch_started();
        assert_eq!(state.assets_ok, None);
        assert!(state.fetch_active);
        assert_eq!(state.assets_status_text, "Downloading the models...");
        assert_eq!(state.assets_json()["checking"], false);
    }

    #[test]
    fn a_failed_fetch_requires_a_new_fetch() {
        let (_dir, mut state) = state_with_demos();
        state.assets_rx = None;
        state.assets_ok = Some(true);
        state.fetch_active = true;
        state.fetch_job = Some(Box::new(FinishedJob { code: Some(1) }));
        state.poll_fetch();
        assert_eq!(state.assets_ok, Some(false));
        assert!(!state.fetch_active);
        assert_eq!(state.assets_status_text, "The download failed.");
    }

    #[test]
    fn a_stopped_fetch_requires_a_new_fetch() {
        let (_dir, mut state) = state_with_demos();
        state.assets_rx = None;
        state.assets_ok = Some(true);
        state.fetch_active = true;
        state.fetch_job = Some(Box::new(RunningJob));
        state.stop_run();
        assert_eq!(state.assets_ok, Some(false));
        assert!(!state.fetch_active);
        assert_eq!(state.assets_status_text, "The download was stopped.");
        assert!(state.fetch_job.is_none());
    }

    #[test]
    fn a_job_that_ended_without_a_poll_does_not_block_closing() {
        let (_dir, mut state) = state_with_demos();
        state.mark_fetch_started();
        state.fetch_job = Some(Box::new(RunningJob));
        assert!(state.has_running_child());
        state.fetch_job = Some(Box::new(FinishedJob { code: Some(0) }));
        assert!(state.is_busy(), "no poll has seen the exit");
        assert!(!state.has_running_child());
    }

    #[test]
    fn a_fetch_is_rejected_while_the_asset_check_runs() {
        let (_dir, mut state) = state_with_demos();
        let (_sender, receiver) = mpsc::channel();
        state.assets_rx = Some(receiver);
        let reply = state.fetch_assets();
        assert_eq!(reply["ok"], false);
        assert_eq!(
            reply["error"],
            "Checking the models. Try again in a moment."
        );
        assert!(!state.fetch_active);
        assert!(state.fetch_job.is_none());
    }

    #[test]
    fn a_trim_never_takes_the_name_of_an_existing_file() {
        let output = tempfile::tempdir().expect("output dir");
        let demos = tempfile::tempdir().expect("demo dir");
        let first = output.path().join("a-trim-1s-2s-simple.dem");
        assert_eq!(super::free_file(first.clone(), demos.path()), first);

        std::fs::write(&first, b"x").expect("first cut");
        std::fs::write(demos.path().join("a-trim-1s-2s-simple-2.dem"), b"x").expect("demo");
        assert_eq!(
            super::free_file(first, demos.path()),
            output.path().join("a-trim-1s-2s-simple-3.dem")
        );
    }

    #[test]
    fn trim_rejects_names_that_leave_the_demo_folder() {
        let (_dir, mut state) = state_with_demos();
        let reply = state.start_trim("..\\a.dem", None, Some("10"), "synthetic");
        assert_eq!(reply["ok"], false);
        assert_eq!(reply["error"], "Invalid demo name: ..\\a.dem.");
        let reply = state.start_trim("missing.dem", None, Some("10"), "synthetic");
        assert_eq!(reply["ok"], false);
        assert_eq!(reply["error"], "Demo not found: missing.dem.");
        assert!(state.run.is_none());
    }
}
