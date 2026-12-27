use super::*;

const LAND: i16 = SEA_LEVEL + 1_000;
const OCEAN: u32 = 1 << 7;

/// Grid from a function of row and column.
fn grid<T>(side: usize, cell: impl Fn(usize, usize) -> T) -> Vec<T> {
    (0..side * side)
        .map(|index| cell(index / side, index % side))
        .collect()
}

fn source(ground: &[i16], side: usize) -> WaterSource<'_> {
    WaterSource {
        ground,
        side,
        level: None,
        topology: None,
    }
}

#[test]
fn sea_level_is_zero_metres() {
    let metres =
        f64::from(SEA_LEVEL) * crate::terrain::HEIGHT_SCALE + crate::terrain::HEIGHT_OFFSET;
    assert!(metres.abs() < 1e-9, "{metres}");
}

#[test]
fn the_sea_fills_low_ground_that_it_reaches_or_that_is_marked() {
    // Column 0 and 1 are open sea with an arm to column 3; two basins lie inland.
    let low = |row: usize, column: usize| {
        column < 2
            || (row == 4 && column < 4)
            || (row == 10 && (6..=7).contains(&column))
            || (row == 10 && (12..=13).contains(&column))
    };
    let ground = grid(17, |row, column| {
        if low(row, column) {
            SEA_LEVEL - 100
        } else {
            LAND
        }
    });
    let marks = grid(
        17,
        |row, column| if row == 10 && column == 12 { OCEAN } else { 0 },
    );
    let water = sea(&WaterSource {
        topology: Some((&marks, 17)),
        ..source(&ground, 17)
    });
    let wet = |row: usize, column: usize| water[row * 17 + column];
    assert!(wet(0, 1) && wet(4, 3), "open sea and its arm");
    assert!(!wet(10, 6) && !wet(10, 7), "a pit stays dry");
    assert!(
        wet(10, 12) && wet(10, 13),
        "a marked basin is filled to its shore"
    );
    assert_eq!(water.iter().filter(|wet| **wet).count(), 2 * 17 + 2 + 2);
}

#[test]
fn a_river_keeps_its_level_and_the_sea_stays_above_a_river_bed() {
    let river = SEA_LEVEL + 300;
    let ground = grid(9, |_, column| match column {
        0 => SEA_LEVEL - 200,
        4 => river - 50,
        _ => LAND,
    });
    let level = grid(9, |_, column| match column {
        0 => SEA_LEVEL - 150,
        4 => river,
        _ => 0,
    });
    let water = water_grid(&WaterSource {
        level: Some((&level, 9)),
        ..source(&ground, 9)
    });
    assert!(
        water
            .as_chunks::<9>()
            .0
            .iter()
            .all(|row| row[0] == SEA_LEVEL && row[4] == river)
    );
    // Between them, every level is below the ground.
    let dry = |index: &usize| ![0, 4].contains(&(index % 9));
    assert!(
        (0..81)
            .filter(dry)
            .all(|index| water[index] < ground[index])
    );
    assert_eq!(water[8], NO_WATER, "three cells of shore, no more");
    assert_eq!(water[7], river);
}

#[test]
fn no_water_comes_out_of_a_hollow_behind_a_bank() {
    let river = SEA_LEVEL + 300;
    let ground = grid(9, |_, column| match column {
        2 => river - 50,
        // The bank, and behind it ground that is lower than the river.
        3 => river + 20,
        4 | 5 => river - 80,
        _ => LAND,
    });
    let level = grid(9, |_, column| if column == 2 { river } else { 0 });
    let water = water_grid(&WaterSource {
        level: Some((&level, 9)),
        ..source(&ground, 9)
    });
    assert_eq!(water[2], river);
    assert_eq!(water[1], river, "the other bank has no hollow");
    assert_eq!(
        water[3..6],
        [river - 81; 3],
        "below the ground of the hollow"
    );
}

#[test]
fn a_smaller_grid_keeps_a_river_of_one_sample() {
    let river = SEA_LEVEL + 300;
    let side = 2 * MAX_GROUND_WATER_SIDE - 1;
    // The river lies on an odd column, between two cells of the result.
    let ground = grid(
        side,
        |_, column| if column == 101 { river - 9 } else { LAND },
    );
    let level = grid(side, |_, column| if column == 101 { river } else { 0 });
    let water = water_grid(&WaterSource {
        level: Some((&level, side)),
        ..source(&ground, side)
    });
    assert_eq!(water.len(), MAX_GROUND_WATER_SIDE * MAX_GROUND_WATER_SIDE);
    let row = &water[..MAX_GROUND_WATER_SIDE];
    assert!(row[47..=54].iter().all(|level| *level == river));
    assert!(
        row[..47]
            .iter()
            .chain(&row[55..])
            .all(|level| *level == NO_WATER)
    );
}

#[test]
fn grids_of_other_sizes_are_read_at_the_same_place() {
    assert_eq!([0, 1, 2].map(|index| nearest(index, 3, 5)), [0, 2, 4]);
    assert_eq!([0, 1, 4].map(|index| nearest(index, 5, 3)), [0, 1, 2]);
    let ground = grid(9, |_, _| LAND);
    let level = grid(5, |_, column| if column == 2 { LAND + 7 } else { 0 });
    let marks = [OCEAN; 4];
    let water = levels(
        &WaterSource {
            level: Some((&level, 5)),
            topology: Some((&marks, 2)),
            ..source(&ground, 9)
        },
        &[false; 81],
    );
    assert_eq!(water[4], LAND + 7);
    assert_eq!(water[0], NO_WATER);
    assert!(
        !sea(&WaterSource {
            topology: Some((&marks, 2)),
            ..source(&ground, 9)
        })
        .contains(&true)
    );
}
