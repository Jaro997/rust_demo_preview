//! What a prefab plays: by itself, by a step on it, when a flag of its entity
//! changes, or when the code of the game asks for it by the name of a field.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Arc;

use serde::Serialize;

use super::definition::{Definition, Source, of_source, source};
use super::moments::{self, Moments};
use super::{asset_guid, known, named};
use crate::GameAssets;
use crate::error::{GameFilesError, Result};
use crate::graph::{Graph, Value};
use crate::people::{asset, asset_name, body, overrides, reference, text};
use crate::scene::name;
use crate::store::{Guid, Kind, hex};

/// Folder of the effects for steps and impacts on each surface.
const IMPACTS: &str = "assets/bundled/prefabs/fx/impacts/";
/// Deepest structure that is searched for sounds.
const MAX_DEPTH: usize = 6;

/// A part of the prefab that plays one definition.
#[derive(Serialize)]
struct Player {
    definition: String,
    /// Names of the objects that it stands in, from the inside to the outside.
    object: String,
    /// The object is switched on in the prefab.
    active: bool,
    /// Plays when its object is switched on.
    immediate: bool,
    /// Smallest and largest wait before it plays, in seconds.
    delay: [f64; 2],
    offset: [f64; 3],
    /// Plays only while the listener is within so many metres.
    #[serde(skip_serializing_if = "Option::is_none")]
    within: Option<f64>,
}

/// Something that a flag does to a player.
#[derive(Serialize)]
struct Act {
    player: usize,
    /// `show` and `hide` its object, or `play`, `stop`, `fadeIn`, or `fadeOut`.
    run: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    seconds: Option<f64>,
}

/// What happens when flags of the entity change.
#[derive(Serialize)]
struct Switch {
    flag: f64,
    /// Flags that must be off.
    not: f64,
    on: Vec<Act>,
    off: Vec<Act>,
}

/// The sounds of one step by its force.
#[derive(Serialize)]
struct Steps {
    light: Option<String>,
    medium: Option<String>,
    hard: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct PrefabSounds {
    /// Every definition that the other members name.
    definitions: BTreeMap<String, Arc<Definition>>,
    players: Vec<Player>,
    switches: Vec<Switch>,
    steps: Option<Steps>,
    /// Definitions by the field that names them.
    fields: BTreeMap<String, Vec<String>>,
    /// Effect prefabs by the field that names them.
    effects: BTreeMap<String, Vec<String>>,
    /// Lowercase names of what its surfaces are made of, the most frequent first.
    materials: Vec<String>,
    /// The game does not start the effect farther away than this.
    #[serde(skip_serializing_if = "Option::is_none")]
    reach: Option<f64>,
    /// Makes the weapon that carries it silent.
    silencer: bool,
    /// Gives the weapon that carries it the sound with a muzzle brake.
    brake: bool,
    /// Loops of an engine, for each engine.
    engines: Vec<Engine>,
    /// What the movements of a player who holds this trigger, by what the player does.
    actions: BTreeMap<&'static str, Moments>,
    /// Seconds from the start of the movement of a door to each of its sounds, by the
    /// name of the field in `effects`.
    door: BTreeMap<&'static str, f64>,
    /// The source that plays the voice of a player.
    #[serde(skip_serializing_if = "Option::is_none")]
    voice: Option<Voice>,
}

/// One loop of an engine. It fades in from `start` to `full`, and out from `fade` to
/// `stop`, all in turns per minute. At `rate` it plays at its own pitch.
#[derive(Serialize)]
struct EngineLoop {
    definition: String,
    rate: f64,
    start: f64,
    full: f64,
    fade: f64,
    stop: f64,
}

#[derive(Serialize)]
struct Engine {
    /// Slowest and fastest turns per minute, and how fast they rise and fall.
    range: [f64; 2],
    change: [f64; 2],
    loops: Vec<EngineLoop>,
}

#[derive(Serialize)]
struct Voice {
    source: Source,
    /// Group of the mixer.
    output: Option<String>,
}

struct Reader<'g, 'a> {
    game: &'g GameAssets,
    graph: &'g Graph<'a>,
    paths: Arc<HashMap<Guid, String>>,
    definitions: BTreeMap<String, Arc<Definition>>,
    fields: BTreeMap<String, Vec<String>>,
    effects: BTreeMap<String, Vec<String>>,
    engines: Vec<Engine>,
}

impl Reader<'_, '_> {
    /// The name of the definition that a value refers to.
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

    /// The loops of an engine, when the value refers to a set of them.
    fn engine(&mut self, value: Value) -> Result<Option<Engine>> {
        let Some(entry) = asset_guid(value)
            .map(|guid| self.game.store.find_kind(&guid, Kind::Data))
            .transpose()?
            .flatten()
        else {
            return Ok(None);
        };
        let data = self.game.store.read(&entry)?;
        let graph = Graph::parse(&data)?;
        let object = body(&graph);
        let set = graph.field(object, "engineLoops");
        if !matches!(set, Value::List(..)) {
            return Ok(None);
        }
        let mut loops = Vec::new();
        for part in graph.list(set) {
            let number = |key| graph.number(graph.member(part, key), 0.0);
            if let Some(definition) = self.definition(graph.member(part, "soundDefinition"))? {
                loops.push(EngineLoop {
                    definition,
                    rate: number("RPM"),
                    start: number("startRPM"),
                    full: number("startFullRPM"),
                    fade: number("stopFullRPM"),
                    stop: number("stopRPM"),
                });
            }
        }
        let number = |key| graph.number(graph.field(object, key), 0.0);
        Ok(Some(Engine {
            range: ["minRPM", "maxRPM"].map(number),
            change: ["RPMChangeRateUp", "RPMChangeRateDown"].map(number),
            loops,
        }))
    }

    /// Note every sound and effect that a field holds.
    fn collect(&mut self, key: &str, value: Value, depth: usize) -> Result<()> {
        if depth > MAX_DEPTH {
            return Ok(());
        }
        match value {
            Value::Asset(_) => {
                if let Some(name) = self.definition(value)? {
                    self.fields.entry(key.to_owned()).or_default().push(name);
                } else if key == "loopDefinition"
                    && let Some(engine) = self.engine(value)?
                {
                    self.engines.push(engine);
                }
            }
            Value::List(..) => {
                for item in self.graph.list(value) {
                    self.collect(key, item, depth + 1)?;
                }
            }
            Value::Map(..) => {
                if let Some(guid) = reference(self.graph, value) {
                    let path = self.paths.get(&guid);
                    if let Some(path) = path.filter(|path| is_effect(path)) {
                        let effects = self.effects.entry(key.to_owned()).or_default();
                        effects.push(path.clone());
                    }
                    return Ok(());
                }
                let entries: Vec<_> = self.graph.entries(value).collect();
                for (key, item) in entries {
                    self.collect(key, item, depth + 1)?;
                }
            }
            _ => {}
        }
        Ok(())
    }
}

fn is_effect(path: &str) -> bool {
    path.contains("effect") || path.contains("/fx/") || path.contains("impact")
}

/// Every object from this one to the root.
fn chain<'g>(graph: &'g Graph<'_>, object: usize) -> impl Iterator<Item = usize> + 'g {
    // A damaged file could lead in a circle.
    std::iter::successors(Some(object), |object| graph.parent(*object)).take(64)
}

/// The names of an object and of everything it stands in.
fn names(graph: &Graph<'_>, object: usize) -> String {
    let names: Vec<_> = chain(graph, object)
        .map(|object| name(graph, object))
        .collect();
    names.join("/")
}

/// What a switch of the game calls on the players, by the name of the event.
fn acts(graph: &Graph<'_>, component: usize, event: &str, players: &[(usize, usize)]) -> Vec<Act> {
    let calls = graph.member(graph.field(component, event), "m_PersistentCalls");
    let mut acts = Vec::new();
    for call in graph.list(graph.member(calls, "m_Calls")) {
        let Value::Object(target) = graph.member(call, "m_Target") else {
            continue;
        };
        let arguments = graph.member(call, "m_Arguments");
        let number = |key| graph.number(graph.member(arguments, key), 0.0);
        let method = text(graph, graph.member(call, "m_MethodName"));
        if method == "SetActive" {
            let run = if number("m_BoolArgument") == 0.0 {
                "hide"
            } else {
                "show"
            };
            let below = players
                .iter()
                .enumerate()
                .filter(|(_, (_, owner))| chain(graph, *owner).any(|object| object == target));
            acts.extend(below.map(|(player, _)| Act {
                player,
                run,
                seconds: None,
            }));
            continue;
        }
        let run = match method {
            "Play" | "PlayOneshot" => "play",
            "Stop" => "stop",
            "FadeInAndPlay" => "fadeIn",
            "FadeOutAndRecycle" => "fadeOut",
            _ => continue,
        };
        if let Some(player) = players
            .iter()
            .position(|(component, _)| *component == target)
        {
            let seconds = run.starts_with("fade").then(|| number("m_FloatArgument"));
            acts.push(Act {
                player,
                run,
                seconds,
            });
        }
    }
    acts
}

/// The lowercase name of a physics material, or `None` when it cannot be read.
fn material(game: &GameAssets, guid: &Guid) -> Result<Option<String>> {
    known(&game.sounds.materials, guid, || {
        let Some(entry) = game.store.find_kind(guid, Kind::Data)? else {
            return Ok(None);
        };
        let data = game.store.read(&entry)?;
        let graph = Graph::parse(&data)?;
        let name = text(&graph, graph.field(body(&graph), "m_Name"));
        Ok((!name.is_empty()).then(|| name.to_lowercase()))
    })
}

/// What the colliders of a prefab are made of.
fn materials(game: &GameAssets, graph: &Graph<'_>) -> Result<Vec<String>> {
    let mut count: BTreeMap<String, usize> = BTreeMap::new();
    for object in 0..graph.len() {
        let value = match graph.class(object) {
            "BoxCollider" | "MeshCollider" | "SphereCollider" | "CapsuleCollider" => {
                graph.field(object, "m_Material")
            }
            "MonoBehaviour" => graph.field(object, "physicsMaterial"),
            _ => continue,
        };
        if let Some(guid) = asset_guid(value)
            && let Some(name) = material(game, &guid)?
        {
            *count.entry(name).or_default() += 1;
        }
    }
    let mut names: Vec<_> = count.into_iter().collect();
    names.sort_by_key(|(_, count)| std::cmp::Reverse(*count));
    Ok(names.into_iter().map(|(name, _)| name).collect())
}

/// Movements of the game by the number in the file that every held item replaces.
const HOLD_CLIPS: &str = "7403053398ef66bc880fb1ee4555c1d9.";
const ACTIONS: [(&str, u32); 7] = [
    ("deploy", 7_400_002),
    ("attack", 7_400_004),
    ("alternate", 7_400_006),
    ("reload", 7_400_008),
    ("throw", 7_400_010),
    ("aimed", 7_400_016),
    ("relaxed", 7_400_022),
];

/// What the movements trigger that a held item brings along.
fn actions(game: &GameAssets, graph: &Graph<'_>) -> Result<BTreeMap<&'static str, Moments>> {
    let mut found = BTreeMap::new();
    let chosen = (0..graph.len())
        .find_map(|object| asset_guid(graph.field(object, "HoldAnimationOverride")));
    let Some(chosen) = chosen else {
        return Ok(found);
    };
    let clips = overrides(game, &chosen)?.0;
    for (action, number) in ACTIONS {
        if let Some(clip) = clips.get(&format!("{HOLD_CLIPS}{number}"))
            && let Ok(entry) = named(game, clip)
        {
            let moments = moments::read(game, &entry)?;
            if !moments.is_empty() {
                found.insert(action, moments);
            }
        }
    }
    Ok(found)
}

/// What the movements of a door call, the field of the sound, and the direction.
const DOOR: [(&str, &str, &str); 4] = [
    ("DoorOpenStart", "openStart", "open"),
    ("DoorOpenEnd", "openEnd", "open"),
    ("DoorCloseStart", "closeStart", "close"),
    ("DoorCloseEnd", "closeEnd", "close"),
];

/// When the sounds of a door play in its movement.
fn door(game: &GameAssets, graph: &Graph<'_>) -> Result<BTreeMap<&'static str, f64>> {
    let mut times = BTreeMap::new();
    let is_door = (0..graph.len()).any(|object| graph.field(object, "openStart") != Value::Null);
    for object in (0..graph.len()).filter(|_| is_door) {
        let Some(guid) = asset_guid(graph.field(object, "m_Controller")) else {
            continue;
        };
        let data = game.data(&guid)?;
        let machine = Graph::parse(&data)?;
        for state in 0..machine.len() {
            let Some(clip) = asset(machine.field(state, "m_Motion")) else {
                continue;
            };
            let Ok(entry) = named(game, &asset_name(clip)) else {
                continue;
            };
            let speed = machine.number(machine.field(state, "m_Speed"), 1.0);
            let name = text(&machine, machine.field(state, "m_Name")).to_lowercase();
            let moments = moments::read(game, &entry)?;
            for (event, field, direction) in DOOR {
                if name.contains(direction)
                    && let Some(time) = moments.time(event, speed)
                {
                    times.entry(field).or_insert(time);
                }
            }
        }
    }
    Ok(times)
}

/// The source that plays the voice of a player.
fn voice(graph: &Graph<'_>) -> Option<Voice> {
    let speaker =
        (0..graph.len()).find_map(|object| match graph.field(object, "mouthSpeaker") {
            Value::Object(speaker) if graph.class(speaker) == "AudioSource" => Some(speaker),
            _ => None,
        })?;
    let output = asset(graph.field(speaker, "OutputAudioMixerGroup"));
    Some(Voice {
        source: source(graph, speaker),
        output: output.map(|(_, id)| id.to_string()),
    })
}

/// The distance of a component at the root that does nothing but limit its effect.
fn limit(graph: &Graph<'_>, component: usize, fields: &[(&str, Value)]) -> Option<f64> {
    let mut own = fields.iter().filter(|(key, _)| !key.starts_with("m_"));
    let only = own.next().filter(|_| own.next().is_none());
    let owner = graph.owner(component)?;
    match only {
        Some(("maxDistance", Value::Number(distance))) if graph.parent(owner).is_none() => {
            Some(*distance)
        }
        _ => None,
    }
}

/// The switches of an entity that do something to its players.
fn switches(graph: &Graph<'_>, players: &[(usize, usize)]) -> Vec<Switch> {
    (0..graph.len())
        .filter(|component| graph.field(*component, "onFlagEnabled") != Value::Null)
        .map(|component| Switch {
            flag: graph.number(graph.field(component, "flag"), 0.0),
            not: graph.number(graph.field(component, "notFlag"), 0.0),
            on: acts(graph, component, "onFlagEnabled", players),
            off: acts(graph, component, "onFlagDisabled", players),
        })
        .filter(|switch| !(switch.on.is_empty() && switch.off.is_empty()))
        .collect()
}

/// Sources that play a recording without a definition, each with its object.
fn old_sources(graph: &Graph<'_>) -> Vec<(usize, usize, Definition)> {
    (0..graph.len())
        .filter(|object| graph.class(*object) == "AudioSource")
        .filter_map(|object| Some((object, graph.owner(object)?, of_source(graph, object)?)))
        .collect()
}

/// Read the sounds of a prefab. [`GameFilesError::Empty`] for one without any.
pub(super) fn read(game: &GameAssets, path: &str) -> Result<PrefabSounds> {
    let data = game.prefab_data(path)?;
    let graph = Graph::parse(&data)?;
    let mut reader = Reader {
        game,
        graph: &graph,
        paths: game.paths()?,
        definitions: BTreeMap::new(),
        fields: BTreeMap::new(),
        effects: BTreeMap::new(),
        engines: Vec::new(),
    };
    let mut players = Vec::new();
    // The component and the object of each player.
    let mut places = Vec::new();
    let mut steps = None;
    let mut reach = None;
    let (mut silencer, mut brake) = (false, false);
    let components = || (0..graph.len()).filter(|object| graph.class(*object) == "MonoBehaviour");
    for component in components() {
        let field = |key| graph.field(component, key);
        let number = |key, default| graph.number(field(key), default);
        if field("playImmediately") != Value::Null {
            let Some(definition) = reader.definition(field("soundDefinition"))? else {
                continue;
            };
            let Some(owner) = graph.owner(component) else {
                continue;
            };
            let within = graph.components(owner).find_map(|component| {
                let player = graph.field(component, "soundPlayer") != Value::Null;
                let distance = graph.field(component, "cullDistance");
                player.then(|| graph.number(distance, f64::MAX))
            });
            players.push(Player {
                definition,
                object: names(&graph, owner),
                active: chain(&graph, owner).all(|object| graph.switch(object, "m_IsActive")),
                immediate: number("playImmediately", 1.0) != 0.0,
                delay: [number("minStartDelay", 0.0), number("maxStartDelay", 0.0)],
                offset: graph.vector(field("soundOffset"), [0.0; 3]),
                within,
            });
            places.push((component, owner));
        } else if field("hardSound") != Value::Null {
            steps = Some(Steps {
                light: reader.definition(field("lightSound"))?,
                medium: reader.definition(field("medSound"))?,
                hard: reader.definition(field("hardSound"))?,
            });
        } else {
            silencer |= number("isSilencer", 0.0) != 0.0;
            brake |= number("isMuzzleBrake", 0.0) != 0.0;
            let fields: Vec<_> = graph.fields(component).collect();
            reach = reach.or_else(|| limit(&graph, component, &fields));
            for (key, value) in fields {
                reader.collect(key, value, 0)?;
            }
        }
    }
    for (component, owner, definition) in old_sources(&graph) {
        let key = format!("source-{component}");
        reader.definitions.insert(key.clone(), Arc::new(definition));
        players.push(Player {
            definition: key,
            object: names(&graph, owner),
            active: chain(&graph, owner).all(|object| graph.switch(object, "m_IsActive")),
            immediate: true,
            delay: [0.0; 2],
            offset: [0.0; 3],
            within: None,
        });
        places.push((component, owner));
    }
    let sounds = PrefabSounds {
        switches: switches(&graph, &places),
        players,
        steps,
        materials: materials(game, &graph)?,
        reach,
        silencer,
        brake,
        voice: voice(&graph),
        actions: actions(game, &graph)?,
        door: door(game, &graph)?,
        engines: reader.engines,
        definitions: reader.definitions,
        fields: reader.fields,
        effects: reader.effects,
    };
    let nothing = sounds.definitions.is_empty()
        && sounds.effects.is_empty()
        && sounds.materials.is_empty()
        && !sounds.silencer
        && !sounds.brake;
    if nothing {
        return Err(GameFilesError::Empty);
    }
    Ok(sounds)
}

/// The kind of step that clothing gives, by the short name of the item. A bare foot
/// has the kind `barefoot`.
pub(super) fn shoes(game: &GameAssets) -> Result<BTreeMap<String, String>> {
    let mut found = BTreeMap::new();
    let clothes = |path: &&str| path.contains("/clothes/") && path.ends_with(".item.prefab");
    for path in game.prefabs().filter(clothes) {
        let data = game.prefab_data(path)?;
        let graph = Graph::parse(&data)?;
        let with = |key| (0..graph.len()).find(|object| graph.field(*object, key) != Value::Null);
        let (Some(item), Some(shoe)) = (with("shortname"), with("setEffectFolder")) else {
            continue;
        };
        if graph.number(graph.field(shoe, "setEffectFolder"), 0.0) != 0.0 {
            let word = |object, key| text(&graph, graph.field(object, key)).to_owned();
            found.insert(word(item, "shortname"), word(shoe, "effectFolder"));
        }
    }
    Ok(found)
}

/// The prefabs of the impact folder by their folder below it.
pub(super) fn surfaces(game: &GameAssets) -> BTreeMap<&str, BTreeSet<&str>> {
    let mut found: BTreeMap<&str, BTreeSet<&str>> = BTreeMap::new();
    for path in game.prefabs() {
        let folder = path
            .strip_prefix(IMPACTS)
            .and_then(|rest| rest.rsplit_once('/'));
        if let Some((folder, _)) = folder {
            found.entry(folder).or_default().insert(path);
        }
    }
    found
}
