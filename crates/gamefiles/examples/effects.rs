//! Check the reader of effects against an installed game.
//!
//! `cargo run --release --example effects -- <game folder> [output folder] [paths...]`
//! reads every effect of the game and prints what fails, what has no picture, and the
//! shaders in use. With paths it writes the answers for those prefabs to files
//! instead. `broken/` before a path asks for the pieces of a broken thing.

use std::collections::BTreeMap;
use std::io::Write as _;
use std::path::Path;
use std::time::Instant;

use demo_parser_gamefiles::GameAssets;
use serde_json::Value;

fn count(document: &Value, key: &str) -> usize {
    document[key].as_array().map_or(0, Vec::len)
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let mut out = std::io::stdout().lock();
    let game = GameAssets::open(Path::new(arguments.first().ok_or("no game folder")?))?;
    if let Some(folder) = arguments.get(1) {
        for path in &arguments[2..] {
            let started = Instant::now();
            let read = match path.strip_prefix("broken/") {
                Some(path) => game.debris(path),
                None => game.effect(path),
            };
            let bytes = match read {
                Ok(bytes) => bytes,
                Err(error) => {
                    writeln!(out, "FAILED {path}: {error}")?;
                    continue;
                }
            };
            writeln!(
                out,
                "{path}: {} bytes, {:?}",
                bytes.len(),
                started.elapsed()
            )?;
            let file = path.replace(['/', ' '], "_");
            std::fs::write(Path::new(folder).join(format!("{file}.json")), bytes)?;
        }
        return Ok(());
    }
    let mut paths: Vec<&str> = game
        .prefabs()
        .filter(|path| path.contains("/effects/") || path.contains("/fx/"))
        .collect();
    paths.sort_unstable();
    let (mut failed, mut systems, mut bare, mut largest) = (0, 0, 0, (0, ""));
    let mut shaders: BTreeMap<String, usize> = BTreeMap::new();
    let started = Instant::now();
    for path in &paths {
        let bytes = match game.effect(path) {
            Ok(bytes) => bytes,
            Err(error) => {
                failed += 1;
                writeln!(out, "FAILED {path}: {error}")?;
                continue;
            }
        };
        largest = largest.max((bytes.len(), path));
        let document: Value = serde_json::from_slice(&bytes)?;
        systems += count(&document, "systems");
        for look in document["looks"].as_array().into_iter().flatten() {
            let shader = look["shader"].as_str().unwrap_or("").to_owned();
            *shaders.entry(shader).or_default() += 1;
        }
        for system in document["systems"].as_array().into_iter().flatten() {
            if system["look"].is_null() && system["draw"]["mode"] != 5.0 {
                bare += 1;
            }
        }
    }
    writeln!(
        out,
        "{} effects, {failed} failed, {systems} systems, {bare} without a look, largest {largest:?}, {:?}",
        paths.len(),
        started.elapsed()
    )?;
    writeln!(out, "{shaders:#?}")?;
    Ok(())
}
