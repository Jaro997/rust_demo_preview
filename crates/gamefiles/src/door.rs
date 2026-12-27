//! How the moving parts of a door swing, and where its lock hangs.
//!
//! The Animator of a door names a controller, whose states `open` and `close` play one
//! movement each. Such a movement turns or slides a few objects of the prefab, and
//! everything below them goes along: the wings, the handle, the lock.
//!
//! A door at rest is one model, like everything else. Only while it moves does the
//! viewer draw one model for each moving object, and one for the frame.

use std::collections::{BTreeMap, HashMap};

use serde::Serialize;

use crate::GameAssets;
use crate::effects::switched;
use crate::error::{GameFilesError, Result};
use crate::graph::{Graph, Value};
use crate::matrix::{Matrix, inverse, multiply};
use crate::model::{self, Model, narrow};
use crate::path_id::path_id;
use crate::people::clip::{Clip, load};
use crate::people::{
    asset, asset_name, game_object, json, mirror_position, mirror_rotation, path, text,
};
use crate::scene::{Changes, Placement, Renderer, changed_renderers, name};
use crate::store::Entry;

/// Between the path of a prefab and the variant of its model.
pub(crate) const MARK: char = '~';
/// Most objects of a prefab with a door. Everything larger is a building.
const MAX_OBJECTS: usize = 20_000;
/// A part moves when a point one metre away from the middle does by this much, in metres.
const MOVES: f64 = 0.002;

type Local = ([f64; 3], [f64; 4]);

/// One direction of a door, with the objects that it moves.
struct Swing {
    seconds: f64,
    /// Local position and rotation of every object in each frame.
    frames: Vec<HashMap<usize, Local>>,
}

/// Three rows and four columns of a transform for the viewer, row by row.
pub(crate) type Rows = [f32; 12];

#[derive(Serialize)]
struct SwingRecord {
    seconds: f32,
    /// For each frame the move of every part, away from where the model has it.
    frames: Vec<Vec<Rows>>,
}

/// A place that another entity can hang on.
#[derive(Serialize)]
struct Bone {
    at: Rows,
    /// The moving part that it goes along with.
    #[serde(skip_serializing_if = "Option::is_none")]
    part: Option<usize>,
}

/// Where a player sits.
#[derive(Serialize)]
struct Seat {
    at: Rows,
    #[serde(skip_serializing_if = "Option::is_none")]
    eyes: Option<Rows>,
}

#[derive(Serialize)]
struct Record {
    /// By the number that a demo has for the name.
    bones: BTreeMap<u32, Bone>,
    /// Number of moving parts that show something. The ones after them only carry a bone.
    parts: usize,
    /// Something visible stays where it is while the parts move.
    frame: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    open: Option<SwingRecord>,
    #[serde(skip_serializing_if = "Option::is_none")]
    close: Option<SwingRecord>,
    #[serde(skip_serializing_if = "Option::is_none")]
    seat: Option<Seat>,
}

/// The seat of the entity itself. The seats of a vehicle are entities of their own.
fn seat(graph: &Graph<'_>) -> Option<Seat> {
    let script = (0..graph.len()).find(|object| {
        graph.field(*object, "mountAnchor") != Value::Null
            && graph
                .owner(*object)
                .is_some_and(|own| graph.parent(own).is_none())
    })?;
    let mut rest = Placement::new(graph);
    let mut place = |key| {
        let object = game_object(graph, graph.field(script, key))?;
        Some(rows(&rest.of(object).0))
    };
    Some(Seat {
        at: place("mountAnchor")?,
        eyes: place("eyePositionOverride"),
    })
}

/// A transform as the viewer uses it: x is mirrored on both sides.
pub(crate) fn rows(m: &Matrix) -> Rows {
    std::array::from_fn(|at| {
        let (row, column) = (at / 4, at % 4);
        let sign = if (column == 0) == (row == 0) {
            1.0
        } else {
            -1.0
        };
        narrow((m[column * 4 + row] * sign * 1e5).round() / 1e5)
    })
}

/// How far a point one metre away from the middle gets.
fn distance(a: &Matrix, b: &Matrix) -> f64 {
    a.iter()
        .zip(b)
        .map(|(a, b)| (a - b).abs())
        .fold(0.0, f64::max)
}

/// The local transforms that a movement gives to objects, frame by frame. A negative
/// speed plays it backwards.
fn swing(placement: &Placement<'_, '_>, clip: &(Clip, Vec<f32>), speed: f64) -> Swing {
    let (clip, numbers) = clip;
    let mut frames = Vec::with_capacity(clip.frames);
    for frame in 0..clip.frames {
        let frame = if speed < 0.0 {
            clip.frames - 1 - frame
        } else {
            frame
        };
        let mut moved: HashMap<usize, Local> = HashMap::new();
        for track in &clip.tracks {
            let size = if track.rotation { 4 } else { 3 };
            let first = track.first + frame.min(track.keys - 1) * size;
            let values = &numbers[first..first + size];
            let own = moved
                .entry(track.bone)
                .or_insert_with(|| placement.local(track.bone));
            if track.rotation {
                let turned = std::array::from_fn(|k| f64::from(values[k]));
                own.1 = mirror_rotation(turned);
            } else {
                own.0 = mirror_position(std::array::from_fn(|k| f64::from(values[k])));
            }
        }
        frames.push(moved);
    }
    Swing {
        seconds: f64::from(clip.duration) / speed.abs().max(0.01),
        frames,
    }
}

/// The movement of the state with this name that moves the most.
fn find(game: &GameAssets, graph: &Graph<'_>, wanted: &str) -> Result<Option<Swing>> {
    let placement = Placement::new(graph);
    let mut best: Option<(f64, Swing)> = None;
    for animator in (0..graph.len()).filter(|object| graph.class(*object) == "Animator") {
        let Some((controller, _)) = asset(graph.field(animator, "m_Controller")) else {
            continue;
        };
        let Some(owner) = graph.owner(animator) else {
            continue;
        };
        // A movement names objects by their path below the Animator.
        let base = path(graph, owner);
        let objects: HashMap<String, usize> = (0..graph.len())
            .filter(|object| graph.class(*object) == "GameObject")
            .filter_map(|object| {
                let whole = path(graph, object);
                let below = match base.as_str() {
                    "" => whole.as_str(),
                    base => whole.strip_prefix(base)?.strip_prefix('/')?,
                };
                Some((below.to_owned(), object))
            })
            .collect();
        let data = game.data(&controller)?;
        let machine = Graph::parse(&data)?;
        for state in 0..machine.len() {
            let Some(clip) = asset(machine.field(state, "m_Motion")) else {
                continue;
            };
            if !text(&machine, machine.field(state, "m_Name")).eq_ignore_ascii_case(wanted) {
                continue;
            }
            let object = |path: &str| objects.get(path).copied();
            let clip = match load(game, &asset_name(clip), object) {
                Ok(clip) => clip,
                Err(error @ GameFilesError::Io { .. }) => return Err(error),
                // One damaged movement leaves the door as it is.
                Err(_) => continue,
            };
            let speed = machine.number(machine.field(state, "m_Speed"), 1.0);
            let swing = swing(&placement, &clip, speed);
            let way = travelled(graph, &swing);
            if best.as_ref().is_none_or(|(most, _)| way > *most) {
                best = Some((way, swing));
            }
        }
    }
    Ok(best.filter(|(way, _)| *way > MOVES).map(|(_, swing)| swing))
}

/// How far a movement brings any object.
fn travelled(graph: &Graph<'_>, swing: &Swing) -> f64 {
    let ends = [swing.frames.first(), swing.frames.last()];
    let [Some(first), Some(last)] = ends else {
        return 0.0;
    };
    let mut places = [first, last].map(|moved| at(graph, moved));
    let mut most: f64 = 0.0;
    for object in first.keys() {
        let [a, b] = [0, 1].map(|end| places[end].of(*object).0);
        most = most.max(distance(&a, &b));
    }
    most
}

fn at<'g, 'a>(graph: &'g Graph<'a>, moved: &HashMap<usize, Local>) -> Placement<'g, 'a> {
    Placement::changed(
        graph,
        Changes {
            moved: moved.clone(),
            ..Changes::default()
        },
    )
}

/// A prefab with the movements of its door.
struct Door {
    open: Option<Swing>,
    close: Option<Swing>,
    /// The objects that move on their own: first those that something visible goes
    /// along with, then those that only a bone hangs on.
    movers: Vec<usize>,
    shown: usize,
}

/// The nearest object up the tree that moves on its own.
fn carrier(graph: &Graph<'_>, moving: &[usize], object: usize) -> Option<usize> {
    let mut next = Some(object);
    while let Some(object) = next {
        if moving.contains(&object) {
            return Some(object);
        }
        next = graph.parent(object);
    }
    None
}

impl Door {
    fn read(game: &GameAssets, graph: &Graph<'_>, renderers: &[Renderer]) -> Result<Self> {
        let open = find(game, graph, "open")?;
        let close = find(game, graph, "close")?;
        let mut moving: Vec<usize> = Vec::new();
        for swing in [&open, &close].into_iter().flatten() {
            let mut rest = Placement::new(graph);
            let first = swing.frames.first().into_iter().flat_map(HashMap::keys);
            for object in first.copied() {
                let still = rest.of(object).0;
                let moves = swing
                    .frames
                    .iter()
                    .any(|moved| distance(&at(graph, moved).of(object).0, &still) > MOVES);
                if moves && !moving.contains(&object) {
                    moving.push(object);
                }
            }
        }
        moving.sort_unstable();
        let mut movers = Vec::new();
        for object in renderers.iter().flat_map(|renderer| &renderer.movers) {
            movers.extend(carrier(graph, &moving, *object));
        }
        movers.sort_unstable();
        movers.dedup();
        let shown = movers.len();
        moving.retain(|object| !movers.contains(object));
        movers.extend(moving);
        Ok(Self {
            open,
            close,
            movers,
            shown,
        })
    }

    fn part(&self, graph: &Graph<'_>, object: usize) -> Option<usize> {
        let carrier = carrier(graph, &self.movers, object)?;
        self.movers.iter().position(|mover| *mover == carrier)
    }

    fn record(&self, graph: &Graph<'_>, swing: &Swing) -> SwingRecord {
        let mut rest = Placement::new(graph);
        let back: Vec<Matrix> = self
            .movers
            .iter()
            .map(|mover| inverse(&rest.of(*mover).0))
            .collect();
        let frame = |moved| {
            let mut place = at(graph, moved);
            let movers = self.movers.iter().zip(&back);
            movers
                .map(|(mover, back)| rows(&multiply(&place.of(*mover).0, back)))
                .collect()
        };
        SwingRecord {
            seconds: narrow(swing.seconds),
            frames: swing.frames.iter().map(frame).collect(),
        }
    }
}

/// The renderers of which some part goes along with moving part `wanted`, or stays with
/// the frame of the door.
fn split(
    graph: &Graph<'_>,
    door: &Door,
    all: Vec<Renderer>,
    wanted: Option<usize>,
) -> Vec<Renderer> {
    let keep = |mut renderer: Renderer| {
        let goes: Vec<bool> = renderer
            .movers
            .iter()
            .map(|mover| door.part(graph, *mover) == wanted)
            .collect();
        if renderer.bones.is_empty() || goes.iter().all(|goes| *goes) {
            return goes.first().copied().unwrap_or(false).then_some(renderer);
        }
        if !goes.contains(&true) {
            return None;
        }
        renderer.only = Some(goes);
        Some(renderer)
    };
    all.into_iter().filter_map(keep).collect()
}

/// Build a variant of the model of a prefab.
///
/// `open` has the door open, `part0` and so on hold what moves with one part of it, at
/// its place in the closed door, `static` holds the rest, and `flags16` shows the prefab
/// as an entity with these flags does.
pub(crate) fn model(
    game: &GameAssets,
    path: &str,
    prefab: &Entry,
    variant: &str,
    finest: usize,
) -> Result<Model> {
    let data = game.store.read(prefab)?;
    let graph = Graph::parse(&data)?;
    if graph.len() > MAX_OBJECTS {
        return Err(GameFilesError::Missing);
    }
    if let Some(flags) = variant.strip_prefix("flags") {
        let flags = flags.parse().map_err(|_| GameFilesError::Missing)?;
        let changes = Changes {
            switched: (0..graph.len())
                .flat_map(|script| switched(&graph, script, flags))
                .collect(),
            ..Changes::default()
        };
        return model::join(game, path, &changed_renderers(&graph, changes), finest);
    }
    let closed = changed_renderers(&graph, Changes::default());
    let door = Door::read(game, &graph, &closed)?;
    let renderers = match variant {
        "open" => {
            let open = door.open.as_ref().and_then(|swing| swing.frames.last());
            let changes = Changes {
                moved: open.ok_or(GameFilesError::Missing)?.clone(),
                ..Changes::default()
            };
            changed_renderers(&graph, changes)
        }
        "static" => split(&graph, &door, closed, None),
        _ => {
            let part = variant.strip_prefix("part");
            let part = part.and_then(|part| part.parse().ok());
            let part = part.filter(|part| *part < door.shown);
            split(
                &graph,
                &door,
                closed,
                Some(part.ok_or(GameFilesError::Missing)?),
            )
        }
    };
    model::join(game, path, &renderers, finest)
}

/// The movements of a door and the places where something hangs or somebody sits on a
/// prefab, as JSON.
pub(crate) fn motion(game: &GameAssets, prefab: &Entry) -> Result<Vec<u8>> {
    let data = game.store.read(prefab)?;
    let graph = Graph::parse(&data)?;
    if graph.len() > MAX_OBJECTS {
        return Err(GameFilesError::Missing);
    }
    let renderers = changed_renderers(&graph, Changes::default());
    let door = Door::read(game, &graph, &renderers)?;
    let frame = !split(&graph, &door, renderers, None).is_empty();
    let mut rest = Placement::new(&graph);
    let mut bones = BTreeMap::new();
    for object in (0..graph.len()).filter(|object| graph.class(*object) == "GameObject") {
        if graph.parent(object).is_none() {
            continue;
        }
        let bone = Bone {
            at: rows(&rest.of(object).0),
            part: door.part(&graph, object),
        };
        let number = path_id(&name(&graph, object).to_lowercase());
        // The game takes the first object with the name, too.
        bones.entry(number).or_insert(bone);
    }
    let record = |swing: &Option<Swing>| swing.as_ref().map(|swing| door.record(&graph, swing));
    Ok(json(&Record {
        bones,
        parts: door.shown,
        frame,
        open: record(&door.open),
        close: record(&door.close),
        seat: seat(&graph),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::matrix::compose;

    #[test]
    fn a_transform_for_the_viewer_mirrors_x() {
        // A quarter turn around y takes +z to +x, and in the viewer to -x.
        let half = std::f64::consts::FRAC_1_SQRT_2;
        let m = rows(&compose([1.0, 2.0, 3.0], [0.0, half, 0.0, half], [1.0; 3]));
        let expected = [0.0, 0.0, -1.0, -1.0, 0.0, 1.0, 0.0, 2.0, 1.0, 0.0, 0.0, 3.0];
        for (value, expected) in m.iter().zip(expected) {
            assert!((value - expected).abs() < 1e-5, "{m:?}");
        }
    }
}
