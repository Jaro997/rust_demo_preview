//! Ground part of a terrain: what the viewer needs to draw the ground itself.
//!
//! The painted surface shows a map from far above. This part keeps the data
//! behind the paint: finer heights, the weights of the eight ground materials,
//! the biomes, the water surface, and the paths. `docs/map-format.md`
//! ("Ground part") describes the bytes. The reader is
//! `demo_viewer/src/replay/ground.ts`.

mod water;

use rayon::prelude::*;

use self::water::{WaterSource, water_grid};
use super::map_path::MapPath;
use super::surface::{ChannelGrid, Taps, mix};
use super::{HEIGHT_OFFSET, HEIGHT_SCALE};
use crate::limits::{
    MAX_GROUND_BIOME_SIDE, MAX_GROUND_HEIGHT_SIDE, MAX_GROUND_NODES, MAX_GROUND_PATHS,
    MAX_GROUND_SPLAT_SIDE, MAX_GROUND_WATER_SIDE, MAX_WORLD_SIZE,
};

/// First bytes of the part.
const MAGIC: [u8; 4] = *b"RDPG";
/// Version of the layout.
const VERSION: u32 = 1;
/// Bytes before the first grid.
const HEADER_BYTES: usize = 56;
/// Bytes of one path record and of one node.
const PATH_BYTES: usize = 12;
const NODE_BYTES: usize = 12;

const SPLAT_CHANNELS: usize = 8;
const BIOME_CHANNELS: usize = 5;
/// Sum of the stored splat weights of a texel, which have four bits each.
const SPLAT_SUM: u32 = 15;
/// Sum of the stored biome weights of a texel.
const BIOME_SUM: u32 = 255;
/// Ground without any weight: grass in the temperate biome.
const DEFAULT_SPLAT: usize = 4;
const DEFAULT_BIOME: usize = 1;

/// Layers that the part is made from.
pub(super) struct GroundSource<'a> {
    pub(super) world_size: u32,
    /// Heights and the side of their grid.
    pub(super) heights: (&'a [i16], usize),
    pub(super) water: Option<(&'a [i16], usize)>,
    pub(super) topology: Option<(&'a [u32], usize)>,
    pub(super) splat: Option<&'a ChannelGrid<'a>>,
    pub(super) biome: Option<&'a ChannelGrid<'a>>,
    pub(super) paths: &'a [MapPath],
}

/// Build the ground part.
pub(super) fn pack_ground(source: &GroundSource<'_>) -> Vec<u8> {
    let (heights, native) = source.heights;
    let side = native.min(MAX_GROUND_HEIGHT_SIDE);
    let ((ground, water), (splat, biome)) = rayon::join(
        || {
            let ground = resample(heights, native, side);
            let water = water_grid(&WaterSource {
                ground: &ground,
                side,
                level: source.water,
                topology: source.topology,
            });
            (ground, water)
        },
        || rayon::join(|| splat_planes(source.splat), || biome_planes(source.biome)),
    );
    let water_side = side.min(MAX_GROUND_WATER_SIDE);
    let nodes: usize = source.paths.iter().map(|path| path.nodes.len()).sum();
    let paths = source.paths.len() * PATH_BYTES + nodes * NODE_BYTES;
    let grids = 2 * (ground.len() + water.len()) + splat.bytes.len() + biome.bytes.len();

    let mut out = Vec::with_capacity(HEADER_BYTES + grids + paths);
    out.extend(MAGIC);
    for value in [
        VERSION,
        source.world_size,
        count(side),
        count(splat.side),
        count(biome.side),
        count(water_side),
        count(source.paths.len()),
        count(nodes),
        0,
    ] {
        out.extend(value.to_le_bytes());
    }
    out.extend(HEIGHT_SCALE.to_le_bytes());
    out.extend(HEIGHT_OFFSET.to_le_bytes());
    pack_differences(&ground, side, &mut out);
    out.extend(&splat.bytes);
    out.extend(&biome.bytes);
    pack_differences(&water, water_side, &mut out);
    for path in source.paths {
        out.extend([path.kind as u8, path.tier, u8::from(path.closed), 0]);
        out.extend(path.width.to_le_bytes());
        out.extend(count(path.nodes.len()).to_le_bytes());
    }
    for value in source.paths.iter().flat_map(|path| &path.nodes).flatten() {
        out.extend(value.to_le_bytes());
    }
    out
}

fn count(value: usize) -> u32 {
    u32::try_from(value).expect("the ground limits are below 2^32")
}

/// Append a square grid of 16-bit numbers as the difference of each from what
/// three neighbours predict: all low bytes, then all high bytes.
///
/// Small differences of both signs become small numbers, and most high bytes
/// become zero, so the result compresses well.
pub(crate) fn pack_differences<T>(numbers: &[T], width: usize, out: &mut Vec<u8>)
where
    T: Copy + Sync + Word,
{
    if width == 0 {
        return;
    }
    let start = out.len();
    out.resize(start + 2 * numbers.len(), 0);
    let (low, high) = out[start..].split_at_mut(numbers.len());
    let rows = low
        .par_chunks_mut(width)
        .zip(high.par_chunks_mut(width))
        .enumerate();
    rows.for_each(|(row, (low, high))| {
        let at = |row: usize, column: usize| numbers[row * width + column].word();
        for (column, (low, high)) in low.iter_mut().zip(high).enumerate() {
            let expected = match (row, column) {
                (0, 0) => 0,
                (0, _) => at(0, column - 1),
                (_, 0) => at(row - 1, 0),
                _ => at(row, column - 1)
                    .wrapping_add(at(row - 1, column))
                    .wrapping_sub(at(row - 1, column - 1)),
            };
            let difference = at(row, column).wrapping_sub(expected).cast_signed();
            let folded = ((difference << 1) ^ (difference >> 15)).cast_unsigned();
            [*low, *high] = folded.to_le_bytes();
        }
    });
}

/// Number that [`pack_differences`] stores.
pub(crate) trait Word {
    /// The bits as an unsigned number.
    fn word(self) -> u16;
}

impl Word for u16 {
    fn word(self) -> u16 {
        self
    }
}

impl Word for i16 {
    fn word(self) -> u16 {
        self.cast_unsigned()
    }
}

/// Resample a square grid whose outer samples lie on the border of the world.
#[expect(
    clippy::cast_possible_truncation,
    reason = "a mix of i16 values stays in the i16 range"
)]
fn resample(grid: &[i16], native: usize, side: usize) -> Vec<i16> {
    if native == side {
        return grid.to_vec();
    }
    let taps = Taps::aligned(native, side, 0, side);
    let mut out = vec![0; side * side];
    out.par_chunks_mut(side)
        .zip(&taps.rows)
        .for_each(|(cells, &(z, fz))| {
            let at = |z: usize, x: usize| f32::from(grid[z * native + x]);
            for (cell, &(x, fx)) in cells.iter_mut().zip(&taps.columns) {
                let mixed = mix(
                    at(z, x),
                    at(z, x + 1),
                    at(z + 1, x),
                    at(z + 1, x + 1),
                    fx,
                    fz,
                );
                *cell = mixed.round() as i16;
            }
        });
    out
}

/// Stored planes of a weight layer.
struct Planes {
    side: usize,
    bytes: Vec<u8>,
}

/// Share `sum` out by the weights of a texel. The parts sum up to exactly
/// `sum`, and a weight of zero gets nothing. Without any weight, all goes to
/// the `fallback` channel.
#[expect(
    clippy::cast_possible_truncation,
    reason = "a part is at most the sum, which fits a byte"
)]
fn share_out<const N: usize>(weights: [u32; N], sum: u32, fallback: usize) -> [u8; N] {
    let mut shares = [0; N];
    let total: u32 = weights.iter().sum();
    if total == 0 {
        shares[fallback] = sum as u8;
        return shares;
    }
    let (mut before, mut given) = (0, 0);
    for (share, weight) in shares.iter_mut().zip(weights) {
        before += weight;
        let until = (before * sum + total / 2) / total;
        *share = (until - given) as u8;
        given = until;
    }
    shares
}

/// Weights of a texel of the smaller grid: the sum over the texels in it.
fn texel<const N: usize>(
    grid: &ChannelGrid<'_>,
    side: usize,
    row: usize,
    column: usize,
) -> [u32; N] {
    let native = grid.native_side;
    let span = |index: usize| index * native / side..(index + 1) * native / side;
    let plane = native * native;
    let mut weights = [0; N];
    for (channel, weight) in weights.iter_mut().enumerate().take(grid.channels) {
        for z in span(row) {
            for x in span(column) {
                *weight += u32::from(grid.raw[channel * plane + z * native + x]);
            }
        }
    }
    weights
}

/// Splat weights as four planes. A byte holds the weights of two channels, the
/// first one in its low half.
fn splat_planes(grid: Option<&ChannelGrid<'_>>) -> Planes {
    let side = grid.map_or(1, |grid| grid.native_side.min(MAX_GROUND_SPLAT_SIDE));
    let bytes = planes::<4>(side, |row, column| {
        let weights = grid.map_or([0; SPLAT_CHANNELS], |grid| texel(grid, side, row, column));
        let shares = share_out(weights, SPLAT_SUM, DEFAULT_SPLAT);
        std::array::from_fn(|plane| shares[2 * plane] | shares[2 * plane + 1] << 4)
    });
    Planes { side, bytes }
}

/// Biome weights as one plane for each biome but the last, which is the rest.
fn biome_planes(grid: Option<&ChannelGrid<'_>>) -> Planes {
    let side = grid.map_or(1, |grid| grid.native_side.min(MAX_GROUND_BIOME_SIDE));
    let bytes = planes::<4>(side, |row, column| {
        let weights = grid.map_or([0; BIOME_CHANNELS], |grid| texel(grid, side, row, column));
        let shares = share_out(weights, BIOME_SUM, DEFAULT_BIOME);
        std::array::from_fn(|plane| shares[plane])
    });
    Planes { side, bytes }
}

/// Square planes one after the other from a function that gives one byte of
/// each plane.
fn planes<const N: usize>(side: usize, texel: impl Fn(usize, usize) -> [u8; N] + Sync) -> Vec<u8> {
    let mut texels = vec![[0; N]; side * side];
    texels
        .par_chunks_mut(side)
        .enumerate()
        .for_each(|(row, cells)| {
            for (column, cell) in cells.iter_mut().enumerate() {
                *cell = texel(row, column);
            }
        });
    let mut out = vec![0; N * side * side];
    out.par_chunks_mut(side * side)
        .enumerate()
        .for_each(|(plane, bytes)| {
            for (byte, texel) in bytes.iter_mut().zip(&texels) {
                *byte = texel[plane];
            }
        });
    out
}

/// Check the size and the values of a ground part from a file.
pub(crate) fn check_ground(bytes: &[u8]) -> Result<(), &'static str> {
    let word = |at: usize| {
        let word = bytes.get(at..)?.first_chunk()?;
        Some(u32::from_le_bytes(*word))
    };
    let side = |at: usize, least: usize, most: usize| {
        let side = usize::try_from(word(at)?).ok()?;
        (least..=most).contains(&side).then_some(side)
    };
    if bytes.len() < HEADER_BYTES || !bytes.starts_with(&MAGIC) {
        return Err("is not a ground part");
    }
    if word(4) != Some(VERSION) {
        return Err("has an unknown version");
    }
    let scale = bytes[40..HEADER_BYTES].as_chunks::<8>().0;
    let sizes = (
        side(8, 1, MAX_WORLD_SIZE as usize),
        side(12, 2, MAX_GROUND_HEIGHT_SIDE),
        side(16, 1, MAX_GROUND_SPLAT_SIDE),
        side(20, 1, MAX_GROUND_BIOME_SIDE),
        side(24, 2, MAX_GROUND_WATER_SIDE),
        side(28, 0, MAX_GROUND_PATHS),
        side(32, 0, MAX_GROUND_NODES),
    );
    let (Some(_), Some(heights), Some(splat), Some(biome), Some(water), Some(paths), Some(nodes)) =
        sizes
    else {
        return Err("has a size outside the limits");
    };
    if scale != [HEIGHT_SCALE.to_le_bytes(), HEIGHT_OFFSET.to_le_bytes()] {
        return Err("has an unknown height scale");
    }
    let records = HEADER_BYTES
        + 2 * heights * heights
        + 4 * (splat * splat + biome * biome)
        + 2 * water * water;
    let points = records + paths * PATH_BYTES;
    if bytes.len() != points + nodes * NODE_BYTES {
        return Err("has a wrong length");
    }
    let mut listed = 0;
    for record in bytes[records..points].as_chunks::<PATH_BYTES>().0 {
        let [kind, _, closed, zero, w0, w1, w2, w3, n0, n1, n2, n3] = *record;
        let count = u32::from_le_bytes([n0, n1, n2, n3]) as usize;
        let width = f32::from_le_bytes([w0, w1, w2, w3]);
        if kind > 3 || closed > 1 || zero != 0 || count < 2 || !width.is_finite() || width < 0.0 {
            return Err("has a damaged path");
        }
        listed += count;
    }
    let finite = |value: &[u8; 4]| f32::from_le_bytes(*value).is_finite();
    if listed != nodes || !bytes[points..].as_chunks::<4>().0.iter().all(finite) {
        return Err("has damaged path nodes");
    }
    Ok(())
}

/// Small ground part with every kind of data in it, for other tests.
#[cfg(test)]
pub(crate) fn ground_sample() -> Vec<u8> {
    pack_ground(&GroundSource {
        world_size: 8,
        heights: (&[0, 16_384, 16_000, 20_000], 2),
        water: None,
        topology: None,
        splat: None,
        biome: None,
        paths: &[MapPath {
            kind: super::map_path::PathKind::Road,
            width: 4.0,
            tier: 1,
            closed: false,
            nodes: vec![[-4.0, 0.0, -4.0], [4.0, 1.0, 4.0]],
        }],
    })
}

#[cfg(test)]
mod tests;
