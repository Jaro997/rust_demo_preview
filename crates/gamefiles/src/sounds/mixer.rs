//! The mixer of the game: a tree of groups, each with a level and filters.

use std::collections::HashMap;

use serde::Serialize;

use crate::GameAssets;
use crate::error::{GameFilesError, Result};
use crate::graph::{Graph, Value};
use crate::people::text;
use crate::store::Guid;

/// `Assets/Content/Sound/GameAudioMixer.mixer`.
const MIXER: Guid = [
    0xa4, 0x42, 0x6f, 0x92, 0x5d, 0xb0, 0x03, 0x4b, 0x31, 0xab, 0x37, 0x29, 0x62, 0x64, 0x48, 0xba,
];

/// The group of everything that sounds in the world.
const WORLD: &str = "In Game";

/// A filter of a group. Some values belong to the engine and are missing.
#[derive(Serialize)]
struct Filter<'a> {
    kind: &'a str,
    values: Vec<(&'a str, f64)>,
    /// The group that this one sends its sound to, and how loud in decibels.
    #[serde(skip_serializing_if = "Option::is_none")]
    target: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    level: Option<f64>,
}

#[derive(Serialize)]
struct Group<'a> {
    id: String,
    name: &'a str,
    /// Place of the parent in the list, which comes before its children.
    parent: Option<usize>,
    /// Level in decibels while nothing special happens.
    level: f64,
    filters: Vec<Filter<'a>>,
}

/// The numbers of a state of the mixer by their identity.
fn values<'a>(graph: &Graph<'a>, snapshot: usize) -> HashMap<&'a str, f64> {
    let list = graph.field(snapshot, "m_FloatValues");
    // The values are one structure, or a list of structures with one value each.
    std::iter::once(list)
        .chain(graph.list(list))
        .flat_map(|part| graph.entries(part))
        .map(|(name, value)| (name, graph.number(value, 0.0)))
        .collect()
}

/// The groups as JSON, and the frequency that cuts off the sounds under water.
pub(super) fn read(game: &GameAssets) -> Result<serde_json::Value> {
    const DAMAGED: GameFilesError = GameFilesError::Damaged("the mixer");
    let data = game.data(&MIXER)?;
    let graph = Graph::parse(&data)?;
    let controller = (0..graph.len())
        .find(|object| graph.class(*object) == "AudioMixerController")
        .ok_or(DAMAGED)?;
    let object = |value| match value {
        Value::Object(object) => Some(object),
        _ => None,
    };
    let snapshot = object(graph.field(controller, "m_StartSnapshot")).ok_or(DAMAGED)?;
    let levels = values(&graph, snapshot);
    let below = (0..graph.len()).find(|object| {
        graph.class(*object).contains("Snapshot")
            && text(&graph, graph.field(*object, "m_Name")) == "Underwater"
    });
    let below = below.map(|snapshot| values(&graph, snapshot));
    // Highest frequency that is left under water, for the whole world.
    let mut underwater: Option<f64> = None;
    let level = |object, key| levels.get(text(&graph, graph.field(object, key))).copied();

    let mut groups = Vec::new();
    let mut owners = HashMap::new();
    let mut open = vec![(
        object(graph.field(controller, "m_MasterGroup")).ok_or(DAMAGED)?,
        None,
    )];
    while let Some((group, parent)) = open.pop() {
        // A damaged file could lead in a circle.
        if groups.len() > graph.len() {
            return Err(DAMAGED);
        }
        let place = groups.len();
        let mut filters = Vec::new();
        for effect in graph
            .list(graph.field(group, "m_Effects"))
            .filter_map(object)
        {
            owners.insert(effect, graph.id(group).to_string());
            let kind = text(&graph, graph.field(effect, "m_EffectName"));
            if kind == "Attenuation" || graph.switch(effect, "m_Bypass") {
                continue;
            }
            let world = text(&graph, graph.field(group, "m_Name")) == WORLD;
            let mut values = Vec::new();
            for value in graph.list(graph.field(effect, "m_Parameters")) {
                let name = text(&graph, graph.member(value, "m_ParameterName"));
                let id = text(&graph, graph.member(value, "m_GUID"));
                if let Some(level) = levels.get(id) {
                    values.push((name, *level));
                }
                if world
                    && kind == "Lowpass"
                    && name == "Cutoff freq"
                    && let Some(cut) = below.as_ref().and_then(|below| below.get(id))
                {
                    underwater = Some(underwater.map_or(*cut, |known| known.min(*cut)));
                }
            }
            filters.push((
                Filter {
                    kind,
                    values,
                    target: None,
                    level: level(effect, "m_MixLevel"),
                },
                object(graph.field(effect, "m_SendTarget")),
            ));
        }
        groups.push((
            Group {
                id: graph.id(group).to_string(),
                name: text(&graph, graph.field(group, "m_Name")),
                parent,
                level: level(group, "m_Volume").unwrap_or(0.0),
                filters: Vec::new(),
            },
            filters,
        ));
        let children = graph.list(graph.field(group, "m_Children"));
        open.extend(
            children
                .filter_map(object)
                .map(|child| (child, Some(place))),
        );
    }
    let groups: Vec<Group> = groups
        .into_iter()
        .map(|(mut group, filters)| {
            let filters = filters.into_iter().map(|(mut filter, target)| {
                filter.target = target.and_then(|target| owners.get(&target).cloned());
                filter
            });
            group.filters = filters.collect();
            group
        })
        .collect();
    Ok(serde_json::json!({ "groups": groups, "underwater": underwater }))
}
