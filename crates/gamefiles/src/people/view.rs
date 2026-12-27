//! What a player sees of their own hands: the model of a held thing for the first person,
//! its movements, and the sights that can hang on it.
//!
//! Such a model has a skeleton of its own with arms of its own. The hands and gloves are
//! other prefabs, whose bones have the same names.

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, PoisonError};

use serde::Serialize;

use super::controller::{self, Controller};
use super::items::{held_prefab, script};
use super::rig::{Bone, Rig, bones, overrides};
use super::{asset, game_object, json, path, reference};
use crate::GameAssets;
use crate::door::{Rows, rows};
use crate::error::{GameFilesError, Result};
use crate::graph::{Graph, Value};
use crate::material::{Material, TextureUse};
use crate::matrix::{Matrix, inverse, multiply};
use crate::path_id::path_id;
use crate::scene::{Placement, name};
use crate::store::{Guid, Kind};

const DAMAGED: GameFilesError = GameFilesError::Damaged("a model for the first person");
/// The hands without gloves.
const HANDS: &str = "assets/prefabs/weapons/arms/handmesh.viewmodel.prefab";
/// The name of [`HANDS`] in a request.
const HANDS_NAME: &str = "hands";
/// Bones are single bytes in the files for the viewer.
const MAX_BONES: usize = 256;

/// A place on the model, in the frame of the Animator while nothing moves.
#[derive(Serialize)]
struct Place {
    /// The bone that it goes along with, or `None` when it stands still.
    bone: Option<usize>,
    at: Rows,
}

/// How the model comes to the eye of a player who aims.
#[derive(Serialize)]
struct Aim<P> {
    eye: P,
    /// What the eye looks at.
    target: P,
    /// Change of the field of view, in degrees.
    fov: f64,
    zoom: f64,
    /// Shares of the way in a second, up and down again.
    up: f64,
    down: f64,
}

/// The model of one held thing, with what never changes about it.
pub(crate) struct View {
    pub(super) rig: Rig,
    /// Bones by the number of their game object.
    pub(super) objects: HashMap<usize, usize>,
    prefab: String,
    record: Vec<u8>,
}

#[derive(Serialize)]
struct Record<'v> {
    bones: &'v [Bone],
    controller: Controller,
    /// Movements that replace those of the machine.
    clips: HashMap<String, String>,
    /// From the frame of the Animator into that of the eyes, which look along z.
    root: Rows,
    /// By the number that a demo has for the name.
    sockets: BTreeMap<u32, Place>,
    /// The game puts hands on this skeleton.
    hands: bool,
    aim: Option<Aim<Place>>,
    muzzle: Option<Place>,
}

/// The script that says how to aim, with the objects of the eye and of its target.
fn aim_objects(graph: &Graph<'_>) -> Option<(usize, usize, usize)> {
    let aim = script(graph, "aimPoint")?;
    let Value::Object(point) = graph.field(aim, "aimPoint") else {
        return None;
    };
    let eye = game_object(graph, Value::Object(point))?;
    let target = game_object(graph, graph.field(point, "targetPoint"))?;
    Some((aim, eye, target))
}

fn aim<P>(graph: &Graph<'_>, mut place: impl FnMut(usize) -> P) -> Option<Aim<P>> {
    let (aim, eye, target) = aim_objects(graph)?;
    let number = |key, default| graph.number(graph.field(aim, key), default);
    Some(Aim {
        eye: place(eye),
        target: place(target),
        fov: number("fieldOfViewOffset", 0.0),
        zoom: number("zoomFactor", 1.0),
        up: number("introSpeed", 3.0),
        down: number("outroSpeed", 2.0),
    })
}

/// The Animator that moves the most objects, with its owner and its controller.
fn animator(graph: &Graph<'_>) -> Option<(usize, usize, Guid)> {
    let below = |owner| {
        (0..graph.len())
            .filter(|object| {
                graph.class(*object) == "GameObject" && is_below(graph, *object, owner)
            })
            .count()
    };
    (0..graph.len())
        .filter(|object| graph.class(*object) == "Animator")
        .filter_map(|object| {
            let (guid, _) = asset(graph.field(object, "m_Controller"))?;
            Some((object, graph.owner(object)?, guid))
        })
        .max_by_key(|(_, owner, _)| below(*owner))
}

fn is_below(graph: &Graph<'_>, object: usize, top: usize) -> bool {
    std::iter::successors(graph.parent(object), |parent| graph.parent(*parent)).any(|at| at == top)
}

impl View {
    fn read(game: &GameAssets, item: &str) -> Result<Self> {
        let entity = game.prefab_data(&held_prefab(game, item)?)?;
        let entity = Graph::parse(&entity)?;
        let link = script(&entity, "viewModelPrefab").ok_or(GameFilesError::Missing)?;
        let guid = reference(&entity, entity.field(link, "viewModelPrefab"));
        let guid = guid.ok_or(GameFilesError::Missing)?;
        let prefab = game.prefab_path(&guid).ok_or(GameFilesError::Missing)?;
        let data = game.prefab_data(prefab)?;
        let graph = Graph::parse(&data)?;
        let (_, top, guid) = animator(&graph).ok_or(GameFilesError::Missing)?;
        let mut placement = Placement::new(&graph);
        let root = placement.of(top).0;
        let back = inverse(&root);
        let mut chosen: Vec<usize> = (0..graph.len())
            .filter(|object| graph.class(*object) == "GameObject" && is_below(&graph, *object, top))
            .collect();
        chosen.sort_by_key(|object| (path(&graph, *object).matches('/').count(), *object));
        if chosen.len() > MAX_BONES {
            return Err(GameFilesError::TooLarge("a model for the first person"));
        }
        let objects: HashMap<usize, usize> = (chosen.iter().enumerate())
            .map(|(bone, object)| (*object, bone))
            .collect();
        let base = path(&graph, top);
        let mut rig = Rig::default();
        for (bone, &object) in chosen.iter().enumerate() {
            let parent = graph.parent(object).and_then(|parent| objects.get(&parent));
            let (position, rotation) = placement.local(object);
            let own = name(&graph, object);
            rig.bones
                .push(Bone::new(own, parent.copied(), position, rotation));
            rig.numbers.entry(own.to_owned()).or_insert(bone);
            let whole = path(&graph, object);
            let below = whole.strip_prefix(&base).unwrap_or(&whole);
            rig.paths
                .insert(below.trim_start_matches('/').to_owned(), bone);
            rig.rest.push(multiply(&back, &placement.of(object).0));
        }
        rig.skeleton = bones(&graph)
            .iter()
            .map(|object| objects.get(object).copied())
            .collect();
        let (clips, base) = overrides(game, &guid)?;
        let controller = controller::read(game, &rig, &base.unwrap_or(guid))?;
        let mut place = |object: usize| Place {
            bone: objects.get(&object).copied(),
            at: rows(&multiply(&back, &placement.of(object).0)),
        };
        let mut sockets = BTreeMap::new();
        for object in &chosen {
            let number = path_id(&name(&graph, *object).to_lowercase());
            sockets.entry(number).or_insert_with(|| place(*object));
        }
        let own = script(&graph, "createHandMesh").ok_or(DAMAGED)?;
        let record = json(&Record {
            bones: &rig.bones,
            controller,
            clips,
            root: rows(&root),
            sockets,
            hands: graph.number(graph.field(own, "createHandMesh"), 0.0) != 0.0,
            aim: aim(&graph, &mut place),
            muzzle: game_object(&graph, graph.field(own, "MuzzlePoint")).map(&mut place),
        });
        Ok(Self {
            objects,
            prefab: prefab.to_owned(),
            record,
            rig,
        })
    }
}

/// The view of an item. It is read once.
pub(super) fn view(game: &GameAssets, item: &str) -> Result<Arc<View>> {
    let views = || {
        let views = game.people.views.lock();
        views.unwrap_or_else(PoisonError::into_inner)
    };
    if let Some(known) = views().get(item) {
        return Ok(Arc::clone(known));
    }
    let view = Arc::new(View::read(game, item)?);
    views().insert(item.to_owned(), Arc::clone(&view));
    Ok(view)
}

/// The model of an item for the first person, as JSON.
pub(super) fn record(game: &GameAssets, item: &str) -> Result<Vec<u8>> {
    Ok(view(game, item)?.record.clone())
}

/// `<item>/own` gives the meshes of the thing, `<item>/hands` bare hands, and
/// `<item>/<prefab path>` gloves, all on the skeleton of the item.
pub(super) fn part(game: &GameAssets, name: &str) -> Result<Vec<u8>> {
    let (item, prefab) = name.split_once('/').ok_or(GameFilesError::Missing)?;
    let view = view(game, item)?;
    match prefab {
        "own" => super::part::on(game, &view.prefab, &view.rig, Some(&view.objects)),
        HANDS_NAME => super::part::on(game, HANDS, &view.rig, None),
        prefab => super::part::on(game, prefab, &view.rig, None),
    }
}

/// `<item>/<name of the movement>`.
pub(super) fn clip(game: &GameAssets, name: &str) -> Result<Vec<u8>> {
    let (item, clip) = name.split_once('/').ok_or(GameFilesError::Missing)?;
    super::clip::on(game, clip, &view(game, item)?.rig)
}

#[derive(Serialize)]
struct Attachment {
    /// Name of the model for the first person.
    model: String,
    aim: Option<Aim<Rows>>,
    /// The picture that covers the screen while a player looks through it.
    scope: Option<TextureUse>,
    /// The sights of the weapon itself fold away.
    hides: bool,
}

/// How something that hangs on a weapon looks in the first person, by the lowercase path
/// of its entity without the extension, as JSON.
pub(super) fn attachment(game: &GameAssets, path: &str) -> Result<Vec<u8>> {
    let data = game.prefab_data(&format!("{path}.prefab"))?;
    let entity = Graph::parse(&data)?;
    let link = script(&entity, "modelObject").ok_or(GameFilesError::Missing)?;
    let guid = reference(&entity, entity.field(link, "modelObject"));
    let prefab = guid.and_then(|guid| game.prefab_path(&guid));
    let prefab = prefab.ok_or(GameFilesError::Missing)?;
    let data = game.prefab_data(prefab)?;
    let graph = Graph::parse(&data)?;
    let mut placement = Placement::new(&graph);
    let mut place = |object| {
        let at: Matrix = placement.of(object).0;
        rows(&at)
    };
    let scope = script(&graph, "scopeMaterialOverride")
        .and_then(|object| asset(graph.field(object, "scopeMaterialOverride")))
        .map(|(material, _)| picture(game, &material))
        .transpose()?
        .flatten();
    Ok(json(&Attachment {
        model: prefab.trim_end_matches(".prefab").to_owned(),
        aim: aim(&graph, &mut place),
        scope,
        hides: entity.number(entity.field(link, "hideViewModelIronSights"), 0.0) != 0.0,
    }))
}

/// The main texture of a material that the interface uses.
fn picture(game: &GameAssets, material: &Guid) -> Result<Option<TextureUse>> {
    let entry = game.store.find_kind(material, Kind::Material)?;
    let data = game.store.read(&entry.ok_or(GameFilesError::Missing)?)?;
    match Material::parse(&data)?.texture("_MainTex") {
        Some(guid) => game.texture_use(&guid, true),
        None => Ok(None),
    }
}

/// What clothes show on the arms in the first person.
#[derive(Serialize)]
pub(super) struct Gloves {
    /// Lowercase path of the prefab.
    part: String,
    /// They take the place of the hands, too.
    whole: bool,
}

/// The gloves behind the field of an item.
pub(super) fn gloves(game: &GameAssets, item: &Graph<'_>, object: usize) -> Option<Gloves> {
    let guid = reference(item, item.field(object, "viewmodelAddition"))?;
    let path = game.prefab_path(&guid)?;
    let data = game.prefab_data(path).ok()?;
    let graph = Graph::parse(&data).ok()?;
    let own = script(&graph, "DisableHandsEntirely")?;
    Some(Gloves {
        part: path.to_owned(),
        whole: graph.number(graph.field(own, "DisableHandsEntirely"), 0.0) != 0.0,
    })
}
