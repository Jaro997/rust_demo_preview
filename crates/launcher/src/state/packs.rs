//! Conversion of demos into rustpack files, and restore.

use std::fs;

use demo_parser_core::replay::is_pack;
use serde_json::{Value, json};

use super::{DemoTask, LauncherState, find_demo, path_text};
use crate::jobs::{ExportRun, PerTaskJob, TaskKind, TaskState};
use crate::rpc::failure;
use crate::wire::PackKind;

/// File name of the input list of a conversion, in the settings folder.
const LIST_FILE: &str = "convert-list.txt";

/// Totals of a conversion, or `None` for another kind of run.
pub(super) fn summary(tasks: &[DemoTask]) -> Option<Value> {
    let tasks: Vec<&DemoTask> = tasks
        .iter()
        .filter(|task| task.kind == TaskKind::Replay)
        .collect();
    if tasks.is_empty() {
        return None;
    }
    let done = tasks
        .iter()
        .filter(|task| task.state != TaskState::Running)
        .count();
    let failed = tasks
        .iter()
        .filter(|task| matches!(task.state, TaskState::Failed(_)))
        .count();
    let packs = || tasks.iter().filter_map(|task| task.pack.as_ref());
    Some(json!({
        "done": done,
        "failed": failed,
        "total": tasks.len(),
        "demo_bytes": packs().map(|pack| pack.demo_bytes).sum::<u64>(),
        "pack_bytes": packs().map(|pack| pack.pack_bytes).sum::<u64>(),
    }))
}

impl LauncherState {
    /// Convert demos into rustpack files. There is no limit on their number.
    pub(crate) fn start_export(&mut self, demo_names: &[String], contents: &str) -> Value {
        let Some(contents) = PackKind::from_name(contents) else {
            return failure(format!("Unknown pack contents: {contents}."));
        };
        if let Some(error) = self.busy_error() {
            return error;
        }
        let demos = match self.batch_demos(demo_names, usize::MAX) {
            Ok(demos) => demos,
            Err(error) => return error,
        };
        let tasks: Vec<DemoTask> = demos
            .into_iter()
            .map(|(name, demo)| DemoTask::new(name, demo, TaskKind::Replay))
            .collect();
        if let Some(error) = self.prepare_run(demo_names) {
            return error;
        }
        // A command line cannot hold the paths of a large folder.
        let list = self.data_dir.join(LIST_FILE);
        let paths: Vec<String> = tasks.iter().map(|task| path_text(&task.demo)).collect();
        if let Err(error) =
            fs::create_dir_all(&self.data_dir).and_then(|()| fs::write(&list, paths.join("\n")))
        {
            return failure(format!("Cannot write {}: {error}.", list.display()));
        }
        match ExportRun::export_batch(
            tasks,
            (&list, contents),
            &self.output_dir,
            self.maps.cache_dir(),
            self.maps.folders(),
            self.folders.keeps_maps(),
            &self.project_dir,
        ) {
            Ok(run) => {
                self.run = Some(run);
                self.maps.recheck_after_run();
                json!({ "ok": true })
            }
            Err(error) => failure(error),
        }
    }

    /// Write the recorded demo of a converted file into the demo folder.
    pub(crate) fn restore_pack(&mut self, name: &str) -> Value {
        if let Some(error) = self.busy_error() {
            return error;
        }
        let Some(path) = find_demo(&self.output_dir, name).filter(|path| is_pack(path)) else {
            return failure(format!("File not found: {name}."));
        };
        let job = PerTaskJob::new(
            name.to_owned(),
            path,
            TaskKind::Restore,
            self.demo_dir.clone(),
        );
        let reply = self.start_per_task(vec![job]);
        self.maps.recheck_after_run();
        reply
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jobs::PackResult;

    #[test]
    fn the_summary_adds_the_finished_files() {
        let task = |name: &str| DemoTask::new(name.to_owned(), name.into(), TaskKind::Replay);
        let mut tasks = vec![task("a.dem"), task("b.dem"), task("c.dem")];
        tasks[0].state = TaskState::Done;
        tasks[0].pack = Some(PackResult {
            demo_bytes: 100,
            pack_bytes: 40,
            skipped: false,
            no_replay: None,
            duration_ms: None,
            events: None,
        });
        tasks[1].state = TaskState::Failed("bad".to_owned());
        let expected = json!({
            "done": 2, "failed": 1, "total": 3, "demo_bytes": 100, "pack_bytes": 40,
        });
        assert_eq!(summary(&tasks), Some(expected));
        assert_eq!(summary(&[]), None);
    }
}
