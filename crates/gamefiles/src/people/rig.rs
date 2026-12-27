//! The skeleton that all players share.

use std::collections::{BTreeMap, HashMap};

use serde::Serialize;

use super::controller::{self, Controller};
use super::gestures::{self, Gesture};
use super::{PLAYER, asset, body, game_object, mirror_position, mirror_rotation, text};
use crate::GameAssets;
use crate::error::{GameFilesError, Result};
use crate::graph::{Graph, Value};
use crate::matrix::Matrix;
use crate::scene::{Placement, name};
use crate::store::Guid;

const DAMAGED: GameFilesError = GameFilesError::Damaged("the skeleton of the player");
/// `Gesture.Sleeping.overrideController`.
const SLEEPING: Guid = [
    0xd4, 0x11, 0x1a, 0x7e, 0x3d, 0xc3, 0xd6, 0xf3, 0x15, 0x1d, 0x32, 0xec, 0x73, 0x3c, 0x69, 0x6a,
];
/// `Gesture.WoundedFromStanding.overrideController`.
const WOUNDED: Guid = [
    0x64, 0x13, 0x34, 0x01, 0x20, 0x0b, 0xa3, 0xe8, 0x42, 0x6b, 0xe1, 0xce, 0x66, 0x9c, 0xa7, 0xd9,
];
/// Deepest object hierarchy that is followed.
const MAX_DEPTH: usize = 256;

#[derive(Serialize)]
pub(super) struct Bone {
    pub(super) name: String,
    /// Always an earlier bone.
    parent: Option<usize>,
    position: [f64; 3],
    rotation: [f64; 4],
}

impl Bone {
    /// A bone at a place in Unity's coordinates.
    pub(super) fn new(
        name: &str,
        parent: Option<usize>,
        position: [f64; 3],
        rotation: [f64; 4],
    ) -> Self {
        Self {
            name: name.to_owned(),
            parent,
            position: mirror_position(position),
            rotation: mirror_rotation(rotation),
        }
    }
}

#[derive(Default, Serialize)]
pub(super) struct Rig {
    pub(super) bones: Vec<Bone>,
    controller: Controller,
    /// Movements of empty hands, by the movement that they replace.
    unarmed: HashMap<String, String>,
    /// Movements of players who lie on the ground, in the same way.
    sleeping: HashMap<String, String>,
    wounded: HashMap<String, String>,
    /// What players do on purpose, by the number of the game.
    gestures: BTreeMap<u32, Gesture>,
    #[serde(skip)]
    pub(super) numbers: HashMap<String, usize>,
    /// Bones by the path that movements use.
    #[serde(skip)]
    pub(super) paths: HashMap<String, usize>,
    /// Rest pose of each bone in the frame of the player, in Unity's coordinates.
    #[serde(skip)]
    pub(super) rest: Vec<Matrix>,
    /// Bones in the order in which meshes without a list of their own count them.
    #[serde(skip)]
    pub(super) skeleton: Vec<Option<usize>>,
}

/// Path of a game object below the root, as movements spell it.
pub(crate) fn path(graph: &Graph<'_>, object: usize) -> String {
    let mut names = Vec::new();
    let mut at = object;
    while let Some(parent) = graph.parent(at)
        && names.len() < MAX_DEPTH
    {
        names.push(name(graph, at));
        at = parent;
    }
    names.reverse();
    names.join("/")
}

/// The game objects that are the bones of a skeleton component.
pub(super) fn bones(graph: &Graph<'_>) -> Vec<usize> {
    let list = |object| graph.list(graph.field(object, "Bones"));
    (0..graph.len())
        .filter(|object| {
            graph.class(*object) == "MonoBehaviour" && graph.field(*object, "Source") != Value::Null
        })
        .map(|object| {
            list(object)
                .filter_map(|bone| game_object(graph, bone))
                .collect::<Vec<_>>()
        })
        .find(|bones| !bones.is_empty())
        .unwrap_or_default()
}

/// The movement with which a gesture begins.
pub(crate) struct GestureClip {
    /// Number of the gesture.
    pub(crate) gesture: u32,
    pub(crate) clip: String,
    pub(crate) speed: f64,
    /// Seconds after which a gesture that does not go on is over.
    pub(crate) end: Option<f64>,
}

impl Rig {
    pub(super) fn read(game: &GameAssets) -> Result<Self> {
        let data = game.prefab_data(PLAYER)?;
        let graph = Graph::parse(&data)?;
        // Objects of a prefab stand behind their parents.
        let mut objects = bones(&graph);
        let depth = |object: usize| {
            std::iter::successors(graph.parent(object), |parent| graph.parent(*parent))
                .take(MAX_DEPTH)
                .count()
        };
        objects.sort_by_key(|object| (depth(*object), *object));
        let of_object: HashMap<usize, usize> = objects
            .iter()
            .enumerate()
            .map(|(index, object)| (*object, index))
            .collect();
        let mut placement = Placement::new(&graph);
        let mut rig = Self::default();
        for (index, &object) in objects.iter().enumerate() {
            let transform = graph.component(object, "Transform").ok_or(DAMAGED)?;
            let vector = |key| graph.vector(graph.field(transform, key), [0.0; 3]);
            let rotation = graph.field(transform, "m_LocalRotation");
            let parent = graph.parent(object);
            let known = parent.and_then(|parent| of_object.get(&parent).copied());
            // The page only walks the bones, so nothing may stand between them.
            if known.is_none() && parent.is_some_and(|parent| graph.parent(parent).is_some()) {
                return Err(DAMAGED);
            }
            rig.bones.push(Bone::new(
                name(&graph, object),
                known,
                vector("m_LocalPosition"),
                graph.vector(rotation, [0.0, 0.0, 0.0, 1.0]),
            ));
            rig.numbers
                .entry(name(&graph, object).to_owned())
                .or_insert(index);
            rig.paths.insert(path(&graph, object), index);
            rig.rest.push(placement.of(object).0);
        }
        let model = (0..graph.len())
            .find(|object| graph.field(*object, "DefaultHoldType") != Value::Null)
            .ok_or(DAMAGED)?;
        let hold = asset(graph.field(model, "DefaultHoldType")).ok_or(DAMAGED)?;
        let (unarmed, base) = overrides(game, &hold.0)?;
        rig.unarmed = unarmed;
        // An update of the game can drop these. Such players stand then.
        rig.sleeping = overrides(game, &SLEEPING).unwrap_or_default().0;
        rig.wounded = overrides(game, &WOUNDED).unwrap_or_default().0;
        // Without them, players make no gestures.
        rig.gestures = gestures::read(game).unwrap_or_default();
        rig.controller = controller::read(game, &rig, &base.ok_or(DAMAGED)?)?;
        if rig.bones.is_empty() {
            return Err(DAMAGED);
        }
        Ok(rig)
    }

    /// The movement with which each gesture begins.
    pub(super) fn gesture_clips(&self) -> Vec<GestureClip> {
        let clips = self.gestures.iter().filter_map(|(id, gesture)| {
            let layer = if gesture.full {
                "PlayerGestureFullBody"
            } else {
                "PlayerGestureUpperBody"
            };
            let (clip, speed) = self.controller.clip(layer, &gesture.state)?;
            Some(GestureClip {
                gesture: *id,
                clip: clip.to_owned(),
                speed,
                end: (!gesture.looped).then_some(gesture.seconds),
            })
        });
        clips.collect()
    }

    /// The bones that a mask of the state machine selects.
    pub(super) fn masked(&self, game: &GameAssets, mask: &Guid) -> Result<Vec<usize>> {
        let data = game.data(mask)?;
        let graph = Graph::parse(&data)?;
        let elements = graph.field(body(&graph), "m_Elements");
        let mut bones: Vec<usize> = graph
            .list(elements)
            .filter(|element| graph.number(graph.member(*element, "m_Weight"), 0.0) > 0.0)
            .filter_map(|element| {
                let path = text(&graph, graph.member(element, "m_Path"));
                self.paths.get(path).copied()
            })
            .collect();
        bones.sort_unstable();
        bones.dedup();
        Ok(bones)
    }
}

/// The movements that an override replaces, and the state machine it belongs to.
pub(crate) fn overrides(
    game: &GameAssets,
    guid: &Guid,
) -> Result<(HashMap<String, String>, Option<Guid>)> {
    let data = game.data(guid)?;
    let graph = Graph::parse(&data)?;
    let object = body(&graph);
    let clips = graph
        .list(graph.field(object, "m_Clips"))
        .filter_map(|clip| {
            let side = |key| asset(graph.member(clip, key)).map(super::asset_name);
            Some((side("m_OriginalClip")?, side("m_OverrideClip")?))
        })
        .collect();
    let base = asset(graph.field(object, "m_Controller")).map(|(guid, _)| guid);
    Ok((clips, base))
}
