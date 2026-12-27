//! The places in a prefab that echo: caves, tunnels, and rooms of monuments.
//!
//! Each one has a collider, in which the game switches it on, and an echo that is
//! full up to one distance from its middle and gone from another one on. Most take
//! the numbers of the echo from an asset that they share.

use std::collections::BTreeMap;

use serde::Serialize;

use super::{asset_guid, known};
use crate::GameAssets;
use crate::error::Result;
use crate::graph::{Graph, Value};
use crate::matrix::{Matrix, multiply};
use crate::people::body;
use crate::scene::Placement;
use crate::store::{Kind, hex};

/// Turns x around, as in the models.
const FLIP: Matrix = [
    -1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0,
];

/// How a room echoes. Levels are in hundredths of a decibel, times in seconds, and
/// frequencies in hertz, as in the engine.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Echo {
    room: f64,
    #[serde(rename = "roomHF")]
    room_high: f64,
    #[serde(rename = "roomLF")]
    room_low: f64,
    decay_time: f64,
    #[serde(rename = "decayHFRatio")]
    decay_high: f64,
    reflections: f64,
    reflections_delay: f64,
    reverb: f64,
    reverb_delay: f64,
    #[serde(rename = "HFReference")]
    high: f64,
    #[serde(rename = "LFReference")]
    low: f64,
    diffusion: f64,
    density: f64,
}

/// The collider around a place, in the frame of `place`.
#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Shape {
    Box {
        center: [f64; 3],
        size: [f64; 3],
    },
    Sphere {
        center: [f64; 3],
        radius: f64,
    },
    /// `axis` is 0, 1, or 2 for x, y, or z.
    Capsule {
        center: [f64; 3],
        radius: f64,
        height: f64,
        axis: f64,
    },
}

#[derive(Serialize)]
struct Zone {
    /// Middle of the echo in the frame of the prefab, with x mirrored.
    at: [f64; 3],
    /// Metres up to which it is full, and from which on it is gone.
    min: f64,
    max: f64,
    /// Axes and origin of the frame of the collider, with x mirrored.
    place: [f64; 12],
    shape: Shape,
    /// Name of its echo.
    echo: String,
}

/// The echoes of a prefab.
#[derive(Serialize)]
pub(crate) struct Reverb {
    echoes: BTreeMap<String, Echo>,
    zones: Vec<Zone>,
}

/// Read the numbers of an echo, each under the first of its names that is there.
fn echo(graph: &Graph<'_>, object: usize, zone: bool) -> Echo {
    let number = |own: &str, engine: &str, default| {
        graph.number(
            graph.field(object, if zone { engine } else { own }),
            default,
        )
    };
    // The defaults are those of the engine.
    Echo {
        room: number("room", "m_Room", -1000.0),
        room_high: number("roomHF", "m_RoomHF", -100.0),
        room_low: number("roomLF", "m_RoomLF", 0.0),
        decay_time: number("decayTime", "m_DecayTime", 1.49),
        decay_high: number("decayHFRatio", "m_DecayHFRatio", 0.83),
        reflections: number("reflections", "m_Reflections", -2602.0),
        reflections_delay: number("reflectionsDelay", "m_ReflectionsDelay", 0.007),
        reverb: number("reverb", "m_Reverb", 200.0),
        reverb_delay: number("reverbDelay", "m_ReverbDelay", 0.011),
        high: number("HFReference", "m_HFReference", 5000.0),
        low: number("LFReference", "m_LFReference", 250.0),
        diffusion: number("diffusion", "m_Diffusion", 100.0),
        density: number("density", "m_Density", 100.0),
    }
}

fn shape(graph: &Graph<'_>, collider: usize) -> Option<Shape> {
    let field = |key| graph.field(collider, key);
    let mut center = graph.vector(field("m_Center"), [0.0; 3]);
    center[0] = -center[0];
    let radius = graph.number(field("m_Radius"), 0.5);
    Some(match graph.class(collider) {
        "BoxCollider" => Shape::Box {
            center,
            size: graph.vector(field("m_Size"), [1.0; 3]),
        },
        "SphereCollider" => Shape::Sphere { center, radius },
        "CapsuleCollider" => Shape::Capsule {
            center,
            radius,
            height: graph.number(field("m_Height"), 2.0),
            axis: graph.number(field("m_Direction"), 1.0),
        },
        _ => return None,
    })
}

/// The echoes of a prefab, which has none in most cases.
pub(super) fn read(game: &GameAssets, prefab: &str) -> Result<Reverb> {
    let data = game.prefab_data(prefab)?;
    let graph = Graph::parse(&data)?;
    let mut placement = Placement::new(&graph);
    let mut found = Reverb {
        echoes: BTreeMap::new(),
        zones: Vec::new(),
    };
    let own = |value, class: Option<&str>| match value {
        Value::Object(object) if class.is_none_or(|class| graph.class(object) == class) => {
            Some(object)
        }
        _ => None,
    };
    for object in 0..graph.len() {
        let Some(source) = own(graph.field(object, "reverbZone"), Some("AudioReverbZone")) else {
            continue;
        };
        let (Some(owner), Some(center)) = (graph.owner(object), graph.owner(source)) else {
            continue;
        };
        // Some name their collider, and the others stand next to it.
        let named = own(graph.field(object, "trigger"), None);
        let mut colliders = named.into_iter().chain(graph.components(owner));
        let found_shape = colliders.find_map(|object| Some((object, shape(&graph, object)?)));
        let Some((collider, shape)) = found_shape else {
            continue;
        };
        let (at, active) = placement.of(center);
        let holder = graph.owner(collider).unwrap_or(owner);
        let (frame, near) = placement.of(holder);
        if !active || !near {
            continue;
        }
        let frame = multiply(&multiply(&FLIP, &frame), &FLIP);
        let shared = asset_guid(graph.field(object, "reverbSettings"));
        let (name, numbers) = if let Some(guid) = shared {
            let read = known(&game.sounds.echoes, &guid, || {
                let Some(entry) = game.store.find_kind(&guid, Kind::Data)? else {
                    return Ok(None);
                };
                let data = game.store.read(&entry)?;
                let graph = Graph::parse(&data)?;
                Ok(Some(echo(&graph, body(&graph), false)))
            })?;
            (hex(&guid), read)
        } else {
            let numbers = echo(&graph, source, true);
            // Zones with the same numbers share a name, whatever their prefab is.
            let name = format!(
                "{} {} {} {} {}",
                numbers.room,
                numbers.room_high,
                numbers.decay_time,
                numbers.reflections,
                numbers.reverb
            );
            (name, Some(numbers))
        };
        let Some(numbers) = numbers else {
            continue;
        };
        found.echoes.entry(name.clone()).or_insert(numbers);
        let number = |key, default| graph.number(graph.field(source, key), default);
        let part = |row: usize, column: usize| frame[column * 4 + row];
        found.zones.push(Zone {
            at: [-at[12], at[13], at[14]],
            min: number("m_MinDistance", 10.0),
            max: number("m_MaxDistance", 15.0),
            place: std::array::from_fn(|k| part(k % 3, k / 3)),
            shape,
            echo: name,
        });
    }
    Ok(found)
}
