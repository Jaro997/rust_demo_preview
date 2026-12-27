//! Check everything that players need against an installed game.
//!
//! `cargo run --release --example players -- <game folder> [output folder] [names...]`
//! reads the skeleton, all items with their clothes and movements, and the character
//! of each Steam ID, and prints what fails. With names it writes those answers to
//! files instead.

use std::collections::BTreeSet;
use std::io::Write as _;
use std::path::Path;
use std::time::Instant;

use demo_parser_gamefiles::GameAssets;

fn answer(game: &GameAssets, name: &str) -> Result<Vec<u8>, Box<dyn std::error::Error>> {
    let (kind, rest) = name.split_once('/').unwrap_or((name, ""));
    Ok(match kind {
        "rig" => game.player_rig(),
        "look" => game.player_look(rest.parse()?, None, None),
        "item" => game.player_item(rest),
        "part" => game.player_part(rest),
        "clip" => game.player_clip(rest),
        _ => return Err("unknown kind".into()),
    }?)
}

/// Every text in a JSON value that satisfies a test.
fn texts(value: &serde_json::Value, wanted: fn(&str) -> bool, out: &mut BTreeSet<String>) {
    match value {
        serde_json::Value::String(text) if wanted(text) => drop(out.insert(text.clone())),
        serde_json::Value::Array(items) => items.iter().for_each(|item| texts(item, wanted, out)),
        serde_json::Value::Object(items) => {
            items.values().for_each(|item| texts(item, wanted, out));
        }
        _ => {}
    }
}

fn is_clip(text: &str) -> bool {
    text.len() > 33 && text.as_bytes()[32] == b'.' && !text.contains('/')
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let mut out = std::io::stdout().lock();
    let started = Instant::now();
    let game = GameAssets::open(Path::new(arguments.first().ok_or("no game folder")?))?;
    writeln!(out, "open {:?}", started.elapsed())?;
    if let Some(folder) = arguments.get(1) {
        for name in &arguments[2..] {
            let started = Instant::now();
            let bytes = answer(&game, name)?;
            writeln!(
                out,
                "{name}: {} bytes, {:?}",
                bytes.len(),
                started.elapsed()
            )?;
            let file = name.replace(['/', ' ', '#'], "_");
            std::fs::write(Path::new(folder).join(file), bytes)?;
        }
        return Ok(());
    }
    let mut names = BTreeSet::new();
    let mut clips = BTreeSet::new();
    let (mut worn, mut held) = (0, 0);
    let mut failed = Vec::new();
    let mut try_one = |name: &str| match answer(&game, name) {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null),
        Err(error) => {
            failed.push(format!("{name}: {error}"));
            serde_json::Value::Null
        }
    };
    texts(&try_one("rig"), is_clip, &mut clips);
    let started = Instant::now();
    for item in game.player_items()? {
        let value = try_one(&format!("item/{item}"));
        if value["wear"].is_object() {
            worn += 1;
            for key in ["male", "female"] {
                names.extend(
                    value["wear"][key]
                        .as_str()
                        .map(|part| format!("part/{part}")),
                );
            }
        }
        if value["held"].is_object() {
            held += 1;
            texts(&value["held"]["clips"], is_clip, &mut clips);
        }
    }
    writeln!(
        out,
        "{worn} worn and {held} held items, {:?}",
        started.elapsed()
    )?;
    for id in 0..200_u64 {
        let value = try_one(&format!("look/{}", 76_561_198_000_000_000 + id * 7919));
        let mut parts = BTreeSet::new();
        texts(&value["body"], |_| true, &mut parts);
        for hair in value["hair"].as_array().into_iter().flatten() {
            parts.extend(hair["part"].as_str().map(str::to_owned));
        }
        names.extend(parts.into_iter().map(|part| format!("part/{part}")));
    }
    for line in failed {
        writeln!(out, "{line}")?;
    }
    names.extend(clips.iter().map(|clip| format!("clip/{clip}")));
    writeln!(out, "{} files", names.len())?;
    let started = Instant::now();
    let mut bytes = 0;
    for name in &names {
        match answer(&game, name) {
            Ok(data) => bytes += data.len(),
            Err(error) => writeln!(out, "{name}: {error}")?,
        }
    }
    writeln!(out, "{bytes} bytes, {:?}", started.elapsed())?;
    Ok(())
}
