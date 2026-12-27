//! The mean colour of a texture, which is the one pixel of its smallest mip, and how
//! much of a cutout is solid in each mip.
//!
//! A block format packs four by four pixels. Only the first one is wanted, which
//! belongs to the first subset of every partition, so no partition table is needed.

use crate::bytes::u32_at;

/// Red, green, blue, and alpha from zero to one, as the texture stores them.
pub(crate) type Pixel = [f32; 4];

/// Head and mip record of the texture file, as `docs/game-files.md` describes it.
const HEAD: usize = 32;
const RECORD: usize = 16;

/// The first pixel of the smallest mip in a texture file for the viewer.
pub(crate) fn mean(file: &[u8]) -> Option<Pixel> {
    let word = |at| usize::try_from(u32_at(file, at)?).ok();
    let last = HEAD + RECORD * word(16)?.checked_sub(1)?;
    let block = file.get(word(last + 8)?..)?;
    let size = word(last + 12)?;
    first_pixel(word(8)?, block.get(..size)?)
}

/// The first pixel of a block.
fn first_pixel(format: usize, block: &[u8]) -> Option<Pixel> {
    match format {
        1 => bc1(block),
        4 => bc4(block).map(|value| [value, 0.0, 0.0, 1.0]),
        5 => Some([bc4(block)?, bc4(block.get(8..)?)?, 0.0, 1.0]),
        7 => bc7(block),
        8 => {
            let pixel = block.first_chunk::<4>()?;
            Some(pixel.map(|value| f32::from(value) / 255.0))
        }
        _ => None,
    }
}

/// Widths of the mips for which [`solid_shares`] gives a factor. Smaller ones have too
/// few blocks to measure them.
pub(crate) const MEASURED_SIDES: [usize; 4] = [256, 128, 64, 32];

/// Factors that turn the alpha of small mips into the share of a pixel that is solid,
/// so that a cutout covers as much from afar as it does close by. `alpha` reads the
/// opacity out of a pixel. The mean alpha cannot do that: the pictures of the game get
/// more solid with every mip, some up to four times.
///
/// Looks at one pixel of every block, which is an even sample of the picture.
pub(crate) fn solid_shares(
    file: &[u8],
    cutoff: f32,
    alpha: impl Fn(Pixel) -> f32,
) -> Option<[f32; 4]> {
    let word = |at| usize::try_from(u32_at(file, at)?).ok();
    let format = word(8)?;
    let size = match format {
        1 | 4 => 8,
        _ => 16,
    };
    let mut close_by = None;
    let mut factors = [None; 4];
    for index in 0..word(16)? {
        let record = HEAD + RECORD * index;
        let from = word(record + 8)?;
        let blocks = file.get(from..from + word(record + 12)?)?;
        let sample = blocks.chunks_exact(size);
        let sample: Vec<f32> = sample
            .filter_map(|block| first_pixel(format, block).map(&alpha))
            .collect();
        let mean = |value: &dyn Fn(f32) -> f32| {
            #[expect(clippy::cast_precision_loss, reason = "at most some thousands")]
            let count = sample.len().max(1) as f32;
            sample.iter().map(|alpha| value(*alpha)).sum::<f32>() / count
        };
        let wanted =
            *close_by.get_or_insert_with(|| mean(&|alpha| if alpha >= cutoff { 1.0 } else { 0.0 }));
        let longest = word(record)?.max(word(record + 4)?);
        let Some(slot) = MEASURED_SIDES.iter().position(|known| *known == longest) else {
            continue;
        };
        // More of the factor always means more of the solid part.
        let (mut low, mut high) = (0.0_f32, 8.0_f32);
        for _ in 0..16 {
            let middle = f32::midpoint(low, high);
            if mean(&|alpha| (alpha * middle).min(1.0)) < wanted {
                low = middle;
            } else {
                high = middle;
            }
        }
        factors[slot] = Some(high);
    }
    // A small picture has no large mips, and a narrow one may skip some.
    let any = factors.iter().flatten().copied().next()?;
    let mut last = any;
    Some(factors.map(|factor| {
        last = factor.unwrap_or(last);
        last
    }))
}

fn bc1(block: &[u8]) -> Option<Pixel> {
    let index = block.get(4)?;
    let end = |at| Some(u16::from_le_bytes(*block.get(at..)?.first_chunk()?));
    let ends = [end(0)?, end(2)?];
    let [first, second] = ends.map(|end| {
        [
            f32::from(end >> 11) / 31.0,
            f32::from(end >> 5 & 63) / 63.0,
            f32::from(end & 31) / 31.0,
        ]
    });
    let opaque = ends[0] > ends[1];
    let share = match index & 3 {
        0 => 0.0,
        1 => 1.0,
        2 if opaque => 1.0 / 3.0,
        2 => 0.5,
        _ if opaque => 2.0 / 3.0,
        _ => return Some([0.0; 4]),
    };
    let [r, g, b] = std::array::from_fn(|k| first[k] + (second[k] - first[k]) * share);
    Some([r, g, b, 1.0])
}

fn bc4(block: &[u8]) -> Option<f32> {
    let [first, second, index, ..] = *block.first_chunk::<8>()?;
    let (a, b) = (f32::from(first), f32::from(second));
    let index = index & 7;
    let step = f32::from(index) - 1.0;
    let value = match index {
        0 => a,
        1 => b,
        _ if first > second => a + (b - a) * step / 7.0,
        6 => 0.0,
        7 => 255.0,
        _ => a + (b - a) * step / 5.0,
    };
    Some(value / 255.0)
}

/// How a mode of BC7 lays out its bits.
struct Mode {
    subsets: u32,
    partition: u32,
    rotation: u32,
    selector: u32,
    color: u32,
    alpha: u32,
    /// Extra low bits: one per end point, or one per subset.
    end_bits: u32,
    shared_bits: u32,
    index: u32,
    second_index: u32,
}

const fn mode(fields: [u32; 10]) -> Mode {
    Mode {
        subsets: fields[0],
        partition: fields[1],
        rotation: fields[2],
        selector: fields[3],
        color: fields[4],
        alpha: fields[5],
        end_bits: fields[6],
        shared_bits: fields[7],
        index: fields[8],
        second_index: fields[9],
    }
}

const MODES: [Mode; 8] = [
    mode([3, 4, 0, 0, 4, 0, 1, 0, 3, 0]),
    mode([2, 6, 0, 0, 6, 0, 0, 1, 3, 0]),
    mode([3, 6, 0, 0, 5, 0, 0, 0, 2, 0]),
    mode([2, 6, 0, 0, 7, 0, 1, 0, 2, 0]),
    mode([1, 0, 2, 1, 5, 6, 0, 0, 2, 3]),
    mode([1, 0, 2, 0, 7, 8, 0, 0, 2, 2]),
    mode([1, 0, 0, 0, 7, 7, 1, 0, 4, 0]),
    mode([2, 6, 0, 0, 5, 5, 1, 0, 2, 0]),
];

/// Share of the second end point for an index of two, three, or four bits.
fn weight(index: u32, bits: u32) -> f32 {
    const TWO: [u8; 4] = [0, 21, 43, 64];
    const THREE: [u8; 8] = [0, 9, 18, 27, 37, 46, 55, 64];
    const FOUR: [u8; 16] = [0, 4, 9, 13, 17, 21, 26, 30, 34, 38, 43, 47, 51, 55, 60, 64];
    let table: &[u8] = match bits {
        2 => &TWO,
        3 => &THREE,
        _ => &FOUR,
    };
    let weight = usize::try_from(index).ok().and_then(|at| table.get(at));
    f32::from(weight.copied().unwrap_or(0)) / 64.0
}

fn bc7(block: &[u8]) -> Option<Pixel> {
    let bits = u128::from_le_bytes(*block.first_chunk::<16>()?);
    let number = bits.trailing_zeros();
    let mode = MODES.get(usize::try_from(number).ok()?)?;
    let mut at = number + 1;
    let mut take = |count: u32| {
        let value = (bits >> at) & ((1 << count) - 1);
        at += count;
        u32::try_from(value).unwrap_or(0)
    };
    take(mode.partition);
    let rotation = take(mode.rotation);
    let selector = take(mode.selector);
    // Both ends of the first subset, channel by channel.
    let mut ends = [[0_u32; 4]; 2];
    for channel in 0..4 {
        let size = if channel < 3 { mode.color } else { mode.alpha };
        for end in 0..mode.subsets * 2 {
            let value = take(size);
            if let Some(slot) = usize::try_from(end).ok().and_then(|end| ends.get_mut(end)) {
                slot[channel] = value;
            }
        }
    }
    let extra: [Option<u32>; 2] = if mode.end_bits > 0 {
        let both = [take(1), take(1)];
        take(mode.subsets * 2 - 2);
        both.map(Some)
    } else if mode.shared_bits > 0 {
        let both = take(1);
        take(mode.subsets - 1);
        [Some(both); 2]
    } else {
        [None; 2]
    };
    // The first index of a subset leaves out its highest bit, which is zero.
    let first = take(mode.index - 1);
    take(16 * mode.index - mode.subsets - (mode.index - 1));
    let second = (mode.second_index > 0).then(|| take(mode.second_index - 1));
    let main = weight(first, mode.index);
    let other = second.map_or(main, |index| weight(index, mode.second_index));
    let (color, alpha) = if selector == 1 {
        (other, main)
    } else {
        (main, other)
    };
    let mut pixel: Pixel = std::array::from_fn(|channel| {
        let own = if channel < 3 { mode.color } else { mode.alpha };
        if own == 0 {
            return 1.0;
        }
        let share = if channel < 3 { color } else { alpha };
        let value = |end: usize| {
            let (value, size) = match extra[end] {
                Some(bit) => (ends[end][channel] << 1 | bit, own + 1),
                None => (ends[end][channel], own),
            };
            let byte = value << (8 - size);
            let byte = byte | byte >> size;
            f32::from(u8::try_from(byte).unwrap_or(u8::MAX)) / 255.0
        };
        value(0) + (value(1) - value(0)) * share
    });
    if let Some(channel) = usize::try_from(rotation)
        .ok()
        .and_then(|turn| turn.checked_sub(1))
    {
        pixel.swap(channel, 3);
    }
    Some(pixel)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::texture::{Format, write_file};

    fn near(a: Pixel, b: Pixel) -> bool {
        a.iter().zip(b).all(|(a, b)| (a - b).abs() < 0.02)
    }

    #[test]
    fn a_block_of_one_colour_gives_that_colour() {
        // Mode 6: seven bits per end and one shared low bit each.
        let mut bits: u128 = 1 << 6;
        let mut at = 7;
        for value in [127_u128, 127, 64, 64, 0, 0, 127, 127] {
            bits |= value << at;
            at += 7;
        }
        let pixel = bc7(&bits.to_le_bytes()).expect("a block");
        assert!(near(pixel, [1.0, 0.5, 0.0, 1.0]), "{pixel:?}");
        // Pure red as 5:6:5.
        let block = [0, 0xf8, 0, 0, 0, 0, 0, 0];
        assert!(near(bc1(&block).expect("a block"), [1.0, 0.0, 0.0, 1.0]));
        assert!((bc4(&[128; 8]).expect("a block") - 0.5).abs() < 0.01);
    }

    #[test]
    fn small_mips_of_a_cutout_cover_as_much_as_the_large_one() {
        // Blocks of one value: a quarter solid close by, and an even veil in the small
        // mips, whose alpha grows from a quarter to a half.
        let block = |value: u8| [value, value, 0, 0, 0, 0, 0, 0];
        let mip = |side: u32, values: &[u8]| {
            let count = usize::try_from(side.div_ceil(4).pow(2)).unwrap_or_default();
            let blocks = values.iter().cycle().take(count).copied().flat_map(block);
            (side, side, blocks.collect::<Vec<u8>>())
        };
        let mips = [
            mip(512, &[255, 0, 0, 0]),
            mip(256, &[64]),
            mip(128, &[128]),
            mip(64, &[128]),
        ];
        let file = write_file(Format::Bc4, false, 1, &mips);
        let factors = solid_shares(&file, 0.5, |pixel| pixel[0]).expect("a cutout");
        for (factor, expected) in factors.into_iter().zip([1.0, 0.5, 0.5, 0.5]) {
            assert!((factor - expected).abs() < 0.01, "{factors:?}");
        }
        assert_eq!(solid_shares(&file[..40], 0.5, |pixel| pixel[0]), None);
    }

    #[test]
    fn every_mode_reads_exactly_one_block() {
        for number in 0..8 {
            let bits: u128 = u128::MAX << number;
            let pixel = bc7(&bits.to_le_bytes()).expect("a block");
            assert!(near(pixel, [1.0; 4]), "mode {number}: {pixel:?}");
        }
        assert!(bc7(&[0; 16]).is_none(), "a reserved mode");
        assert!(mean(&[0; 40]).is_none());
    }
}
