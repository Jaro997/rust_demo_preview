//! Sound definitions, the templates that they share, and their classes.

use std::sync::Arc;

use serde::Serialize;

use super::{Sources, asset_guid, known};
use crate::GameAssets;
use crate::error::{GameFilesError, Result};
use crate::graph::{Graph, Value};
use crate::people::{asset, asset_name, body, reference, text};
use crate::store::{Guid, Kind};

/// Keys of a curve: time, value, and the slopes before and after.
pub(super) type Curve = Vec<[f64; 4]>;
/// A recording and how often it is chosen.
type Choice = (String, f64);

/// How one source of a template fades and spreads. Curves run over the distance
/// divided by `max`.
#[derive(Clone, Serialize)]
pub(crate) struct Source {
    min: f64,
    /// Metres from which on nothing is heard.
    max: f64,
    volume: f64,
    rolloff: Curve,
    /// Share of the sound that comes from its place: 0 is the same on both ears.
    blend: Curve,
    /// Width of the sound: 0 is a point, 1 a full circle.
    spread: Curve,
    reverb: Curve,
    /// Width over the share of the recording that has played, for shots and explosions.
    #[serde(skip_serializing_if = "Option::is_none")]
    widen: Option<Curve>,
    /// How strongly the engine changes the pitch by movement: 1 is as in nature.
    doppler: f64,
}

/// A recording set for listeners that are farther away than `distance`.
#[derive(Serialize)]
struct Far {
    distance: f64,
    clips: Vec<Choice>,
}

/// The class of a definition: its groups in the mixer and what a wall does to it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Class {
    name: String,
    output: Option<String>,
    first_person: Option<String>,
    occluded: Option<String>,
    can_occlude: bool,
    plays_occluded: bool,
    occlusion_gain: f64,
    voices: f64,
    /// A small number is important.
    priority: f64,
}

/// How many voices of a definition play at once.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Voices {
    unlimited: bool,
    total: f64,
    /// Within `range` metres of each other.
    near: f64,
    range: f64,
    /// Seconds in which a voice ends that has to make room.
    fade_out: f64,
    /// Smallest seconds between two voices within `range`.
    gap: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Definition {
    name: String,
    clips: Vec<Choice>,
    far: Vec<Far>,
    /// The first source, and the one that plays the recordings of `far`.
    sources: Sources,
    class: Option<Class>,
    #[serde(rename = "loop")]
    looped: bool,
    random_start: bool,
    volume: f64,
    volume_variation: f64,
    pitch: f64,
    pitch_variation: f64,
    voices: Voices,
    /// Always plays as if a wall was in the way.
    forced_occlusion: bool,
    /// Strength of the change of pitch by movement, and how fast it follows.
    doppler: Option<[f64; 2]>,
}

/// The keys of a curve.
pub(super) fn curve(graph: &Graph<'_>, value: Value) -> Curve {
    graph
        .list(graph.member(value, "m_Curve"))
        .map(|key| {
            ["time", "value", "inSlope", "outSlope"]
                .map(|part| graph.number(graph.member(key, part), 0.0))
        })
        .collect()
}

pub(super) fn clips(graph: &Graph<'_>, value: Value) -> Vec<Choice> {
    graph
        .list(value)
        .filter_map(|choice| {
            let clip = asset(graph.member(choice, "audioClip"))?;
            let weight = graph.number(graph.member(choice, "weight"), 1.0);
            Some((asset_name(clip), weight))
        })
        .collect()
}

/// A sound source that stands in a prefab.
pub(super) fn source(graph: &Graph<'_>, object: usize) -> Source {
    let number = |key, default| graph.number(graph.field(object, key), default);
    let curve = |key| curve(graph, graph.field(object, key));
    Source {
        min: number("MinDistance", 1.0),
        max: number("MaxDistance", 500.0),
        volume: number("m_Volume", 1.0),
        rolloff: curve("rolloffCustomCurve"),
        blend: curve("panLevelCustomCurve"),
        spread: curve("spreadCustomCurve"),
        reverb: curve("reverbZoneMixCustomCurve"),
        widen: None,
        doppler: number("DopplerLevel", 0.0),
    }
}

/// The two sources of a template prefab.
fn sources(game: &GameAssets, guid: &Guid) -> Result<Sources> {
    let entry = game.store.find_kind(guid, Kind::Prefab)?;
    let data = game.store.read(&entry.ok_or(GameFilesError::Missing)?)?;
    let graph = Graph::parse(&data)?;
    let list = (0..graph.len())
        .map(|object| graph.field(object, "audioSources"))
        .find(|list| matches!(list, Value::List(..)))
        .unwrap_or(Value::Null);
    let mut found: Sources = [None, None];
    for (slot, value) in found.iter_mut().zip(graph.list(list)) {
        if let Value::Object(object) = value
            && graph.class(object) == "AudioSource"
        {
            *slot = Some(Arc::new(source(&graph, object)));
        }
    }
    // The templates of shots and explosions widen a sound while it plays.
    let wide = (0..graph.len()).find_map(|object| {
        let wander = graph.field(object, "wanderIntensityCurve");
        (wander != Value::Null).then(|| curve(&graph, graph.field(object, "spreadCurve")))
    });
    if let Some(wide) = wide {
        for source in found.iter_mut().flatten().filter_map(Arc::get_mut) {
            source.widen = Some(wide.clone());
        }
    }
    Ok(found)
}

fn class(game: &GameAssets, guid: &Guid) -> Result<Class> {
    let data = game.data(guid)?;
    let graph = Graph::parse(&data)?;
    let object = body(&graph);
    let number = |key, default| graph.number(graph.field(object, key), default);
    let group = |key| asset(graph.field(object, key)).map(|(_, id)| id.to_string());
    let name = text(&graph, graph.field(object, "m_Name"));
    Ok(Class {
        name: name.trim_end_matches(".sound-class").to_owned(),
        output: group("output"),
        first_person: group("firstPersonOutput"),
        occluded: group("occludedOutput"),
        can_occlude: graph.switch(object, "enableOcclusion"),
        plays_occluded: graph.switch(object, "playIfOccluded"),
        occlusion_gain: number("occlusionGain", 1.0),
        voices: number("globalVoiceMaxCount", 100.0),
        priority: number("priority", 128.0),
    })
}

/// The definition of a source that plays a recording by itself, as in some old
/// effects. `None` for a source that waits for code.
pub(super) fn of_source(graph: &Graph<'_>, object: usize) -> Option<Definition> {
    let clip = asset(graph.field(object, "m_audioClip"))?;
    let on = |key| graph.number(graph.field(object, key), 0.0) != 0.0;
    if !on("m_PlayOnAwake") || on("Mute") {
        return None;
    }
    let output = asset(graph.field(object, "OutputAudioMixerGroup"));
    Some(Definition {
        name: String::new(),
        clips: vec![(asset_name(clip), 1.0)],
        far: Vec::new(),
        sources: [Some(Arc::new(source(graph, object))), None],
        class: Some(Class {
            name: "source".to_owned(),
            output: output.map(|(_, id)| id.to_string()),
            first_person: None,
            occluded: None,
            can_occlude: false,
            plays_occluded: true,
            occlusion_gain: 1.0,
            voices: 100.0,
            priority: graph.number(graph.field(object, "Priority"), 128.0),
        }),
        looped: on("Loop"),
        random_start: false,
        volume: 1.0,
        volume_variation: 0.0,
        pitch: graph.number(graph.field(object, "m_Pitch"), 1.0),
        pitch_variation: 0.0,
        voices: Voices {
            unlimited: true,
            total: 100.0,
            near: 100.0,
            range: 10.0,
            fade_out: 0.05,
            gap: 0.0,
        },
        forced_occlusion: false,
        doppler: None,
    })
}

/// The sources with the curves for level, place, and width that a definition has of
/// its own.
fn replaced(sources: Sources, own: [Option<Curve>; 3]) -> Sources {
    if own.iter().all(Option::is_none) {
        return sources;
    }
    let [rolloff, blend, spread] = own;
    sources.map(|source| {
        let mut source = Source::clone(&*source?);
        let put = |curve: &Option<Curve>, target: &mut Curve| {
            if let Some(curve) = curve {
                target.clone_from(curve);
            }
        };
        put(&rolloff, &mut source.rolloff);
        put(&blend, &mut source.blend);
        put(&spread, &mut source.spread);
        Some(Arc::new(source))
    })
}

/// Read a definition. `None` for an asset that is none.
pub(super) fn read(game: &GameAssets, guid: &Guid) -> Result<Option<Arc<Definition>>> {
    let Some(entry) = game.store.find_kind(guid, Kind::Data)? else {
        return Ok(None);
    };
    let data = game.store.read(&entry)?;
    let graph = Graph::parse(&data)?;
    let object = body(&graph);
    let list = graph.field(object, "weightedAudioClips");
    if !matches!(list, Value::List(..)) {
        return Ok(None);
    }
    let field = |key| graph.field(object, key);
    let number = |key, default| graph.number(field(key), default);
    let on = |key| number(key, 0.0) != 0.0;
    let own = |switch, key| on(switch).then(|| curve(&graph, field(key)));
    let mut far: Vec<Far> = graph
        .list(field("distanceAudioClips"))
        .map(|set| Far {
            distance: graph.number(graph.member(set, "distance"), 0.0),
            clips: clips(&graph, graph.member(set, "audioClips")),
        })
        .filter(|set| !set.clips.is_empty())
        .collect();
    far.sort_by(|a, b| a.distance.total_cmp(&b.distance));
    let sources = match reference(&graph, field("template")) {
        Some(template) => known(&game.sounds.templates, &template, || {
            sources(game, &template)
        })?,
        None => [None, None],
    };
    let sources = replaced(
        sources,
        [
            own("useCustomFalloffCurve", "falloffCurve"),
            own("useCustomSpatialBlendCurve", "spatialBlendCurve"),
            own("useCustomSpreadCurve", "spreadCurve"),
        ],
    );
    let class = asset_guid(field("soundClass"))
        .map(|guid| class(game, &guid))
        .transpose()?;
    Ok(Some(Arc::new(Definition {
        name: text(&graph, field("m_Name")).to_owned(),
        clips: clips(&graph, list),
        far,
        sources,
        class,
        looped: on("loop"),
        random_start: on("randomizeStartPosition"),
        volume: number("volume", 1.0),
        volume_variation: number("volumeVariation", 0.0),
        pitch: number("pitch", 1.0),
        pitch_variation: number("pitchVariation", 0.0),
        voices: Voices {
            unlimited: on("dontVoiceLimit"),
            total: number("globalVoiceMaxCount", 100.0),
            near: number("localVoiceMaxCount", 100.0),
            range: number("localVoiceRange", 10.0),
            fade_out: number("voiceLimitFadeOutTime", 0.05),
            gap: number("localVoiceDebounceTime", 0.1),
        },
        forced_occlusion: on("forceOccludedPlayback"),
        doppler: on("enableDoppler").then(|| {
            let amount = number("dopplerAmount", 0.18) * number("dopplerScale", 1.0);
            [amount, number("dopplerAdjustmentRate", 1.0)]
        }),
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn source() -> Arc<Source> {
        Arc::new(Source {
            min: 1.0,
            max: 50.0,
            volume: 1.0,
            rolloff: vec![[0.0, 1.0, 0.0, 0.0]],
            blend: Vec::new(),
            spread: Vec::new(),
            reverb: Vec::new(),
            widen: None,
            doppler: 0.0,
        })
    }

    #[test]
    fn a_definition_replaces_only_the_curves_that_it_has() {
        let shared = source();
        let own = vec![[0.0, 0.5, 0.0, 0.0]];
        let [near, far] = replaced(
            [Some(Arc::clone(&shared)), None],
            [None, None, Some(own.clone())],
        );
        let near = near.expect("the first source stays");
        assert_eq!(near.spread, own);
        assert_eq!(near.rolloff, shared.rolloff);
        assert!(far.is_none());
        assert!(shared.spread.is_empty(), "the template keeps its curve");
    }

    #[test]
    fn a_definition_without_curves_shares_the_template() {
        let shared = source();
        let [near, _] = replaced([Some(Arc::clone(&shared)), None], [None, None, None]);
        assert!(near.is_some_and(|near| Arc::ptr_eq(&near, &shared)));
    }
}
