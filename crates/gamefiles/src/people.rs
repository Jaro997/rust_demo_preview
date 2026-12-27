//! What the viewer needs to draw players as the game does: the skeleton, the state
//! machine that picks the movements, the movements, the character that belongs to a
//! Steam ID, and the meshes of bodies and clothes.
//!
//! Everything leaves this module in the frame of the viewer, which mirrors x. All
//! meshes are moved into the rest pose of one skeleton, so that one set of bone
//! transforms per player draws the body and everything worn on it.

mod arms;
pub(crate) mod clip;
mod controller;
mod gestures;
mod items;
mod look;
mod part;
mod random;
mod rig;
mod view;

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};

use serde::Serialize;

use crate::GameAssets;
use crate::error::{GameFilesError, Result};
use crate::graph::{AssetRef, Graph, Value};
use crate::store::{Guid, Kind, hex};
pub(crate) use rig::{overrides, path};

pub use random::Appearance;
use rig::{GestureClip, Rig};

/// The prefab of every player.
const PLAYER: &str = "assets/prefabs/player/player_model.prefab";

/// What was already read.
#[derive(Default)]
pub(crate) struct Known {
    rig: Mutex<Option<Arc<Rig>>>,
    /// Item prefabs by short name.
    items: Mutex<Option<Arc<HashMap<String, String>>>>,
    /// Models for the first person by the short name of their item.
    views: Mutex<HashMap<String, Arc<view::View>>>,
}

/// The value of a cell, made on first use. The lock is held meanwhile, so that
/// requests that come together do the work once.
pub(crate) fn cached<T>(
    cell: &Mutex<Option<Arc<T>>>,
    make: impl FnOnce() -> Result<T>,
) -> Result<Arc<T>> {
    let mut cell = cell.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(known) = &*cell {
        return Ok(Arc::clone(known));
    }
    Ok(Arc::clone(cell.insert(Arc::new(make()?))))
}

pub(crate) fn json(document: &impl Serialize) -> Vec<u8> {
    serde_json::to_vec(document).expect("plain data always serializes")
}

impl GameAssets {
    fn rig(&self) -> Result<Arc<Rig>> {
        cached(&self.people.rig, || Rig::read(self))
    }

    /// The skeleton of players and the state machine of their movements, as JSON.
    pub fn player_rig(&self) -> Result<Vec<u8>> {
        Ok(json(&*self.rig()?))
    }

    /// The movement with which each gesture begins.
    pub(crate) fn gesture_clips(&self) -> Result<Vec<GestureClip>> {
        Ok(self.rig()?.gesture_clips())
    }

    /// The character of a player, as JSON. `underwear` is the number of the chosen kind.
    pub fn player_look(
        &self,
        steam_id: u64,
        chosen: Option<Appearance>,
        underwear: Option<u32>,
    ) -> Result<Vec<u8>> {
        Ok(json(&look::character(self, steam_id, chosen, underwear)?))
    }

    /// How players wear and hold the item with this short name, as JSON.
    pub fn player_item(&self, name: &str) -> Result<Vec<u8>> {
        Ok(json(&items::item(self, name)?))
    }

    /// Short names of all items.
    pub fn player_items(&self) -> Result<Vec<String>> {
        let items = cached(&self.people.items, || items::index(self))?;
        Ok(items.keys().cloned().collect())
    }

    /// The lowercase path of the prefab that defines the item with this short name.
    pub fn item_prefab(&self, name: &str) -> Option<String> {
        let items = cached(&self.people.items, || items::index(self)).ok()?;
        items.get(name).cloned()
    }

    /// The meshes of a piece of clothing or of a body, by its lowercase prefab path.
    pub fn player_part(&self, prefab: &str) -> Result<Vec<u8>> {
        part::build(self, prefab)
    }

    /// A movement by the name that the state machine gives.
    pub fn player_clip(&self, name: &str) -> Result<Vec<u8>> {
        clip::build(self, name)
    }

    /// The model of an item in the first person: its skeleton, its state machine, and how
    /// a player aims with it, as JSON.
    pub fn player_view(&self, item: &str) -> Result<Vec<u8>> {
        view::record(self, item)
    }

    /// Meshes on the skeleton of that model, by `<item>/own`, `<item>/hands`, or
    /// `<item>/<lowercase prefab path>`.
    pub fn player_view_part(&self, name: &str) -> Result<Vec<u8>> {
        view::part(self, name)
    }

    /// A movement of that model, by `<item>/<name that the state machine gives>`.
    pub fn player_view_clip(&self, name: &str) -> Result<Vec<u8>> {
        view::clip(self, name)
    }

    /// How a part of a weapon looks in the first person, by the lowercase path of its
    /// entity without the extension, as JSON.
    pub fn player_attachment(&self, path: &str) -> Result<Vec<u8>> {
        view::attachment(self, path)
    }

    pub(crate) fn prefab_data(&self, prefab: &str) -> Result<Vec<u8>> {
        let entry = self.prefabs.get(prefab).ok_or(GameFilesError::Missing)?;
        self.store.read(entry)
    }

    /// The file of an asset that only holds data.
    pub(crate) fn data(&self, guid: &Guid) -> Result<Vec<u8>> {
        let entry = self.store.find_kind(guid, Kind::Data)?;
        self.store.read(&entry.ok_or(GameFilesError::Missing)?)
    }

    /// Lowercase path of a prefab by its GUID.
    pub(crate) fn prefab_path(&self, guid: &Guid) -> Option<&str> {
        let paths = &self.prefabs;
        paths
            .iter()
            .find_map(|(path, entry)| (entry.guid == *guid).then_some(path.as_str()))
    }
}

/// The first object of a data asset, which holds its fields.
pub(crate) fn body(graph: &Graph<'_>) -> usize {
    (0..graph.len())
        .find(|object| graph.field(*object, "m_Name") != Value::Null)
        .unwrap_or(0)
}

pub(crate) fn asset(value: Value) -> Option<AssetRef> {
    match value {
        Value::Asset(asset) => Some(asset),
        _ => None,
    }
}

pub(crate) fn text<'a>(graph: &Graph<'a>, value: Value) -> &'a str {
    match value {
        Value::Text(index) => graph.text(index),
        _ => "",
    }
}

/// The game object that a field points at, by itself or by one of its components.
pub(crate) fn game_object(graph: &Graph<'_>, value: Value) -> Option<usize> {
    match value {
        Value::Object(object) if graph.class(object) == "GameObject" => Some(object),
        Value::Object(component) => graph.owner(component),
        _ => None,
    }
}

/// Name of an asset in the files for the viewer.
pub(crate) fn asset_name((guid, id): AssetRef) -> String {
    format!("{}.{id}", hex(&guid))
}

/// The GUID in one of the game's own references to a prefab. The store turns the
/// bytes of each half around.
pub(crate) fn reference(graph: &Graph<'_>, value: Value) -> Option<Guid> {
    let digits = text(graph, graph.member(value, "guid"));
    let mut guid = parse_hex(digits)?;
    guid[..8].reverse();
    guid[8..].reverse();
    Some(guid)
}

pub(crate) fn parse_hex(digits: &str) -> Option<Guid> {
    let digits = digits.as_bytes();
    if digits.len() != 32 {
        return None;
    }
    let mut guid = Guid::default();
    for (byte, pair) in guid.iter_mut().zip(digits.as_chunks::<2>().0) {
        *byte = u8::from_str_radix(std::str::from_utf8(pair).ok()?, 16).ok()?;
    }
    Some(guid)
}

/// A position in the frame of the viewer.
pub(crate) fn mirror_position([x, y, z]: [f64; 3]) -> [f64; 3] {
    [-x, y, z]
}

/// A rotation (x, y, z, w) in the frame of the viewer.
pub(crate) fn mirror_rotation([x, y, z, w]: [f64; 4]) -> [f64; 4] {
    [x, -y, -z, w]
}

/// A rotation from the angles that Unity shows, in degrees: around z, then x, then y.
fn euler([x, y, z]: [f64; 3]) -> [f64; 4] {
    let half = |degrees: f64| (degrees.to_radians() / 2.0).sin_cos();
    let ((sx, cx), (sy, cy), (sz, cz)) = (half(x), half(y), half(z));
    [
        cy * sx * cz + sy * cx * sz,
        sy * cx * cz - cy * sx * sz,
        cy * cx * sz - sy * sx * cz,
        cy * cx * cz + sy * sx * sz,
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn guids_need_32_digits() {
        assert_eq!(parse_hex("00"), None);
        assert_eq!(parse_hex(&"zz".repeat(16)), None);
        assert_eq!(parse_hex(&"0f".repeat(16)), Some([15; 16]));
    }

    #[test]
    fn angles_turn_around_y_last() {
        // Looking up and to the right: the forward direction stays level with y.
        let [x, y, z, w] = euler([90.0, 90.0, 0.0]);
        let half = 0.5;
        for (value, expected) in [(x, half), (y, half), (z, -half), (w, half)] {
            assert!((value - expected).abs() < 1e-9);
        }
    }
}
