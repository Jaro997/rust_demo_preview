//! Water surface of the ground part.
//!
//! A map stores the level of its rivers and lakes. The sea is only a height,
//! so its cells are the low ones that the open sea reaches or that the map
//! itself marks as ocean. The result has a level under the shore too, so a
//! reader finds the shore line where the ground rises above the water.

use rayon::prelude::*;

use super::super::palette::topo_mask;
use crate::limits::MAX_GROUND_WATER_SIDE;

/// Stored level of a cell without water.
pub(super) const NO_WATER: i16 = i16::MIN;
/// Stored height of the sea level, zero metres.
pub(super) const SEA_LEVEL: i16 = 16_383;
/// Cells that the water goes on under its shore.
const SHORE_CELLS: usize = 3;

/// Row and column steps to the samples around a cell, nearest first.
const AROUND: [(isize, isize); 9] = [
    (0, 0),
    (-1, 0),
    (0, -1),
    (0, 1),
    (1, 0),
    (-1, -1),
    (-1, 1),
    (1, -1),
    (1, 1),
];

const OCEAN_TOPOLOGY: u32 = match topo_mask(&["ocean"]) {
    Some(mask) => mask,
    None => panic!("ocean topology name must exist"),
};

/// Grids that the water comes from.
pub(super) struct WaterSource<'a> {
    /// Stored heights of the ground part.
    pub(super) ground: &'a [i16],
    pub(super) side: usize,
    /// Water layer of the map and its side.
    pub(super) level: Option<(&'a [i16], usize)>,
    pub(super) topology: Option<(&'a [u32], usize)>,
}

/// Water level of each cell of the stored grid.
pub(super) fn water_grid(source: &WaterSource<'_>) -> Vec<i16> {
    let levels = levels(source, &sea(source));
    let side = source.side.min(MAX_GROUND_WATER_SIDE);
    let mut water = shrink(&levels, source.side, side);
    extend(&mut water, side, source, &levels);
    water
}

/// Sample of a grid with `native` samples that is nearest to sample `index` of
/// `side`, when the outer samples of both lie on the border of the world.
fn nearest(index: usize, side: usize, native: usize) -> usize {
    let last = side.max(2) - 1;
    (index * (native - 1) + last / 2) / last
}

/// Cells of the sea: low ground that is connected to the border of the world,
/// or to a cell with the ocean mark. The pits of monuments are low as well, but
/// they have neither, and the game keeps them dry.
fn sea(source: &WaterSource<'_>) -> Vec<bool> {
    let WaterSource { ground, side, .. } = *source;
    let mut sea = vec![false; ground.len()];
    sea.par_chunks_mut(side)
        .enumerate()
        .for_each(|(row, cells)| {
            let marks = source.topology.map(|(grid, native)| {
                let row = (row * native / side) * native;
                (&grid[row..row + native], native)
            });
            for (column, cell) in cells.iter_mut().enumerate() {
                let border = [row, column].iter().any(|at| *at == 0 || *at == side - 1);
                let marked = marks.is_some_and(|(marks, native)| {
                    marks[column * native / side] & OCEAN_TOPOLOGY != 0
                });
                *cell = (border || marked) && ground[row * side + column] < SEA_LEVEL;
            }
        });
    let neighbours = |cell: usize| {
        let (row, column) = (cell / side, cell % side);
        [
            (row > 0).then(|| cell - side),
            (row + 1 < side).then(|| cell + side),
            (column > 0).then(|| cell - 1),
            (column + 1 < side).then(|| cell + 1),
        ]
    };
    let mut open = Vec::new();
    for start in 0..ground.len() {
        if sea[start]
            || ground[start] >= SEA_LEVEL
            || !neighbours(start).iter().flatten().any(|cell| sea[*cell])
        {
            continue;
        }
        sea[start] = true;
        open.push(start);
        while let Some(cell) = open.pop() {
            for next in neighbours(cell).into_iter().flatten() {
                if !sea[next] && ground[next] < SEA_LEVEL {
                    sea[next] = true;
                    open.push(next);
                }
            }
        }
    }
    sea
}

/// Water level of each height sample, without any shore.
fn levels(source: &WaterSource<'_>, sea: &[bool]) -> Vec<i16> {
    let WaterSource { ground, side, .. } = *source;
    let mut levels = vec![NO_WATER; ground.len()];
    levels
        .par_chunks_mut(side)
        .enumerate()
        .for_each(|(row, cells)| {
            let inland = source
                .level
                .map(|(grid, native)| (&grid[nearest(row, side, native) * native..], native));
            for (column, cell) in cells.iter_mut().enumerate() {
                let at = row * side + column;
                if let Some((inland, native)) = inland {
                    let level = inland[nearest(column, side, native)];
                    if level > ground[at] {
                        *cell = level;
                    }
                }
                if sea[at] {
                    *cell = (*cell).max(SEA_LEVEL);
                }
            }
        });
    levels
}

/// Fewer cells that keep a narrow river: a cell is wet when one of the samples
/// around it is, and has the level of the nearest one.
fn shrink(levels: &[i16], native: usize, side: usize) -> Vec<i16> {
    if native == side {
        return levels.to_vec();
    }
    let mut out = vec![NO_WATER; side * side];
    out.par_chunks_mut(side)
        .enumerate()
        .for_each(|(row, cells)| {
            let row = nearest(row, side, native);
            for (column, cell) in cells.iter_mut().enumerate() {
                let column = nearest(column, side, native);
                *cell = AROUND
                    .iter()
                    .find_map(|(z, x)| {
                        let z = row.checked_add_signed(*z).filter(|z| *z < native)?;
                        let x = column.checked_add_signed(*x).filter(|x| *x < native)?;
                        Some(levels[z * native + x]).filter(|level| *level != NO_WATER)
                    })
                    .unwrap_or(NO_WATER);
            }
        });
    out
}

/// Let every water go on under its shore with the mean level of the cells next
/// to it.
///
/// Behind a river bank the ground can be lower than the river. The level there
/// is set just below the lowest dry ground around the cell, so that no water
/// comes out of such a hollow.
fn extend(water: &mut [i16], side: usize, source: &WaterSource<'_>, levels: &[i16]) {
    let mut reach: Vec<Option<f32>> = water
        .iter()
        .map(|level| (*level != NO_WATER).then(|| f32::from(*level)))
        .collect();
    for _ in 0..SHORE_CELLS {
        let ring: Vec<(usize, f32)> = (0..side)
            .into_par_iter()
            .flat_map_iter(|row| {
                let reach = &reach;
                (0..side).filter_map(move |column| {
                    let cell = row * side + column;
                    let level = reach[cell]
                        .is_none()
                        .then(|| mean_around(reach, side, cell))?;
                    Some((cell, level?))
                })
            })
            .collect();
        for (cell, level) in ring {
            reach[cell] = Some(level);
            water[cell] = shore_level(level, cell, side, source, levels);
        }
    }
}

/// Mean level of the cells around one, if any has water.
fn mean_around(reach: &[Option<f32>], side: usize, cell: usize) -> Option<f32> {
    let (row, column) = (cell / side, cell % side);
    let (mut sum, mut count) = (0.0, 0.0);
    for z in row.saturating_sub(1)..=(row + 1).min(side - 1) {
        for x in column.saturating_sub(1)..=(column + 1).min(side - 1) {
            if let Some(level) = reach[z * side + x] {
                sum += level;
                count += 1.0;
            }
        }
    }
    (count > 0.0).then(|| sum / count)
}

/// Stored level of a cell under the shore: `level`, or less when dry ground
/// that this cell has an effect on lies lower.
#[expect(
    clippy::cast_possible_truncation,
    reason = "a mean of stored levels stays in the i16 range"
)]
fn shore_level(
    level: f32,
    cell: usize,
    side: usize,
    source: &WaterSource<'_>,
    levels: &[i16],
) -> i16 {
    let native = source.side;
    let step = (native - 1).div_ceil(side - 1);
    let range = |index: usize| {
        let at = nearest(index, side, native);
        at.saturating_sub(step)..=(at + step).min(native - 1)
    };
    let mut lowest = level.round() as i16;
    for z in range(cell / side) {
        for x in range(cell % side) {
            let at = z * native + x;
            if levels[at] == NO_WATER {
                lowest = lowest.min(source.ground[at].saturating_sub(1));
            }
        }
    }
    lowest.max(NO_WATER + 1)
}

#[cfg(test)]
mod tests;
