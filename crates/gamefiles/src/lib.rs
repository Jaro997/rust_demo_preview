//! Read-only access to the models and textures of an installed Rust client.
//!
//! The client that Facepunch ships since December 2026 keeps its assets in one
//! index file and a folder of shards. This crate reads them where they are,
//! without a copy on disk, and turns a prefab into one file that the viewer draws
//! as it is. Textures keep the compressed blocks of the game.
//!
//! The formats are documented in `docs/game-files.md`. Every file starts with a
//! version number, and a version that this crate does not know is refused, so a
//! game update leads to an error and never to a wrong picture. All offsets and
//! sizes are checked: the files are treated as untrusted input.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex, PoisonError};

mod average;
mod bytes;
mod chain;
mod door;
mod effects;
mod error;
mod graph;
mod ground;
mod material;
mod matrix;
mod mesh;
mod model;
mod path_id;
mod people;
mod picture;
mod place;
mod scene;
mod seen;
mod skin;
mod sounds;
mod store;
mod texture;

pub use error::GameFilesError;
pub use model::{Detail, Model};
pub use path_id::path_id;
pub use people::Appearance;
pub use place::Scene;
pub use skin::Skin;

use crate::error::Result;
use crate::material::{FlatPaint, Look, Material, TextureUse};
use crate::skin::Skins;
use crate::store::{Entry, Guid, Kind, Store};
use crate::texture::Texture;

/// Folder of the asset store inside a game install.
pub const CONTENT_FOLDER: &str = "data/content";
/// File inside [`CONTENT_FOLDER`] that marks an asset store.
pub const INDEX_FILE: &str = "client.fpack";
/// Largest texture side that [`GameAssets::texture`] returns.
pub const MAX_TEXTURE_SIDE: u32 = 4096;

/// The assets of one game install.
pub struct GameAssets {
    store: Store,
    /// Prefabs by lowercase path.
    prefabs: HashMap<String, Entry>,
    /// Detail level chains by number.
    chains: HashMap<i64, Entry>,
    /// Textures of the ground, in the order of [`ground::PATHS`].
    ground: Vec<Option<Entry>>,
    /// Materials that were already read. `None` marks one that shows nothing.
    looks: Mutex<HashMap<Guid, Option<Arc<Look>>>>,
    /// Mean values of the textures that were already asked for, by name.
    means: Mutex<HashMap<String, average::Pixel>>,
    /// What was already read to draw players.
    people: people::Known,
    skins: Skins,
    /// What was already read to play sounds.
    sounds: sounds::Known,
}

impl GameAssets {
    /// Open the asset store of a game install.
    pub fn open(install: &Path) -> Result<Self> {
        let mut store = Store::open(&install.join(CONTENT_FOLDER))?;
        let scan = store.scan(&ground::PATHS, skin::wants)?;
        Ok(Self {
            prefabs: scan
                .prefabs
                .into_iter()
                .map(|(path, entry)| (path.to_lowercase(), entry))
                .collect(),
            chains: scan.chains,
            ground: scan.textures,
            looks: Mutex::new(HashMap::new()),
            means: Mutex::new(HashMap::new()),
            people: people::Known::default(),
            skins: Skins::new(install, scan.data),
            sounds: sounds::Known::new(install),
            store,
        })
    }

    /// Text that changes with every update of the game files.
    pub fn stamp(&self) -> &str {
        self.store.stamp()
    }

    /// True until the game replaces its files.
    pub fn is_current(&self) -> bool {
        self.store.is_current()
    }

    /// Lowercase paths of all prefabs, such as `assets/prefabs/npc/bear/bear.prefab`.
    pub fn prefabs(&self) -> impl Iterator<Item = &str> {
        self.prefabs.keys().map(String::as_str)
    }

    /// False when a prefab, named by its lowercase path, has nothing to show. This
    /// is much cheaper than building its model.
    pub fn draws(&self, prefab: &str) -> Result<bool> {
        let entry = self.prefabs.get(prefab).ok_or(GameFilesError::Missing)?;
        model::draws(self, entry)
    }

    /// Build the model of a prefab, named by its lowercase path, without the detail
    /// levels finer than number `finest`. Zero gives all of them.
    ///
    /// A name out of a [`Scene`] that starts with `~` stands for one of its pieces. One
    /// after the path, as in `….prefab~open`, asks for a variant of the model, which
    /// `docs/game-files.md` lists.
    pub fn model(&self, prefab: &str, finest: usize) -> Result<Model> {
        if let Some(name) = prefab.strip_prefix(place::MARK) {
            return place::build(self, name, finest);
        }
        let (prefab, variant) = match prefab.split_once(door::MARK) {
            Some((prefab, variant)) => (prefab, Some(variant)),
            None => (prefab, None),
        };
        let entry = self.prefabs.get(prefab).ok_or(GameFilesError::Missing)?;
        match variant {
            Some(variant) => door::model(self, prefab, entry, variant, finest),
            None => model::build(self, prefab, entry, finest),
        }
    }

    /// How the door in a prefab, named by its lowercase path, moves, and where other
    /// entities hang and players sit on it, as JSON.
    pub fn motion(&self, prefab: &str) -> Result<Vec<u8>> {
        let entry = self.prefabs.get(prefab).ok_or(GameFilesError::Missing)?;
        door::motion(self, entry)
    }

    /// The models that a prefab, named by its lowercase path, consists of, and where
    /// they stand.
    pub fn scene(&self, prefab: &str) -> Result<Scene> {
        let entry = self.prefabs.get(prefab).ok_or(GameFilesError::Missing)?;
        match place::scene(self, prefab, entry, None) {
            Err(GameFilesError::Empty) => {
                let (body, meshes) =
                    place::body(&self.prefabs, prefab).ok_or(GameFilesError::Empty)?;
                place::scene(self, body, meshes, Some(entry))
            }
            scene => scene,
        }
    }

    /// How an item looks with the skin of this number, whichever model shows it. A
    /// number that the game files do not know is [`GameFilesError::Missing`].
    pub fn skin(&self, id: u64) -> Result<Skin> {
        self.skins.read(self, id)
    }

    /// The texture file for a name that a model or a skin lists, without the mips that are
    /// larger than `limit` pixels.
    pub fn texture(&self, name: &str, limit: u32) -> Result<Vec<u8>> {
        if skin::is_skin_texture(name) {
            return self.skins.texture(name, limit);
        }
        let (guid, srgb) = texture::parse_id(name).ok_or(GameFilesError::Missing)?;
        Texture::find(&self.store, &guid)?
            .ok_or(GameFilesError::Missing)?
            .encode(&self.store, srgb, limit.min(MAX_TEXTURE_SIDE))
    }

    /// The mean pixel of a texture as it is stored.
    fn mean_pixel(&self, id: &str) -> Result<average::Pixel> {
        let known = || self.means.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(mean) = known().get(id) {
            return Ok(*mean);
        }
        let mean = average::mean(&self.texture(id, 1)?).unwrap_or([0.5; 4]);
        known().insert(id.to_owned(), mean);
        Ok(mean)
    }

    /// The mean colours of a material and of the layers that are painted on it.
    fn flat_paint(&self, look: &Look) -> Result<FlatPaint> {
        look.flat_paint(|id| self.mean_pixel(id))
    }

    /// A texture of the ground by its fixed name, without the mips that are larger than
    /// `limit` pixels. `docs/game-files.md` lists the names and what the channels hold.
    pub fn ground(&self, name: &str, limit: u32) -> Result<Vec<u8>> {
        let (parts, srgb) = ground::parts(name).ok_or(GameFilesError::Missing)?;
        let textures = parts
            .map(|part| {
                let entry = self.ground.get(part).copied().flatten();
                Texture::open(&self.store, entry.ok_or(GameFilesError::Missing)?)
            })
            .collect::<Result<Vec<_>>>()?;
        let textures: Vec<&Texture> = textures.iter().collect();
        Texture::encode_joined(&textures, &self.store, srgb, limit.min(MAX_TEXTURE_SIDE))
    }

    /// How a material refers to a texture of the store.
    fn texture_use(&self, guid: &Guid, color: bool) -> Result<Option<TextureUse>> {
        Ok(Texture::find(&self.store, guid)?.map(|texture| texture.reference(color)))
    }

    /// How much of a leaf's picture is solid from afar.
    fn solid_shares(&self, look: &Look) -> Result<Option<[f32; 4]>> {
        /// The mip of a leaf that is close by.
        const NEAR_SIDE: u32 = 512;
        let Some(map) = look.map.as_ref().filter(|_| look.leaf.is_some()) else {
            return Ok(None);
        };
        let Some(channel) = map.channels.chars().nth(3).and_then(|own| "rgba".find(own)) else {
            return Ok(None);
        };
        let opacity = look.color[3];
        let file = self.texture(&map.id, NEAR_SIDE)?;
        Ok(average::solid_shares(&file, look.cutoff, |pixel| {
            pixel[channel] * opacity
        }))
    }

    /// How a material looks, or `None` when it shows nothing.
    fn look(&self, guid: &Guid) -> Result<Option<Arc<Look>>> {
        let known = || self.looks.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(look) = known().get(guid) {
            return Ok(look.clone());
        }
        let look = match self.store.find_kind(guid, Kind::Material)? {
            None => Some(Look::unknown()),
            Some(entry) => Material::parse(&self.store.read(&entry)?)?
                .look(|guid, color| self.texture_use(guid, color))?,
        };
        let look = match look {
            Some(mut look) => {
                look.solid = self.solid_shares(&look)?;
                Some(Arc::new(look))
            }
            None => None,
        };
        known().insert(*guid, look.clone());
        Ok(look)
    }
}
