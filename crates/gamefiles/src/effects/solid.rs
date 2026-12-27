//! Meshes that fly as particles: splinters, stones, and pieces of metal.

use serde::Serialize;

use super::curve::round;
use crate::GameAssets;
use crate::error::{GameFilesError, Result};
use crate::graph::AssetRef;
use crate::mesh::{HEADER_BYTES, Header, Mesh, Primitive, Semantic};
use crate::store::Kind;

/// Most corners of such a mesh.
const MAX_CORNERS: usize = 30_000;

/// A small mesh in the axes of the game.
#[derive(Debug, Clone, PartialEq, Default, Serialize)]
pub(super) struct Solid {
    positions: Vec<f64>,
    normals: Vec<f64>,
    uvs: Vec<f64>,
    corners: Vec<u32>,
}

impl Solid {
    fn add(&mut self, position: [f64; 3], normal: [f64; 3], uv: [f64; 2]) {
        self.positions.extend(position.map(round));
        self.normals.extend(normal.map(round));
        self.uvs.extend(uv.map(round));
    }
}

/// A mesh, or `None` when the game does not have it.
pub(super) fn read(game: &GameAssets, (guid, file_id): AssetRef) -> Result<Option<Solid>> {
    let mut solid = Solid::default();
    if Primitive::is_builtin(&guid) {
        let Some(shape) = Primitive::builtin(file_id) else {
            return Ok(None);
        };
        for ((position, normal), uv) in shape.positions.iter().zip(&shape.normals).zip(&shape.uvs) {
            solid.add(*position, *normal, uv.map(f64::from));
        }
        solid.corners = shape.corners;
        return Ok(Some(solid));
    }
    let store = &game.store;
    for entry in store.find(&guid)? {
        if entry.kind != Some(Kind::Mesh) {
            continue;
        }
        let header = Header::parse(&store.read_part(&entry, 0, HEADER_BYTES)?)?;
        if header.file_id != file_id || header.generated {
            continue;
        }
        let mesh = Mesh::parse(store.read(&entry)?)?;
        for submesh in 0..mesh.submeshes() {
            mesh.corners(submesh, &mut solid.corners)?;
        }
        if solid.corners.len() > MAX_CORNERS {
            return Err(GameFilesError::TooLarge("the mesh of a particle"));
        }
        let vertices = mesh.header.vertices;
        let known = |corner: &u32| usize::try_from(*corner).is_ok_and(|corner| corner < vertices);
        if !solid.corners.iter().all(known) {
            return Err(GameFilesError::Damaged("the triangles of a mesh"));
        }
        let Some(positions) = mesh.stream(Semantic::Position) else {
            return Ok(None);
        };
        let (normals, uvs) = (mesh.stream(Semantic::Normal), mesh.stream(Semantic::Uv0));
        for vertex in 0..vertices {
            let [x, y, z, _] = mesh.read(positions, vertex).map(f64::from);
            let position = [x, y, z];
            let normal = normals.map_or([0.0, 1.0, 0.0], |own| mesh.direction(own, vertex));
            let uv = uvs.map_or([0.0; 4], |own| mesh.read(own, vertex));
            let uv = [uv[0], uv[1]].map(f64::from);
            solid.add(position, normal, uv);
        }
        return Ok(Some(solid));
    }
    Ok(None)
}
