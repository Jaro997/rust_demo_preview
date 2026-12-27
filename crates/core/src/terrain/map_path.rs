//! Roads, rails, rivers, and power lines of a `.map` file.
//!
//! The world message holds each one as a list of points. The map stays usable
//! without them, so a path that cannot be read is left out instead of failing
//! the whole map. See `docs/map-format.md` ("Paths").

use super::map_file::MapError;
use crate::limits::{MAX_GROUND_NODES, MAX_GROUND_PATHS, MAX_WORLD_SIZE};
use crate::wire::{WireReader, WireType};

/// Wire work budget for one path message. A node takes seven reads.
const PATH_WORK_BUDGET: u32 = 2_000_000;
/// Largest accepted width in metres.
const MAX_WIDTH: f32 = 1_000.0;
/// Fewest nodes that can close a ring.
const MIN_RING_NODES: usize = 4;
/// Largest distance between the ends of a ring, in steps between two nodes.
const RING_GAP: f32 = 1.5;

/// What a path is. The value is the stored code of the ground part.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub(crate) enum PathKind {
    /// Paved road, gravel road, or trail.
    Road = 0,
    /// Rail line.
    Rail = 1,
    /// River bed.
    River = 2,
    /// Power line.
    Powerline = 3,
}

/// Path names start with the kind, for example `Road 12`.
const NAMES: [(&str, PathKind); 4] = [
    ("road", PathKind::Road),
    ("rail", PathKind::Rail),
    ("river", PathKind::River),
    ("powerline", PathKind::Powerline),
];
/// Topology bits that a path paints, for a path with another name.
const TOPOLOGY: [(u32, PathKind); 3] = [
    (1 << 11, PathKind::Road),
    (1 << 19, PathKind::Rail),
    (1 << 14, PathKind::River),
];

/// One path in native metres.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct MapPath {
    pub(crate) kind: PathKind,
    /// Metres from edge to edge; zero for power lines.
    pub(crate) width: f32,
    /// Order of size: 0 is the ring road, 1 a side road, 2 a trail.
    pub(crate) tier: u8,
    /// The last node lies next to the first one.
    pub(crate) closed: bool,
    pub(crate) nodes: Vec<[f32; 3]>,
}

/// Paths of a map, within the limits of the ground part.
#[derive(Debug, Clone, Default)]
pub(crate) struct MapPaths {
    pub(crate) paths: Vec<MapPath>,
    nodes: usize,
    /// Number of paths that were left out, because they are damaged or too many.
    pub(crate) dropped: usize,
}

impl MapPaths {
    /// Add the path in one `PathData` message.
    pub(super) fn read(&mut self, message: &[u8]) {
        match read_path(message, MAX_GROUND_NODES - self.nodes) {
            Ok(Some(path)) if self.paths.len() < MAX_GROUND_PATHS => {
                self.nodes += path.nodes.len();
                self.paths.push(path);
            }
            Ok(None) => {}
            Ok(Some(_)) | Err(_) => self.dropped += 1,
        }
    }
}

/// Kind of a path from its name, or from the topology that it paints.
fn path_kind(name: &str, topology: u32) -> Option<PathKind> {
    let word = name.split_whitespace().next().unwrap_or_default();
    let named = NAMES
        .iter()
        .find(|(known, _)| word.eq_ignore_ascii_case(known))
        .map(|(_, kind)| *kind);
    named.or_else(|| {
        TOPOLOGY
            .iter()
            .find(|(bits, _)| topology & bits != 0)
            .map(|(_, kind)| *kind)
    })
}

/// True when the ends of a line meet. The file has a flag for its first node
/// that looks like this one, but it is also set on lines with far ends.
fn is_closed(nodes: &[[f32; 3]]) -> bool {
    let distance = |a: &[f32; 3], b: &[f32; 3]| {
        let [x, y, z] = [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
        x.hypot(y).hypot(z)
    };
    match nodes {
        [first, second, .., last] if nodes.len() >= MIN_RING_NODES => {
            distance(first, last) <= distance(first, second) * RING_GAP
        }
        _ => false,
    }
}

/// Read one path, or `None` for a kind that nothing draws.
fn read_path(message: &[u8], max_nodes: usize) -> Result<Option<MapPath>, MapError> {
    let mut fields = WireReader::new(message).with_max_work(PATH_WORK_BUDGET);
    let (mut name, mut topology, mut width, mut tier) = ("", 0, 0.0, 0);
    let mut nodes = Vec::new();
    while let Some(field) = fields.read_key()? {
        match field {
            (1, WireType::LengthDelimited) => name = fields.read_str_ref()?,
            (5, WireType::Fixed32) => width = fields.read_float32()?,
            (14, WireType::Varint) => topology = fields.read_uint32()?,
            (15, WireType::LengthDelimited) => {
                if nodes.len() == max_nodes {
                    return Err(MapError::Limit {
                        what: "path node count",
                        value: nodes.len() as u64 + 1,
                        limit: MAX_GROUND_NODES as u64,
                    });
                }
                nodes.push(read_node(&mut fields)?);
            }
            (16, WireType::Varint) => tier = fields.read_uint32()?,
            (1 | 5 | 14 | 15 | 16, _) => return Err(MapError::Format("mistyped path field")),
            (_, wire) => fields.skip(wire)?,
        }
    }
    let Some(kind) = path_kind(name, topology) else {
        return Ok(None);
    };
    if nodes.len() < 2 || !(0.0..=MAX_WIDTH).contains(&width) {
        return Err(MapError::Format("path without a line or with a bad width"));
    }
    Ok(Some(MapPath {
        kind,
        width,
        tier: u8::try_from(tier).unwrap_or(u8::MAX),
        closed: is_closed(&nodes),
        nodes,
    }))
}

/// Read one node. The game leaves out a zero axis, so a missing axis is zero.
fn read_node(path: &mut WireReader<'_>) -> Result<[f32; 3], MapError> {
    #[expect(
        clippy::cast_precision_loss,
        reason = "the largest world size is below 2^23"
    )]
    const FARTHEST: f32 = MAX_WORLD_SIZE as f32;
    let mut child = path.submessage(false)?;
    let mut node = [0.0; 3];
    while let Some(field) = child.read_key()? {
        let axis = match field {
            (1, WireType::Fixed32) => 0,
            (2, WireType::Fixed32) => 1,
            (3, WireType::Fixed32) => 2,
            _ => return Err(MapError::Format("invalid path node")),
        };
        let value = child.read_float32()?;
        if value.abs() > FARTHEST {
            return Err(MapError::Format("path node outside the world"));
        }
        node[axis] = value;
    }
    Ok(node)
}

#[cfg(test)]
mod tests;
