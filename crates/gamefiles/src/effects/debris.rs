//! The pieces into which a thing breaks.
//!
//! A script beside the mesh names a file with the pieces. The parts of a building
//! have theirs in the prefab of a variant, such as the full wall.

use super::system::parts;
use super::{Body, Reading};
use crate::GameAssets;
use crate::error::Result;
use crate::graph::{Graph, Value};
use crate::matrix::{Matrix, multiply};
use crate::people::reference;
use crate::scene::{Placement, renderers};
use crate::store::{Guid, Kind};

/// Deepest chain of prefabs that is followed.
const MAX_DEPTH: usize = 2;
/// Most variants that are searched.
const MAX_VARIANTS: usize = 24;
/// Most pieces of one thing.
const MAX_PIECES: usize = 64;

/// A file with pieces and the place of the mesh that they replace.
struct Source {
    pieces: Guid,
    place: Matrix,
}

fn sources(game: &GameAssets, data: &[u8], depth: usize) -> Result<Vec<Source>> {
    let graph = Graph::parse(data)?;
    let mut placement = Placement::new(&graph);
    let mut found: Vec<Source> = Vec::new();
    let mut variants = Vec::new();
    for script in (0..graph.len()).filter(|object| graph.class(*object) == "MonoBehaviour") {
        let Some(owner) = graph.owner(script) else {
            continue;
        };
        if let Value::Asset((pieces, _)) = graph.field(script, "gibSource") {
            let (place, active) = placement.of(owner);
            // Every detail level can name the same pieces.
            if active && found.iter().all(|known| known.pieces != pieces) {
                found.push(Source { pieces, place });
            }
        } else if let Some(guid) = reference(&graph, graph.field(script, "prefab")) {
            let extra = !graph.switch(script, "IsImportant");
            variants.push((extra, guid, placement.of(owner).0));
        }
    }
    // The main variants come first. A part with a corner or a bend breaks like the
    // straight one.
    variants.sort_by_key(|(extra, ..)| *extra);
    for (_, guid, place) in variants.iter().take(MAX_VARIANTS) {
        if depth == 0 || !found.is_empty() {
            break;
        }
        let Some(entry) = game.store.find_kind(guid, Kind::Prefab)? else {
            continue;
        };
        found = sources(game, &game.store.read(&entry)?, depth - 1)?;
        for source in &mut found {
            source.place = multiply(place, &source.place);
        }
    }
    Ok(found)
}

/// The pieces of a prefab, with their looks and meshes in `reading`.
pub(super) fn read(reading: &mut Reading<'_, '_, '_>, data: &[u8]) -> Result<Vec<Body>> {
    let game = reading.game;
    let mut bodies = Vec::new();
    for Source { pieces, place } in sources(game, data, MAX_DEPTH)? {
        let Some(entry) = game.store.find_kind(&pieces, Kind::Model)? else {
            continue;
        };
        let file = game.store.read(&entry)?;
        for piece in renderers(&Graph::parse(&file)?) {
            let material = piece.materials.first().copied().flatten();
            let Some(look) = reading.look(material.map(|guid| (guid, 0)))? else {
                continue;
            };
            let Some(mesh) = reading.solid(Some(piece.mesh))? else {
                continue;
            };
            let (position, axes, scale) = parts(&multiply(&place, &piece.transform));
            bodies.push(Body {
                path: piece.name,
                look: Some(look),
                mesh,
                position,
                axes,
                scale,
            });
            if bodies.len() == MAX_PIECES {
                return Ok(bodies);
            }
        }
    }
    Ok(bodies)
}
