use super::*;
use crate::terrain::map_path::PathKind;

/// Numbers of a packed grid, as the viewer reads them.
fn unpack(packed: &[u8], width: usize) -> Vec<u16> {
    let (low, high) = packed.split_at(packed.len() / 2);
    let mut numbers: Vec<u16> = vec![0; low.len()];
    for cell in 0..numbers.len() {
        let stored = u16::from_le_bytes([low[cell], high[cell]]);
        let difference = (stored >> 1) ^ (stored & 1).wrapping_neg();
        let left = if cell % width > 0 {
            numbers[cell - 1]
        } else {
            0
        };
        let up = if cell >= width {
            numbers[cell - width]
        } else {
            0
        };
        let corner = if cell % width > 0 && cell >= width {
            numbers[cell - width - 1]
        } else {
            0
        };
        numbers[cell] = left
            .wrapping_add(up)
            .wrapping_sub(corner)
            .wrapping_add(difference);
    }
    numbers
}

fn channels(raw: &[u8], native_side: usize, channels: usize) -> ChannelGrid<'_> {
    ChannelGrid::new(raw, native_side, channels, SPLAT_CHANNELS, "splat").expect("grid")
}

fn word(bytes: &[u8], at: usize) -> u32 {
    u32::from_le_bytes(*bytes[at..].first_chunk().expect("four bytes"))
}

#[test]
fn differences_come_back_for_any_numbers() {
    let numbers: Vec<i16> = (0..63_i32 * 63)
        .map(|cell| i16::try_from((cell * 7_919) % 65_536 - 32_768).expect("in range"))
        .chain([])
        .collect();
    for (numbers, width) in [
        (&numbers[..], 63),
        (&[i16::MIN, i16::MAX, 0, -1], 2),
        (&[], 0),
    ] {
        let mut packed = vec![9];
        pack_differences(numbers, width, &mut packed);
        let expected: Vec<u16> = numbers
            .iter()
            .map(|number| number.cast_unsigned())
            .collect();
        assert_eq!(unpack(&packed[1..], width), expected);
    }
}

#[test]
fn a_smaller_height_grid_keeps_the_border_and_the_shared_samples() {
    let plane = |side: usize| -> Vec<i16> {
        (0..side * side)
            .map(|index| i16::try_from(index / side * 8 + index % side * 4).expect("small"))
            .collect()
    };
    let native = plane(9);
    let half = resample(&native, 9, 5);
    let expected: Vec<i16> = plane(5).iter().map(|height| height * 2).collect();
    assert_eq!(half, expected);
    // A side that does not divide the grid is mixed from the samples around.
    let odd = resample(&native, 9, 4);
    assert_eq!((odd[0], odd[3], odd[15]), (0, 32, 96));
    assert_eq!(odd[1], 11, "column 2.67 of a slope of four");
}

#[test]
fn shares_sum_up_and_follow_the_weights() {
    assert_eq!(share_out([255, 0, 0, 0], 15, 1), [15, 0, 0, 0]);
    assert_eq!(share_out([0; 4], 15, 1), [0, 15, 0, 0]);
    assert_eq!(share_out([1, 1, 1], 255, 0), [85, 85, 85]);
    for seed in 0..500_u32 {
        let weights =
            [3, 4, 5, 6, 7, 8, 9, 10].map(|step| (seed * 31 + 7) * step % 97 * (seed % 5));
        let shares = share_out(weights, SPLAT_SUM, DEFAULT_SPLAT);
        let total: u32 = weights.iter().sum::<u32>().max(1);
        assert_eq!(
            shares.iter().map(|share| u32::from(*share)).sum::<u32>(),
            SPLAT_SUM
        );
        for (share, weight) in shares.iter().zip(weights).filter(|_| total > 1) {
            assert!((u32::from(*share) * total).abs_diff(weight * SPLAT_SUM) <= total);
        }
    }
}

#[test]
fn weights_are_stored_in_pairs_and_shrunk_by_their_mean() {
    // Dirt on the left, gravel on the right.
    let mut raw = vec![0; 8 * 4];
    (raw[0], raw[2], raw[7 * 4 + 1], raw[7 * 4 + 3]) = (255, 255, 200, 200);
    let splat = splat_planes(Some(&channels(&raw, 2, 8)));
    assert_eq!(splat.side, 2);
    let rows = [15, 0, 15, 0];
    assert_eq!(splat.bytes[..4], rows);
    assert_eq!(splat.bytes[4..12], [0; 8]);
    assert_eq!(splat.bytes[12..], [0, 15 << 4, 0, 15 << 4]);

    // One texel of the biome grid covers two by two texels of the map.
    let side = 2 * MAX_GROUND_BIOME_SIDE;
    let raw: Vec<u8> = (0..2 * side * side)
        .map(|index| {
            if (index / (side * side)) == index % 2 {
                255
            } else {
                0
            }
        })
        .collect();
    let biome = biome_planes(Some(&channels(&raw, side, 2)));
    assert_eq!(biome.side, MAX_GROUND_BIOME_SIDE);
    let plane = MAX_GROUND_BIOME_SIDE * MAX_GROUND_BIOME_SIDE;
    assert!(biome.bytes[..plane].iter().all(|weight| *weight == 128));
    assert!(
        biome.bytes[plane..2 * plane]
            .iter()
            .all(|weight| *weight == 127)
    );
}

#[test]
fn the_part_has_the_documented_layout() {
    let heights = [0, 16_384, 16_000, 20_000];
    let water = [0, 0, 17_000, 0];
    let part = pack_ground(&GroundSource {
        world_size: 4_000,
        heights: (&heights, 2),
        water: Some((&water, 2)),
        topology: None,
        splat: None,
        biome: None,
        paths: &[MapPath {
            kind: PathKind::River,
            width: 8.0,
            tier: 2,
            closed: true,
            nodes: vec![[1.0, 2.0, 3.0], [4.0, 5.0, 6.0]],
        }],
    });
    assert_eq!(&part[..4], b"RDPG");
    let head: Vec<u32> = (4..40).step_by(4).map(|at| word(&part, at)).collect();
    assert_eq!(head, [1, 4_000, 2, 1, 1, 2, 1, 2, 0]);
    let number = |at: usize| f64::from_le_bytes(*part[at..].first_chunk().expect("eight bytes"));
    assert_eq!(number(40).to_bits(), HEIGHT_SCALE.to_bits());
    assert_eq!(number(48).to_bits(), HEIGHT_OFFSET.to_bits());
    assert_eq!(unpack(&part[56..64], 2), heights.map(i16::cast_unsigned));
    assert_eq!(part[64..68], [0, 0, 15, 0], "grass without a splat layer");
    assert_eq!(
        part[68..72],
        [0, 255, 0, 0],
        "temperate without a biome layer"
    );
    let levels: Vec<i16> = unpack(&part[72..80], 2)
        .iter()
        .map(|level| level.cast_signed())
        .collect();
    assert_eq!((levels[0], levels[2]), (16_383, 17_000), "sea and lake");
    assert_eq!(part[80..92], [2, 2, 1, 0, 0, 0, 0, 65, 2, 0, 0, 0]);
    let nodes: Vec<f32> = part[92..]
        .as_chunks::<4>()
        .0
        .iter()
        .map(|v| f32::from_le_bytes(*v))
        .collect();
    assert_eq!(nodes, [1.0, 2.0, 3.0, 4.0, 5.0, 6.0]);
    assert_eq!(check_ground(&part), Ok(()));
}

#[test]
fn a_damaged_part_is_rejected() {
    let good = ground_sample();
    assert_eq!(check_ground(&good), Ok(()));
    let paths = good.len() - 24 - 12;
    // Position of a byte, its new value, and a word of the message.
    for (at, value, reason) in [
        (0, 0, "not a ground part"),
        (4, 2, "version"),
        (10, 255, "size"),
        (12, 1, "size"),
        (13, 9, "size"),
        (16, 0, "size"),
        (17, 9, "size"),
        (22, 1, "size"),
        (24, 3, "length"),
        (28, 2, "length"),
        (32, 1, "length"),
        (41, 9, "scale"),
        (55, 0, "scale"),
        (paths, 4, "path"),
        (paths + 2, 2, "path"),
        (paths + 3, 1, "path"),
        (paths + 7, 0xc0, "path"),
        (paths + 8, 1, "path"),
        (paths + 8, 3, "nodes"),
    ] {
        let mut bad = good.clone();
        assert_ne!(bad[at], value, "byte {at} changes");
        bad[at] = value;
        let error = check_ground(&bad).expect_err("a damaged part");
        assert!(error.contains(reason), "byte {at}: {error}");
    }
    let mut endless = good.clone();
    let last = endless.len() - 4;
    endless[last..].copy_from_slice(&f32::INFINITY.to_le_bytes());
    assert_eq!(check_ground(&endless), Err("has damaged path nodes"));
    for length in [0, 3, 40, good.len() - 1] {
        assert!(check_ground(&good[..length]).is_err(), "{length} bytes");
    }
}

/// The viewer reads the same file in its own test, so both sides agree.
#[test]
fn the_shared_sample_is_what_the_viewer_reads() {
    use std::fmt::Write as _;

    let hex = ground_sample().iter().fold(String::new(), |mut hex, byte| {
        write!(hex, "{byte:02x}").expect("text");
        hex
    });
    assert_eq!(
        include_str!("../../../tests/fixtures/ground.hex").trim(),
        hex
    );
}
