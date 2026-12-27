//! Textures (`FGTX`): compressed blocks that go to the graphics card without a change.
//! Version 2, which the skin packs use, may hold each mip as a Zstandard frame.

use std::borrow::Cow;

use crate::bytes::{Section, array, u8_at, u16_at, u32_at, u64_at};
use crate::error::{GameFilesError, Result};
use crate::material::TextureUse;
use crate::store::{Entry, Guid, Kind, Store, hex};

const VERSIONS: std::ops::RangeInclusive<u16> = 1..=2;
/// First version with packed mips.
const PACKED_VERSION: u16 = 2;
const MIP_BYTES: usize = 24;
/// Largest mip with all its layers.
const MAX_MIP_BYTES: u64 = 256 * 1024 * 1024;
/// Bytes that hold the header and the mip table.
const HEAD_BYTES: u64 = 1024;
/// Magic of the texture files that the viewer loads.
const OUTPUT_MAGIC: [u8; 4] = *b"RDPT";
const OUTPUT_VERSION: u32 = 1;
/// Most layers that a texture array may have.
const MAX_LAYERS: u32 = 64;

/// Block formats, by the game's numbers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub(crate) enum Format {
    Bc1 = 1,
    /// Only the arrays of the terrain use it.
    Bc3 = 3,
    Bc4 = 4,
    Bc5 = 5,
    Bc7 = 7,
    Rgba8 = 8,
}

impl Format {
    fn from_id(id: u8) -> Option<Self> {
        Some(match id {
            1 => Self::Bc1,
            3 => Self::Bc3,
            4 => Self::Bc4,
            5 => Self::Bc5,
            7 => Self::Bc7,
            8 => Self::Rgba8,
            _ => return None,
        })
    }

    /// Bytes of one image.
    fn bytes(self, width: u32, height: u32) -> u64 {
        let blocks = u64::from(width.div_ceil(4)) * u64::from(height.div_ceil(4));
        match self {
            Self::Bc1 | Self::Bc4 => blocks * 8,
            Self::Bc3 | Self::Bc5 | Self::Bc7 => blocks * 16,
            Self::Rgba8 => u64::from(width) * u64::from(height) * 4,
        }
    }
}

struct Mip {
    width: u32,
    height: u32,
    offset: u64,
    /// Bytes in the file. Fewer than `size` when the mip is packed.
    stored: u64,
    /// Bytes of all layers, which follow each other.
    size: u64,
}

impl Mip {
    /// The blocks out of the bytes in the file.
    fn unpack<'a>(&self, stored: &'a [u8]) -> Result<Cow<'a, [u8]>> {
        const PACKED: GameFilesError = GameFilesError::Damaged("a packed texture");
        if self.stored == self.size {
            return Ok(Cow::Borrowed(stored));
        }
        let size = usize::try_from(self.size).map_err(|_| PACKED)?;
        let blocks = zstd::bulk::decompress(stored, size).map_err(|_| PACKED)?;
        if blocks.len() != size {
            return Err(PACKED);
        }
        Ok(Cow::Owned(blocks))
    }
}

/// A texture that exists in the game files.
pub(crate) struct Texture {
    entry: Entry,
    format: Format,
    swizzle: [u8; 4],
    /// 1 for a plain texture.
    layers: u32,
    /// Largest first.
    mips: Vec<Mip>,
}

impl Texture {
    /// Find a plain texture. `None` when the game has none with this GUID.
    pub(crate) fn find(store: &Store, guid: &Guid) -> Result<Option<Self>> {
        let Some(entry) = store.find_kind(guid, Kind::Texture)? else {
            return Ok(None);
        };
        let texture = Self::open(store, entry)?;
        if texture.layers != 1 {
            return Err(GameFilesError::Damaged("a material uses a texture array"));
        }
        Ok(Some(texture))
    }

    /// Read the header of a texture or texture array.
    pub(crate) fn open(store: &Store, entry: Entry) -> Result<Self> {
        let head = store.read_part(&entry, 0, HEAD_BYTES)?;
        if head.get(..4) != Some(b"FGTX".as_slice()) {
            return Err(GameFilesError::Damaged("a texture has another type"));
        }
        let version = u16_at(&head, 4).unwrap_or_default();
        if !VERSIONS.contains(&version) {
            return Err(GameFilesError::Unsupported {
                what: "texture",
                version,
            });
        }
        Self::fields(entry, &head, version >= PACKED_VERSION)
            .ok_or(GameFilesError::Damaged("a texture header"))
    }

    fn fields(entry: Entry, head: &[u8], packed: bool) -> Option<Self> {
        let format = Format::from_id(u8_at(head, 0x3c)?)?;
        // A plain texture notes no layers.
        let layers = u32_at(head, 0x5c)?.max(1);
        if layers > MAX_LAYERS {
            return None;
        }
        let table = Section::read(head, 0x60, MIP_BYTES)?;
        let mut mips = Vec::new();
        for index in 0..table.count {
            let at = table.record(index, MIP_BYTES)?;
            let (width, height) = (u32_at(head, at)?, u32_at(head, at + 4)?);
            let mip = Mip {
                width,
                height,
                offset: u64_at(head, at + 8)?,
                stored: u64_at(head, at + 16)?,
                size: format.bytes(width, height).checked_mul(u64::from(layers))?,
            };
            let fits = mip.offset.checked_add(mip.stored)? <= entry.size;
            let whole = mip.stored == mip.size || (packed && mip.stored < mip.size);
            if !fits || !whole || mip.size == 0 || mip.size > MAX_MIP_BYTES {
                return None;
            }
            mips.push(mip);
        }
        mips.sort_by_key(|mip| std::cmp::Reverse(u64::from(mip.width) * u64::from(mip.height)));
        (!mips.is_empty()).then_some(Self {
            entry,
            format,
            swizzle: array(head, 0x3d)?,
            layers,
            mips,
        })
    }

    /// How a material refers to this texture. `color` is false for vectors.
    ///
    /// The file does not say whether its values are sRGB, and Unity converts any
    /// texture that was imported so, also masks. The import settings of the older
    /// client show the rule: everything with one or two channels is linear, and with
    /// more channels all colours, 95 % of the masks, and 70 % of the other maps are
    /// sRGB.
    pub(crate) fn reference(&self, color: bool) -> TextureUse {
        let srgb = color && !matches!(self.format, Format::Bc4 | Format::Bc5);
        let mut id = hex(&self.entry.guid);
        id.push(if srgb { 's' } else { 'l' });
        let channels = ['r', 'g', 'b', 'a']
            .into_iter()
            .zip(self.swizzle)
            .map(|(own, source)| match source {
                1 => '0',
                2 => '1',
                3 => 'r',
                4 => 'g',
                5 => 'b',
                6 => 'a',
                _ => own,
            })
            .collect();
        TextureUse {
            id,
            channels,
            format: self.format as u8,
        }
    }

    /// The texture file for the viewer, without the mips above `limit` pixels.
    pub(crate) fn encode(&self, store: &Store, srgb: bool, limit: u32) -> Result<Vec<u8>> {
        Self::encode_joined(&[self], store, srgb, limit)
    }

    /// One texture file with the layers of several textures of the same shape. Each
    /// mip holds all layers of the first texture, then those of the next.
    pub(crate) fn encode_joined(
        textures: &[&Self],
        store: &Store,
        srgb: bool,
        limit: u32,
    ) -> Result<Vec<u8>> {
        const SHAPE: GameFilesError = GameFilesError::Damaged("textures of different shapes");
        let first = textures.first().ok_or(GameFilesError::Missing)?;
        let shape = |texture: &Self| -> Vec<_> {
            let sides = texture.mips(limit).iter();
            sides.map(|mip| (mip.width, mip.height)).collect()
        };
        let sides = shape(first);
        if textures
            .iter()
            .any(|other| other.format != first.format || shape(other) != sides)
        {
            return Err(SHAPE);
        }
        let layers: u32 = textures.iter().map(|texture| texture.layers).sum();
        let runs = textures
            .iter()
            .map(|texture| texture.blocks(store, limit))
            .collect::<Result<Vec<_>>>()?;
        let mut mips = Vec::with_capacity(sides.len());
        for (index, (width, height)) in sides.iter().enumerate() {
            let mut all = Vec::new();
            for (texture, (at, blocks)) in textures.iter().zip(&runs) {
                let mip = texture.mips(limit).get(index).ok_or(SHAPE)?;
                let stored = byte_range(mip.offset - at, mip.stored).ok_or(SHAPE)?;
                all.extend_from_slice(&mip.unpack(blocks.get(stored).ok_or(SHAPE)?)?);
            }
            mips.push((*width, *height, all));
        }
        Ok(write_file(first.format, srgb, layers, &mips))
    }

    /// The mips up to `limit` pixels, largest first, or the smallest one.
    fn mips(&self, limit: u32) -> &[Mip] {
        let large = self
            .mips
            .partition_point(|mip| mip.width.max(mip.height) > limit);
        &self.mips[large.min(self.mips.len() - 1)..]
    }

    /// The blocks of the mips up to `limit` pixels and their place in the asset. The
    /// game stores them next to each other, so this is one read.
    fn blocks(&self, store: &Store, limit: u32) -> Result<(u64, Vec<u8>)> {
        let mips = self.mips(limit);
        let from = mips.iter().map(|mip| mip.offset).min().unwrap_or_default();
        let to = mips.iter().map(|mip| mip.offset + mip.stored).max();
        let blocks = store.read_part(&self.entry, from, to.unwrap_or(from) - from)?;
        Ok((from, blocks))
    }
}

/// A texture file for the viewer out of its mips: width, height, and blocks of each,
/// the largest first.
///
/// Layout, little endian: magic, version, format, sRGB flag, number of mips, number of
/// layers, two zero words, then width, height, offset, and size of each mip, then the
/// blocks.
pub(crate) fn write_file<T: AsRef<[u8]>>(
    format: Format,
    srgb: bool,
    layers: u32,
    mips: &[(u32, u32, T)],
) -> Vec<u8> {
    const HEAD: usize = 32;
    const RECORD: usize = 16;
    let word = |value: usize| u32::try_from(value).unwrap_or(u32::MAX).to_le_bytes();
    let start = HEAD + RECORD * mips.len();
    let total: usize = mips
        .iter()
        .map(|(_, _, blocks)| blocks.as_ref().len())
        .sum();
    let mut out = Vec::with_capacity(start + total);
    out.extend(OUTPUT_MAGIC);
    out.extend(OUTPUT_VERSION.to_le_bytes());
    out.extend(u32::from(format as u8).to_le_bytes());
    out.extend(u32::from(srgb).to_le_bytes());
    out.extend(word(mips.len()));
    out.extend(layers.to_le_bytes());
    out.resize(HEAD, 0);
    let mut from = start;
    for (width, height, blocks) in mips {
        let size = blocks.as_ref().len();
        out.extend(width.to_le_bytes());
        out.extend(height.to_le_bytes());
        out.extend(word(from));
        out.extend(word(size));
        from += size;
    }
    for (_, _, blocks) in mips {
        out.extend(blocks.as_ref());
    }
    out
}

fn byte_range(from: u64, length: u64) -> Option<std::ops::Range<usize>> {
    let from = usize::try_from(from).ok()?;
    Some(from..from.checked_add(usize::try_from(length).ok()?)?)
}

/// Parse the name that [`Texture::reference`] made: GUID and sRGB flag.
pub(crate) fn parse_id(id: &str) -> Option<(Guid, bool)> {
    if id.len() != 33 || !id.is_ascii() {
        return None;
    }
    let mut guid = [0; 16];
    for (index, byte) in guid.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&id[index * 2..index * 2 + 2], 16).ok()?;
    }
    match &id[32..] {
        "s" => Some((guid, true)),
        "l" => Some((guid, false)),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_reject_other_text() {
        let id = format!("{}s", "0a".repeat(16));
        assert_eq!(parse_id(&id), Some(([10; 16], true)));
        assert_eq!(parse_id(&format!("{}x", "0a".repeat(16))), None);
        assert_eq!(parse_id("../../etc"), None);
        assert_eq!(parse_id(&format!("{}zzl", "0a".repeat(15))), None);
    }

    #[test]
    fn packed_mips_must_have_their_full_size() {
        let blocks = [7; 4096];
        let packed = zstd::bulk::compress(&blocks, 1).expect("packed");
        let mip = |size| Mip {
            width: 64,
            height: 64,
            offset: 0,
            stored: packed.len() as u64,
            size,
        };
        assert_eq!(*mip(4096).unpack(&packed).expect("blocks"), blocks);
        assert!(mip(4000).unpack(&packed).is_err());
        assert!(mip(5000).unpack(&packed).is_err());
        assert!(mip(4096).unpack(&packed[1..]).is_err());
    }

    #[test]
    fn block_sizes_round_up() {
        assert_eq!(Format::Bc1.bytes(1, 1), 8);
        assert_eq!(Format::Bc7.bytes(8, 5), 64);
        assert_eq!(Format::Rgba8.bytes(3, 2), 24);
    }
}
