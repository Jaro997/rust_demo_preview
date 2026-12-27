//! The state machine that picks the movements of a player, as the game authors it.

use std::collections::BTreeMap;

use serde::Serialize;

use super::rig::Rig;
use super::{asset, asset_name, text};
use crate::GameAssets;
use crate::effects::curve::line;
use crate::error::{GameFilesError, Result};
use crate::graph::{Graph, Value};
use crate::store::Guid;

/// Deepest tree of movements that is followed.
const MAX_DEPTH: usize = 16;

#[derive(Serialize)]
struct Parameter {
    name: String,
    /// Unity's number: 1 float, 3 integer, 4 switch, 9 trigger.
    kind: f64,
    value: f64,
}

#[derive(Serialize)]
struct Layer {
    name: String,
    /// Bones that the layer moves, or `None` for all.
    mask: Option<Vec<usize>>,
    machine: usize,
}

#[derive(Serialize)]
struct Machine {
    name: String,
    start: Option<usize>,
    states: Vec<usize>,
    machines: Vec<usize>,
    /// Ways out of every state.
    any: Vec<Transition>,
}

#[derive(Serialize)]
struct Condition {
    parameter: String,
    /// Unity's number: 1 true, 2 false, 3 greater, 4 less, 6 equal, 7 not equal.
    mode: f64,
    value: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Transition {
    state: Option<usize>,
    machine: Option<usize>,
    exit: bool,
    duration: f64,
    /// The duration counts seconds, not shares of the state.
    fixed: bool,
    offset: f64,
    /// Share of the state that must have passed.
    after: Option<f64>,
    to_self: bool,
    /// Whose transitions may cut this one short, as Unity's number: 0 none, 1 those of
    /// the state it leaves, 2 of the one it enters, 3 and 4 of both.
    cut_by: f64,
    conditions: Vec<Condition>,
}

/// How a state sets a parameter while it plays.
#[derive(Serialize)]
struct Drive {
    parameter: String,
    #[serde(flatten)]
    course: Course,
}

#[derive(Serialize)]
#[serde(untagged)]
enum Course {
    /// Values at even steps from the start to the end of the state.
    Line { line: Vec<f64> },
    /// The parameter moves to a value, by so much in a second.
    Goal { target: f64, rate: f64 },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct State {
    name: String,
    machine: usize,
    speed: f64,
    speed_by: Option<String>,
    time_by: Option<String>,
    motion: Option<Motion>,
    transitions: Vec<Transition>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    drives: Vec<Drive>,
}

#[derive(Serialize)]
#[serde(untagged)]
enum Motion {
    Clip {
        clip: String,
    },
    Tree {
        /// Unity's number: 0 by one parameter, 1 to 3 by two.
        kind: f64,
        x: String,
        y: String,
        children: Vec<Child>,
    },
}

#[derive(Serialize)]
struct Child {
    at: [f64; 2],
    threshold: f64,
    motion: Option<Motion>,
}

/// A state machine. States and machines go by their number in the game's file.
#[derive(Default, Serialize)]
pub(super) struct Controller {
    parameters: Vec<Parameter>,
    layers: Vec<Layer>,
    machines: BTreeMap<usize, Machine>,
    states: BTreeMap<usize, State>,
}

impl Controller {
    /// The movement of a state in a layer and its speed, when it is only one movement.
    pub(super) fn clip(&self, layer: &str, state: &str) -> Option<(&str, f64)> {
        let layer = self.layers.iter().find(|one| one.name == layer)?;
        let mut states = self.machines.get(&layer.machine)?.states.iter();
        let found = states.find_map(|one| self.states.get(one).filter(|one| one.name == state));
        let state = found?;
        match state.motion.as_ref()? {
            Motion::Clip { clip } => Some((clip, state.speed)),
            Motion::Tree { .. } => None,
        }
    }
}

fn object(value: Value) -> Option<usize> {
    match value {
        Value::Object(object) => Some(object),
        _ => None,
    }
}

struct Reader<'g, 'a> {
    graph: &'g Graph<'a>,
    out: Controller,
}

impl Reader<'_, '_> {
    fn number(&self, object: usize, key: &str, default: f64) -> f64 {
        self.graph.number(self.graph.field(object, key), default)
    }

    fn string(&self, object: usize, key: &str) -> String {
        text(self.graph, self.graph.field(object, key)).to_owned()
    }

    /// The parameter in a field, when the switch next to it is on.
    fn driver(&self, state: usize, key: &str) -> Option<String> {
        (self.number(state, &format!("{key}Active"), 0.0) != 0.0).then(|| self.string(state, key))
    }

    fn transitions(&self, owner: usize, key: &str) -> Vec<Transition> {
        let graph = self.graph;
        graph
            .list(graph.field(owner, key))
            .filter_map(object)
            .filter(|at| self.number(*at, "m_Mute", 0.0) == 0.0)
            .map(|at| Transition {
                state: object(graph.field(at, "m_DstState")),
                machine: object(graph.field(at, "m_DstStateMachine")),
                exit: self.number(at, "m_IsExit", 0.0) != 0.0,
                duration: self.number(at, "m_TransitionDuration", 0.0),
                fixed: self.number(at, "m_HasFixedDuration", 1.0) != 0.0,
                offset: self.number(at, "m_TransitionOffset", 0.0),
                after: (self.number(at, "m_HasExitTime", 0.0) != 0.0)
                    .then(|| self.number(at, "m_ExitTime", 0.0)),
                to_self: self.number(at, "m_CanTransitionToSelf", 1.0) != 0.0,
                cut_by: self.number(at, "m_InterruptionSource", 0.0),
                conditions: graph
                    .list(graph.field(at, "m_Conditions"))
                    .map(|condition| {
                        let member = |key| graph.member(condition, key);
                        Condition {
                            parameter: text(graph, member("m_ConditionEvent")).to_owned(),
                            mode: graph.number(member("m_ConditionMode"), 0.0),
                            value: graph.number(member("m_EventTreshold"), 0.0),
                        }
                    })
                    .collect(),
            })
            .collect()
    }

    /// The parameters that scripts on a state set.
    fn drives(&self, state: usize) -> Vec<Drive> {
        let graph = self.graph;
        graph
            .list(graph.field(state, "m_StateMachineBehaviours"))
            .filter_map(object)
            .filter_map(|script| {
                let parameter = self.string(script, "FloatParameterName");
                let curve = graph.field(script, "ParameterCurve");
                let course = if curve == Value::Null {
                    Course::Goal {
                        target: self.number(script, "Target", 0.0),
                        rate: self.number(script, "LerpSpeed", 1.0),
                    }
                } else {
                    Course::Line {
                        line: line(graph, curve, 1.0),
                    }
                };
                (!parameter.is_empty()).then_some(Drive { parameter, course })
            })
            .collect()
    }

    fn motion(&self, value: Value, depth: usize) -> Option<Motion> {
        let graph = self.graph;
        if let Some(clip) = asset(value) {
            return Some(Motion::Clip {
                clip: asset_name(clip),
            });
        }
        let tree = object(value).filter(|_| depth < MAX_DEPTH)?;
        Some(Motion::Tree {
            kind: self.number(tree, "m_BlendType", 0.0),
            x: self.string(tree, "m_BlendParameter"),
            y: self.string(tree, "m_BlendParameterY"),
            children: graph
                .list(graph.field(tree, "m_Childs"))
                .map(|child| Child {
                    at: graph.vector(graph.member(child, "m_Position"), [0.0; 2]),
                    threshold: graph.number(graph.member(child, "m_Threshold"), 0.0),
                    motion: self.motion(graph.member(child, "m_Motion"), depth + 1),
                })
                .collect(),
        })
    }

    fn machine(&mut self, machine: usize) {
        if self.out.machines.contains_key(&machine) {
            return;
        }
        let graph = self.graph;
        let children = |list, key| -> Vec<usize> {
            graph
                .list(graph.field(machine, list))
                .filter_map(|child| object(graph.member(child, key)))
                .collect()
        };
        let states = children("m_ChildStates", "m_State");
        let machines = children("m_ChildStateMachines", "m_StateMachine");
        for &state in &states {
            let read = State {
                name: self.string(state, "m_Name"),
                machine,
                speed: self.number(state, "m_Speed", 1.0),
                speed_by: self.driver(state, "m_SpeedParameter"),
                time_by: self.driver(state, "m_TimeParameter"),
                motion: self.motion(graph.field(state, "m_Motion"), 0),
                transitions: self.transitions(state, "m_Transitions"),
                drives: self.drives(state),
            };
            self.out.states.insert(state, read);
        }
        let read = Machine {
            name: self.string(machine, "m_Name"),
            start: object(graph.field(machine, "m_DefaultState")),
            states,
            machines: machines.clone(),
            any: self.transitions(machine, "m_AnyStateTransitions"),
        };
        // Known before its children, so that a loop in the file ends.
        self.out.machines.insert(machine, read);
        for child in machines {
            self.machine(child);
        }
    }
}

pub(super) fn read(game: &GameAssets, rig: &Rig, guid: &Guid) -> Result<Controller> {
    const DAMAGED: GameFilesError = GameFilesError::Damaged("the movements of the player");
    let data = game.data(guid)?;
    let graph = Graph::parse(&data)?;
    let root = (0..graph.len())
        .find(|object| graph.class(*object) == "AnimatorController")
        .ok_or(DAMAGED)?;
    let mut reader = Reader {
        graph: &graph,
        out: Controller::default(),
    };
    for parameter in graph.list(graph.field(root, "m_AnimatorParameters")) {
        let number = |key| graph.number(graph.member(parameter, key), 0.0);
        let kind = number("m_Type");
        reader.out.parameters.push(Parameter {
            name: text(&graph, graph.member(parameter, "m_Name")).to_owned(),
            kind,
            value: match kind {
                1.0 => number("m_DefaultFloat"),
                3.0 => number("m_DefaultInt"),
                _ => number("m_DefaultBool"),
            },
        });
    }
    for layer in graph.list(graph.field(root, "m_AnimatorLayers")) {
        let machine = object(graph.member(layer, "m_StateMachine")).ok_or(DAMAGED)?;
        reader.machine(machine);
        reader.out.layers.push(Layer {
            name: text(&graph, graph.member(layer, "m_Name")).to_owned(),
            mask: asset(graph.member(layer, "m_Mask"))
                .map(|(mask, _)| rig.masked(game, &mask))
                .transpose()?,
            machine,
        });
    }
    if reader.out.layers.is_empty() {
        return Err(DAMAGED);
    }
    Ok(reader.out)
}
