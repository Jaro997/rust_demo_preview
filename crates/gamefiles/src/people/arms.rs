//! How things in the hands move the arms on top of the other movements. Scripts that
//! the game calls sub systems describe it. Tools, grenades, and small weapons bring a
//! state machine of their own for the right arm or both. Long weapons have a pose for the
//! right arm in a fast run, while the left arm goes on swinging.

use std::collections::HashMap;

use serde::Serialize;

use super::controller::{self, Controller};
use super::items::scripts;
use super::rig::{Rig, overrides};
use super::{asset, asset_name, text};
use crate::GameAssets;
use crate::effects::curve::line;
use crate::error::Result;
use crate::graph::{Graph, Value};

/// A script that is on, with this field.
fn active(graph: &Graph<'_>, field: &str) -> Option<usize> {
    scripts(graph).find(|object| {
        graph.field(*object, field) != Value::Null
            && graph.number(graph.field(*object, "m_Enabled"), 1.0) != 0.0
    })
}

/// A state machine for the arms.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Arms {
    controller: Controller,
    /// Movements that replace those of the machine.
    clips: HashMap<String, String>,
    /// The bones that it moves by the parameter `RightArmLayerWeight`.
    bones: Vec<usize>,
    /// The bones that it moves by the parameter `BothArmsLayerWeight`.
    both: Option<Vec<usize>>,
    /// The bones that it holds at any speed, such as the thing itself.
    firm: Option<Vec<usize>>,
    /// A pose of the hand that holds at any speed.
    grip: Option<Grip>,
    fade_in: f64,
    fade_out: f64,
    /// It gives way to emotes.
    yields: bool,
    /// Its share by the speed of the player, at even steps up to `cap` metres per second.
    by_speed: Vec<f64>,
    cap: f64,
    /// Slower than this, in metres per second, the upper body turns to the view.
    look_speed: Option<f64>,
    /// The signal of the game that fires a trigger of the machine.
    trigger: Option<Trigger>,
}

#[derive(Serialize)]
struct Grip {
    clip: String,
    bones: Vec<usize>,
}

#[derive(Serialize)]
struct Trigger {
    signal: f64,
    parameter: String,
}

/// The pose of a fast run.
#[derive(Serialize)]
pub(super) struct Sprint {
    clip: String,
    bones: Vec<usize>,
    /// Its share by the speed, at even steps up to `speed` metres per second.
    line: Vec<f64>,
    speed: f64,
    /// Largest change of the share in a second.
    rate: f64,
}

fn bones(
    game: &GameAssets,
    rig: &Rig,
    graph: &Graph<'_>,
    object: usize,
    key: &str,
) -> Result<Option<Vec<usize>>> {
    asset(graph.field(object, key))
        .map(|(mask, _)| rig.masked(game, &mask))
        .transpose()
}

/// The state machine that the prefab of a held thing brings.
pub(super) fn arms(game: &GameAssets, rig: &Rig, graph: &Graph<'_>) -> Result<Option<Arms>> {
    let Some(object) = active(graph, "ChildController") else {
        return Ok(None);
    };
    let Some((guid, _)) = asset(graph.field(object, "ChildController")) else {
        return Ok(None);
    };
    let (clips, base) = overrides(game, &guid)?;
    let number = |key, default| graph.number(graph.field(object, key), default);
    let mask = |key| bones(game, rig, graph, object, key);
    let curve = graph.field(object, "PlayerVelocityMultiplier");
    let parameter = text(graph, graph.field(object, "TriggerParameter")).to_owned();
    // The other scripts of this kind belong to a shield in the left hand.
    let grip = scripts(graph)
        .find(|grip| text(graph, graph.field(*grip, "SubSystemName")) == "HandHold")
        .and_then(|grip| Some((grip, asset(graph.field(grip, "ClipToPlay"))?)))
        .map(|(grip, clip)| -> Result<_> {
            Ok(Grip {
                clip: asset_name(clip),
                bones: bones(game, rig, graph, grip, "Mask")?.unwrap_or_default(),
            })
        })
        .transpose()?;
    Ok(Some(Arms {
        controller: controller::read(game, rig, &base.unwrap_or(guid))?,
        clips,
        bones: mask("Mask")?.unwrap_or_default(),
        both: mask("TwoHandMask")?,
        firm: mask("PropMask")?,
        grip,
        fade_in: number("FadeInTime", 0.25),
        fade_out: number("FadeOutTime", 0.25),
        yields: number("DisableDuringGestures", 1.0) != 0.0,
        by_speed: if curve == Value::Null {
            vec![1.0]
        } else {
            line(graph, curve, 1.0)
        },
        cap: number("PlayerVelocityCap", 1.0),
        // Prefabs without the field take the default of the script.
        look_speed: (curve != Value::Null).then(|| number("SpineLookAtSpeedCap", 2.0)),
        trigger: (!parameter.is_empty()).then(|| Trigger {
            signal: number("TriggerSignal", 0.0),
            parameter,
        }),
    }))
}

/// The pose of a fast run that the prefab of a held thing brings.
pub(super) fn sprint(game: &GameAssets, rig: &Rig, graph: &Graph<'_>) -> Result<Option<Sprint>> {
    let Some(object) = active(graph, "SprintPose") else {
        return Ok(None);
    };
    let Some(clip) = asset(graph.field(object, "SprintPose")) else {
        return Ok(None);
    };
    let number = |key, default| graph.number(graph.field(object, key), default);
    Ok(Some(Sprint {
        clip: asset_name(clip),
        bones: bones(game, rig, graph, object, "Mask")?.unwrap_or_default(),
        line: line(graph, graph.field(object, "WeightBySpeed"), 1.0),
        speed: number("MaxSpeed", 5.5),
        rate: number("SpeedLerpMulti", 4.0),
    }))
}
