//! What the viewer needs to sound like the game: what a prefab plays and when,
//! how each sound picks its recording and fades with the distance, the levels of
//! the mixer, the recordings themselves, and the times in a movement at which a
//! foot meets the ground.
//!
//! Recordings leave this module as the Ogg files that the game stores. Nothing is
//! copied to disk. `docs/game-files.md` describes the answers.

mod ambience;
mod clip;
mod definition;
mod gestures;
mod mixer;
pub(crate) mod moments;
mod prefab;
mod reverb;
mod volumes;

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

use crate::GameAssets;
use crate::error::{GameFilesError, Result};
use crate::graph::Value;
use crate::people::{asset, cached, json, parse_hex};
use crate::store::{Entry, Guid, Kind};
use definition::{Definition, Source};
use prefab::PrefabSounds;

/// A sound definition, or `None` for an asset that is something else.
type MaybeDefinition = Option<Arc<Definition>>;
/// The near and the far source of a template.
type Sources = [Option<Arc<Source>>; 2];

/// What was already read.
#[derive(Default)]
pub(crate) struct Known {
    /// The settings that the player chose in the game.
    settings: PathBuf,
    definitions: Mutex<HashMap<Guid, MaybeDefinition>>,
    templates: Mutex<HashMap<Guid, Sources>>,
    /// Lowercase names of the assets that say what a surface is made of.
    materials: Mutex<HashMap<Guid, Option<String>>>,
    prefabs: Mutex<HashMap<String, Arc<PrefabSounds>>>,
    /// Lowercase paths of the prefabs by their GUID.
    paths: Mutex<Option<Arc<HashMap<Guid, String>>>>,
    shoes: Mutex<Option<Arc<BTreeMap<String, String>>>>,
    echoes: Mutex<HashMap<Guid, Option<reverb::Echo>>>,
    /// Echoes of the prefabs as JSON.
    reverbs: Mutex<HashMap<String, Arc<Vec<u8>>>>,
    ambience: Mutex<Option<Arc<Vec<u8>>>>,
    gestures: Mutex<Option<Arc<Vec<u8>>>>,
}

impl Known {
    pub(crate) fn new(install: &Path) -> Self {
        Self {
            settings: install.join(volumes::SETTINGS),
            ..Self::default()
        }
    }
}

/// The value for a key, made on first use. Two requests at once may both make it.
fn known<K, V>(map: &Mutex<HashMap<K, V>>, key: &K, make: impl FnOnce() -> Result<V>) -> Result<V>
where
    K: Clone + Eq + std::hash::Hash,
    V: Clone,
{
    let open = || map.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(value) = open().get(key) {
        return Ok(value.clone());
    }
    let value = make()?;
    open().insert(key.clone(), value.clone());
    Ok(value)
}

/// The asset that a name such as `<GUID>.<file id>` stands for.
fn named(game: &GameAssets, name: &str) -> Result<Entry> {
    let (guid, id) = name.split_once('.').ok_or(GameFilesError::Missing)?;
    let guid = parse_hex(guid).ok_or(GameFilesError::Missing)?;
    let id: i64 = id.parse().map_err(|_| GameFilesError::Missing)?;
    let entries = game.store.find(&guid)?;
    let found = entries.into_iter().find(|entry| entry.number == id);
    found.ok_or(GameFilesError::Missing)
}

/// The asset of a value, without the file id inside it.
fn asset_guid(value: Value) -> Option<Guid> {
    asset(value).map(|(guid, _)| guid)
}

impl GameAssets {
    /// The groups of the mixer with their levels and filters, and the volumes that the
    /// player chose in the game, as JSON.
    pub fn sound_mixer(&self) -> Result<Vec<u8>> {
        let mut mixer = mixer::read(self)?;
        // A game that never ran has no settings, and then the page has its own volumes.
        let settings = std::fs::read_to_string(&self.sounds.settings).unwrap_or_default();
        mixer["volumes"] = serde_json::json!(volumes::read(&settings));
        Ok(json(&mixer))
    }

    /// What a prefab, named by its lowercase path, plays and when, as JSON.
    pub fn prefab_sounds(&self, prefab: &str) -> Result<Vec<u8>> {
        let sounds = known(&self.sounds.prefabs, &prefab.to_owned(), || {
            prefab::read(self, prefab).map(Arc::new)
        })?;
        Ok(json(&*sounds))
    }

    /// The places in a prefab that echo, as JSON.
    pub fn prefab_reverb(&self, prefab: &str) -> Result<Vec<u8>> {
        let reverb = known(&self.sounds.reverbs, &prefab.to_owned(), || {
            reverb::read(self, prefab).map(|reverb| Arc::new(json(&reverb)))
        })?;
        Ok(reverb.to_vec())
    }

    /// What the world sounds like in each biome, on each ground, and at each hour, as
    /// JSON.
    pub fn sound_ambience(&self) -> Result<Vec<u8>> {
        let ambience = cached(&self.sounds.ambience, || Ok(json(&ambience::read(self)?)))?;
        Ok(ambience.to_vec())
    }

    /// What each gesture of a player sounds like and when, as JSON.
    pub fn sound_gestures(&self) -> Result<Vec<u8>> {
        let gestures = cached(&self.sounds.gestures, || Ok(json(&gestures::read(self)?)))?;
        Ok(gestures.to_vec())
    }

    /// A definition by its name in the other answers, as JSON.
    pub fn sound_definition(&self, name: &str) -> Result<Vec<u8>> {
        let guid = parse_hex(name).ok_or(GameFilesError::Missing)?;
        let definition = self.definition(&guid)?.ok_or(GameFilesError::Missing)?;
        Ok(json(&*definition))
    }

    /// A recording by the name that a definition gives, as an Ogg file.
    pub fn sound_clip(&self, name: &str) -> Result<Vec<u8>> {
        // The store gives every recording the number 0, not the id in the reference.
        let guid = name.split('.').next().and_then(parse_hex);
        let guid = guid.ok_or(GameFilesError::Missing)?;
        let entry = self.store.find_kind(&guid, Kind::Sound)?;
        clip::ogg(self, &entry.ok_or(GameFilesError::Missing)?)
    }

    /// What a movement of a player triggers, and when, as JSON. The name is the one
    /// that [`Self::player_rig`] gives.
    pub fn sound_moments(&self, name: &str) -> Result<Vec<u8>> {
        Ok(json(&moments::read(self, &named(self, name)?)?))
    }

    /// The impact and footstep effects of the game by folder, as JSON: a folder such
    /// as `footstep/boots/metal` and the paths in it.
    pub fn sound_surfaces(&self) -> Vec<u8> {
        json(&prefab::surfaces(self))
    }

    /// The kind of step that each piece of clothing gives, as JSON.
    pub fn sound_shoes(&self) -> Result<Vec<u8>> {
        let shoes = cached(&self.sounds.shoes, || prefab::shoes(self))?;
        Ok(json(&*shoes))
    }

    fn definition(&self, guid: &Guid) -> Result<MaybeDefinition> {
        known(&self.sounds.definitions, guid, || {
            definition::read(self, guid)
        })
    }

    fn paths(&self) -> Result<Arc<HashMap<Guid, String>>> {
        cached(&self.sounds.paths, || {
            let paths = self.prefabs.iter();
            Ok(paths
                .map(|(path, entry)| (entry.guid, path.clone()))
                .collect())
        })
    }
}
