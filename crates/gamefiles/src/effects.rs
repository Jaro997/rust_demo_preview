//! The effects of the game: particles, their light, and marks on a surface.
//!
//! An effect is a prefab like any other. It holds Unity particle systems, whose
//! settings this reader hands on, so that the page can play them.

pub(crate) mod curve;
mod debris;
mod look;
mod solid;
mod switch;
mod system;

use std::collections::{BTreeMap, HashMap};

use serde::Serialize;

use self::curve::{Colors, Curve, Palette, linear, round};
use self::look::ParticleLook;
use self::solid::Solid;
pub(crate) use self::switch::switched;
use self::switch::{Switch, covers};
use self::system::{System, parts, path};
use crate::GameAssets;
use crate::error::Result;
use crate::graph::{AssetRef, Graph, Value};
use crate::people::{asset, game_object, json, reference};
use crate::scene::Placement;
use crate::store::Guid;

/// Most particle systems that are read. The largest effect has about 40.
const MAX_SYSTEMS: usize = 200;

/// What the parts of one effect share while it is read.
struct Reading<'r, 'g, 'a> {
    game: &'r GameAssets,
    graph: &'g Graph<'a>,
    placement: Placement<'g, 'a>,
    looks: Vec<ParticleLook>,
    look_of: HashMap<Guid, Option<usize>>,
    solids: Vec<Solid>,
    solid_of: HashMap<AssetRef, Option<usize>>,
}

impl Reading<'_, '_, '_> {
    /// Index of the look of a material.
    fn look(&mut self, material: Option<AssetRef>) -> Result<Option<usize>> {
        let Some((guid, _)) = material else {
            return Ok(None);
        };
        if let Some(known) = self.look_of.get(&guid) {
            return Ok(*known);
        }
        let look = look::read(self.game, &guid)?;
        let index = look.map(|look| {
            self.looks.push(look);
            self.looks.len() - 1
        });
        self.look_of.insert(guid, index);
        Ok(index)
    }

    /// Index of a mesh.
    fn solid(&mut self, mesh: Option<AssetRef>) -> Result<Option<usize>> {
        let Some(id) = mesh else {
            return Ok(None);
        };
        if let Some(known) = self.solid_of.get(&id) {
            return Ok(*known);
        }
        let index = solid::read(self.game, id)?.map(|solid| {
            self.solids.push(solid);
            self.solids.len() - 1
        });
        self.solid_of.insert(id, index);
        Ok(index)
    }

    /// The scripts of a game object.
    fn scripts(&self, owner: usize) -> impl Iterator<Item = usize> + '_ {
        let graph = self.graph;
        let is_script = |object: &usize| graph.class(*object) == "MonoBehaviour";
        graph.components(owner).filter(is_script)
    }

    /// Distance at which the game hides an object: the smallest one of its scripts
    /// and of those above it.
    fn distance(&self, owner: usize) -> Option<f64> {
        let graph = self.graph;
        let mut nearest: Option<f64> = None;
        let mut at = Some(owner);
        for _ in 0..32 {
            let Some(object) = at else { break };
            for script in self.scripts(object) {
                let number = |key| graph.number(graph.field(script, key), f64::NAN);
                // A camera shake has a distance, too, and so has the blow of a weapon.
                let whole = number("maxDistance");
                let other = ["bounceScale", "attackRadius"]
                    .iter()
                    .any(|key| graph.field(script, key) != Value::Null);
                let own = graph.list(graph.field(script, "States")).find_map(|state| {
                    let part = |key| graph.number(graph.member(state, key), 0.0);
                    (part("quality") < 0.0).then(|| part("distance"))
                });
                let part = if number("DistanceMode").is_nan() || object != owner {
                    None
                } else {
                    own.or(Some(number("Distance")))
                };
                let found = part.or((!other).then_some(whole));
                if let Some(found) = found.filter(|found| *found > 0.0) {
                    nearest = Some(nearest.map_or(found, |nearest| nearest.min(found)));
                }
            }
            at = graph.parent(object);
        }
        nearest
    }
}

/// A light that shines during the effect.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Lamp {
    path: String,
    active: bool,
    position: [f64; 3],
    color: [f64; 3],
    intensity: f64,
    range: f64,
    /// It shines in one direction only.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    spot: bool,
    /// Replaces the intensity: a course, how many seconds it takes, and whether it
    /// starts again.
    #[serde(skip_serializing_if = "Option::is_none")]
    course: Option<(Curve, f64, bool)>,
}

/// The line that a flying thing draws behind itself.
#[derive(Serialize)]
struct Streak {
    path: String,
    look: Option<usize>,
    position: [f64; 3],
    /// Seconds that a point stays.
    time: f64,
    width: f64,
    /// Share of the width along the line.
    taper: Curve,
    colors: Colors,
}

/// A mesh that is a part of the effect.
#[derive(Serialize)]
struct Body {
    path: String,
    look: Option<usize>,
    mesh: usize,
    position: [f64; 3],
    axes: [f64; 9],
    scale: [f64; 3],
}

/// A picture that the effect leaves on a surface.
#[derive(Serialize)]
struct Mark {
    look: usize,
    size: [f64; 3],
}

/// How a bullet or an arrow flies.
#[derive(Serialize)]
struct Flight {
    drag: f64,
    gravity: f64,
    /// The picture starts this far from the muzzle.
    start: f64,
}

/// The effect grows with the distance from the camera, so that it stays visible.
#[derive(Serialize)]
struct Growth {
    near: f64,
    far: f64,
    min: f64,
    max: f64,
}

/// Where the shots of a weapon leave it.
#[derive(Serialize)]
struct Muzzle {
    position: [f64; 3],
    /// Axes as the columns of a matrix. The last one is the barrel.
    axes: [f64; 9],
}

#[derive(Default, Serialize)]
struct Effect {
    /// Lowercase path of the prefab.
    path: String,
    systems: Vec<System>,
    looks: Vec<ParticleLook>,
    solids: Vec<Solid>,
    lamps: Vec<Lamp>,
    streaks: Vec<Streak>,
    bodies: Vec<Body>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mark: Option<Mark>,
    #[serde(skip_serializing_if = "Option::is_none")]
    flight: Option<Flight>,
    #[serde(skip_serializing_if = "Option::is_none")]
    growth: Option<Growth>,
    /// Prefabs that the root names, such as the smoke of a grenade, by field. The
    /// paths are lowercase.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    links: BTreeMap<String, String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    muzzle: Option<Muzzle>,
    /// Seconds until the game removes the effect.
    #[serde(skip_serializing_if = "Option::is_none")]
    life: Option<f64>,
    /// Distance from the camera at which the game does not show it.
    #[serde(skip_serializing_if = "Option::is_none")]
    distance: Option<f64>,
    /// What the flags of the entity show and hide.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    switches: Vec<Switch>,
    /// Paths of the objects that are off in the prefab, for as far as something below
    /// them could show.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    off: Vec<String>,
    /// Health of a new entity.
    #[serde(skip_serializing_if = "Option::is_none")]
    health: Option<f64>,
}

/// The course of a light from the script beside it.
fn course(reading: &Reading<'_, '_, '_>, owner: usize) -> Option<(Curve, f64, bool)> {
    let graph = reading.graph;
    reading.scripts(owner).find_map(|script| {
        let number = |key| graph.number(graph.field(script, key), f64::NAN);
        let line = |key, scale| Curve::line(graph, graph.field(script, key), scale);
        if number("alterIntensity") > 0.0 {
            let span = 1.0 / number("intensityTimeScale").max(1e-3);
            let scale = number("intensityCurveScale");
            let again = number("loopIntensity") > 0.0;
            Some((line("intenseCurve", scale), round(span), again))
        } else if number("GraphIntensityMultiplier").is_finite() {
            let scale = number("GraphIntensityMultiplier");
            Some((
                line("LightCurve", scale),
                number("GraphTimeMultiplier"),
                false,
            ))
        } else {
            None
        }
    })
}

fn lamp(reading: &mut Reading<'_, '_, '_>, light: usize, owner: usize) -> Lamp {
    let graph = reading.graph;
    let number = |key| graph.number(graph.field(light, key), 1.0);
    let color = graph.field(light, "m_Color");
    let (matrix, active) = reading.placement.of(owner);
    let channel = |key| round(linear(graph.number(graph.member(color, key), 1.0)));
    Lamp {
        path: path(graph, owner),
        active: active && graph.switch(light, "m_Enabled"),
        position: parts(&matrix).0,
        color: ["r", "g", "b"].map(channel),
        intensity: round(number("m_Intensity")),
        range: round(number("m_Range")),
        spot: number("m_Type") < 2.0,
        course: course(reading, owner),
    }
}

fn streak(reading: &mut Reading<'_, '_, '_>, trail: usize, owner: usize) -> Result<Streak> {
    let graph = reading.graph;
    let settings = graph.field(trail, "m_Parameters");
    let first = graph.list(graph.field(trail, "m_Materials")).next();
    let palette = Palette {
        graph,
        srgb: graph.switch(trail, "m_ApplyActiveColorSpace"),
    };
    Ok(Streak {
        path: path(graph, owner),
        look: reading.look(first.and_then(asset))?,
        position: parts(&reading.placement.of(owner).0).0,
        time: round(graph.number(graph.field(trail, "m_Time"), 0.0)),
        width: round(graph.number(graph.member(settings, "widthMultiplier"), 1.0)),
        taper: Curve::line(graph, graph.member(settings, "widthCurve"), 1.0),
        colors: palette.gradient_only(graph.member(settings, "colorGradient")),
    })
}

/// A mesh of the effect itself, but not one of its hidden or reduced ones.
fn body(reading: &mut Reading<'_, '_, '_>, filter: usize, owner: usize) -> Result<Option<Body>> {
    let graph = reading.graph;
    let Some(renderer) = graph.component(owner, "MeshRenderer") else {
        return Ok(None);
    };
    let (matrix, active) = reading.placement.of(owner);
    if !active || !graph.switch(renderer, "m_Enabled") {
        return Ok(None);
    }
    let first = graph.list(graph.field(renderer, "m_Materials")).next();
    let look = reading.look(first.and_then(asset))?;
    let Some(mesh) = reading.solid(asset(graph.field(filter, "m_Mesh")))? else {
        return Ok(None);
    };
    let (position, axes, scale) = parts(&matrix);
    Ok(Some(Body {
        path: path(graph, owner),
        look,
        mesh,
        position,
        axes,
        scale,
    }))
}

impl Effect {
    /// What the scripts of the root say.
    fn root(&mut self, reading: &mut Reading<'_, '_, '_>) -> Result<()> {
        let graph = reading.graph;
        let scripts: Vec<usize> = reading.scripts(0).collect();
        for script in scripts {
            for key in graph.keys(script) {
                let guid = reference(graph, graph.field(script, key));
                if let Some(path) = guid.and_then(|guid| reading.game.prefab_path(&guid)) {
                    self.links.insert(key.to_owned(), path.to_owned());
                }
            }
            if let Some(muzzle) = game_object(graph, graph.field(script, "MuzzlePoint")) {
                let (position, axes, _) = parts(&reading.placement.of(muzzle).0);
                self.muzzle = Some(Muzzle { position, axes });
            }
            let number = |key| graph.number(graph.field(script, key), f64::NAN);
            if number("gravityModifier").is_finite() && number("drag").is_finite() {
                self.flight = Some(Flight {
                    drag: round(number("drag")),
                    gravity: round(number("gravityModifier")),
                    start: round(number("initialDistance")),
                });
            }
            if number("scaleEndDistance").is_finite() {
                self.growth = Some(Growth {
                    near: number("scaleStartDistance"),
                    far: number("scaleEndDistance"),
                    min: number("minScale"),
                    max: number("maxScale"),
                });
            }
            if number("startHealth") > 0.0 {
                self.health = Some(number("startHealth"));
            }
            for key in ["recycleTime", "LifeTime"] {
                if number(key) > 0.0 {
                    self.life = Some(round(number(key)));
                }
            }
            if number("applyImmediately").is_finite()
                && let Value::Asset(material) = graph.field(script, "material")
                && let Some(look) = reading.look(Some(material))?
            {
                let size = parts(&reading.placement.of(0).0).2;
                self.mark = Some(Mark { look, size });
            }
        }
        self.distance = reading.distance(0);
        Ok(())
    }

    /// What of its parts is off, and which flags switch them.
    fn switched(&mut self, graph: &Graph<'_>) {
        let systems = self.systems.iter().map(System::path);
        let parts: Vec<&str> = systems
            .chain(self.lamps.iter().map(|lamp| lamp.path.as_str()))
            .collect();
        if parts.is_empty() {
            return;
        }
        let objects = 0..graph.len();
        self.off = objects
            .clone()
            .filter(|object| graph.class(*object) == "GameObject")
            .filter(|object| {
                graph.parent(*object).is_some() && !graph.switch(*object, "m_IsActive")
            })
            .map(|object| path(graph, object))
            .filter(|off| parts.iter().any(|part| covers(off, part)))
            .collect();
        self.switches = objects
            .filter(|object| graph.class(*object) == "MonoBehaviour")
            .filter_map(|script| Switch::read(graph, script, &parts))
            .collect();
    }
}

impl<'r, 'g, 'a> Reading<'r, 'g, 'a> {
    fn new(game: &'r GameAssets, graph: &'g Graph<'a>) -> Self {
        Self {
            game,
            graph,
            placement: Placement::new(graph),
            looks: Vec::new(),
            look_of: HashMap::new(),
            solids: Vec::new(),
            solid_of: HashMap::new(),
        }
    }
}

fn read(game: &GameAssets, prefab: &str) -> Result<Effect> {
    let data = game.prefab_data(prefab)?;
    let graph = Graph::parse(&data)?;
    let mut reading = Reading::new(game, &graph);
    let mut effect = Effect {
        path: prefab.to_owned(),
        ..Effect::default()
    };
    let of_class = |class: &str| -> Vec<(usize, usize)> {
        (0..graph.len())
            .filter(|object| graph.class(*object) == class)
            .filter_map(|object| Some((object, graph.owner(object)?)))
            .collect()
    };
    let mut systems = of_class("ParticleSystem");
    systems.truncate(MAX_SYSTEMS);
    let index: HashMap<usize, usize> = systems
        .iter()
        .enumerate()
        .map(|(index, (object, _))| (*object, index))
        .collect();
    for (object, owner) in &systems {
        let system = system::read(&mut reading, *object, *owner, |other| {
            index.get(&other).copied()
        })?;
        effect.systems.push(system);
    }
    for (light, owner) in of_class("Light") {
        effect.lamps.push(lamp(&mut reading, light, owner));
    }
    for (trail, owner) in of_class("TrailRenderer") {
        effect.streaks.push(streak(&mut reading, trail, owner)?);
    }
    effect.root(&mut reading)?;
    effect.switched(&graph);
    // The meshes of anything else come from the model of the prefab.
    if effect.flight.is_some() {
        for (filter, owner) in of_class("MeshFilter") {
            effect.bodies.extend(body(&mut reading, filter, owner)?);
        }
    }
    effect.looks = reading.looks;
    effect.solids = reading.solids;
    Ok(effect)
}

impl GameAssets {
    /// The particle systems, lights, trails, and marks of a prefab, named by its
    /// lowercase path, as JSON. A prefab without any gives empty lists.
    pub fn effect(&self, prefab: &str) -> Result<Vec<u8>> {
        Ok(json(&read(self, prefab)?))
    }

    /// The pieces into which a prefab, named by its lowercase path, breaks, as the
    /// `bodies` of an effect.
    pub fn debris(&self, prefab: &str) -> Result<Vec<u8>> {
        let data = self.prefab_data(prefab)?;
        let graph = Graph::parse(&data)?;
        let mut reading = Reading::new(self, &graph);
        let bodies = debris::read(&mut reading, &data)?;
        Ok(json(&Effect {
            path: prefab.to_owned(),
            looks: reading.looks,
            solids: reading.solids,
            bodies,
            ..Effect::default()
        }))
    }
}
