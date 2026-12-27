//! The number that a demo and a map use for a prefab, and a demo for a bone: the first
//! four bytes of the MD5 digest of the lowercase text, as a little endian number.
//!
//! The pinned prefab snapshot does not list monuments and other parts of the
//! landscape, but an installed game has their paths.

/// Rotation of each step, for the four rounds of sixteen.
const TURNS: [[u32; 4]; 4] = [
    [7, 12, 17, 22],
    [5, 9, 14, 20],
    [4, 11, 16, 23],
    [6, 10, 15, 21],
];
/// Bytes of one MD5 block.
const BLOCK: usize = 64;

/// Constant of each step: the fraction of a sine, as RFC 1321 defines it.
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "the product is below two to the power of 32"
)]
fn sine(step: u32) -> u32 {
    (f64::from(step + 1).sin().abs() * 4_294_967_296.0) as u32
}

/// First word of the MD5 digest of `text`.
fn first_word(text: &[u8]) -> u32 {
    let mut data = text.to_vec();
    data.push(0x80);
    while data.len() % BLOCK != BLOCK - 8 {
        data.push(0);
    }
    data.extend((text.len() as u64 * 8).to_le_bytes());
    let mut state = [0x6745_2301_u32, 0xefcd_ab89, 0x98ba_dcfe, 0x1032_5476];
    for block in data.as_chunks::<BLOCK>().0 {
        let words = block.as_chunks::<4>().0;
        let mut now = state;
        for step in 0..64_u32 {
            let [first, x, y, z] = now;
            let (mixed, word) = match step / 16 {
                0 => (x & y | !x & z, step),
                1 => (z & x | !z & y, 5 * step + 1),
                2 => (x ^ y ^ z, 3 * step + 5),
                _ => (y ^ (x | !z), 7 * step),
            };
            let word = u32::from_le_bytes(words[word as usize % 16]);
            let turn = TURNS[step as usize / 16][step as usize % 4];
            let sum = first
                .wrapping_add(mixed)
                .wrapping_add(sine(step))
                .wrapping_add(word);
            now = [z, x.wrapping_add(sum.rotate_left(turn)), x, y];
        }
        for (total, own) in state.iter_mut().zip(now) {
            *total = total.wrapping_add(own);
        }
    }
    state[0]
}

/// The number of the prefab with this lowercase path, or of the bone with this name.
pub fn path_id(path: &str) -> u32 {
    first_word(path.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::path_id;

    #[test]
    fn a_bone_has_the_number_of_its_name() {
        // The parent of every lock in a demo.
        assert_eq!(path_id("lock"), 398_780_380);
    }
}
