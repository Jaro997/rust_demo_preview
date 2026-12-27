//! Which character a player is. The game derives everything from the Steam ID with
//! its own random number generator, unless the player has chosen an appearance.
//!
//! Every step must round exactly as the game does, so all of it is single precision.

/// The game's random number generator: a xorshift with 128 bits of state.
struct Random([u32; 4]);

impl Random {
    fn new(seed: u32) -> Self {
        let next = |value: u32| value.wrapping_mul(1_812_433_253).wrapping_add(1);
        let y = next(seed);
        let z = next(y);
        Self([seed, y, z, next(z)])
    }

    /// From one down to zero, as the game's `Random.Range(0f, 1f)`.
    fn range(&mut self) -> f32 {
        let [first, second, third, fourth] = self.0;
        let mixed = first ^ (first << 11);
        let last = fourth ^ (fourth >> 19) ^ mixed ^ (mixed >> 8);
        self.0 = [second, third, fourth, last];
        1.0 - fraction(last)
    }
}

/// The low 23 bits as a number from zero to one.
#[expect(clippy::cast_precision_loss, reason = "23 bits fit single precision")]
fn fraction(bits: u32) -> f32 {
    (bits & 0x7f_ffff) as f32 * 1.192_093E-07
}

/// The generator that belongs to a player and one of their features.
#[expect(
    clippy::cast_possible_truncation,
    reason = "the game keeps the low half as well"
)]
fn random(id: u64, seed: u64) -> Random {
    Random::new(id.wrapping_add(seed) as u32)
}

fn first(id: u64, seed: u64) -> f32 {
    random(id, seed).range()
}

fn third(id: u64, seed: u64) -> f32 {
    let mut random = random(id, seed);
    random.range();
    random.range();
    random.range()
}

/// An appearance that a player has chosen, as the network message holds it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Appearance {
    /// One byte each, from the lowest: gender, skin tone, face, face variant, head
    /// hair, facial hair, eyebrows, and hair dye. Zero means "not chosen".
    pub packed: u64,
    /// The colour of the eyes in the lowest byte.
    pub extra: u32,
}

/// Everything that varies between characters, each from zero to one.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Traits {
    pub(crate) female: bool,
    pub(crate) skin: f32,
    pub(crate) mesh: f32,
    pub(crate) sub_mesh: f32,
    pub(crate) hair: [f32; 3],
    pub(crate) dye: f32,
    pub(crate) eyes: f32,
}

/// Kinds of hair in the order of [`Traits::hair`]: head, eyebrows, and face.
pub(crate) const HAIR_KINDS: usize = 3;

impl Traits {
    pub(crate) fn new(id: u64, chosen: Option<Appearance>) -> Self {
        let hair = first(id, 6338);
        let mut traits = Self {
            female: first(id, 4332) > 0.5,
            skin: third(id, 3975),
            mesh: first(id, 2647),
            sub_mesh: first(id, 4687),
            hair: std::array::from_fn(|kind| hair_of(hair, kind)),
            dye: first(id, 8471),
            eyes: third(id, 7213),
        };
        if let Some(chosen) = chosen {
            let bytes = chosen.packed.to_le_bytes();
            let value = |byte: u8| (byte > 0).then(|| f32::from(byte - 1) / 254.0);
            let [head, brows, face] = &mut traits.hair;
            for (slot, byte) in [
                (&mut traits.skin, bytes[1]),
                (&mut traits.mesh, bytes[2]),
                (&mut traits.sub_mesh, bytes[3]),
                (head, bytes[4]),
                (face, bytes[5]),
                (brows, bytes[6]),
                (&mut traits.dye, bytes[7]),
                (&mut traits.eyes, chosen.extra.to_le_bytes()[0]),
            ] {
                *slot = value(byte).unwrap_or(*slot);
            }
            if let Some(gender) = value(bytes[0]) {
                traits.female = gender > 0.5;
            }
        }
        traits
    }
}

/// Each kind of hair varies on its own, from the one number for all hair.
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "the value lies between zero and 100000"
)]
fn hair_of(hair: f32, kind: usize) -> f32 {
    let seed = (hair * 100_000.0).floor() as u32;
    Random::new(seed.wrapping_add(u32::try_from(kind).unwrap_or(0))).range()
}

/// The entry of a list of this length that a value picks.
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    clippy::cast_precision_loss,
    reason = "the lists are short and the value is not negative"
)]
pub(crate) fn pick(length: usize, value: f32) -> usize {
    ((value * length as f32).floor().max(0.0) as usize).min(length.saturating_sub(1))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_same_id_gives_the_same_character() {
        let id = 76_561_197_960_287_930;
        assert_eq!(Traits::new(id, None), Traits::new(id, None));
        assert_ne!(Traits::new(id, None), Traits::new(id + 1, None));
    }

    #[test]
    fn a_chosen_feature_replaces_only_itself() {
        let id = 76_561_197_960_287_930;
        let own = Traits::new(id, None);
        assert_eq!(Traits::new(id, Some(Appearance::default())), own);
        let chosen = Appearance {
            packed: 0xff | 1 << 8,
            extra: 255,
        };
        let expected = Traits {
            female: true,
            skin: 0.0,
            eyes: 1.0,
            ..own
        };
        assert_eq!(Traits::new(id, Some(chosen)), expected);
    }

    #[test]
    fn picks_stay_inside_the_list() {
        assert_eq!([pick(4, 0.0), pick(4, 0.26), pick(4, 1.0)], [0, 1, 3]);
        assert_eq!(pick(0, 0.5), 0);
    }
}
