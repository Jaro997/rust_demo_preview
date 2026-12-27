//! Reads skins and prints one line for each:
//! `skins <install folder> <file with one skin number per line> [texture limit]`.
//!
//! With a texture limit it also reads every texture of the skins.

use std::io::Write as _;
use std::path::Path;
use std::time::Instant;

use demo_parser_gamefiles::GameAssets;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut arguments = std::env::args().skip(1);
    let install = arguments.next().ok_or("name the install folder")?;
    let list = std::fs::read_to_string(arguments.next().ok_or("name the list")?)?;
    let limit: Option<u32> = arguments.next().map(|text| text.parse()).transpose()?;
    let mut out = std::io::stdout().lock();
    let game = GameAssets::open(Path::new(&install))?;
    writeln!(out, "# skin\tresult\tms\titem\tmaterials\ttextures\tbytes")?;
    for id in list.lines() {
        let start = Instant::now();
        let skin = match game.skin(id.trim().parse()?) {
            Ok(skin) => skin,
            Err(error) => {
                writeln!(out, "{id}\t{error}")?;
                continue;
            }
        };
        let mut bytes = 0;
        for texture in skin.textures.iter().filter(|_| limit.is_some()) {
            match game.texture(texture, limit.unwrap_or_default()) {
                Ok(data) => bytes += data.len(),
                Err(error) => writeln!(out, "{id}\ttexture {texture}: {error}")?,
            }
        }
        writeln!(
            out,
            "{id}\tok\t{:.1}\t{}\t{}\t{}\t{bytes}",
            start.elapsed().as_secs_f64() * 1000.0,
            skin.item,
            skin.materials.len(),
            skin.textures.len(),
        )?;
        if std::env::var_os("SKIN_JSON").is_some() {
            writeln!(out, "{}", String::from_utf8_lossy(&skin.json))?;
        }
    }
    Ok(())
}
