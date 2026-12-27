//! What the world itself sounds like: wind, birds, crickets, waves, and caves.
//!
//! The game keeps some emitters around the listener. Each kind has a list of loops,
//! and a list of single sounds from time to time. Every entry says in which biomes,
//! on which ground, at what time of the day, and in what weather it plays.

use std::collections::BTreeMap;
use std::sync::Arc;

use serde::Serialize;

use super::asset_guid;
use super::definition::{Curve, Definition, curve};
use crate::GameAssets;
use crate::error::Result;
use crate::graph::{Graph, Value};
use crate::people::{body, reference};
use crate::store::{Guid, Kind, hex};

/// The object of the world that makes the emitters.
const WORLD: &str = "assets/bundled/prefabs/world/ambience.prefab";

/// One loop or single sound, and when it plays.
#[derive(Serialize)]
struct Entry {
    sounds: Vec<String>,
    /// Least and most seconds between two single sounds.
    pause: [f64; 2],
    /// Bits of `TerrainBiome.Enum` and `TerrainTopology.Enum`.
    biomes: f64,
    ground: f64,
    /// Bits of `EnvironmentType` that the place must have.
    #[serde(skip_serializing_if = "Option::is_none")]
    place: Option<f64>,
    /// Rank over the hours of a day.
    hours: Curve,
    rain: [f64; 2],
    wind: [f64; 2],
    snow: [f64; 2],
    waves: [f64; 2],
}

#[derive(Serialize)]
struct Emitter {
    /// Emitters around the listener, and how far away they are.
    count: f64,
    distance: f64,
    /// Seconds in which one loop gives way to another.
    fade: f64,
    underwater: bool,
    above: bool,
    loops: Vec<Entry>,
    stings: Vec<Entry>,
}

#[derive(Serialize)]
struct Wave {
    definition: String,
    /// Level over the height of the waves.
    gain: Curve,
}

#[derive(Serialize)]
pub(crate) struct Ambience {
    definitions: BTreeMap<String, Arc<Definition>>,
    /// By the name of their prefab.
    emitters: BTreeMap<String, Emitter>,
    waves: Vec<Wave>,
}

struct Reader<'g> {
    game: &'g GameAssets,
    definitions: BTreeMap<String, Arc<Definition>>,
}

impl Reader<'_> {
    fn definition(&mut self, value: Value) -> Result<Option<String>> {
        let Some(guid) = asset_guid(value) else {
            return Ok(None);
        };
        let Some(definition) = self.game.definition(&guid)? else {
            return Ok(None);
        };
        let name = hex(&guid);
        self.definitions.entry(name.clone()).or_insert(definition);
        Ok(Some(name))
    }

    /// The data of an asset that a value refers to.
    fn asset(&self, value: Value) -> Result<Option<Vec<u8>>> {
        let Some(guid) = asset_guid(value) else {
            return Ok(None);
        };
        let entry = self.game.store.find_kind(&guid, Kind::Data)?;
        entry.map(|entry| self.game.store.read(&entry)).transpose()
    }

    fn list(&mut self, value: Value) -> Result<Vec<Entry>> {
        let mut entries = Vec::new();
        let Some(data) = self.asset(value)? else {
            return Ok(entries);
        };
        let graph = Graph::parse(&data)?;
        for item in graph.list(graph.field(body(&graph), "defs")) {
            if let Some(data) = self.asset(item)? {
                entries.push(self.entry(&Graph::parse(&data)?)?);
            }
        }
        Ok(entries)
    }

    fn entry(&mut self, graph: &Graph<'_>) -> Result<Entry> {
        let object = body(graph);
        let field = |key| graph.field(object, key);
        let number = |key, default| graph.number(field(key), default);
        let range = |key| {
            let value = field(key);
            [("min", 0.0), ("max", 1.0)]
                .map(|(end, default)| graph.number(graph.member(value, end), default))
        };
        let mut sounds = Vec::new();
        for value in graph.list(field("sounds")) {
            sounds.extend(self.definition(value)?);
        }
        Ok(Entry {
            sounds,
            pause: range("stingFrequency"),
            biomes: number("biomes", -1.0),
            ground: number("topologies", -1.0),
            place: (number("useEnvironmentType", 0.0) != 0.0)
                .then(|| number("environmentType", 1.0)),
            hours: curve(graph, field("time")),
            rain: range("rain"),
            wind: range("wind"),
            snow: range("snow"),
            // Entries from before the waves fit all of them.
            waves: if field("waves") == Value::Null {
                [0.0, 10.0]
            } else {
                range("waves")
            },
        })
    }

    fn emitter(&mut self, guid: &Guid, count: f64, distance: f64) -> Result<Option<Emitter>> {
        let Some(entry) = self.game.store.find_kind(guid, Kind::Prefab)? else {
            return Ok(None);
        };
        let data = self.game.store.read(&entry)?;
        let graph = Graph::parse(&data)?;
        let Some(object) =
            (0..graph.len()).find(|object| graph.field(*object, "baseAmbience") != Value::Null)
        else {
            return Ok(None);
        };
        let on = |key, default| graph.number(graph.field(object, key), default) != 0.0;
        Ok(Some(Emitter {
            count,
            distance,
            fade: graph.number(graph.field(object, "crossfadeTime"), 2.0),
            underwater: on("playUnderwater", 0.0),
            above: on("playAbovewater", 1.0),
            loops: self.list(graph.field(object, "baseAmbience"))?,
            stings: self.list(graph.field(object, "stings"))?,
        }))
    }
}

/// The last part of a path without its ending.
fn stem(path: &str) -> &str {
    let name = path.rsplit('/').next().unwrap_or(path);
    name.split('.').next().unwrap_or(name)
}

pub(super) fn read(game: &GameAssets) -> Result<Ambience> {
    let data = game.prefab_data(WORLD)?;
    let graph = Graph::parse(&data)?;
    let mut reader = Reader {
        game,
        definitions: BTreeMap::new(),
    };
    let mut emitters = BTreeMap::new();
    let mut waves = Vec::new();
    for object in 0..graph.len() {
        let number = |key, default| graph.number(graph.field(object, key), default);
        for layer in graph.list(graph.field(object, "waveLayers")) {
            if let Some(definition) = reader.definition(graph.member(layer, "soundDefinition"))? {
                waves.push(Wave {
                    definition,
                    gain: curve(&graph, graph.member(layer, "oceanScaleGainCurve")),
                });
            }
        }
        // The rain on roofs has emitters too, but they need the roofs.
        if graph.field(object, "baseEmitterCount") == Value::Null {
            continue;
        }
        let Some(guid) = reference(&graph, graph.field(object, "emitterPrefab")) else {
            continue;
        };
        let Some(path) = game.prefab_path(&guid).map(stem) else {
            continue;
        };
        let count = number("baseEmitterCount", 3.0);
        if let Some(emitter) = reader.emitter(&guid, count, number("baseEmitterDistance", 10.0))? {
            emitters.insert(path.to_owned(), emitter);
        }
    }
    Ok(Ambience {
        definitions: reader.definitions,
        emitters,
        waves,
    })
}
