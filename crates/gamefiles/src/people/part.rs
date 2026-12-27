//! Meshes that move with the skeleton: bodies, hair, and clothes.
//!
//! The file for the viewer: the head that `docs/game-files.md` describes, then the
//! vertices and triangles of every detail level.

use std::collections::HashMap;
use std::collections::hash_map::Entry;

use serde::Serialize;

use super::items::{script, scripts};
use super::rig::Rig;
use super::{game_object, mirror_position, text};
use crate::GameAssets;
use crate::error::{GameFilesError, Result};
use crate::graph::{AssetRef, Graph, Value};
use crate::material::Look;
use crate::matrix::{IDENTITY, Matrix, inverse, multiply, normal_matrix, point};
use crate::mesh::{HEADER_BYTES, Header, Mesh, Semantic, Stream};
use crate::model::{file, narrow, unit_to_i16, unit_to_u8};
use crate::scene::{Placement, SHADOWS_ONLY, name};
use crate::store::{Guid, Kind, hex};

const DAMAGED: GameFilesError = GameFilesError::Damaged("a mesh that players wear");
/// Most detail levels of one part.
const MAX_LEVELS: usize = 4;
/// Most vertices of one detail level.
const MAX_VERTICES: usize = 400_000;
/// Bones of the face, which stand elsewhere in every head. A head is drawn as it was
/// modelled, so these follow the head as a whole.
const FACE: [&str; 5] = ["jaw", "l_eye", "r_eye", "l_eyelid", "r_eyelid"];

/// Which look of a character a part takes instead of its own material.
#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Own {
    Head,
    Eyes,
    Skin,
}

/// Name of the material that the game replaces to colour the eyes.
const EYES: &str = "PlayerModel_Eyes.";
/// Start of the names of the materials that stand for bare skin.
const BARE: &str = "PlayerModel_";
/// `ViewModel_Arms.mat`, which stands for the skin of the player in the first person.
const ARMS: &str = "e4665135af4e10946ccac7ef67de06ea";

impl Own {
    /// Whether this look takes the place of a material with this name. Lashes, the
    /// mouth, and the shade around the eyes keep their own look, and so does the
    /// underwear, which is one mesh with the skin when it is far away.
    fn replaces(self, name: &str) -> bool {
        match self {
            Self::Head => true,
            Self::Eyes => name.is_empty() || name.starts_with(EYES),
            Self::Skin => name.is_empty() || name.starts_with(BARE),
        }
    }
}

#[derive(Serialize)]
struct Paint {
    #[serde(skip_serializing_if = "Option::is_none")]
    own: Option<Own>,
    /// GUID of the material, by which a skin replaces it.
    #[serde(skip_serializing_if = "Option::is_none")]
    material: Option<String>,
    look: Look,
    /// It shows the sights of a weapon, which fold away below another one.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    sight: bool,
}

#[derive(Serialize)]
struct Piece {
    material: usize,
    vertices: usize,
    /// Three floats per vertex.
    position: usize,
    /// Four signed 16-bit numbers per vertex, the last one unused.
    normal: usize,
    /// Two floats per vertex.
    uv: usize,
    uv1: Option<usize>,
    uv2: Option<usize>,
    /// Four bytes per vertex.
    color: Option<usize>,
    /// Four bytes per vertex: bones of the skeleton.
    bones: usize,
    /// Four bytes per vertex: their shares.
    weights: usize,
    /// 32-bit corners.
    index: usize,
    corners: usize,
}

#[derive(Serialize)]
struct Document {
    materials: Vec<Paint>,
    /// Finest first.
    levels: Vec<Vec<Piece>>,
}

/// A renderer of a prefab that players wear.
struct Renderer {
    levels: Vec<usize>,
    mesh: AssetRef,
    materials: Vec<Option<Guid>>,
    own: Option<Own>,
    /// For each bone of the mesh the bone of the skeleton, and the transform from the
    /// mesh into the rest pose without the bind pose. One entry when nothing is rigged.
    bones: Vec<(usize, Matrix)>,
    rigged: bool,
    sight: bool,
    replacement: Option<AssetRef>,
}

struct Reader<'g, 'a> {
    game: &'g GameAssets,
    graph: &'g Graph<'a>,
    rig: &'g Rig,
    placement: Placement<'g, 'a>,
    /// Bone that carries whatever hangs on no bone.
    carrier: usize,
    /// Bones by game object, when the skeleton is that of this prefab.
    objects: Option<&'g HashMap<usize, usize>>,
    /// Renderers of the sights of a weapon.
    sights: Vec<usize>,
}

impl Reader<'_, '_> {
    /// The skeleton's bone above an object of the prefab, and the transform that
    /// takes a point at the object into the rest pose.
    fn attach(&mut self, object: usize) -> (usize, Matrix) {
        if let Some(bone) = self.objects.and_then(|objects| objects.get(&object)) {
            return (*bone, self.rig.rest[*bone]);
        }
        let own = self.placement.of(object).0;
        let mut at = Some(object);
        while let Some(here) = at {
            if let Some(bone) = self.rig.bone(name(self.graph, here)) {
                let rest = &self.rig.rest[bone];
                if here == object {
                    return (bone, *rest);
                }
                let below = multiply(&inverse(&self.placement.of(here).0), &own);
                return (bone, multiply(rest, &below));
            }
            at = self.graph.parent(here);
        }
        (self.carrier, multiply(&self.rig.rest[self.carrier], &own))
    }

    /// The bones of a mesh that names them by their number in the skeleton and has no list
    /// of its own.
    fn targets(&self, renderer: usize) -> Option<Vec<Option<usize>>> {
        let graph = self.graph;
        let mut own = graph.list(graph.field(renderer, "m_Bones"));
        if own.any(|bone| bone != Value::Null) {
            return None;
        }
        let skin = scripts(graph).find(|script| {
            graph.field(*script, "SkinnedMeshRenderer") == Value::Object(renderer)
        })?;
        let digits = text(graph, graph.field(skin, "TargetBones"));
        let number = |digits: &[u8; 8]| {
            let digits = std::str::from_utf8(digits).ok()?;
            let number = u32::from_str_radix(digits, 16).ok()?.swap_bytes();
            let number = usize::try_from(number).ok()?;
            self.rig.skeleton.get(number).copied().flatten()
        };
        let numbers = digits.as_bytes().as_chunks::<8>().0;
        Some(numbers.iter().map(number).collect())
    }

    fn renderer(&mut self, object: usize, levels: Vec<usize>) -> Option<Renderer> {
        let graph = self.graph;
        let rigged = match graph.class(object) {
            "MeshRenderer" => false,
            "SkinnedMeshRenderer" => true,
            _ => return None,
        };
        let owner = graph.owner(object)?;
        if !graph.switch(object, "m_Enabled")
            || graph.number(graph.field(object, "m_CastShadows"), 1.0) == SHADOWS_ONLY
            || !self.placement.of(owner).1
        {
            return None;
        }
        let holder = if rigged {
            object
        } else {
            graph.component(owner, "MeshFilter")?
        };
        let Value::Asset(mesh) = graph.field(holder, "m_Mesh") else {
            return None;
        };
        let own = graph
            .components(owner)
            .map(|script| graph.field(script, "MaterialType"))
            .find(|kind| *kind != Value::Null)
            .map(|kind| match graph.number(kind, 2.0) {
                kind if kind < 0.5 => Own::Head,
                kind if kind < 1.5 => Own::Eyes,
                _ => Own::Skin,
            });
        let bones = if let Some(numbers) = rigged.then(|| self.targets(object)).flatten() {
            let bone = |number: Option<usize>| {
                let bone = number.unwrap_or(self.carrier);
                (bone, self.rig.rest[bone])
            };
            numbers.into_iter().map(bone).collect()
        } else if rigged {
            graph
                .list(graph.field(object, "m_Bones"))
                .map(|bone| game_object(graph, bone))
                .collect::<Vec<_>>()
                .into_iter()
                .map(|bone| self.attach(bone.unwrap_or(owner)))
                .collect()
        } else {
            vec![self.attach(owner)]
        };
        Some(Renderer {
            levels,
            mesh,
            materials: graph
                .list(graph.field(object, "m_Materials"))
                .map(|material| match material {
                    Value::Asset((guid, _)) => Some(guid),
                    _ => None,
                })
                .collect(),
            own,
            bones,
            rigged,
            sight: self.sights.contains(&owner),
            replacement: None,
        })
    }

    /// The renderers of each level. One outside of every detail group is in all.
    fn renderers(&mut self) -> Vec<Renderer> {
        let graph = self.graph;
        let mut levels: HashMap<usize, Vec<usize>> = HashMap::new();
        for group in (0..graph.len()).filter(|object| graph.class(*object) == "LODGroup") {
            for (level, state) in graph.list(graph.field(group, "m_LODs")).enumerate() {
                for item in graph.list(graph.member(state, "renderers")) {
                    let item = match item {
                        Value::Map(..) => graph.member(item, "renderer"),
                        other => other,
                    };
                    if let Value::Object(renderer) = item {
                        levels.entry(renderer).or_default().push(level);
                    }
                }
            }
        }
        (0..graph.len())
            .filter_map(|object| {
                let levels = levels.remove(&object);
                self.renderer(object, levels.unwrap_or_else(|| (0..MAX_LEVELS).collect()))
            })
            .collect()
    }
}

/// The mesh with its own vertices behind a reference, or `None` when the game does
/// not ship it. The coarser meshes of artists have references of their own, and their
/// header says which level they are.
fn mesh(game: &GameAssets, (guid, id): AssetRef) -> Result<Option<Mesh>> {
    for entry in game.store.find(&guid)? {
        if entry.kind != Some(Kind::Mesh) {
            continue;
        }
        let header = Header::parse(&game.store.read_part(&entry, 0, HEADER_BYTES)?)?;
        if header.file_id == id && !header.generated {
            return Mesh::parse(game.store.read(&entry)?).map(Some);
        }
    }
    Ok(None)
}

/// Everything that varies between the vertices of a mesh.
struct Streams<'m> {
    mesh: &'m Mesh,
    position: &'m Stream,
    normal: Option<&'m Stream>,
    weights: Option<&'m Stream>,
    bones: Option<&'m Stream>,
    /// From the mesh into the rest pose, by bone of the mesh.
    transforms: Vec<(usize, Matrix)>,
}

impl<'m> Streams<'m> {
    fn new(mesh: &'m Mesh, renderer: &Renderer, rig: &Rig) -> Result<Self> {
        let mut transforms = renderer.bones.clone();
        if renderer.rigged {
            let poses = mesh.bind_poses();
            transforms.truncate(poses.len());
            for ((_, transform), pose) in transforms.iter_mut().zip(&poses) {
                *transform = multiply(transform, pose);
            }
            let named = |name| rig.bone(name);
            let faces = FACE.map(named);
            let head = named("head").and_then(|head| {
                let found = transforms.iter().find(|(bone, _)| *bone == head);
                found.map(|(_, transform)| *transform)
            });
            for (bone, transform) in &mut transforms {
                if faces.contains(&Some(*bone)) {
                    *transform = head.unwrap_or(IDENTITY);
                }
            }
        }
        Ok(Self {
            position: mesh.stream(Semantic::Position).ok_or(DAMAGED)?,
            normal: mesh.stream(Semantic::Normal),
            weights: mesh.stream(Semantic::Weights),
            bones: mesh.stream(Semantic::Bones),
            transforms,
            mesh,
        })
    }

    /// Position, normal, bones, and their shares of one vertex.
    fn vertex(&self, vertex: usize) -> ([f64; 3], [f64; 3], [u8; 4], [u8; 4]) {
        let weights = self.weights.map_or([1.0, 0.0, 0.0, 0.0], |stream| {
            self.mesh.read(stream, vertex)
        });
        let numbers = self
            .bones
            .map_or([0; 4], |stream| self.mesh.bone_numbers(stream, vertex));
        let mut place = [0.0; 16];
        let mut total = 0.0;
        let mut shares = [0.0_f32; 4];
        let mut bones = [0_u8; 4];
        for (k, (weight, number)) in weights.into_iter().zip(numbers).enumerate() {
            let Some((bone, transform)) = self.transforms.get(number).filter(|_| weight > 0.0)
            else {
                continue;
            };
            bones[k] = u8::try_from(*bone).unwrap_or(0);
            shares[k] = weight;
            total += weight;
            for (sum, value) in place.iter_mut().zip(transform) {
                *sum += value * f64::from(weight);
            }
        }
        if total <= 0.0 {
            shares = [1.0, 0.0, 0.0, 0.0];
            total = 1.0;
            place = self
                .transforms
                .first()
                .map_or(IDENTITY, |(bone, transform)| {
                    bones[0] = u8::try_from(*bone).unwrap_or(0);
                    *transform
                });
        }
        let place = place.map(|value| value / f64::from(total));
        let read = self.mesh.read(self.position, vertex).map(f64::from);
        let normal = self.normal.map_or([0.0, 1.0, 0.0], |stream| {
            self.mesh.direction(stream, vertex)
        });
        let turn = normal_matrix(&place);
        let turned: [f64; 3] =
            std::array::from_fn(|k| (0..3).map(|c| turn[c][k] * normal[c]).sum());
        let length = turned.iter().map(|v| v * v).sum::<f64>().sqrt().max(1e-12);
        (
            mirror_position(point(&place, [read[0], read[1], read[2]])),
            mirror_position(turned.map(|value| value / length)),
            bones,
            whole(shares.map(|share| share / total)),
        )
    }
}

/// Shares as bytes that add up to 255, so that nothing shrinks towards the origin.
fn whole(shares: [f32; 4]) -> [u8; 4] {
    let mut bytes = shares.map(unit_to_u8);
    let sum: i32 = bytes.iter().map(|byte| i32::from(*byte)).sum();
    if let Some(largest) = bytes.iter_mut().max() {
        *largest = u8::try_from(i32::from(*largest) + 255 - sum).unwrap_or(*largest);
    }
    bytes
}

/// Append numbers and return where they start.
fn put<const N: usize>(data: &mut Vec<u8>, values: impl Iterator<Item = [u8; N]>) -> usize {
    while !data.len().is_multiple_of(4) {
        data.push(0);
    }
    let start = data.len();
    data.extend(values.flatten());
    start
}

fn piece(
    streams: &Streams<'_>,
    corners: &[u32],
    material: usize,
    data: &mut Vec<u8>,
) -> Result<Piece> {
    let mesh = streams.mesh;
    let mut numbers = vec![u32::MAX; mesh.header.vertices];
    let mut used = Vec::new();
    let mut index = Vec::with_capacity(corners.len());
    for corner in corners {
        let vertex = usize::try_from(*corner).unwrap_or(usize::MAX);
        let number = numbers.get_mut(vertex).ok_or(DAMAGED)?;
        if *number == u32::MAX {
            *number = u32::try_from(used.len()).unwrap_or(u32::MAX);
            used.push(vertex);
        }
        index.push(*number);
    }
    // Mirroring x turns every triangle around.
    for triangle in index.as_chunks_mut::<3>().0 {
        triangle.swap(1, 2);
    }
    let vertices: Vec<_> = used.iter().map(|vertex| streams.vertex(*vertex)).collect();
    let pair = |semantic, data: &mut Vec<u8>| {
        let stream = mesh.stream(semantic)?;
        let values = used.iter().flat_map(|vertex| {
            let [u, v, ..] = mesh.read(stream, *vertex);
            [u.to_le_bytes(), v.to_le_bytes()]
        });
        Some(put(data, values))
    };
    let uv = pair(Semantic::Uv0, data);
    let uv1 = pair(Semantic::Uv1, data);
    let uv2 = pair(Semantic::Uv2, data);
    let position = put(
        data,
        vertices
            .iter()
            .flat_map(|(position, ..)| position.map(|value| narrow(value).to_le_bytes())),
    );
    let normal = put(
        data,
        vertices.iter().flat_map(|(_, [x, y, z], ..)| {
            [*x, *y, *z, 0.0].map(|value| unit_to_i16(value).to_le_bytes())
        }),
    );
    Ok(Piece {
        material,
        vertices: used.len(),
        position,
        normal,
        uv: match uv {
            Some(uv) => uv,
            None => put(data, used.iter().map(|_| [0; 8])),
        },
        uv1,
        uv2,
        color: mesh.stream(Semantic::Color).map(|stream| {
            let read = |vertex: &usize| mesh.read(stream, *vertex).map(unit_to_u8);
            put(data, used.iter().map(read))
        }),
        bones: put(data, vertices.iter().map(|(_, _, bones, _)| *bones)),
        weights: put(data, vertices.iter().map(|(.., shares)| *shares)),
        index: put(data, index.iter().map(|corner| corner.to_le_bytes())),
        corners: index.len(),
    })
}

/// Place in the lists of a hair set for the number that a hat names. Zero stands for no
/// other shape, so the lists begin with the shape of number one.
fn shape_index(shape: &str) -> Option<usize> {
    shape.parse::<usize>().ok()?.checked_sub(1)
}

/// The meshes that hair takes below a hat, by the mesh that they replace.
fn shapes(game: &GameAssets, set: &str, shape: usize) -> Result<HashMap<AssetRef, AssetRef>> {
    let (guid, _) = set.split_once('.').ok_or(GameFilesError::Missing)?;
    let guid = super::parse_hex(guid).ok_or(GameFilesError::Missing)?;
    let data = game.data(&guid)?;
    let graph = Graph::parse(&data)?;
    let list = graph.field(super::body(&graph), "MeshReplacements");
    let found = graph.list(list).filter_map(|entry| {
        let own = super::asset(graph.member(entry, "Find"))?;
        let mut shapes = graph.list(graph.member(entry, "ReplaceShapes"));
        Some((own, super::asset(shapes.nth(shape)?)?))
    });
    Ok(found.collect())
}

/// Build the file of a prefab. A name with `#<hair set>/<shape>` behind it takes the
/// shape that hair has below a hat.
pub(super) fn build(game: &GameAssets, path: &str) -> Result<Vec<u8>> {
    let (path, shaped) = path.split_once('#').unwrap_or((path, ""));
    let replacements = match shaped.split_once('/') {
        Some((set, shape)) => {
            let shape = shape_index(shape).ok_or(GameFilesError::Missing)?;
            shapes(game, set, shape)?
        }
        None => HashMap::new(),
    };
    join(game, path, &*game.rig()?, None, &replacements)
}

/// Build the file of a prefab on another skeleton. `objects` gives its bones by game
/// object when the skeleton is that of the prefab itself.
pub(super) fn on(
    game: &GameAssets,
    path: &str,
    rig: &Rig,
    objects: Option<&HashMap<usize, usize>>,
) -> Result<Vec<u8>> {
    join(game, path, rig, objects, &HashMap::new())
}

fn join(
    game: &GameAssets,
    path: &str,
    rig: &Rig,
    objects: Option<&HashMap<usize, usize>>,
    replacements: &HashMap<AssetRef, AssetRef>,
) -> Result<Vec<u8>> {
    let data = game.prefab_data(path)?;
    let graph = Graph::parse(&data)?;
    let carrier = script(&graph, "followBone")
        .and_then(|object| rig.bone(text(&graph, graph.field(object, "followBone"))));
    let mut reader = Reader {
        game,
        graph: &graph,
        rig,
        placement: Placement::new(&graph),
        carrier: carrier
            .or_else(|| rig.bone("spine1"))
            .or_else(|| objects.and((!rig.bones.is_empty()).then_some(0)))
            .ok_or(DAMAGED)?,
        objects,
        sights: scripts(&graph)
            .flat_map(|script| graph.list(graph.field(script, "hideSightMeshes")))
            .filter_map(|sight| game_object(&graph, sight))
            .collect(),
    };
    let mut renderers = reader.renderers();
    for renderer in &mut renderers {
        renderer.replacement = replacements.get(&renderer.mesh).copied();
    }
    let mut document = Document {
        materials: Vec::new(),
        levels: Vec::new(),
    };
    let mut known: Vec<(Option<Own>, Option<Guid>, bool)> = Vec::new();
    let mut bytes = Vec::new();
    let last = renderers.iter().flat_map(|renderer| &renderer.levels).max();
    let mut meshes: HashMap<AssetRef, Option<Mesh>> = HashMap::new();
    for level in 0..=last.copied().unwrap_or(0).min(MAX_LEVELS - 1) {
        let mut pieces = Vec::new();
        let mut vertices = 0;
        for renderer in renderers.iter().filter(|one| one.levels.contains(&level)) {
            let wanted = renderer.replacement.unwrap_or(renderer.mesh);
            let mesh = match meshes.entry(wanted) {
                Entry::Occupied(entry) => entry.into_mut(),
                Entry::Vacant(entry) => entry.insert(mesh(reader.game, wanted)?),
            };
            let Some(mesh) = mesh else {
                continue;
            };
            let streams = Streams::new(mesh, renderer, rig)?;
            for (slot, material) in renderer.materials.iter().enumerate() {
                let submesh = slot.min(mesh.submeshes().saturating_sub(1));
                let look = match material {
                    Some(material) => game.look(material)?,
                    None => None,
                };
                // The game gives the looks of the character to these when it runs.
                let look = look.map(|look| Look::clone(&look));
                let arms = material.is_some_and(|guid| hex(&guid) == ARMS);
                let own = renderer.own.or(arms.then_some(Own::Skin)).filter(|own| {
                    arms || own.replaces(look.as_ref().map_or("", |look| look.name()))
                });
                let look = look.or_else(|| own.map(|_| Look::unknown()));
                let Some(look) = look else { continue };
                let mut corners = Vec::new();
                mesh.corners(submesh, &mut corners)?;
                if corners.is_empty() {
                    continue;
                }
                let key = (own, *material, renderer.sight);
                let number = known.iter().position(|one| *one == key);
                let number = number.unwrap_or_else(|| {
                    known.push(key);
                    document.materials.push(Paint {
                        own,
                        material: material.map(|guid| hex(&guid)),
                        look,
                        sight: renderer.sight,
                    });
                    known.len() - 1
                });
                let piece = piece(&streams, &corners, number, &mut bytes)?;
                vertices += piece.vertices;
                pieces.push(piece);
            }
        }
        if vertices > MAX_VERTICES {
            return Err(GameFilesError::TooLarge("a mesh that players wear"));
        }
        if !pieces.is_empty() {
            document.levels.push(pieces);
        }
    }
    if document.levels.is_empty() {
        return Err(GameFilesError::Empty);
    }
    let mut out = file(*b"RDPS", 1, &document);
    out.extend(bytes);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn underwear_keeps_its_own_look() {
        assert!(Own::Skin.replaces("PlayerModel_FemaleBody.Dark"));
        assert!(Own::Skin.replaces(""));
        assert!(!Own::Skin.replaces("Underwear"));
        assert!(!Own::Eyes.replaces("PlayerModel_Lashes"));
    }

    #[test]
    fn the_shapes_of_hair_count_from_one() {
        assert_eq!(super::shape_index("1"), Some(0));
        assert_eq!(super::shape_index("5"), Some(4));
        assert_eq!(super::shape_index("0"), None);
        assert_eq!(super::shape_index("hat"), None);
    }

    #[test]
    fn shares_add_up() {
        for shares in [[1.0, 0.0, 0.0, 0.0], [0.34, 0.33, 0.33, 0.0], [0.25; 4]] {
            let sum: u32 = whole(shares).iter().map(|byte| u32::from(*byte)).sum();
            assert_eq!(sum, 255);
        }
    }
}
