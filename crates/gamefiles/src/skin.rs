//! Skins: which materials of an item they replace, and how the new ones look.
//!
//! There are three kinds. Skins from the workshop that Facepunch accepted lie in ten
//! packs beside the store, those that Steam downloaded lie as pictures in its workshop
//! folder, and the ones of the game itself have small numbers and an asset each. All
//! of them name the item that they belong to. That item lists its materials, and the
//! game exchanges exactly these wherever a renderer uses them, so a skin fits the
//! deployed object, the item in a hand, and the clothes of a player alike.
//! `docs/game-files.md` describes the files.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Serialize};

use crate::bytes::{long_index_at, u16_at};
use crate::error::{GameFilesError, Result};
use crate::graph::{Graph, Value};
use crate::material::{Look, Material, Paint, TextureUse};
use crate::picture;
use crate::store::{Entry, Guid, Kind, Store, hex};
use crate::texture::{Texture, parse_id};
use crate::{CONTENT_FOLDER, GameAssets, MAX_TEXTURE_SIDE};

/// The list of the game's own skins.
const DIRECTORY: &str = "assets/skins.asset";
/// The list that gives the path of a prefab for the GUID that Unity knows.
const MANIFEST: &str = "assets/manifest.asset";
/// End of the path of an item's list of materials.
const SKINNABLE: &str = ".skinnable.asset";
/// Steam's number of the game, which names its workshop folder.
const WORKSHOP_FOLDER: &str = "../../workshop/content/252490";
/// Number of skin packs. A skin lies in the one that a digit of its number names.
const PACKS: u64 = 10;
const PACK_DIVISOR: u64 = 100_000_000;
/// Largest description of a skin.
const MAX_DESCRIPTION: u64 = 1024 * 1024;
/// Largest picture of a downloaded skin.
const MAX_PICTURE: u64 = 64 * 1024 * 1024;
/// Most materials that one item may have.
const MAX_GROUPS: usize = 64;
/// First letter of the names of textures from a pack and from a downloaded skin.
const PACK_MARK: char = 'k';
const FILE_MARK: char = 'w';

/// True for the data assets that [`Skins::new`] needs. The game's own skins have no
/// ending in common, but their paths say what they are.
pub(crate) fn wants(path: &str) -> bool {
    path.contains("skin") || path.ends_with(".sitem.asset") || path == MANIFEST
}

/// The look of an item with a skin.
#[derive(Debug, Clone)]
pub struct Skin {
    /// The JSON document of `docs/game-files.md`.
    pub json: Vec<u8>,
    /// The item that it belongs to, in the words of the skin.
    pub item: String,
    /// GUIDs of the materials that it replaces.
    pub materials: Vec<String>,
    /// Names of the textures that it brings.
    pub textures: Vec<String>,
}

#[derive(Serialize)]
struct Document<'a> {
    item: &'a str,
    paints: Vec<Painted>,
    #[serde(skip_serializing_if = "Option::is_none")]
    redirect: Option<Redirect>,
}

/// One material that the skin replaces.
#[derive(Serialize)]
struct Painted {
    /// GUID of the material that goes.
    material: String,
    /// The one that comes, or `None` when it shows nothing.
    look: Option<Look>,
}

/// Another item that stands in for the skinned one, with a shape of its own.
#[derive(Serialize)]
struct Redirect {
    /// Short name of that item.
    item: String,
    /// Prefab that a player holds or wears, or that stands in the world.
    entity: Option<String>,
    /// Prefab of the item on the ground.
    world: Option<String>,
}

/// The description that comes with a workshop skin.
#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Description {
    item_type: String,
    #[serde(default)]
    groups: Vec<DescriptionGroup>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "PascalCase", default)]
struct DescriptionGroup {
    textures: HashMap<String, Option<String>>,
    floats: HashMap<String, f32>,
    colors: HashMap<String, Rgb>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Rgb {
    r: f32,
    g: f32,
    b: f32,
}

/// Where a texture of a skin is.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Place {
    /// Number of the pack and GUID in it.
    Pack(u64, Guid),
    /// Number of a downloaded skin and the name of its picture without `.png`.
    File(u64, String),
}

/// The files of one skin.
type Files = HashMap<String, Entry>;

struct Pack {
    store: Store,
    /// Files by lowercase name, by the number of their skin.
    skins: HashMap<u64, Files>,
}

/// An item with the materials that skins replace, in their order.
struct Skinnable {
    name: String,
    item: String,
    materials: Vec<Option<Guid>>,
}

/// Everything that is known about skins, read when somebody asks.
pub(crate) struct Skins {
    content: PathBuf,
    workshop: PathBuf,
    /// The assets that [`wants`] picked, by lowercase path.
    data: HashMap<String, Entry>,
    items: Mutex<Option<Arc<Vec<Skinnable>>>>,
    /// Paths of the game's own skins.
    own: Mutex<Option<Arc<HashMap<u64, String>>>>,
    /// `None` for a pack that is not there.
    packs: Mutex<HashMap<u64, Option<Arc<Pack>>>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Pack {
    fn open(content: &Path, number: u64) -> Result<Self> {
        let folder = content.join("skins").join(number.to_string());
        let mut store = Store::open_index(&folder, &format!("skins.{number}.fpack"))?;
        let mut skins: HashMap<u64, Files> = HashMap::new();
        store.walk(|entry, path| {
            let path = String::from_utf8_lossy(path).to_lowercase();
            let parts = path.strip_prefix("assets/skins/");
            let Some((id, name)) = parts.and_then(|rest| rest.split_once('/')) else {
                return;
            };
            if let Ok(id) = id.parse() {
                skins.entry(id).or_default().insert(name.to_owned(), entry);
            }
        })?;
        Ok(Self { store, skins })
    }
}

impl Skinnable {
    fn read(game: &GameAssets, entry: &Entry) -> Result<Self> {
        let data = game.store.read(entry)?;
        let graph = Graph::parse(&data)?;
        let groups = graph.field(0, "Groups");
        let text = |name| text_of(&graph, graph.field(0, name));
        Ok(Self {
            name: text("Name"),
            item: text("ItemName"),
            materials: graph
                .list(groups)
                .take(MAX_GROUPS)
                .map(|group| asset(graph.member(group, "Material")))
                .collect(),
        })
    }
}

fn text_of(graph: &Graph<'_>, value: Value) -> String {
    match value {
        Value::Text(index) => graph.text(index).to_owned(),
        _ => String::new(),
    }
}

fn asset(value: Value) -> Option<Guid> {
    match value {
        Value::Asset((guid, _)) => Some(guid),
        _ => None,
    }
}

/// The text of a text asset (`FTXT` version 1).
fn text_asset(data: &[u8]) -> Result<&[u8]> {
    if data.get(..4) != Some(b"FTXT".as_slice()) {
        return Err(GameFilesError::Damaged("a text has another type"));
    }
    let version = u16_at(data, 4).unwrap_or_default();
    if version != 1 {
        return Err(GameFilesError::Unsupported {
            what: "text",
            version,
        });
    }
    let range = || {
        let from = long_index_at(data, 0x18)?;
        data.get(from..from.checked_add(long_index_at(data, 0x20)?)?)
    };
    range().ok_or(GameFilesError::Damaged("a text"))
}

fn describe(text: &[u8]) -> Result<Description> {
    let text = text.strip_prefix(b"\xef\xbb\xbf").unwrap_or(text);
    serde_json::from_slice(text).map_err(|_| GameFilesError::Damaged("the description of a skin"))
}

/// A file of limited size. `None` when there is none.
fn read_file(path: &Path, limit: u64) -> Result<Option<Vec<u8>>> {
    let failed = |error| GameFilesError::io(path, error);
    match std::fs::metadata(path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(failed(error)),
        Ok(data) if data.len() > limit => {
            return Err(GameFilesError::TooLarge("a file of a skin"));
        }
        Ok(_) => {}
    }
    std::fs::read(path).map(Some).map_err(failed)
}

/// A name that cannot lead out of its folder.
fn plain_name(name: &str) -> bool {
    let plain = |byte: u8| byte.is_ascii_alphanumeric() || byte == b'_';
    !name.is_empty() && name.len() <= 64 && name.bytes().all(plain)
}

impl Place {
    /// Name of the texture on the server, without the sRGB flag.
    fn name(&self) -> String {
        match self {
            Self::Pack(pack, guid) => format!("{PACK_MARK}{pack}-{}", hex(guid)),
            Self::File(skin, name) => format!("{FILE_MARK}{skin}-{name}-"),
        }
    }

    /// Parse a name with its flag: true for sRGB.
    fn parse(name: &str) -> Option<(Self, bool)> {
        if let Some(rest) = name.strip_prefix(PACK_MARK) {
            let (pack, id) = rest.split_once('-')?;
            let (guid, srgb) = parse_id(id)?;
            let pack = pack.parse().ok().filter(|pack| *pack < PACKS)?;
            return Some((Self::Pack(pack, guid), srgb));
        }
        let (skin, rest) = name.strip_prefix(FILE_MARK)?.split_once('-')?;
        let (file, flag) = rest.split_once('-')?;
        let srgb = match flag {
            "s" => true,
            "l" => false,
            _ => return None,
        };
        plain_name(file).then_some(())?;
        Some((Self::File(skin.parse().ok()?, file.to_owned()), srgb))
    }
}

/// True for a name that belongs to a skin and not to the store itself.
pub(crate) fn is_skin_texture(name: &str) -> bool {
    name.starts_with([PACK_MARK, FILE_MARK])
}

impl Skins {
    pub(crate) fn new(install: &Path, data: HashMap<String, Entry>) -> Self {
        Self {
            content: install.join(CONTENT_FOLDER),
            workshop: install.join(WORKSHOP_FOLDER),
            data,
            items: Mutex::default(),
            own: Mutex::default(),
            packs: Mutex::default(),
        }
    }

    fn items(&self, game: &GameAssets) -> Result<Arc<Vec<Skinnable>>> {
        let mut items = lock(&self.items);
        if let Some(items) = &*items {
            return Ok(Arc::clone(items));
        }
        let all = self
            .data
            .iter()
            .filter(|(path, _)| path.ends_with(SKINNABLE));
        let all = all
            .map(|(_, entry)| Skinnable::read(game, entry))
            .collect::<Result<Vec<_>>>()?;
        Ok(Arc::clone(items.insert(Arc::new(all))))
    }

    /// The path of one of the game's own skins.
    fn own(&self, game: &GameAssets, id: u64) -> Result<Option<String>> {
        let mut own = lock(&self.own);
        if own.is_none() {
            let mut paths = HashMap::new();
            if let Some(entry) = self.data.get(DIRECTORY) {
                let data = game.store.read(entry)?;
                let graph = Graph::parse(&data)?;
                for skin in graph.list(graph.field(0, "skins")) {
                    let number = graph.number(graph.member(skin, "id"), 0.0);
                    let path = text_of(&graph, graph.member(skin, "name"));
                    #[expect(
                        clippy::cast_possible_truncation,
                        clippy::cast_sign_loss,
                        reason = "a small number, and negative ones become zero"
                    )]
                    paths.insert(number as u64, path.to_lowercase());
                }
            }
            *own = Some(Arc::new(paths));
        }
        Ok(own.as_ref().and_then(|own| own.get(&id).cloned()))
    }

    fn pack(&self, number: u64) -> Result<Option<Arc<Pack>>> {
        let mut packs = lock(&self.packs);
        if let Some(pack) = packs.get(&number) {
            return Ok(pack.clone());
        }
        let pack = match Pack::open(&self.content, number) {
            Ok(pack) => Some(Arc::new(pack)),
            Err(GameFilesError::NoStore(_)) => None,
            Err(error) => return Err(error),
        };
        packs.insert(number, pack.clone());
        Ok(pack)
    }

    /// How an item looks with this skin.
    pub(crate) fn read(&self, game: &GameAssets, id: u64) -> Result<Skin> {
        if let Some(path) = self.own(game, id)? {
            return self.read_own(game, &path);
        }
        let number = id / PACK_DIVISOR % PACKS;
        if let Some(pack) = self.pack(number)?
            && let Some(files) = pack.skins.get(&id)
        {
            let entry = files.get("manifest.txt").ok_or(GameFilesError::Missing)?;
            let text = pack.store.read_part(entry, 0, MAX_DESCRIPTION)?;
            let description = describe(text_asset(&text)?)?;
            return self.dress(game, &description, |file| {
                let Some(entry) = files.get(&file.to_lowercase()) else {
                    return Ok(None);
                };
                let texture = Texture::open(&pack.store, *entry)?;
                Ok(Some((Place::Pack(number, entry.guid), Some(texture))))
            });
        }
        let folder = self.workshop.join(id.to_string());
        let text = read_file(&folder.join("manifest.txt"), MAX_DESCRIPTION)?;
        let description = describe(&text.ok_or(GameFilesError::Missing)?)?;
        self.dress(game, &description, |file| {
            let name = file.strip_suffix(".png").filter(|name| plain_name(name));
            Ok(name
                .filter(|_| folder.join(file).is_file())
                .map(|name| (Place::File(id, name.to_owned()), None)))
        })
    }

    /// Apply the description of a skin to the materials of its item. `find` looks up a
    /// file of the skin, with the header of its texture when it has one.
    fn dress(
        &self,
        game: &GameAssets,
        description: &Description,
        find: impl Fn(&str) -> Result<Option<(Place, Option<Texture>)>>,
    ) -> Result<Skin> {
        let items = self.items(game)?;
        let wanted = description.item_type.as_str();
        // The descriptions use either name, and no name stands for two items.
        let item = items
            .iter()
            .find(|item| item.name.eq_ignore_ascii_case(wanted))
            .or_else(|| {
                let mut items = items.iter();
                items.find(|item| item.item.eq_ignore_ascii_case(wanted))
            })
            .ok_or(GameFilesError::Missing)?;
        let mut paints = Vec::new();
        for (material, group) in item.materials.iter().zip(&description.groups) {
            let Some(material) = material else { continue };
            let Some(entry) = game.store.find_kind(material, Kind::Material)? else {
                continue;
            };
            let mut paint = Paint {
                floats: sorted(group.floats.iter().map(|(name, value)| (name, *value))),
                colors: sorted(
                    group
                        .colors
                        .iter()
                        .map(|(name, color)| (name, [color.r, color.g, color.b])),
                ),
                textures: Vec::new(),
            };
            let mut own: HashMap<Guid, (Place, Option<Texture>)> = HashMap::new();
            for (slot, file) in sorted(group.textures.iter()) {
                let guid = match file.as_deref() {
                    None | Some("none") => None,
                    Some(file) => match find(file)? {
                        // A texture that is not there leaves the one of the item.
                        None => continue,
                        Some(found) => {
                            // Pictures from a folder have no GUID.
                            let guid = match found.0 {
                                Place::Pack(_, guid) => guid,
                                Place::File(..) => (own.len() as u128 + 1).to_be_bytes(),
                            };
                            own.insert(guid, found);
                            Some(guid)
                        }
                    },
                };
                paint.textures.push((slot, guid));
            }
            let base = Material::parse(&game.store.read(&entry)?)?.painted(&paint);
            let look = base.look(|guid, color| match own.get(guid) {
                Some((place, Some(texture))) => {
                    let mut found = texture.reference(color);
                    let flag = if found.id.ends_with('s') { 's' } else { 'l' };
                    found.id = place.name();
                    found.id.push(flag);
                    Ok(Some(found))
                }
                Some((place, None)) => Ok(Some(TextureUse {
                    id: format!("{}{}", place.name(), if color { 's' } else { 'l' }),
                    channels: "rgba".to_owned(),
                    format: picture::FORMAT,
                })),
                None => game.texture_use(guid, color),
            })?;
            paints.push(Painted {
                material: hex(material),
                look,
            });
        }
        Ok(finish(&item.item, paints, None))
    }

    /// One of the game's own skins: other materials, or another item.
    fn read_own(&self, game: &GameAssets, path: &str) -> Result<Skin> {
        let entry = self.data.get(path).ok_or(GameFilesError::Missing)?;
        let data = game.store.read(entry)?;
        let graph = Graph::parse(&data)?;
        let item = text_of(&graph, graph.field(0, "itemname"));
        if let Some(target) = asset(graph.field(0, "Redirect")) {
            let redirect = self.redirect(game, &target)?;
            return Ok(finish(&item, Vec::new(), Some(redirect)));
        }
        let skinnable = asset(graph.field(0, "Skinnable")).ok_or(GameFilesError::Missing)?;
        let skinnable = game.store.find_kind(&skinnable, Kind::Data)?;
        let skinnable = Skinnable::read(game, &skinnable.ok_or(GameFilesError::Missing)?)?;
        let materials = graph.list(graph.field(0, "Materials")).map(asset);
        let mut paints = Vec::new();
        for (old, new) in skinnable.materials.iter().zip(materials) {
            let Some((old, new)) = old.as_ref().zip(new) else {
                continue;
            };
            paints.push(Painted {
                material: hex(old),
                look: game.look(&new)?.as_deref().cloned(),
            });
        }
        Ok(finish(&item, paints, None))
    }

    /// The item that a skin puts in the place of the skinned one.
    fn redirect(&self, game: &GameAssets, item: &Guid) -> Result<Redirect> {
        let entry = game.store.find_kind(item, Kind::Prefab)?;
        let data = game.store.read(&entry.ok_or(GameFilesError::Missing)?)?;
        let graph = Graph::parse(&data)?;
        let mut name = String::new();
        let mut guids = [String::new(), String::new()];
        for object in 0..graph.len() {
            if name.is_empty() {
                name = text_of(&graph, graph.field(object, "shortname"));
            }
            for (guid, field) in guids.iter_mut().zip(["entityPrefab", "worldModelPrefab"]) {
                if guid.is_empty() {
                    *guid = text_of(&graph, graph.member(graph.field(object, field), "guid"));
                }
            }
        }
        let [entity, world] = self.paths(game, &guids)?;
        Ok(Redirect {
            item: name,
            entity,
            world,
        })
    }

    /// A data asset by its lowercase path, if [`wants`] picks it.
    pub(crate) fn data(&self, path: &str) -> Result<Entry> {
        let entry = self.data.get(path).copied();
        entry.ok_or(GameFilesError::Missing)
    }

    /// Lowercase paths of prefabs by their GUIDs in Unity.
    fn paths<const N: usize>(
        &self,
        game: &GameAssets,
        guids: &[String; N],
    ) -> Result<[Option<String>; N]> {
        let mut paths = [const { None }; N];
        let entry = self.data.get(MANIFEST).ok_or(GameFilesError::Missing)?;
        let data = game.store.read(entry)?;
        let graph = Graph::parse(&data)?;
        for prefab in graph.list(graph.field(0, "prefabProperties")) {
            let Value::Text(guid) = graph.member(prefab, "guid") else {
                continue;
            };
            let guid = graph.text(guid);
            if let Some(at) = guids.iter().position(|wanted| wanted == guid) {
                let path = text_of(&graph, graph.member(prefab, "name"));
                paths[at] = Some(path.to_lowercase());
            }
        }
        Ok(paths)
    }

    /// The texture file for a name out of a skin, without mips above `limit` pixels.
    pub(crate) fn texture(&self, name: &str, limit: u32) -> Result<Vec<u8>> {
        let (place, srgb) = Place::parse(name).ok_or(GameFilesError::Missing)?;
        let limit = limit.min(MAX_TEXTURE_SIDE);
        match place {
            Place::Pack(number, guid) => {
                let pack = self.pack(number)?.ok_or(GameFilesError::Missing)?;
                Texture::find(&pack.store, &guid)?
                    .ok_or(GameFilesError::Missing)?
                    .encode(&pack.store, srgb, limit)
            }
            Place::File(skin, file) => {
                let folder = self.workshop.join(skin.to_string());
                let data = read_file(&folder.join(file).with_extension("png"), MAX_PICTURE)?;
                picture::encode(&data.ok_or(GameFilesError::Missing)?, srgb, limit)
            }
        }
    }
}

/// Owned names in a fixed order, so that equal skins give equal documents.
fn sorted<'a, T>(values: impl Iterator<Item = (&'a String, T)>) -> Vec<(String, T)> {
    let mut values: Vec<_> = values.map(|(name, value)| (name.clone(), value)).collect();
    values.sort_unstable_by(|(a, _), (b, _)| a.cmp(b));
    values
}

fn finish(item: &str, paints: Vec<Painted>, redirect: Option<Redirect>) -> Skin {
    let looks = paints.iter().filter_map(|paint| paint.look.as_ref());
    let textures = looks.flat_map(|look| look.textures().map(|texture| texture.id.clone()));
    let mut textures: Vec<String> = textures.collect();
    textures.sort_unstable();
    textures.dedup();
    let materials = paints.iter().map(|paint| paint.material.clone()).collect();
    let document = Document {
        item,
        paints,
        redirect,
    };
    Skin {
        json: serde_json::to_vec(&document).expect("plain data always serializes"),
        item: item.to_owned(),
        materials,
        textures,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn texture_names_come_back_and_stay_inside_their_folder() {
        let pack = Place::Pack(7, [10; 16]);
        let file = Place::File(3_814_002_695, "_MainTex0".to_owned());
        for place in [pack, file] {
            for (flag, srgb) in [("s", true), ("l", false)] {
                let name = place.name() + flag;
                assert!(is_skin_texture(&name) && name.ends_with(flag));
                assert_eq!(Place::parse(&name), Some((place.clone(), srgb)));
            }
        }
        let guid = "0a".repeat(16);
        for name in [
            format!("k12-{guid}s"),
            format!("k7-{guid}x"),
            "w1-../a-s".to_owned(),
            "w1-a.b-s".to_owned(),
            "w1--s".to_owned(),
            "w-a-s".to_owned(),
            "w1-a".to_owned(),
        ] {
            assert_eq!(Place::parse(&name), None, "{name}");
        }
        assert!(!is_skin_texture(&format!("{guid}s")));
    }

    #[test]
    fn descriptions_allow_missing_parts() {
        let text = "\u{feff}{\"ItemType\":\"Rock\",\"Version\":3,\"Groups\":[{\"Textures\":{\"_MainTex\":\"a.png\",\"_BumpMap\":null},\"Colors\":{\"_Color\":{\"r\":1,\"g\":0.5}}}]}";
        let found = describe(text.as_bytes()).expect("a description");
        assert_eq!(found.item_type, "Rock");
        assert_eq!(found.groups[0].textures["_BumpMap"], None);
        assert!(found.groups[0].floats.is_empty());
        assert!((found.groups[0].colors["_Color"].g - 0.5).abs() < 1e-6);
        assert!(describe(b"{}").is_err());
    }

    #[test]
    fn a_text_asset_must_hold_its_text() {
        let mut data = vec![0; 0x40];
        data[..4].copy_from_slice(b"FTXT");
        data[4] = 1;
        data[0x18] = 0x40;
        data[0x20] = 2;
        data.extend(b"{}");
        assert_eq!(text_asset(&data).expect("a text"), b"{}");
        data[0x20] = 3;
        assert!(text_asset(&data).is_err());
        data[4] = 2;
        assert!(matches!(
            text_asset(&data),
            Err(GameFilesError::Unsupported { version: 2, .. })
        ));
    }
}
