//! The gestures that a player can make, by the number that a recording holds.

use std::collections::BTreeMap;

use serde::Serialize;

use super::{asset, text};
use crate::GameAssets;
use crate::error::Result;
use crate::graph::{Graph, Value};
use crate::store::Guid;

/// `assets/prefabs/player/gestures/gesturecollection.asset`.
const COLLECTION: Guid = [
    0x34, 0x97, 0xaa, 0x0e, 0x03, 0x04, 0xa2, 0x21, 0x0f, 0x9a, 0x92, 0xbf, 0x1c, 0x88, 0xaa, 0x9a,
];
/// `GestureConfig.playerModelLayer` of a gesture of the whole body. The number is the
/// place of the layer in the state machine.
const FULL_BODY: u32 = 4;

#[derive(Debug, PartialEq, Serialize)]
#[expect(clippy::struct_excessive_bools, reason = "the game has these switches")]
#[serde(rename_all = "camelCase")]
pub(super) struct Gesture {
    /// State of the layer with which it begins.
    pub(super) state: String,
    /// The gesture moves the whole body, not only the upper one.
    pub(super) full: bool,
    /// It goes on until the game cancels it.
    pub(super) looped: bool,
    /// Length of a gesture that does not go on.
    pub(super) seconds: f64,
    /// The thing in the hands is not visible meanwhile.
    hides_held: bool,
    /// The upper body still turns to the view.
    turns: bool,
}

/// A number that the file can hold in several ways.
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "the range is checked"
)]
fn number(graph: &Graph<'_>, value: Value) -> Option<u32> {
    match value {
        Value::Long(number) => u32::try_from(number).ok(),
        value => {
            let number = graph.number(value, -1.0);
            (0.0..=f64::from(u32::MAX))
                .contains(&number)
                .then_some(number as u32)
        }
    }
}

fn gesture(graph: &Graph<'_>) -> Option<(u32, Gesture)> {
    let object = (0..graph.len()).find(|one| graph.field(*one, "gestureId") != Value::Null)?;
    let field = |key, default| graph.number(graph.field(object, key), default);
    let state = text(graph, graph.field(object, "gestureCommand"));
    let full = number(graph, graph.field(object, "playerModelLayer")) == Some(FULL_BODY);
    let gesture = Gesture {
        state: state.to_owned(),
        full,
        looped: field("animationType", 0.0) != 0.0,
        seconds: field("duration", 0.0),
        hides_held: field("hideHeldEntity", 1.0) != 0.0,
        turns: !full || field("forceAllowSpineMovement", 0.0) != 0.0,
    };
    let id = number(graph, graph.field(object, "gestureId"))?;
    (!state.is_empty()).then_some((id, gesture))
}

/// All gestures of the game by their number.
pub(super) fn read(game: &GameAssets) -> Result<BTreeMap<u32, Gesture>> {
    let data = game.data(&COLLECTION)?;
    let graph = Graph::parse(&data)?;
    let mut gestures = BTreeMap::new();
    for object in 0..graph.len() {
        for (guid, _) in graph
            .list(graph.field(object, "AllGestures"))
            .filter_map(asset)
        {
            let data = game.data(&guid)?;
            gestures.extend(gesture(&Graph::parse(&data)?));
        }
    }
    Ok(gestures)
}
