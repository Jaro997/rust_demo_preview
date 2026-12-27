//! Demo tasks: the work requested for one demo and its lifecycle state.

use std::path::PathBuf;
use std::time::Instant;

use crate::wire::{ExtractKind, TrimStyle};

/// Work done by one demo task.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TaskKind {
    /// Conversion into a rustpack file, in one batch child.
    Replay,
    /// Restore of the recorded demo in its own child.
    Restore,
    /// Chat or player extraction in its own child.
    Extract(ExtractKind),
    /// Trim in its own child.
    Trim {
        /// Window start in milliseconds. `None` means the recording start.
        start_ms: Option<u64>,
        /// Window end in milliseconds. `None` means the recording end.
        end_ms: Option<u64>,
        /// Baseline style.
        style: TrimStyle,
    },
}

/// Lifecycle state of one demo task.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum TaskState {
    /// Work in progress.
    Running,
    /// Work finished without error.
    Done,
    /// Work failed with a user-facing message.
    Failed(String),
}

impl TaskState {
    /// Frontend state name.
    fn name(&self) -> &'static str {
        match self {
            Self::Running => "running",
            Self::Done => "done",
            Self::Failed(_) => "failed",
        }
    }
}

/// Result line of one converted demo.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PackResult {
    pub(crate) demo_bytes: u64,
    pub(crate) pack_bytes: u64,
    /// True when an earlier file was kept.
    pub(crate) skipped: bool,
    /// Reason why the file has no replay.
    pub(crate) no_replay: Option<String>,
    /// Length of the recording, when the tool named it.
    pub(crate) duration_ms: Option<u64>,
    /// Events of the recording, when the tool named them.
    pub(crate) events: Option<u64>,
}

/// One demo queued for a run.
#[derive(Debug, Clone)]
pub(crate) struct DemoTask {
    pub(crate) name: String,
    pub(crate) demo: PathBuf,
    pub(crate) kind: TaskKind,
    /// Progress fraction in `[0, 1]`, when known.
    pub(crate) fraction: Option<f64>,
    pub(crate) state: TaskState,
    pub(crate) started: Option<Instant>,
    pub(crate) ended: Option<Instant>,
    /// Sizes of a converted demo.
    pub(crate) pack: Option<PackResult>,
}

impl DemoTask {
    /// Build a task in the running state.
    pub(crate) fn new(name: String, demo: PathBuf, kind: TaskKind) -> Self {
        Self {
            name,
            demo,
            kind,
            fraction: None,
            state: TaskState::Running,
            started: None,
            ended: None,
            pack: None,
        }
    }

    /// Text shown next to the progress bar.
    #[must_use]
    pub(crate) fn status_text(&self) -> String {
        match &self.state {
            TaskState::Running => match self.kind {
                TaskKind::Replay if self.started.is_none() => "Waiting".to_owned(),
                TaskKind::Replay => "Converting".to_owned(),
                TaskKind::Restore => "Restoring".to_owned(),
                TaskKind::Extract(_) => "Exporting".to_owned(),
                TaskKind::Trim { .. } => "Trimming".to_owned(),
            },
            TaskState::Done => match &self.pack {
                Some(pack) => done_text(pack),
                None => "Done".to_owned(),
            },
            TaskState::Failed(message) => format!("Failed: {message}"),
        }
    }

    /// Last line of the log of a converted demo.
    #[must_use]
    pub(crate) fn result_text(&self) -> Option<String> {
        let pack = self.pack.as_ref()?;
        let mut parts = Vec::new();
        if let Some(duration) = pack.duration_ms {
            let seconds = duration / 1000;
            parts.push(format!("{}:{:02} long", seconds / 60, seconds % 60));
        }
        if let Some(events) = pack.events {
            parts.push(format!("{} events", grouped(events)));
        }
        parts.push(format!(
            "{} → {}",
            megabytes(pack.demo_bytes),
            megabytes(pack.pack_bytes)
        ));
        Some(format!("Result: {}", parts.join(", ")))
    }

    /// Frontend state name.
    #[must_use]
    pub(crate) fn state_name(&self) -> &'static str {
        self.state.name()
    }
}

fn done_text(pack: &PackResult) -> String {
    if let Some(reason) = &pack.no_replay {
        return format!("Stored without a replay: {reason}");
    }
    let done = if pack.skipped {
        "Already converted"
    } else {
        "Done"
    };
    // A short demo is smaller than the terrain that its replay needs.
    let note = if pack.pack_bytes > pack.demo_bytes {
        ", larger than the demo"
    } else {
        ""
    };
    format!(
        "{done}: {}, demo {}{note}",
        mebibytes(pack.pack_bytes),
        mebibytes(pack.demo_bytes)
    )
}

/// Whole number with a comma after every three digits.
fn grouped(value: u64) -> String {
    let digits = value.to_string();
    let mut text = String::with_capacity(digits.len() + digits.len() / 3);
    for (index, digit) in digits.chars().enumerate() {
        if index > 0 && (digits.len() - index).is_multiple_of(3) {
            text.push(',');
        }
        text.push(digit);
    }
    text
}

/// Size as the list of the page shows it.
fn megabytes(bytes: u64) -> String {
    let tenths = (u128::from(bytes) * 10 + (1 << 19)) >> 20;
    if tenths < 100 {
        return format!("{}.{} MB", tenths / 10, tenths % 10);
    }
    format!("{} MB", (u128::from(bytes) + (1 << 19)) >> 20)
}

/// Size with two decimals, as in the tables of the page.
fn mebibytes(bytes: u64) -> String {
    let hundredths = (u128::from(bytes) * 100 + (1 << 19)) >> 20;
    format!("{}.{:02} MiB", hundredths / 100, hundredths % 100)
}

/// One demo with work that runs in its own child process.
pub(crate) struct PerTaskJob {
    pub(super) task: DemoTask,
    /// Output file.
    pub(super) output: PathBuf,
}

impl PerTaskJob {
    /// Build one demo row and its output path.
    pub(crate) fn new(name: String, demo: PathBuf, kind: TaskKind, output: PathBuf) -> Self {
        Self {
            task: DemoTask::new(name, demo, kind),
            output,
        }
    }

    /// Display name of this task row.
    pub(crate) fn name(&self) -> &str {
        &self.task.name
    }
}
