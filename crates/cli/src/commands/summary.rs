//! Summary and map picture subcommands: what the launcher shows beside a demo.

use std::path::Path;
use std::time::Instant;

use anyhow::{Context, Result};
use demo_parser_core::fsutil::write_atomic;
use demo_parser_core::replay::demo_overview;
use demo_parser_core::terrain::map_picture;

use crate::output::{OutputTarget, ensure_distinct_files};
use crate::progress::Progress;

/// Run the summary subcommand, which decodes the demo once.
pub(crate) fn run_summary(input: &Path, output: Option<&Path>, progress: &Progress) -> Result<()> {
    let started = Instant::now();
    let target = OutputTarget::resolve(output, 1, true)?;
    let overview = demo_overview(input)?;
    super::run_value(input, &target, &overview, progress, "summary", started)
}

/// Run the map picture subcommand.
pub(crate) fn run_map_picture(
    map: &Path,
    output: &Path,
    side: usize,
    progress: &Progress,
) -> Result<()> {
    ensure_distinct_files(map, Some(output))?;
    let png = map_picture(map, side).with_context(|| format!("draw {}", map.display()))?;
    write_atomic(output, &png).with_context(|| format!("write {}", output.display()))?;
    progress.line(&format!("map picture written to {}", output.display()));
    Ok(())
}
