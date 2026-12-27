//! Models and textures straight from an installed game.
//!
//! Nothing is copied to disk: the game files are read when the viewer asks. An
//! update of the game replaces them, so every answer is checked against the state
//! of the files afterwards, and the files are opened again when they changed.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use demo_parser_gamefiles::{Appearance, GameAssets, GameFilesError, Model};

use crate::describe;
use crate::pins::GRADES;
use crate::viewer::{local_catalog, path_id};

/// Before the number of a prefab whose pieces are wanted.
const BROKEN: &str = "broken/";
/// Times that a request starts over because the game files changed meanwhile.
const ATTEMPTS: usize = 3;
/// Most threads that check prefabs for the catalog.
const MAX_THREADS: usize = 8;
/// Most prefabs whose sounds one request gives.
const MAX_SOUNDS: usize = 64;
const JSON: &str = "application/json";

/// The models of one state of a game install.
pub struct LocalModels {
    game: GameAssets,
    /// Empty until the first request, which holds the lock while it works.
    catalog: Mutex<Option<Vec<u8>>>,
    /// Lowercase prefab paths by the number that maps and demos use.
    numbers: HashMap<u32, String>,
}

impl LocalModels {
    /// Open the asset store in a game folder.
    pub fn open(root: &Path) -> Result<Self, GameFilesError> {
        let game = GameAssets::open(root)?;
        Ok(Self {
            numbers: game
                .prefabs()
                .map(|path| (path_id(path), path.to_owned()))
                .collect(),
            game,
            catalog: Mutex::default(),
        })
    }

    /// Number of prefabs in the store.
    pub fn prefab_count(&self) -> usize {
        self.game.prefabs().count()
    }

    /// Which of these prefabs have something to show. One that cannot be read
    /// counts, so that its error shows up later.
    fn draws(&self, prefabs: &[String]) -> Vec<bool> {
        let threads = std::thread::available_parallelism()
            .map_or(1, usize::from)
            .min(MAX_THREADS);
        let share = prefabs.len().div_ceil(threads).max(1);
        let check = |prefab: &String| self.game.draws(prefab).unwrap_or(true);
        std::thread::scope(|scope| {
            let workers: Vec<_> = prefabs
                .chunks(share)
                .map(|part| {
                    let worker = scope.spawn(move || part.iter().map(check).collect());
                    (part.len(), worker)
                })
                .collect();
            workers
                .into_iter()
                .flat_map(|(count, worker)| worker.join().unwrap_or_else(|_| vec![true; count]))
                .collect()
        })
    }
}

impl LocalModels {
    /// One JSON object with what `read` gives for each prefab by the name in the
    /// request, or `null` for one that has nothing.
    fn of_prefabs(
        &self,
        names: &str,
        read: impl Fn(&GameAssets, &str) -> Result<Vec<u8>, GameFilesError>,
    ) -> Result<Vec<u8>, GameFilesError> {
        let mut answer = b"{".to_vec();
        for name in names.split('|').take(MAX_SOUNDS) {
            let path = if let Some(id) = name.strip_prefix('#') {
                id.parse()
                    .ok()
                    .and_then(|id| self.numbers.get(&id))
                    .cloned()
            } else if let Some(item) = name.strip_prefix('@') {
                self.game.item_prefab(item)
            } else {
                Some(name.to_owned())
            };
            let found = path
                .ok_or(GameFilesError::Missing)
                .and_then(|path| read(&self.game, &path));
            let found = match found {
                Err(error @ GameFilesError::Io { .. }) => return Err(error),
                // One damaged prefab does not silence the others.
                Err(_) => b"null".to_vec(),
                Ok(found) => found,
            };
            if answer.len() > 1 {
                answer.push(b',');
            }
            answer.extend(serde_json::Value::from(name).to_string().bytes());
            answer.push(b':');
            answer.extend(found);
        }
        answer.push(b'}');
        Ok(answer)
    }
}

/// Why a local model or texture is not available.
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum LocalError {
    /// No game folder is set, or it has no asset store.
    #[error("no game files are in use")]
    Off,
    /// The game files do not have it, or it draws nothing.
    #[error("{0}")]
    Absent(GameFilesError),
    /// The game files could not be read.
    #[error("{0}")]
    Failed(String),
}

impl From<GameFilesError> for LocalError {
    fn from(error: GameFilesError) -> Self {
        match error {
            GameFilesError::Missing | GameFilesError::Empty => Self::Absent(error),
            error => Self::Failed(describe(&error)),
        }
    }
}

#[derive(Default)]
struct State {
    root: Option<PathBuf>,
    open: Option<Arc<LocalModels>>,
}

/// The game folder that supplies models, opened on first use.
///
/// Requests run side by side: the lock is only held while the store opens.
#[derive(Default)]
pub struct LocalSource {
    state: Mutex<State>,
}

impl LocalSource {
    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Use another game folder, or none.
    pub fn set_root(&self, root: Option<PathBuf>) {
        let mut state = self.state();
        if state.root != root {
            *state = State { root, open: None };
        }
    }

    /// Close the game files. The next request opens them again.
    pub fn close(&self) {
        self.state().open = None;
    }

    fn models(&self) -> Result<Arc<LocalModels>, LocalError> {
        let mut state = self.state();
        if let Some(models) = &state.open {
            return Ok(Arc::clone(models));
        }
        let root = state.root.as_deref().ok_or(LocalError::Off)?;
        let models = Arc::new(LocalModels::open(root)?);
        state.open = Some(Arc::clone(&models));
        Ok(models)
    }

    /// Run a request, again when the game was updated in the middle of it.
    fn ask<T>(
        &self,
        request: impl Fn(&LocalModels) -> Result<T, LocalError>,
    ) -> Result<T, LocalError> {
        for _ in 0..ATTEMPTS {
            let models = self.models()?;
            let answer = request(&models);
            if models.game.is_current() {
                return answer;
            }
            let mut state = self.state();
            if state
                .open
                .as_ref()
                .is_some_and(|open| Arc::ptr_eq(open, &models))
            {
                state.open = None;
            }
        }
        Err(LocalError::Failed(
            "the game files are being updated".to_owned(),
        ))
    }

    /// Catalog JSON of the local models.
    pub fn catalog(&self) -> Result<Vec<u8>, LocalError> {
        self.ask(|models| {
            let mut known = models
                .catalog
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            if let Some(catalog) = &*known {
                return Ok(catalog.clone());
            }
            let draws = |prefabs: &[String]| models.draws(prefabs);
            let catalog = local_catalog(models.game.prefabs(), models.game.stamp(), draws)
                .map_err(|error| LocalError::Failed(describe(&error)))?;
            Ok(known.insert(catalog).clone())
        })
    }

    /// A model by its prefab path without the extension, without the detail levels
    /// finer than number `finest`. A name out of a scene that starts with `~` stands
    /// for itself, and one with `~` after the path for a variant of the model.
    pub fn model(&self, name: &str, finest: usize) -> Result<Model, LocalError> {
        let prefab = match name.split_once('~') {
            Some(("", _)) => name.to_owned(),
            Some((path, variant)) => format!("{path}.prefab~{variant}"),
            None => format!("{name}.prefab"),
        };
        self.ask(|models| Ok(models.game.model(&prefab, finest)?))
    }

    /// How the door in the prefab with this path, without the extension, moves, and where
    /// other entities hang on it, as JSON.
    pub fn motion(&self, name: &str) -> Result<Vec<u8>, LocalError> {
        self.ask(|models| Ok(models.game.motion(&format!("{name}.prefab"))?))
    }

    /// What stands where in the prefab with this number: the scene file of
    /// `docs/game-files.md`.
    pub fn scene(&self, prefab_id: u32) -> Result<Vec<u8>, LocalError> {
        self.ask(|models| {
            let path = models.numbers.get(&prefab_id);
            let path = path.ok_or(GameFilesError::Missing)?;
            Ok(models.game.scene(path)?.bytes)
        })
    }

    /// The materials that a skin replaces and their new looks, as JSON.
    pub fn skin(&self, id: u64) -> Result<Vec<u8>, LocalError> {
        self.ask(|models| Ok(models.game.skin(id)?.json))
    }

    /// A texture by the name that a model or a skin gives, without mips above `limit` pixels.
    pub fn texture(&self, name: &str, limit: u32) -> Result<Vec<u8>, LocalError> {
        self.ask(|models| Ok(models.game.texture(name, limit)?))
    }

    /// Something that players need: `rig`, `look/<Steam ID>`, `item/<short name>`,
    /// `part/<prefab path>`, `clip/<name>`, `view/<short name>` with `view-part/` and
    /// `view-clip/` for the first person, or `attachment/<entity path>`. The appearance
    /// that a player has chosen changes only their look.
    pub fn player(
        &self,
        name: &str,
        chosen: Option<Appearance>,
        underwear: Option<u32>,
    ) -> Result<Vec<u8>, LocalError> {
        let (kind, name) = name.split_once('/').unwrap_or((name, ""));
        self.ask(|models| {
            let game = &models.game;
            Ok(match kind {
                "rig" => game.player_rig(),
                "look" => match name.parse() {
                    Ok(id) => game.player_look(id, chosen, underwear),
                    Err(_) => Err(GameFilesError::Missing),
                },
                "item" => game.player_item(name),
                "part" => game.player_part(name),
                "clip" => game.player_clip(name),
                "view" => game.player_view(name),
                "view-part" => game.player_view_part(name),
                "view-clip" => game.player_view_clip(name),
                "attachment" => game.player_attachment(name),
                _ => Err(GameFilesError::Missing),
            }?)
        })
    }

    /// Something that sounds need: `mixer`, `surfaces`, `shoes`, `ambience`,
    /// `gestures`, `prefabs/<paths>`, `reverb/<paths>`, `definition/<name>`,
    /// `clip/<name>`, or `moments/<movement>`. Several paths stand between `|`,
    /// `#<number>` stands for the prefab with this number, and `@<short name>` for an
    /// item. Gives the media type of the answer as well.
    pub fn sound(&self, name: &str) -> Result<(&'static str, Vec<u8>), LocalError> {
        let (kind, name) = name.split_once('/').unwrap_or((name, ""));
        self.ask(|models| {
            let game = &models.game;
            let json = match kind {
                "mixer" => game.sound_mixer(),
                "surfaces" => Ok(game.sound_surfaces()),
                "shoes" => game.sound_shoes(),
                "ambience" => game.sound_ambience(),
                "gestures" => game.sound_gestures(),
                "prefabs" => models.of_prefabs(name, GameAssets::prefab_sounds),
                "reverb" => models.of_prefabs(name, GameAssets::prefab_reverb),
                "definition" => game.sound_definition(name),
                "clip" => return Ok(("audio/ogg", game.sound_clip(name)?)),
                "moments" => game.sound_moments(name),
                _ => Err(GameFilesError::Missing),
            }?;
            Ok((JSON, json))
        })
    }

    /// The particles, lights, trails, and marks of a prefab as JSON, by its number or by
    /// its lowercase path. `broken/<number>` gives the pieces of a broken entity, and
    /// `broken/<number>.<grade>` those of a part of a building.
    pub fn effect(&self, name: &str) -> Result<Vec<u8>, LocalError> {
        self.ask(|models| {
            if let Some(name) = name.strip_prefix(BROKEN) {
                let (id, grade) = name.split_once('.').unwrap_or((name, ""));
                let path = id.parse().ok().and_then(|id| models.numbers.get(&id));
                let path = path.ok_or(GameFilesError::Missing)?;
                return Ok(models.game.debris(&of_grade(path, grade))?);
            }
            let path = match name.parse() {
                Ok(id) => models.numbers.get(&id).map(String::as_str),
                Err(_) => Some(name),
            };
            Ok(models.game.effect(path.ok_or(GameFilesError::Missing)?)?)
        })
    }

    /// A texture of the ground by its fixed name, without mips above `limit` pixels.
    pub fn ground(&self, name: &str, limit: u32) -> Result<Vec<u8>, LocalError> {
        self.ask(|models| Ok(models.game.ground(name, limit)?))
    }
}

/// The prefab of a part of a building in one material. The entity itself has no mesh.
fn of_grade(path: &str, grade: &str) -> String {
    let known = GRADES
        .iter()
        .find(|(number, _)| number.to_string() == grade);
    match (known, path.strip_suffix(".prefab")) {
        (Some((_, material)), Some(part)) => format!("{part}.{material}.prefab"),
        _ => path.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_part_of_a_building_breaks_in_its_material() {
        let wall = "assets/prefabs/building core/wall/wall.prefab";
        assert_eq!(
            of_grade(wall, "2"),
            "assets/prefabs/building core/wall/wall.stone.prefab"
        );
        assert_eq!(of_grade(wall, ""), wall);
        assert_eq!(of_grade(wall, "77"), wall);
    }

    #[test]
    fn a_source_without_a_store_answers_with_an_error() {
        let source = LocalSource::default();
        assert!(matches!(source.catalog(), Err(LocalError::Off)));
        assert!(matches!(source.ground("layers", 1), Err(LocalError::Off)));
        assert!(matches!(source.sound("mixer"), Err(LocalError::Off)));
        let dir = tempfile::tempdir().expect("tempdir");
        source.set_root(Some(dir.path().to_path_buf()));
        let error = source.model("a", 0).expect_err("no store");
        assert!(matches!(error, LocalError::Failed(_)), "{error}");
        assert!(error.to_string().contains("no asset store"), "{error}");
    }
}
