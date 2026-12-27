//! Splits a large prefab, such as a monument, into pieces that repeat.
//!
//! The launch site has 9400 visible meshes, but only about 700 different ones, and
//! many of them stand in other monuments too. So the viewer gets a list of pieces
//! with their places, loads each piece once, and draws it many times. A small prefab
//! stays one model.
//!
//! From far away the pieces are too small and too many. The shell stands in for them:
//! the reduced meshes of the whole prefab as one part, which has the mean colour of
//! each material and needs no texture.
//!
//! The scene file, little endian: magic, version, length of the JSON text, zero word,
//! the text padded with spaces to four bytes, then twelve floats for each place: the
//! first three rows of its matrix, column by column. x is mirrored as in a model.
//!
//! Names of models that are not prefabs start with [`MARK`]:
//! - `~<mesh>.<file id>.<chain>.<materials>`: one mesh with its materials, all in
//!   hexadecimal digits. `!` after the mark stands for a mirrored mesh.
//! - `~shell/<prefab>` and `~rest/<prefab>`: the shell, and the rigged meshes, which
//!   depend on their bones.
//! - `~bare/<prefab>`: the prefab without the parts that depend on the biome.

use std::collections::HashMap;

use serde::Serialize;

use crate::GameAssets;
use crate::error::{GameFilesError, Result};
use crate::graph::{Graph, Value};
use crate::matrix::{self, IDENTITY, Matrix, multiply};
use crate::model::{self, Model};
use crate::scene::{Changes, Renderer, changed_renderers, renderers};
use crate::store::{Entry, Guid, hex};

/// First character of a model name that is not a prefab path.
pub(crate) const MARK: char = '~';
const SHELL: &str = "shell/";
const REST: &str = "rest/";
const BARE: &str = "bare/";
/// Stands for a chain or a material that is not set.
const NONE: &str = "-";
const OUTPUT_MAGIC: [u8; 4] = *b"RDPS";
const OUTPUT_VERSION: u32 = 1;
/// A prefab with more visible meshes than this is split when it is also large.
const WHOLE_MESHES: usize = 4;
/// A prefab up to this radius in metres stays whole when it has few triangles.
const WHOLE_RADIUS: f64 = 22.0;
/// Meshes above which even a small prefab is split.
const WHOLE_MOST: usize = 150;
/// Folder of the trees, bushes, and ores that the game spawns.
const SPAWNED: &str = "assets/bundled/prefabs/autospawn/resource/";
/// Folder of the plants as their artists made them.
const NATURE: &str = "assets/content/nature/";
/// Places above which a prefab gets a shell. Rock formations stay below it: a few
/// large pieces are cheap at every distance.
const SHELL_PLACES: usize = 100;
/// Most materials of one piece.
const MAX_MATERIALS: usize = 32;
/// Turns x around. The product with a mirrored transform is not mirrored.
const FLIP: Matrix = [
    -1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0,
];

/// Fields of the script that shows one of four objects by the biome where it stands,
/// such as the tufts between the sleepers of a railway track.
const BIOMES: [&str; 4] = ["Arid", "Temperate", "Tundra", "Arctic"];
/// Number in [`BIOMES`] of the look that the prefabs have switched on.
const USUAL_BIOME: usize = 1;

/// What stands where in a prefab.
#[derive(Debug)]
pub struct Scene {
    /// The file for the viewer.
    pub bytes: Vec<u8>,
    /// Number of different models.
    pub pieces: usize,
    /// Number of places.
    pub places: usize,
}

#[derive(Serialize)]
struct Group {
    model: String,
    /// Sphere around the model, in its own frame as the viewer sees it.
    center: [f64; 3],
    radius: f64,
    first: usize,
    count: usize,
    /// Number in [`BIOMES`] of the only biome in which it shows.
    #[serde(skip_serializing_if = "Option::is_none")]
    biome: Option<usize>,
    /// Metres beyond which the game hides it, for the parts of a biome.
    #[serde(skip_serializing_if = "Option::is_none")]
    end: Option<f64>,
}

/// The look of an ore that players have mined a part of.
#[derive(Serialize)]
struct Stage {
    model: String,
    center: [f64; 3],
    radius: f64,
}

/// How the game changes the size of what it spawns.
#[derive(Serialize)]
struct Growth {
    least: [f64; 3],
    most: [f64; 3],
}

#[derive(Serialize)]
struct Document<'a> {
    /// Lowercase path of the prefab.
    path: &'a str,
    /// Sphere around everything, in the viewer's frame.
    center: [f64; 3],
    radius: f64,
    /// Name of the shell, when there is one.
    shell: Option<String>,
    /// Scale of the root, which the places contain. A placement of the map replaces it.
    #[serde(skip_serializing_if = "Option::is_none")]
    root: Option<[f64; 3]>,
    /// Limits of the scale that the game gives a spawned plant or ore.
    #[serde(skip_serializing_if = "Option::is_none")]
    growth: Option<Growth>,
    /// The stages of an ore after the first one, which is the group.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    stages: Vec<Stage>,
    groups: Vec<Group>,
}

/// The name of the model that a renderer shows.
fn piece_name(renderer: &Renderer, mirrored: bool) -> String {
    use std::fmt::Write as _;
    let mut name = String::from(MARK);
    if mirrored {
        name.push('!');
    }
    name.push_str(&hex(&renderer.mesh.0));
    let written = write!(name, ".{:x}", renderer.mesh.1);
    let chain = match renderer.chain {
        Some(chain) => write!(name, ".{chain:x}"),
        None => write!(name, ".{NONE}"),
    };
    written.and(chain).expect("writing to a String cannot fail");
    for material in &renderer.materials {
        name.push('.');
        match material {
            Some(guid) => name.push_str(&hex(guid)),
            None => name.push_str(NONE),
        }
    }
    name
}

fn guid(text: &str) -> Option<Guid> {
    let mut out = [0; 16];
    if text.len() != 32 || !text.is_ascii() {
        return None;
    }
    for (at, byte) in out.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&text[2 * at..2 * at + 2], 16).ok()?;
    }
    Some(out)
}

/// A signed number whose bits were written in hexadecimal digits.
fn signed(text: &str) -> Option<i64> {
    u64::from_str_radix(text, 16).ok().map(u64::cast_signed)
}

/// The renderer that a piece name describes, without its mark.
fn piece(name: &str) -> Option<Renderer> {
    let (mirrored, name) = name
        .strip_prefix('!')
        .map_or((false, name), |name| (true, name));
    let mut fields = name.split('.');
    let mesh = (guid(fields.next()?)?, signed(fields.next()?)?);
    let chain = match fields.next()? {
        NONE => None,
        chain => Some(signed(chain)?),
    };
    let materials: Vec<Option<Guid>> = fields
        .map(|field| match field {
            NONE => Some(None),
            field => guid(field).map(Some),
        })
        .collect::<Option<_>>()?;
    (materials.len() <= MAX_MATERIALS).then(|| Renderer {
        name: String::new(),
        mesh,
        materials,
        chain,
        transform: if mirrored { FLIP } else { IDENTITY },
        bones: Vec::new(),
        movers: Vec::new(),
        only: None,
    })
}

/// A sphere: middle and radius.
type Sphere = ([f64; 3], f64);

fn around(min: [f64; 3], max: [f64; 3]) -> Sphere {
    let half: [f64; 3] = std::array::from_fn(|k| (max[k] - min[k]) / 2.0);
    let radius = half.iter().map(|v| v * v).sum::<f64>().sqrt();
    (std::array::from_fn(|k| min[k] + half[k]), radius)
}

/// The box around many spheres.
fn enclose(spheres: impl Iterator<Item = Sphere>) -> Sphere {
    let (mut min, mut max) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for (center, radius) in spheres {
        for k in 0..3 {
            min[k] = min[k].min(center[k] - radius);
            max[k] = max[k].max(center[k] + radius);
        }
    }
    around(min, max)
}

fn mirror_point([x, y, z]: [f64; 3]) -> [f64; 3] {
    [-x, y, z]
}

/// A transform as the viewer uses it: x is mirrored on both sides.
fn viewer_rows(m: &Matrix) -> [f32; 12] {
    std::array::from_fn(|at| {
        let (column, row) = (at / 3, at % 3);
        let sign = if (column == 0) == (row == 0) {
            1.0
        } else {
            -1.0
        };
        model::narrow(m[column * 4 + row] * sign)
    })
}

/// Transform and sphere of every visible renderer, in the frame of the prefab.
struct Seen<'a> {
    renderer: &'a Renderer,
    sphere: Sphere,
    only: Only,
}

/// Where a renderer shows: the biome, and the distance in metres.
#[derive(Clone, Copy, Default)]
struct Only {
    biome: Option<usize>,
    end: Option<f64>,
}

/// Game objects of which the game shows one, in the order of [`BIOMES`].
type Choice = [Option<usize>; 4];

fn choices(graph: &Graph<'_>) -> Vec<Choice> {
    (0..graph.len())
        .filter(|object| graph.class(*object) == "MonoBehaviour")
        .map(|object| {
            BIOMES.map(|name| match graph.field(object, name) {
                Value::Object(choice) => Some(choice),
                _ => None,
            })
        })
        .filter(|choice| choice.iter().any(Option::is_some))
        .collect()
}

/// The visible meshes with only the parts of one biome, or with those of none.
fn in_biome(graph: &Graph<'_>, choices: &[Choice], biome: Option<usize>) -> Vec<Renderer> {
    let mut changes = Changes::default();
    for choice in choices {
        for object in choice.iter().flatten() {
            changes.switched.insert(*object, false);
        }
        if let Some(object) = biome.and_then(|biome| choice[biome]) {
            changes.switched.insert(object, true);
        }
    }
    changed_renderers(graph, changes)
}

/// Metres at which the detail levels of a game object end with nothing.
fn end(graph: &Graph<'_>, object: usize) -> Option<f64> {
    let own = graph.components(object);
    let last = own.filter_map(|part| graph.list(graph.field(part, "States")).last());
    last.filter(|state| graph.member(*state, "mesh") == Value::Null)
        .map(|state| graph.number(graph.member(state, "distance"), 0.0))
        .find(|distance| *distance > 0.0)
}

/// Every visible mesh, first those that stand in all biomes.
fn all_renderers(graph: &Graph<'_>) -> Vec<(Renderer, Only)> {
    let choices = choices(graph);
    if choices.is_empty() {
        let all = renderers(graph).into_iter();
        return all.map(|renderer| (renderer, Only::default())).collect();
    }
    let everywhere = in_biome(graph, &choices, None);
    let mut own = Vec::new();
    for biome in 0..BIOMES.len() {
        // The same list in the same order, with those of the biome in between.
        let mut plain = everywhere.iter().peekable();
        for renderer in in_biome(graph, &choices, Some(biome)) {
            let same =
                |other: &&Renderer| other.movers == renderer.movers && other.mesh == renderer.mesh;
            if plain.next_if(same).is_some() {
                continue;
            }
            let end = renderer.movers.first().and_then(|mover| end(graph, *mover));
            let biome = Some(biome);
            own.push((renderer, Only { biome, end }));
        }
    }
    let everywhere = everywhere.into_iter();
    let mut all: Vec<_> = everywhere.map(|item| (item, Only::default())).collect();
    all.append(&mut own);
    all
}

/// The scale of the root of a prefab.
fn root_scale(graph: &Graph<'_>) -> [f64; 3] {
    let one = [1.0; 3];
    (0..graph.len())
        .find(|object| graph.class(*object) == "GameObject" && graph.parent(*object).is_none())
        .and_then(|root| graph.component(root, "Transform"))
        .map_or(one, |own| {
            graph.vector(graph.field(own, "m_LocalScale"), one)
        })
}

/// The limits of the script that gives each spawned plant and ore its own size.
fn growth(graph: &Graph<'_>) -> Option<Growth> {
    (0..graph.len()).find_map(|object| {
        let limit = |name| match graph.field(object, name) {
            value @ Value::Map(..) => Some(graph.vector(value, [1.0; 3])),
            _ => None,
        };
        let (least, most) = limit("MinScale").zip(limit("MaxScale"))?;
        Some(Growth { least, most })
    })
}

/// The stages of an ore after the first one. All wear the materials of the first.
fn stages(
    graph: &Graph<'_>,
    meshes: &mut model::Shapes<'_>,
    first: &Renderer,
) -> Result<Vec<Stage>> {
    let mut found = Vec::new();
    for object in 0..graph.len() {
        for stage in graph.list(graph.field(object, "Stages")).skip(1) {
            let finest = graph.list(graph.member(stage, "VisualLods")).next();
            let Some(Value::Asset(mesh)) = finest.map(|finest| graph.member(finest, "Mesh")) else {
                continue;
            };
            let renderer = Renderer {
                name: String::new(),
                mesh,
                materials: first.materials.clone(),
                chain: None,
                transform: IDENTITY,
                bones: Vec::new(),
                movers: Vec::new(),
                only: None,
            };
            let Some((center, radius)) = meshes.sphere(&renderer)? else {
                // The numbers of the stages must stay the same.
                return Ok(Vec::new());
            };
            found.push(Stage {
                model: piece_name(&renderer, false),
                center: mirror_point(center),
                radius,
            });
        }
    }
    Ok(found)
}

/// The prefab with the meshes of a tree or bush. The one that the game spawns has none:
/// it only has colliders, and shares its file name with the one that the artists made.
pub(crate) fn body<'g, T>(
    prefabs: &'g HashMap<String, T>,
    spawned: &str,
) -> Option<(&'g str, &'g T)> {
    let name = spawned.strip_prefix(SPAWNED)?.rsplit('/').next()?;
    let mut name = name.strip_suffix(".prefab")?.replace(' ', "_");
    for ending in ["_entity", "_small"] {
        name.truncate(name.strip_suffix(ending).unwrap_or(&name).len());
    }
    let ending = format!("/{name}.prefab");
    prefabs
        .iter()
        .filter(|(path, _)| path.starts_with(NATURE) && path.ends_with(&ending))
        .min_by_key(|(path, _)| path.as_str())
        .map(|(path, prefab)| (path.as_str(), prefab))
}

/// The models of a scene and all their places.
#[derive(Default)]
struct List {
    groups: Vec<Group>,
    places: Vec<[f32; 12]>,
}

impl List {
    /// Add a model with a sphere in the coordinates of the game.
    fn add(&mut self, model: String, (center, radius): Sphere, at: &[Matrix], only: Only) {
        self.groups.push(Group {
            model,
            center: mirror_point(center),
            radius,
            first: self.places.len(),
            count: at.len(),
            biome: only.biome,
            end: only.end,
        });
        self.places.extend(at.iter().map(viewer_rows));
    }
}

/// Group the renderers of a large prefab by what they show.
fn pieces(meshes: &mut model::Shapes<'_>, seen: &[Seen<'_>], name: &str) -> Result<List> {
    let mut list = List::default();
    let rigged = |item: &&Seen<'_>| !item.renderer.bones.is_empty();
    if seen.iter().any(|item| rigged(&item)) {
        let sphere = enclose(seen.iter().filter(rigged).map(|item| item.sphere));
        let model = format!("{MARK}{REST}{name}");
        list.add(model, sphere, &[IDENTITY], Only::default());
    }
    let mut found: HashMap<(String, Option<usize>), usize> = HashMap::new();
    let mut models: Vec<(String, Sphere, Vec<Matrix>, Only)> = Vec::new();
    for item in seen.iter().filter(|item| !rigged(item)) {
        let renderer = item.renderer;
        let mirrored = matrix::determinant(&renderer.transform) < 0.0;
        let place = if mirrored {
            multiply(&renderer.transform, &FLIP)
        } else {
            renderer.transform
        };
        let name = piece_name(renderer, mirrored);
        let key = (name.clone(), item.only.biome);
        if let Some(&at) = found.get(&key) {
            models[at].2.push(place);
            continue;
        }
        let Some((center, radius)) = meshes.sphere(renderer)? else {
            continue;
        };
        let center = if mirrored {
            mirror_point(center)
        } else {
            center
        };
        found.insert(key, models.len());
        models.push((name, (center, radius), vec![place], item.only));
    }
    for (name, sphere, at, only) in models {
        list.add(name, sphere, &at, only);
    }
    Ok(list)
}

/// List the pieces of a prefab. `path` is its lowercase path. `spawned` is the prefab
/// that the game spawns, when that is another one than the one with the meshes.
pub(crate) fn scene(
    game: &GameAssets,
    path: &str,
    prefab: &Entry,
    spawned: Option<&Entry>,
) -> Result<Scene> {
    let data = game.store.read(prefab)?;
    let graph = Graph::parse(&data)?;
    let renderers = all_renderers(&graph);
    let mut meshes = model::Shapes::new(game);
    let mut seen = Vec::new();
    for (renderer, only) in &renderers {
        let Some((center, radius)) = meshes.sphere(renderer)? else {
            continue;
        };
        let scale = matrix::largest_scale(&renderer.transform);
        let sphere = (matrix::point(&renderer.transform, center), radius * scale);
        let only = *only;
        seen.push(Seen {
            renderer,
            sphere,
            only,
        });
    }
    if seen.is_empty() {
        return Err(GameFilesError::Empty);
    }
    let whole = enclose(seen.iter().map(|item| item.sphere));
    let name = path.strip_suffix(".prefab").unwrap_or(path);
    let own = seen.partition_point(|item| item.only.biome.is_none());
    let (everywhere, own) = seen.split_at(own);
    let small = everywhere.len() <= WHOLE_MOST && whole.1 <= WHOLE_RADIUS;
    let split = everywhere.len() > WHOLE_MESHES && !small;
    let list = if split {
        pieces(&mut meshes, &seen, name)?
    } else if own.is_empty() {
        let mut list = List::default();
        list.add(name.to_owned(), whole, &[IDENTITY], Only::default());
        list
    } else {
        let mut list = List::default();
        if !everywhere.is_empty() {
            let sphere = enclose(everywhere.iter().map(|item| item.sphere));
            let model = format!("{MARK}{BARE}{name}");
            list.add(model, sphere, &[IDENTITY], Only::default());
        }
        let pieces = pieces(&mut meshes, own, name)?;
        let first = list.places.len();
        list.places.extend(pieces.places);
        list.groups
            .extend(pieces.groups.into_iter().map(|group| Group {
                first: group.first + first,
                ..group
            }));
        list
    };
    let growth = match spawned {
        Some(spawned) => growth(&Graph::parse(&game.store.read(spawned)?)?),
        None => growth(&graph),
    };
    let stages = match &seen[..] {
        [only] => stages(&graph, &mut meshes, only.renderer)?,
        _ => Vec::new(),
    };
    let root = root_scale(&graph);
    let List { groups, places } = list;
    let pieces = groups.len();
    // Of the looks for the biomes only one stands there.
    let standing = groups
        .iter()
        .filter(|group| group.biome.is_none_or(|biome| biome == USUAL_BIOME))
        .map(|group| group.count)
        .sum::<usize>();
    let document = Document {
        path,
        center: mirror_point(whole.0),
        radius: whole.1,
        shell: (standing >= SHELL_PLACES).then(|| format!("{MARK}{SHELL}{name}")),
        root: root
            .iter()
            .any(|scale| (scale - 1.0).abs() > 1e-6)
            .then_some(root),
        growth,
        stages,
        groups,
    };
    let mut bytes = model::file(OUTPUT_MAGIC, OUTPUT_VERSION, &document);
    bytes.extend(
        places
            .iter()
            .flatten()
            .flat_map(|value| value.to_le_bytes()),
    );
    Ok(Scene {
        bytes,
        pieces,
        places: places.len(),
    })
}

/// Build a model whose name starts with [`MARK`], given without it.
pub(crate) fn build(game: &GameAssets, name: &str, finest: usize) -> Result<Model> {
    let read = |path: &str| -> Result<Vec<Renderer>> {
        let path = format!("{path}.prefab");
        let entry = game.prefabs.get(&path).ok_or(GameFilesError::Missing)?;
        Ok(renderers(&Graph::parse(&game.store.read(entry)?)?))
    };
    if let Some(path) = name.strip_prefix(SHELL) {
        return model::shell(game, &read(path)?, finest);
    }
    if let Some(path) = name.strip_prefix(BARE) {
        let path = format!("{path}.prefab");
        let entry = game.prefabs.get(&path).ok_or(GameFilesError::Missing)?;
        let data = game.store.read(entry)?;
        let graph = Graph::parse(&data)?;
        let bare = in_biome(&graph, &choices(&graph), None);
        return model::join(game, "", &bare, finest);
    }
    if let Some(path) = name.strip_prefix(REST) {
        let mut rigged = read(path)?;
        rigged.retain(|renderer| !renderer.bones.is_empty());
        return model::join(game, "", &rigged, finest);
    }
    let renderer = piece(name).ok_or(GameFilesError::Missing)?;
    model::join(game, "", &[renderer], finest)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_spawned_tree_finds_the_prefab_with_its_meshes() {
        let known: HashMap<String, u8> = [
            "assets/content/nature/treessource/pine/pine_b_snow.prefab",
            "assets/content/nature/treessource/pine/pine_b.prefab",
            "assets/content/nature/treessource/palm_trees/palm_tree_med_a.prefab",
            "assets/content/props/pine_c.prefab",
        ]
        .into_iter()
        .zip(1..)
        .map(|(path, number)| (path.to_owned(), number))
        .collect();
        let find = |name: &str| {
            let spawned = format!("assets/bundled/prefabs/autospawn/{name}.prefab");
            body(&known, &spawned).map(|(_, number)| *number)
        };
        assert_eq!(find("resource/v3_arctic_forestside/pine_b snow"), Some(1));
        assert_eq!(find("resource/v3_temp_forest_pine/pine_b"), Some(2));
        assert_eq!(
            find("resource/v3_arid_forest/palm_tree_med_a_entity"),
            Some(3)
        );
        assert_eq!(find("resource/v3_temp_forest_pine/pine_c"), None);
        assert_eq!(find("decor/pine_b"), None);
    }

    fn renderer() -> Renderer {
        Renderer {
            name: "wall".to_owned(),
            mesh: ([7; 16], -12),
            materials: vec![Some([0xab; 16]), None],
            chain: Some(-5),
            transform: IDENTITY,
            bones: Vec::new(),
            movers: Vec::new(),
            only: None,
        }
    }

    #[test]
    fn a_piece_name_holds_everything_that_the_model_needs() {
        let mut own = renderer();
        for mirrored in [false, true] {
            let name = piece_name(&own, mirrored);
            let read = piece(name.strip_prefix(MARK).expect("the mark")).expect("a piece");
            assert_eq!(read.mesh, own.mesh);
            assert_eq!(read.materials, own.materials);
            assert_eq!(read.chain, own.chain);
            assert_eq!(matrix::determinant(&read.transform) < 0.0, mirrored);
        }
        own.chain = None;
        let name = piece_name(&own, false);
        assert_eq!(piece(&name[1..]).expect("a piece").chain, None);
        for bad in ["", "zz", "00.1", &format!("{}.1.-.zz", "0".repeat(32))] {
            assert!(piece(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn a_place_is_mirrored_like_the_model() {
        let m = matrix::compose([1.0, 2.0, 3.0], [0.0, 0.6, 0.0, 0.8], [1.0, 2.0, 1.0]);
        let rows = viewer_rows(&m).map(f64::from);
        let own = [0.5, -1.0, 2.0];
        let [x, y, z] = mirror_point(own);
        let seen: [f64; 3] =
            std::array::from_fn(|k| rows[k] * x + rows[3 + k] * y + rows[6 + k] * z + rows[9 + k]);
        let wanted = mirror_point(matrix::point(&m, own));
        assert!(
            seen.iter().zip(wanted).all(|(a, b)| (a - b).abs() < 1e-5),
            "{seen:?} {wanted:?}"
        );
    }

    #[test]
    fn a_sphere_holds_all_the_others() {
        let (center, radius) = enclose([([0.0; 3], 1.0), ([4.0, 0.0, 0.0], 1.0)].into_iter());
        assert_eq!(center, [2.0, 0.0, 0.0]);
        assert!(radius >= 3.0);
    }
}
