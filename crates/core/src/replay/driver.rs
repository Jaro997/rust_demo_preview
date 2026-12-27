//! Shared demo decode driver for replay readers and the export pipeline.
//!
//! The constants bound the prefetch waves. [`decode_demo_events`] runs the
//! reader-side decode, normalize, and sink stages for one demo.

use std::ops::ControlFlow;
use std::path::Path;

use crate::contract::Event;
use crate::decode::{DecodeCoverage, Decoder, Observation};
use crate::state::{CatalogSink, Normalizer, Sink};

use super::error::{PipelineError, ReplayError};

/// Input records decoded per prefetch wave. Bounds the source records in
/// flight, not the decoded output.
pub(crate) const WAVE_SLICES: usize = 32_768;
/// Depth of the wave lane between prefetch decode and normalization.
pub(crate) const WAVE_LANE_DEPTH: usize = 2;

/// Decode one demo and pass each normalized event that a player or chat query
/// needs to `on_event`.
///
/// Stops when `on_event` returns [`ControlFlow::Break`]. The return value is the
/// decode coverage, which holds the warnings for the decoded part of the demo.
pub(crate) fn decode_demo_events(
    path: &Path,
    mut on_event: impl FnMut(&Event) -> Result<ControlFlow<()>, ReplayError>,
) -> Result<DecodeCoverage, ReplayError> {
    // The whole demo is in memory before the first callback, so a time range in a
    // query limits decoding and callbacks only, not memory.
    let raw = crate::demo::read_demo_bytes(path)?;
    drive_demo(&raw, &mut CatalogSink::default(), |sink| {
        for event in sink.take_events() {
            if on_event(&event)?.is_break() {
                return Ok(ControlFlow::Break(()));
            }
        }
        Ok(ControlFlow::Continue(()))
    })
}

/// Decode one demo into `sink` and call `after` behind each observation.
///
/// Stops when `after` returns [`ControlFlow::Break`]. The prefetch thread is
/// always joined, so a decoder panic becomes [`PipelineError::StagePanicked`].
pub(crate) fn drive_demo<S: Sink>(
    raw: &[u8],
    sink: &mut S,
    mut after: impl FnMut(&mut S) -> Result<ControlFlow<()>, ReplayError>,
) -> Result<DecodeCoverage, ReplayError> {
    let (header, slices) = crate::demo::scan_demo_bytes(raw)?;
    std::thread::scope(|scope| -> Result<DecodeCoverage, ReplayError> {
        let (dec_tx, dec_rx) =
            std::sync::mpsc::sync_channel::<Vec<Vec<Observation>>>(WAVE_LANE_DEPTH);
        let prefetch_header = header.clone();
        let prefetch = scope.spawn(move || -> Result<DecodeCoverage, ReplayError> {
            let mut decoder = Decoder::new(prefetch_header, None)?;
            for wave in slices.chunks(WAVE_SLICES) {
                let chunks = decoder
                    .decode_slices_chunked(raw, wave)
                    .map_err(ReplayError::Decode)?;
                if dec_tx.send(chunks).is_err() {
                    // The receiver stopped; the coverage so far still describes
                    // the decoded part of the demo.
                    break;
                }
            }
            Ok(decoder.coverage())
        });
        let mut normalizer = Normalizer::new(&header);
        let mut callback_error: Option<ReplayError> = None;
        'outer: for chunks in dec_rx {
            for observation in chunks.into_iter().flatten() {
                if let Err(error) = normalizer.observe(observation, sink) {
                    callback_error = Some(ReplayError::Contract(error));
                    break 'outer;
                }
                match after(sink) {
                    Ok(ControlFlow::Continue(())) => {}
                    Ok(ControlFlow::Break(())) => break 'outer,
                    Err(error) => {
                        callback_error = Some(error);
                        break 'outer;
                    }
                }
            }
        }
        let Ok(finished) = prefetch.join() else {
            return Err(PipelineError::StagePanicked { stage: "decoder" }.into());
        };
        if let Some(error) = callback_error {
            return Err(error);
        }
        finished
    })
}
