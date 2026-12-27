//! One particle system, reduced to what the page needs to play it.
//!
//! All lengths are metres, all times seconds, and all axes those of the game.

use serde::Serialize;

use super::Reading;
use super::curve::{Colors, Curve, Palette, round};
use crate::error::Result;
use crate::graph::{Graph, Value};
use crate::matrix::Matrix;
use crate::people::asset;
use crate::scene::name;

/// Most bursts of one system.
const MAX_BURSTS: usize = 16;

/// Three curves, or a single one for all axes.
type Axes = Vec<Curve>;

#[expect(
    clippy::trivially_copy_pass_by_ref,
    reason = "serde passes a reference"
)]
fn is_false(value: &bool) -> bool {
    !value
}

#[derive(Debug, Clone, Serialize)]
struct Burst {
    time: f64,
    count: Curve,
    /// Repetitions, or 0 for no end.
    cycles: f64,
    interval: f64,
    chance: f64,
}

/// Where particles start, and their direction.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Shape {
    /// Number of the shape in Unity: 0 sphere, 2 half sphere, 4 cone, 5 box, 6 mesh,
    /// 8 the volume of a cone, 10 circle, 12 edge, 15 and 16 box shell and edges,
    /// 17 ring, 18 rectangle.
    kind: f64,
    angle: f64,
    length: f64,
    radius: f64,
    /// Share of the radius that is filled from the outside.
    thickness: f64,
    ring: f64,
    /// Degrees of the circle.
    arc: f64,
    /// 0 random, 1 loop, 2 back and forth, 3 evenly spread over a burst.
    arc_mode: f64,
    radius_mode: f64,
    position: [f64; 3],
    /// Degrees.
    rotation: [f64; 3],
    scale: [f64; 3],
    random_direction: f64,
    /// Share of the direction away from the middle.
    outward: f64,
    random_position: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Motion {
    axes: Axes,
    #[serde(skip_serializing_if = "is_false")]
    world: bool,
    /// Only for speeds: away from the middle, a factor, and turns around the axes.
    #[serde(skip_serializing_if = "Option::is_none")]
    radial: Option<Curve>,
    #[serde(skip_serializing_if = "Option::is_none")]
    factor: Option<Curve>,
    #[serde(skip_serializing_if = "Option::is_none")]
    orbit: Option<Axes>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Limit {
    /// Highest speed. A faster particle loses the share `dampen` of the rest.
    speed: Axes,
    #[serde(skip_serializing_if = "is_false")]
    world: bool,
    dampen: f64,
    drag: Curve,
    by_size: bool,
    by_speed: bool,
}

#[derive(Debug, Clone, Serialize)]
struct Noise {
    strength: Axes,
    frequency: f64,
    scroll: Curve,
    octaves: f64,
}

/// Pictures in a texture that follow each other.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Sheet {
    columns: f64,
    rows: f64,
    /// Every particle stays in one row.
    #[serde(skip_serializing_if = "is_false")]
    by_row: bool,
    /// That row, or `None` for a random one.
    #[serde(skip_serializing_if = "Option::is_none")]
    row: Option<f64>,
    /// Share of the pictures that has passed.
    frame: Curve,
    start: Curve,
    cycles: f64,
    /// Pictures per second in place of `frame`.
    #[serde(skip_serializing_if = "Option::is_none")]
    fps: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
struct Collision {
    bounce: Curve,
    dampen: Curve,
    /// Share of the life that a hit takes.
    loss: Curve,
    /// Radius of the particle, in halves of its size.
    radius: f64,
}

#[derive(Debug, Clone, Serialize)]
struct Child {
    /// 0 at birth, 1 at a hit, 2 at death.
    when: f64,
    /// Index of the system.
    system: usize,
    chance: f64,
    /// Bits: 1 colour, 2 size, 4 rotation, 8 life.
    inherit: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Trail {
    /// Look, as in the system.
    look: Option<usize>,
    /// Share of the particles with a trail.
    share: f64,
    /// Share of the life of the particle that the trail covers.
    life: Curve,
    width: Curve,
    colors_life: Colors,
    colors: Colors,
    particle_color: bool,
    particle_size: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Lamp {
    /// Share of the particles that shine.
    share: f64,
    intensity: Curve,
    range: Curve,
    particle_color: bool,
    particle_size: bool,
    color: [f64; 3],
    strength: f64,
    reach: f64,
}

/// How the particles are drawn.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Draw {
    /// 0 facing the camera, 1 stretched along the flight, 2 flat on the ground,
    /// 3 upright, 4 a mesh, 5 not at all.
    mode: f64,
    /// 0 camera, 1 world, 2 local, 3 facing the eye, 4 along the flight.
    align: f64,
    length: f64,
    speed_length: f64,
    pivot: [f64; 3],
    flip: [f64; 3],
    /// Largest share of the picture height.
    max_size: f64,
    /// Higher ones are drawn later, and a higher `depth` earlier.
    order: f64,
    depth: f64,
    /// 1 when the normal faces the camera, 0 when it points away from the middle.
    facing: f64,
}

/// What happens to a particle after its start.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Course {
    #[serde(skip_serializing_if = "Option::is_none")]
    velocity: Option<Motion>,
    #[serde(skip_serializing_if = "Option::is_none")]
    force: Option<Motion>,
    #[serde(skip_serializing_if = "Option::is_none")]
    limit: Option<Limit>,
    /// Share of the speed of the emitter that a particle keeps.
    #[serde(skip_serializing_if = "Option::is_none")]
    inherit: Option<Curve>,
    #[serde(skip_serializing_if = "Option::is_none")]
    size_life: Option<Axes>,
    #[serde(skip_serializing_if = "Option::is_none")]
    spin: Option<Axes>,
    #[serde(skip_serializing_if = "Option::is_none")]
    color_life: Option<Colors>,
    #[serde(skip_serializing_if = "Option::is_none")]
    noise: Option<Noise>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sheet: Option<Sheet>,
    #[serde(skip_serializing_if = "Option::is_none")]
    collision: Option<Collision>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    children: Vec<Child>,
    #[serde(skip_serializing_if = "Option::is_none")]
    trail: Option<Trail>,
    #[serde(skip_serializing_if = "Option::is_none")]
    lamp: Option<Lamp>,
    /// Brightness that the system gives to the shader.
    #[serde(skip_serializing_if = "Option::is_none")]
    glow: Option<Curve>,
}

#[expect(clippy::struct_excessive_bools, reason = "the game has these switches")]
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct System {
    /// Names of the game objects down to this one, below the root.
    path: String,
    /// False when it or an object above it is switched off.
    active: bool,
    look: Option<usize>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    meshes: Vec<usize>,
    position: [f64; 3],
    /// Axes of the system as the columns of a matrix.
    axes: [f64; 9],
    /// Scale of the shape, and of sizes and speeds.
    shape_scale: [f64; 3],
    scale: [f64; 3],
    duration: f64,
    #[serde(rename = "loop")]
    looped: bool,
    #[serde(skip_serializing_if = "is_false")]
    prewarm: bool,
    /// False for one that starts only when something asks for it.
    auto: bool,
    delay: Curve,
    /// Speed of time.
    speed: f64,
    /// Particles stay behind when the system moves.
    world: bool,
    max: f64,
    life: Curve,
    start_speed: Curve,
    /// One size, or one for each axis.
    size: Axes,
    /// Radians around the view axis, or around each axis.
    rotation: Axes,
    /// Share of the particles that turn the other way.
    turn_back: f64,
    color: Colors,
    gravity: Curve,
    rate: Curve,
    rate_distance: Curve,
    bursts: Vec<Burst>,
    #[serde(skip_serializing_if = "Option::is_none")]
    shape: Option<Shape>,
    #[serde(flatten)]
    course: Course,
    /// Distance from the camera at which the game hides the system.
    #[serde(skip_serializing_if = "Option::is_none")]
    distance: Option<f64>,
    draw: Draw,
}

impl System {
    pub(super) fn path(&self) -> &str {
        &self.path
    }
}

/// Position, axes, and the size of each axis of a placement.
pub(super) fn parts(m: &Matrix) -> ([f64; 3], [f64; 9], [f64; 3]) {
    let size: [f64; 3] = std::array::from_fn(|k| {
        let column = &m[4 * k..4 * k + 3];
        column.iter().map(|value| value * value).sum::<f64>().sqrt()
    });
    let axes = std::array::from_fn(|k| round(m[4 * (k / 3) + k % 3] / size[k / 3].max(1e-9)));
    ([m[12], m[13], m[14]].map(round), axes, size.map(round))
}

/// The fields of one module.
struct Module<'g, 'a> {
    graph: &'g Graph<'a>,
    at: Value,
}

impl Module<'_, '_> {
    fn number(&self, key: &str, default: f64) -> f64 {
        round(self.graph.number(self.graph.member(self.at, key), default))
    }

    fn on(&self, key: &str) -> bool {
        self.number(key, 0.0) != 0.0
    }

    fn curve(&self, key: &str) -> Curve {
        Curve::read(self.graph, self.graph.member(self.at, key))
    }

    fn curves<const N: usize>(&self, keys: [&str; N]) -> Axes {
        keys.map(|key| self.curve(key)).to_vec()
    }

    /// The curves of all axes when `separate` is set, or `single` alone.
    fn axes(&self, separate: &str, keys: [&str; 3], single: &str) -> Axes {
        if self.on(separate) {
            self.curves(keys)
        } else {
            self.curves([single])
        }
    }

    fn vector(&self, key: &str, default: f64) -> [f64; 3] {
        self.graph
            .vector(self.graph.member(self.at, key), [default; 3])
            .map(round)
    }

    fn colors(&self, key: &str, srgb: bool) -> Colors {
        let graph = self.graph;
        Palette { graph, srgb }.read(graph.member(self.at, key))
    }

    fn inner(&self, key: &str) -> Self {
        Self {
            graph: self.graph,
            at: self.graph.member(self.at, key),
        }
    }
}

fn shape(module: &Module<'_, '_>) -> Shape {
    let (arc, radius) = (module.inner("arc"), module.inner("radius"));
    Shape {
        kind: module.number("type", 0.0),
        angle: module.number("angle", 0.0),
        length: module.number("length", 0.0),
        radius: radius.number("value", 0.0),
        thickness: module.number("radiusThickness", 1.0),
        ring: module.number("donutRadius", 0.0),
        arc: arc.number("value", 360.0),
        arc_mode: arc.number("mode", 0.0),
        radius_mode: radius.number("mode", 0.0),
        position: module.vector("m_Position", 0.0),
        rotation: module.vector("m_Rotation", 0.0),
        scale: module.vector("m_Scale", 1.0),
        random_direction: module.number("randomDirectionAmount", 0.0),
        outward: module.number("sphericalDirectionAmount", 0.0),
        random_position: module.number("randomPositionAmount", 0.0),
    }
}

fn velocity(module: &Module<'_, '_>) -> Motion {
    let orbit = module.curves(["orbitalX", "orbitalY", "orbitalZ"]);
    let radial = module.curve("radial");
    let factor = module.curve("speedModifier");
    Motion {
        axes: module.curves(["x", "y", "z"]),
        world: module.on("inWorldSpace"),
        radial: (!radial.is(0.0)).then_some(radial),
        factor: (!factor.is(1.0)).then_some(factor),
        orbit: orbit.iter().any(|curve| !curve.is(0.0)).then_some(orbit),
    }
}

fn sheet(module: &Module<'_, '_>) -> Sheet {
    let by_row = module.on("animationType");
    let by_time = (module.number("timeMode", 0.0) - 2.0).abs() < 0.5;
    Sheet {
        columns: module.number("tilesX", 1.0).max(1.0),
        rows: module.number("tilesY", 1.0).max(1.0),
        by_row,
        row: (by_row && !module.on("rowMode")).then(|| module.number("rowIndex", 0.0)),
        frame: module.curve("frameOverTime"),
        start: module.curve("startFrame"),
        cycles: module.number("cycles", 1.0),
        fps: by_time.then(|| module.number("fps", 30.0)),
    }
}

fn bursts(module: &Module<'_, '_>) -> Vec<Burst> {
    let graph = module.graph;
    graph
        .list(graph.member(module.at, "m_Bursts"))
        .take(MAX_BURSTS)
        .map(|at| {
            let burst = Module { graph, at };
            Burst {
                time: burst.number("time", 0.0),
                count: burst.curve("countCurve"),
                cycles: burst.number("cycleCount", 1.0),
                interval: burst.number("repeatInterval", 0.01),
                chance: burst.number("probability", 1.0),
            }
        })
        .collect()
}

fn lamp(module: &Module<'_, '_>) -> Option<Lamp> {
    let graph = module.graph;
    let Value::Object(light) = graph.member(module.at, "light") else {
        return None;
    };
    let color = graph.field(light, "m_Color");
    Some(Lamp {
        share: module.number("ratio", 0.0),
        intensity: module.curve("intensityCurve"),
        range: module.curve("rangeCurve"),
        particle_color: module.on("color"),
        particle_size: module.on("range"),
        color: ["r", "g", "b"].map(|key| round(graph.number(graph.member(color, key), 1.0))),
        strength: round(graph.number(graph.field(light, "m_Intensity"), 1.0)),
        reach: round(graph.number(graph.field(light, "m_Range"), 1.0)),
    })
}

fn children(module: &Module<'_, '_>, index_of: impl Fn(usize) -> Option<usize>) -> Vec<Child> {
    let graph = module.graph;
    let child = |at| {
        let child = Module { graph, at };
        let Value::Object(system) = graph.member(at, "emitter") else {
            return None;
        };
        Some(Child {
            when: child.number("type", 0.0),
            system: index_of(system)?,
            chance: child.number("emitProbability", 1.0),
            inherit: child.number("properties", 0.0),
        })
    };
    let list = graph.list(graph.member(module.at, "subEmitters"));
    list.filter_map(child).collect()
}

fn draw(graph: &Graph<'_>, renderer: Option<usize>) -> Draw {
    let field = |key| renderer.map_or(Value::Null, |own| graph.field(own, key));
    let number = |key, default| round(graph.number(field(key), default));
    let vector = |key| graph.vector(field(key), [0.0; 3]).map(round);
    let shown = renderer.is_some_and(|own| graph.switch(own, "m_Enabled"));
    Draw {
        mode: if shown {
            number("m_RenderMode", 0.0)
        } else {
            5.0
        },
        align: number("m_RenderAlignment", 0.0),
        length: number("m_LengthScale", 1.0),
        speed_length: number("m_VelocityScale", 0.0),
        pivot: vector("m_Pivot"),
        flip: vector("m_Flip"),
        max_size: number("m_MaxParticleSize", 1.0),
        order: number("m_SortingOrder", 0.0),
        depth: number("m_SortingFudge", 0.0),
        facing: number("m_NormalDirection", 1.0),
    }
}

/// Names from below the root down to `object`.
pub(super) fn path(graph: &Graph<'_>, object: usize) -> String {
    let (mut names, mut at) = (Vec::new(), object);
    while let Some(parent) = graph.parent(at) {
        names.push(name(graph, at));
        at = parent;
        if names.len() > 32 {
            break;
        }
    }
    names.reverse();
    names.join("/")
}

/// Scale of the shape, and of sizes and speeds. Unity takes them from the whole
/// chain of parents, from the own transform alone, or from the chain for the shape
/// only.
fn scales(graph: &Graph<'_>, owner: usize, mode: f64, whole: [f64; 3]) -> [[f64; 3]; 2] {
    if mode < 0.5 {
        [whole; 2]
    } else if mode < 1.5 {
        let transform = graph.component(owner, "Transform");
        let field = transform.map_or(Value::Null, |own| graph.field(own, "m_LocalScale"));
        let own = graph.vector(field, [1.0; 3]);
        [own.map(|value| round(value.abs())); 2]
    } else {
        [whole, [1.0; 3]]
    }
}

/// The modules that change particles after their start.
fn course(
    graph: &Graph<'_>,
    object: usize,
    trail_look: Option<usize>,
    srgb: bool,
    index_of: impl Fn(usize) -> Option<usize>,
) -> Course {
    let active = |key| {
        let module = Module {
            graph,
            at: graph.field(object, key),
        };
        module.on("enabled").then_some(module)
    };
    Course {
        velocity: active("VelocityModule").as_ref().map(velocity),
        force: active("ForceModule").map(|module| Motion {
            axes: module.curves(["x", "y", "z"]),
            world: module.on("inWorldSpace"),
            radial: None,
            factor: None,
            orbit: None,
        }),
        limit: active("ClampVelocityModule").map(|module| Limit {
            speed: module.axes("separateAxis", ["x", "y", "z"], "magnitude"),
            world: module.on("inWorldSpace"),
            dampen: module.number("dampen", 0.0),
            drag: module.curve("drag"),
            by_size: module.on("multiplyDragByParticleSize"),
            by_speed: module.on("multiplyDragByParticleVelocity"),
        }),
        inherit: active("InheritVelocityModule").map(|module| module.curve("m_Curve")),
        size_life: active("SizeModule")
            .map(|module| module.axes("separateAxes", ["curve", "y", "z"], "curve")),
        spin: active("RotationModule")
            .map(|module| module.axes("separateAxes", ["x", "y", "curve"], "curve")),
        color_life: active("ColorModule").map(|module| module.colors("gradient", srgb)),
        noise: active("NoiseModule").map(|module| Noise {
            strength: module.axes(
                "separateAxes",
                ["strength", "strengthY", "strengthZ"],
                "strength",
            ),
            frequency: module.number("frequency", 0.5),
            scroll: module.curve("scrollSpeed"),
            octaves: module.number("octaves", 1.0),
        }),
        sheet: active("UVModule").as_ref().map(sheet),
        collision: active("CollisionModule").map(|module| Collision {
            bounce: module.curve("m_Bounce"),
            dampen: module.curve("m_Dampen"),
            loss: module.curve("m_EnergyLossOnCollision"),
            radius: module.number("radiusScale", 1.0),
        }),
        children: active("SubModule").map_or_else(Vec::new, |module| children(&module, index_of)),
        trail: active("TrailModule").map(|module| Trail {
            look: trail_look,
            share: module.number("ratio", 1.0),
            life: module.curve("lifetime"),
            width: module.curve("widthOverTrail"),
            colors_life: module.colors("colorOverLifetime", srgb),
            colors: module.colors("colorOverTrail", srgb),
            particle_color: module.on("inheritParticleColor"),
            particle_size: module.on("sizeAffectsWidth"),
        }),
        lamp: active("LightsModule").as_ref().and_then(lamp),
        glow: active("CustomDataModule")
            .filter(|module| (module.number("mode0", 0.0) - 1.0).abs() < 0.5)
            .map(|module| module.curve("vector0_0")),
    }
}

/// Read the system `object`. `index_of` gives the index of another system.
pub(super) fn read(
    reading: &mut Reading<'_, '_, '_>,
    object: usize,
    owner: usize,
    index_of: impl Fn(usize) -> Option<usize>,
) -> Result<System> {
    let graph = reading.graph;
    let module = |key| Module {
        graph,
        at: graph.field(object, key),
    };
    let active = |key| Some(module(key)).filter(|module| module.on("enabled"));
    let number = |key, default| round(graph.number(graph.field(object, key), default));
    let flag = |key| number(key, 0.0) != 0.0;

    let renderer = graph.component(owner, "ParticleSystemRenderer");
    let srgb = renderer.is_some_and(|own| graph.switch(own, "m_ApplyActiveColorSpace"));
    let draw = draw(graph, renderer);
    let mut looks = [None; 2];
    let mut meshes = Vec::new();
    if let Some(own) = renderer {
        let materials = graph.list(graph.field(own, "m_Materials"));
        for (look, material) in looks.iter_mut().zip(materials) {
            *look = reading.look(asset(material))?;
        }
        if (draw.mode - 4.0).abs() < 0.5 {
            for key in ["m_Mesh", "m_Mesh1", "m_Mesh2", "m_Mesh3"] {
                meshes.extend(reading.solid(asset(graph.field(own, key)))?);
            }
        }
    }

    let (matrix, shown) = reading.placement.of(owner);
    let (position, axes, whole) = parts(&matrix);
    let [shape_scale, scale] = scales(graph, owner, number("scalingMode", 1.0), whole);
    let start = module("InitialModule");
    let emission = active("EmissionModule");
    let emitted = |key| {
        emission
            .as_ref()
            .map_or(Curve::Constant(0.0), |module| module.curve(key))
    };
    Ok(System {
        path: path(graph, owner),
        active: shown,
        look: looks[0],
        meshes,
        position,
        axes,
        shape_scale,
        scale,
        duration: number("lengthInSec", 1.0),
        looped: flag("looping"),
        prewarm: flag("prewarm"),
        auto: number("playOnAwake", 1.0) != 0.0,
        delay: Curve::read(graph, graph.field(object, "startDelay")),
        speed: number("simulationSpeed", 1.0),
        world: flag("moveWithTransform"),
        max: start.number("maxNumParticles", 1000.0),
        life: start.curve("startLifetime"),
        start_speed: start.curve("startSpeed"),
        size: start.axes(
            "size3D",
            ["startSize", "startSizeY", "startSizeZ"],
            "startSize",
        ),
        rotation: start.axes(
            "rotation3D",
            ["startRotationX", "startRotationY", "startRotation"],
            "startRotation",
        ),
        turn_back: start.number("randomizeRotationDirection", 0.0),
        color: start.colors("startColor", srgb),
        gravity: start.curve("gravityModifier"),
        rate: emitted("rateOverTime"),
        rate_distance: emitted("rateOverDistance"),
        bursts: emission.as_ref().map_or_else(Vec::new, bursts),
        shape: active("ShapeModule").as_ref().map(shape),
        course: course(graph, object, looks[1], srgb, index_of),
        distance: reading.distance(owner),
        draw,
    })
}
