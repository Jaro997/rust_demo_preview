//! How players wear and hold items.

use std::collections::{BTreeMap, HashMap};

use serde::Serialize;

use super::arms::{self, Arms, Sprint};
use super::rig::{Rig, overrides};
use super::view::{Gloves, gloves};
use super::{asset, cached, euler, game_object, mirror_position, mirror_rotation, reference, text};
use crate::GameAssets;
use crate::door::{Rows, rows};
use crate::error::{GameFilesError, Result};
use crate::graph::{Graph, Value};
use crate::matrix::{Matrix, point};
use crate::path_id::path_id;
use crate::scene::{Placement, name};

/// The parts of a weapon that something can be put on.
const SOCKETS: [&str; 3] = ["scope.attachment", "flashlight.attachment", "barrel"];
/// Ending of the prefabs that define items.
const ITEM: &str = ".item.prefab";

/// Where something hangs on a bone, in metres and as a rotation.
#[derive(Serialize)]
pub(super) struct Mount {
    bone: String,
    position: [f64; 3],
    rotation: [f64; 4],
}

/// How clothes move the things that hang on a player, in the frame of those things' bone.
#[derive(Serialize)]
struct Shift {
    /// The place on the body, as in [`Held::slot`].
    slot: u32,
    /// The clothes with the highest number win.
    priority: f64,
    position: [f64; 3],
    rotation: [f64; 4],
    /// Position and rotation for things on the right side of a backpack.
    right: ([f64; 3], [f64; 4]),
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Wear {
    male: Option<String>,
    female: Option<String>,
    /// Parts of the body that it replaces, as Unity's flags: 1 torso, 2 feet,
    /// 4 hands, 8 legs, 16 head.
    hides_skin: u32,
    /// Hair that it hides: 1 head, 2 eyebrows, 4 face.
    hides_hair: u32,
    /// Number of the shape that hair takes below it, or zero.
    hair_shape: u32,
    backpack: bool,
    shifts: Vec<Shift>,
    /// What the player sees of it on their own arms.
    gloves: Option<Gloves>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Held {
    /// Lowercase prefab path without the extension, as the models are named.
    model: String,
    bone: String,
    /// Movements that it brings, by the movement that they replace.
    clips: HashMap<String, String>,
    /// How it moves the arms on its own, for things without `clips`.
    arms: Option<Arms>,
    /// How the player carries it in a fast run.
    sprint: Option<Sprint>,
    /// Where it hangs when the player holds something else.
    holster: Option<Mount>,
    /// The same with a backpack on.
    backpack_holster: Option<Mount>,
    /// The game's number: 0 back, 1 right thigh, 2 left thigh, 3 shield.
    slot: u32,
    /// It hangs on the right side of a backpack.
    right: bool,
    /// End of the barrel in the frame of the model.
    muzzle: Option<Muzzle>,
    /// Where sights, lamps, and silencers sit, by the number that a demo has for the name.
    sockets: BTreeMap<u32, Rows>,
    /// Seconds between two shots.
    repeat: f64,
}

#[derive(Serialize)]
struct Muzzle {
    position: [f64; 3],
    direction: [f64; 3],
}

#[derive(Serialize)]
pub(super) struct Item {
    name: String,
    wear: Option<Wear>,
    held: Option<Held>,
}

/// The components that scripts add, in the order of the file.
pub(super) fn scripts<'g>(graph: &'g Graph<'_>) -> impl Iterator<Item = usize> + 'g {
    (0..graph.len()).filter(|object| graph.class(*object) == "MonoBehaviour")
}

/// The first script with a field of this name.
pub(super) fn script(graph: &Graph<'_>, field: &str) -> Option<usize> {
    scripts(graph).find(|object| graph.field(*object, field) != Value::Null)
}

/// Item prefabs by short name.
pub(super) fn index(game: &GameAssets) -> Result<HashMap<String, String>> {
    let mut items = HashMap::new();
    for path in game.prefabs().filter(|path| path.ends_with(ITEM)) {
        let data = game.prefab_data(path)?;
        let graph = Graph::parse(&data)?;
        if let Some(object) = script(&graph, "shortname") {
            let name = text(&graph, graph.field(object, "shortname"));
            items.insert(name.to_owned(), path.to_owned());
        }
    }
    Ok(items)
}

/// A set of flags. The game writes the full set as minus one.
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "a set of a few flags"
)]
fn flags(graph: &Graph<'_>, object: usize, key: &str) -> u32 {
    match graph.number(graph.field(object, key), 0.0) {
        all if all < 0.0 => u32::MAX,
        some => some as u32,
    }
}

/// The entity that a player holds with this item, by its lowercase prefab path.
pub(super) fn held_prefab(game: &GameAssets, name: &str) -> Result<String> {
    let items = cached(&game.people.items, || index(game))?;
    let data = game.prefab_data(items.get(name).ok_or(GameFilesError::Missing)?)?;
    let graph = Graph::parse(&data)?;
    let guid = script(&graph, "defaultBone")
        .and_then(|object| reference(&graph, graph.field(object, "entityPrefab")));
    let path = guid.and_then(|guid| game.prefab_path(&guid));
    path.map(str::to_owned).ok_or(GameFilesError::Missing)
}

pub(super) fn item(game: &GameAssets, name: &str) -> Result<Item> {
    let items = cached(&game.people.items, || index(game))?;
    let data = game.prefab_data(items.get(name).ok_or(GameFilesError::Missing)?)?;
    let graph = Graph::parse(&data)?;
    let linked = |object, key| {
        let guid = reference(&graph, graph.field(object, key))?;
        game.prefab_path(&guid).map(str::to_owned)
    };
    let wear = script(&graph, "entityPrefabFemale")
        .map(|object| {
            let male = linked(object, "entityPrefab");
            let female = linked(object, "entityPrefabFemale");
            let mut wear = wear(game, male, female)?;
            wear.gloves = gloves(game, &graph, object);
            Ok(wear)
        })
        .transpose()?;
    let held = script(&graph, "defaultBone")
        .and_then(|object| linked(object, "entityPrefab"))
        .map(|path| held(game, &*game.rig()?, &path))
        .transpose()?
        .flatten();
    Ok(Item {
        name: name.to_owned(),
        wear,
        held,
    })
}

/// The shifts that clothes bring. A script with other offsets has no `rotationOffset`.
fn shifts(graph: &Graph<'_>) -> Vec<Shift> {
    let Some(object) = script(graph, "Offsets") else {
        return Vec::new();
    };
    let place = |entry, position, rotation| {
        let vector = |key| graph.vector(graph.member(entry, key), [0.0; 3]);
        (
            mirror_position(vector(position)),
            mirror_rotation(euler(vector(rotation))),
        )
    };
    graph
        .list(graph.field(object, "Offsets"))
        .filter(|entry| graph.member(*entry, "rotationOffset") != Value::Null)
        .map(|entry| {
            let (position, rotation) = place(entry, "offset", "rotationOffset");
            Shift {
                slot: match graph.number(graph.member(entry, "type"), 0.0) {
                    slot if slot > 1.5 => 2,
                    slot if slot > 0.5 => 1,
                    _ => 0,
                },
                priority: graph.number(graph.member(entry, "priority"), 0.0),
                position,
                rotation,
                right: place(
                    entry,
                    "rightBackpackSlotOffset",
                    "rightBackpackSlotRotationOffset",
                ),
            }
        })
        .collect()
}

fn wear(game: &GameAssets, male: Option<String>, female: Option<String>) -> Result<Wear> {
    let mut wear = Wear {
        hides_skin: 0,
        hides_hair: 0,
        hair_shape: 0,
        backpack: false,
        shifts: Vec::new(),
        gloves: None,
        male: None,
        female: None,
    };
    if let Some(path) = male.as_ref().or(female.as_ref()) {
        let data = game.prefab_data(path)?;
        let graph = Graph::parse(&data)?;
        if let Some(object) = script(&graph, "removeSkin") {
            wear.hides_skin = flags(&graph, object, "removeSkin");
            wear.hides_hair = flags(&graph, object, "removeHair");
            wear.hair_shape = flags(&graph, object, "deformHair");
            wear.backpack = flags(&graph, object, "IsBackpack") != 0;
        }
        wear.shifts = shifts(&graph);
    }
    wear.male = male;
    wear.female = female;
    Ok(wear)
}

fn mount(graph: &Graph<'_>, info: Value, position: &str, rotation: &str) -> Option<Mount> {
    let bone = text(graph, graph.member(info, "holsterBone"));
    let vector = |key| graph.vector(graph.member(info, key), [0.0; 3]);
    (!bone.is_empty()).then(|| Mount {
        bone: bone.to_owned(),
        position: mirror_position(vector(position)),
        rotation: mirror_rotation(euler(vector(rotation))),
    })
}

/// How an entity is held, or `None` when it is no such entity.
fn held(game: &GameAssets, rig: &Rig, path: &str) -> Result<Option<Held>> {
    let data = game.prefab_data(path)?;
    let graph = Graph::parse(&data)?;
    let Some(object) = script(&graph, "handBone") else {
        return Ok(None);
    };
    let clips = match asset(graph.field(object, "HoldAnimationOverride")) {
        Some((guid, _)) => overrides(game, &guid)?.0,
        None => HashMap::new(),
    };
    let info = graph.field(object, "holsterInfo");
    let shown = graph.number(graph.member(info, "displayWhenHolstered"), 0.0) != 0.0;
    let hang = |position, rotation| {
        shown
            .then(|| mount(&graph, info, position, rotation))
            .flatten()
    };
    let muzzle = game_object(&graph, graph.field(object, "MuzzlePoint"));
    let mut placement = Placement::new(&graph);
    let mut sockets = BTreeMap::new();
    for object in (0..graph.len()).filter(|object| graph.class(*object) == "GameObject") {
        let name = name(&graph, object).to_lowercase();
        if SOCKETS.contains(&name.as_str()) {
            let place = || rows(&placement.of(object).0);
            sockets.entry(path_id(&name)).or_insert_with(place);
        }
    }
    Ok(Some(Held {
        model: path.trim_end_matches(".prefab").to_owned(),
        bone: match text(&graph, graph.field(object, "handBone")) {
            "" => "r_prop",
            bone => bone,
        }
        .to_owned(),
        clips,
        arms: arms::arms(game, rig, &graph)?,
        sprint: arms::sprint(game, rig, &graph)?,
        holster: hang("holsterOffset", "holsterRotationOffset"),
        backpack_holster: hang("backpackHolsterOffset", "backpackHolsterRotationOffset"),
        slot: match graph.number(graph.member(info, "slot"), 0.0) {
            slot if slot > 2.5 => 3,
            slot if slot > 1.5 => 2,
            slot if slot > 0.5 => 1,
            _ => 0,
        },
        right: graph.number(graph.member(info, "backpackSlot"), 0.0) > 0.5,
        muzzle: muzzle.map(|muzzle| {
            let placed: Matrix = placement.of(muzzle).0;
            let [from, to] = [[0.0; 3], [0.0, 0.0, 1.0]].map(|at| point(&placed, at));
            Muzzle {
                position: mirror_position(from),
                direction: mirror_position(std::array::from_fn(|k| to[k] - from[k])),
            }
        }),
        sockets,
        repeat: graph.number(graph.field(object, "repeatDelay"), 0.0),
    }))
}

impl Rig {
    /// The bone with this name.
    pub(super) fn bone(&self, name: &str) -> Option<usize> {
        self.numbers.get(name).copied()
    }
}
