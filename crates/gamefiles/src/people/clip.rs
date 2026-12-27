//! Movements: sampled tracks of positions and rotations (`FCLP` version 2), or an
//! asset with curves, which is sampled here.
//!
//! The file for the viewer: the head that `docs/game-files.md` describes, then the
//! numbers of all tracks.

use serde::Serialize;

use super::rig::Rig;
use super::{mirror_position, mirror_rotation, parse_hex};
use crate::GameAssets;
use crate::bytes::{Section, f32_at, index_at, u8_at, u16_at};
use crate::error::{GameFilesError, Result};
use crate::graph::{Graph, Value};
use crate::model::{file, narrow};
use crate::sounds::moments::steps;
use crate::store::Kind;

const DAMAGED: GameFilesError = GameFilesError::Damaged("a movement");
/// Samples per second of a movement that is stored as curves.
const RATE: f64 = 30.0;
const VERSION: u16 = 2;
const TRACK_BYTES: usize = 20;
const MAX_FRAMES: usize = 100_000;
const POSITION: u8 = 0;
const ROTATION: u8 = 1;

#[derive(Serialize)]
pub(crate) struct Track {
    pub(crate) bone: usize,
    /// Four numbers per key and a rotation, or three and a position.
    pub(crate) rotation: bool,
    /// One, or as many as the clip has frames.
    pub(crate) keys: usize,
    /// First number after the head.
    pub(crate) first: usize,
}

#[derive(Serialize)]
pub(crate) struct Clip {
    pub(crate) duration: f32,
    pub(crate) frames: usize,
    looped: bool,
    /// Share of the length at which a foot comes down, and whether it is the right one.
    steps: Vec<(f32, bool)>,
    pub(crate) tracks: Vec<Track>,
}

pub(super) fn build(game: &GameAssets, name: &str) -> Result<Vec<u8>> {
    on(game, name, &*game.rig()?)
}

/// The same for another skeleton.
pub(super) fn on(game: &GameAssets, name: &str, rig: &Rig) -> Result<Vec<u8>> {
    Ok(pack(load(game, name, |path| rig.paths.get(path).copied())?))
}

/// Read the movement `<GUID>.<file id>`: its tracks, and the numbers of all of them,
/// mirrored for the viewer. `bone` gives the number of the object at a path.
pub(crate) fn load(
    game: &GameAssets,
    name: &str,
    bone: impl Fn(&str) -> Option<usize>,
) -> Result<(Clip, Vec<f32>)> {
    let (guid, id) = name.split_once('.').ok_or(GameFilesError::Missing)?;
    let guid = parse_hex(guid).ok_or(GameFilesError::Missing)?;
    let id: i64 = id.parse().map_err(|_| GameFilesError::Missing)?;
    let entry = game
        .store
        .find(&guid)?
        .into_iter()
        .find(|entry| entry.kind == Some(Kind::Clip) && entry.number == id);
    let Some(entry) = entry else {
        let data = game.data(&guid)?;
        return sample(&Graph::parse(&data)?, bone);
    };
    let data = game.store.read(&entry)?;
    if data.get(..4) != Some(b"FCLP".as_slice()) {
        return Err(GameFilesError::Damaged("a movement has another type"));
    }
    let version = u16_at(&data, 4).unwrap_or_default();
    if version != VERSION {
        return Err(GameFilesError::Unsupported {
            what: "movement",
            version,
        });
    }
    read(&data, bone).ok_or(DAMAGED)
}

fn pack((clip, numbers): (Clip, Vec<f32>)) -> Vec<u8> {
    let mut bytes = file(*b"RDPC", 1, &clip);
    bytes.extend(numbers.iter().flat_map(|number| number.to_le_bytes()));
    bytes
}

/// One key of a curve: its time, and value, slope before, and slope after of each axis.
type Key<const N: usize> = (f64, [[f64; 3]; N]);

fn keys<const N: usize>(graph: &Graph<'_>, curve: Value) -> Vec<Key<N>> {
    const AXES: [&str; 4] = ["x", "y", "z", "w"];
    let list = graph.member(graph.member(curve, "curve"), "m_Curve");
    graph
        .list(list)
        .map(|key| {
            let read = |part, axis| {
                let value = graph.member(graph.member(key, part), axis);
                graph.number(value, 0.0)
            };
            let axis = |k: usize| ["value", "inSlope", "outSlope"].map(|part| read(part, AXES[k]));
            let time = graph.number(graph.member(key, "time"), 0.0);
            (time, std::array::from_fn(axis))
        })
        .collect()
}

/// The value of a curve at a time.
fn at<const N: usize>(keys: &[Key<N>], time: f64) -> Option<[f64; N]> {
    let next = keys.partition_point(|(start, _)| *start <= time);
    let (from, before) = keys.get(next.saturating_sub(1))?;
    let Some((to, after)) = keys.get(next).filter(|_| next > 0) else {
        return Some(before.map(|[value, ..]| value));
    };
    let width = to - from;
    let share = (time - from) / width;
    let (square, cube) = (share * share, share * share * share);
    Some(std::array::from_fn(|k| {
        let ([start, _, leaving], [end, arriving, _]) = (before[k], after[k]);
        // An endless slope marks a value that stays until the next key.
        if !(leaving.is_finite() && arriving.is_finite()) {
            return start;
        }
        start * (2.0 * cube - 3.0 * square + 1.0)
            + leaving * width * (cube - 2.0 * square + share)
            + end * (3.0 * square - 2.0 * cube)
            + arriving * width * (cube - square)
    }))
}

/// Sample the curves of a movement that the game stores as an asset.
fn sample(graph: &Graph<'_>, bone: impl Fn(&str) -> Option<usize>) -> Result<(Clip, Vec<f32>)> {
    let object = (0..graph.len())
        .find(|object| graph.class(*object) == "AnimationClip")
        .ok_or(GameFilesError::Missing)?;
    let settings = graph.field(object, "m_AnimationClipSettings");
    let setting = |key| graph.number(graph.member(settings, key), 0.0);
    let (start, end) = (setting("m_StartTime"), setting("m_StopTime"));
    let duration = (end - start).max(0.0);
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "clamped to a small count"
    )]
    let steps = (duration * RATE).round().clamp(1.0, 10_000.0) as usize;
    let mut clip = Clip {
        duration: narrow(duration),
        frames: steps + 1,
        looped: setting("m_LoopTime") != 0.0,
        steps: Vec::new(),
        tracks: Vec::new(),
    };
    let mut numbers = Vec::new();
    #[expect(clippy::cast_precision_loss, reason = "a small count")]
    let times: Vec<f64> = (0..=steps)
        .map(|step| start + duration * step as f64 / steps as f64)
        .collect();
    let target = |curve| bone(super::text(graph, graph.member(curve, "path")));
    for curve in graph.list(graph.field(object, "m_RotationCurves")) {
        let Some(bone) = target(curve) else { continue };
        let keys = keys::<4>(graph, curve);
        clip.tracks.push(Track {
            bone,
            rotation: true,
            keys: times.len(),
            first: numbers.len(),
        });
        for time in &times {
            let value = at(&keys, *time).ok_or(DAMAGED)?;
            let length = value.iter().map(|v| v * v).sum::<f64>().sqrt().max(1e-9);
            numbers.extend(mirror_rotation(value.map(|v| v / length)).map(narrow));
        }
    }
    for curve in graph.list(graph.field(object, "m_PositionCurves")) {
        let Some(bone) = target(curve) else { continue };
        let keys = keys::<3>(graph, curve);
        clip.tracks.push(Track {
            bone,
            rotation: false,
            keys: times.len(),
            first: numbers.len(),
        });
        for time in &times {
            let value = at(&keys, *time).ok_or(DAMAGED)?;
            numbers.extend(mirror_position(value).map(narrow));
        }
    }
    if clip.tracks.is_empty() {
        return Err(GameFilesError::Missing);
    }
    Ok((clip, numbers))
}

fn read(data: &[u8], bone: impl Fn(&str) -> Option<usize>) -> Option<(Clip, Vec<f32>)> {
    let tracks = Section::read(data, 0x30, TRACK_BYTES)?;
    let values = Section::read(data, 0x40, 4)?;
    let names = Section::read(data, 0x60, 1)?;
    let names = data.get(names.start..names.start.checked_add(names.count)?)?;
    let frames = index_at(data, 0x20)?.clamp(1, MAX_FRAMES);
    let mut clip = Clip {
        duration: f32_at(data, 0x18)?,
        frames,
        looped: index_at(data, 0x24)? != 0,
        steps: steps(data),
        tracks: Vec::new(),
    };
    let mut numbers = Vec::new();
    for index in 0..tracks.count {
        let at = tracks.record(index, TRACK_BYTES)?;
        let kind = u8_at(data, at + 8)?;
        let size = usize::from(u8_at(data, at + 9)?);
        let rotation = match (kind, size) {
            (POSITION, 3) => false,
            (ROTATION, 4) => true,
            // The bones of players keep their size.
            _ => continue,
        };
        let start = index_at(data, at)?;
        let path = names.get(start..start.checked_add(index_at(data, at + 4)?)?)?;
        let Some(bone) = std::str::from_utf8(path).ok().and_then(&bone) else {
            continue;
        };
        let first = index_at(data, at + 12)?;
        let keys = index_at(data, at + 16)?;
        if keys != 1 && keys != frames {
            return None;
        }
        clip.tracks.push(Track {
            bone,
            rotation,
            keys,
            first: numbers.len(),
        });
        for key in 0..keys {
            let read = |part| {
                let at = first.checked_add(key * size + part)?;
                f32_at(data, values.record(at, 4)?).map(f64::from)
            };
            if rotation {
                let turned = mirror_rotation([read(0)?, read(1)?, read(2)?, read(3)?]);
                numbers.extend(turned.map(narrow));
            } else {
                let moved = mirror_position([read(0)?, read(1)?, read(2)?]);
                numbers.extend(moved.map(narrow));
            }
        }
    }
    Some((clip, numbers))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn curves_pass_through_their_keys() {
        let keys: Vec<Key<1>> = vec![(0.0, [[1.0, 0.0, 0.0]]), (2.0, [[3.0, 0.0, 0.0]])];
        for (time, value) in [(-1.0, 1.0), (0.0, 1.0), (1.0, 2.0), (2.0, 3.0), (5.0, 3.0)] {
            assert_eq!(at(&keys, time), Some([value]));
        }
        assert_eq!(at::<1>(&[], 0.0), None);
    }
}
