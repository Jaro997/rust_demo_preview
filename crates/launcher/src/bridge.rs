//! Launcher requests over standard input and output, for tests of the page.
//!
//! `RustDemoPreview.exe --rpc` runs the state of the launcher without a window.
//! It reads one request of the page per line and writes one line
//! `{"id":…,"payload":…}` per answer. It is not a user interface.

use std::io::{BufRead as _, Write as _};

use serde_json::json;

use crate::paths;
use crate::rpc::{self, RpcAction};
use crate::state::LauncherState;

/// Answer requests until standard input closes, and return the exit code.
pub(crate) fn run() -> i32 {
    let mut state = LauncherState::new(
        &paths::project_root(),
        &paths::data_dir(),
        demo_parser_assets::installed_clients(),
    );
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        let (id, payload) = match rpc::dispatch(&mut state, &line) {
            RpcAction::Reply { id, payload } => (id, payload),
            // Nobody is there to answer a dialog.
            RpcAction::BrowseFolder { id, kind, .. } => {
                (id, state.apply_browsed_folder(kind, None))
            }
            RpcAction::OpenFile { id } => (id, rpc::cancelled()),
            RpcAction::Watch { id, target } => (id, json!({ "ok": true, "url": target.url })),
            RpcAction::Close => break,
        };
        let answer = json!({ "id": id, "payload": payload });
        if writeln!(std::io::stdout(), "{answer}").is_err() {
            break;
        }
    }
    state.shutdown();
    0
}
