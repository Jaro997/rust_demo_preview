//! Requests of the viewer page for models from an installed game.
//!
//! - `/local/catalog.json`: the models that the game has, or 404 without a game
//! - `/local/model/<prefab path without .prefab>?level=<number>`
//!   or `/local/model/<prefab path>~<variant>`: the same with its door open, for example
//! - `/local/motion/<prefab path without .prefab>`: how its door moves, and where a lock hangs
//! - `/local/scene/<prefab id>`: the models that a prefab consists of
//! - `/local/skin/<skin id>`: the materials that a skin replaces and their new looks
//! - `/local/texture/<name from a model or a skin>?limit=<pixels>`
//! - `/local/ground/<name in the list of ground.rs>?limit=<pixels>`
//! - `/local/player/rig`, `look/<Steam ID>`, `item/<short name>`, `part/<prefab path>`,
//!   and `clip/<name>`: what the page needs to draw players
//! - `/local/player/view/<short name>`, `view-part/<short name>/<part>`,
//!   `view-clip/<short name>/<clip>`, and `attachment/<entity path>`: the first person
//! - `/local/sound/mixer`, `surfaces`, `shoes`, `ambience`, `gestures`,
//!   `prefabs/<prefab path>|<...>`, `reverb/<prefab path>|<...>`, `definition/<name>`, `clip/<name>`, and
//!   `moments/<movement>`: what the page needs to play sounds
//! - `/local/effect/<prefab id or path>`: the particles, lights, and marks of a prefab
//!
//! Every answer is made on the spot from the game files, each on its own
//! connection thread, so a large model does not hold up others. The page mostly asks
//! through [`super::stream`] instead, which needs one connection for all files. `no-store` keeps
//! the browser from writing game files to its disk cache.

use demo_parser_assets::{Appearance, LocalError, LocalSource};

use super::api::parameter;
use super::connections::Connection;
use super::http::{Method, Outcome, Request, write_head};

/// Path prefix of every request for local models.
pub(super) const PREFIX: &str = "/local/";

const MODEL: &str = "model/";
const MOTION: &str = "motion/";
const SCENE: &str = "scene/";
const SKIN: &str = "skin/";
const TEXTURE: &str = "texture/";
const GROUND: &str = "ground/";
const PLAYER: &str = "player/";
const SOUND: &str = "sound/";
const EFFECT: &str = "effect/";
const BINARY: &str = "application/octet-stream";
/// Texture side when the page names no limit.
const DEFAULT_TEXTURE_LIMIT: u32 = 512;

/// Answer one GET or HEAD request.
pub(super) fn respond(connection: &Connection, request: &Request, source: &LocalSource) -> Outcome {
    let (status, mime, body) = answer(&request.target[PREFIX.len()..], source);
    let headers = [("Content-Type", mime), ("Cache-Control", "no-store")];
    let sent = write_head(connection, status, &headers, Some(body.len() as u64));
    let sent = sent.and_then(|()| match request.method {
        Method::Head => Ok(()),
        _ => connection.write_all(&body),
    });
    Outcome {
        status,
        complete: sent.is_ok(),
    }
}

/// Status, media type, and body for a path below [`PREFIX`].
pub(super) fn answer(target: &str, source: &LocalSource) -> (u16, &'static str, Vec<u8>) {
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    let number = |name| parameter(query, name).and_then(|value| value.parse::<u32>().ok());
    let path = percent_encoding::percent_decode_str(path).decode_utf8_lossy();
    let answer = if path == "catalog.json" {
        source.catalog().map(|json| ("application/json", json))
    } else if let Some(name) = path.strip_prefix(MODEL) {
        let level = number("level").and_then(|level| usize::try_from(level).ok());
        source
            .model(name, level.unwrap_or(0))
            .map(|model| (BINARY, model.bytes))
    } else if let Some(name) = path.strip_prefix(MOTION) {
        source.motion(name).map(|json| ("application/json", json))
    } else if let Some(id) = path.strip_prefix(SCENE).and_then(|id| id.parse().ok()) {
        source.scene(id).map(|scene| (BINARY, scene))
    } else if let Some(id) = path.strip_prefix(SKIN).and_then(|id| id.parse().ok()) {
        source.skin(id).map(|json| ("application/json", json))
    } else if let Some(name) = path.strip_prefix(TEXTURE) {
        source
            .texture(name, number("limit").unwrap_or(DEFAULT_TEXTURE_LIMIT))
            .map(|texture| (BINARY, texture))
    } else if let Some(name) = path.strip_prefix(GROUND) {
        source
            .ground(name, number("limit").unwrap_or(DEFAULT_TEXTURE_LIMIT))
            .map(|texture| (BINARY, texture))
    } else if let Some(name) = path.strip_prefix(PLAYER) {
        let chosen = parameter(query, "packed").and_then(|value| value.parse().ok());
        let chosen = chosen.map(|packed| Appearance {
            packed,
            extra: number("extra").unwrap_or(0),
        });
        source
            .player(name, chosen, number("underwear"))
            .map(|data| (BINARY, data))
    } else if let Some(name) = path.strip_prefix(SOUND) {
        source.sound(name)
    } else if let Some(name) = path.strip_prefix(EFFECT) {
        source.effect(name).map(|json| ("application/json", json))
    } else {
        Err(LocalError::Off)
    };
    match answer {
        Ok((mime, body)) => (200, mime, body),
        Err(error) => {
            let status = match error {
                LocalError::Failed(_) => 500,
                _ => 404,
            };
            (
                status,
                "text/plain; charset=utf-8",
                error.to_string().into(),
            )
        }
    }
}
