//! The few textures that the terrain, the roads, and the water use, by fixed names.

use std::ops::Range;

/// Paths of the textures. The two arrays of the terrain stand next to each other.
pub(crate) const PATHS: [&str; 8] = [
    "assets/content/nature/terrain/atlas/terrain4_albedo_array.asset",
    "assets/content/nature/terrain/atlas/terrain4_normal_array.asset",
    "assets/content/textures/generic/road_a/road_a_bc.png",
    "assets/content/textures/generic/road_a/road_a_nrm.png",
    "assets/content/textures/generic/road_a/road_a_mg.png",
    "assets/content/nature/water/content/textures/fallback-normals1.tif",
    "assets/content/nature/water/content/textures/fallback-normals2.tif",
    "assets/content/nature/water/content/textures/default-foam.tif",
];

/// Places in [`PATHS`] of the textures behind a name, and whether the graphics card
/// has to decode their colours from sRGB.
///
/// The game keeps smoothness, height, and occlusion as sRGB values too, next to the
/// normals in the second array.
pub(crate) fn parts(name: &str) -> Option<(Range<usize>, bool)> {
    Some(match name {
        "layers" => (0..2, true),
        "road-color" => (2..3, true),
        "road-normal" => (3..4, false),
        "road-smoothness" => (4..5, false),
        "water-waves" => (5..6, false),
        "water-swell" => (6..7, false),
        "water-foam" => (7..8, false),
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Sides of the mips of a test texture, smallest first as the game stores them.
    const SIDES: [u32; 3] = [4, 8, 16];

    /// A texture whose blocks hold the number of their layer, after `first`.
    fn texture(format: u8, layers: u32, first: u8) -> Vec<u8> {
        let images = layers.max(1);
        let block = if matches!(format, 1 | 4) { 8 } else { 16 };
        let mut file = vec![0; 0x90 + 24 * SIDES.len()];
        file[..4].copy_from_slice(b"FGTX");
        file[4] = 1;
        file[0x3c] = format;
        file[0x5c..0x60].copy_from_slice(&layers.to_le_bytes());
        file[0x60..0x68].copy_from_slice(&0x90_u64.to_le_bytes());
        file[0x68..0x70].copy_from_slice(&(SIDES.len() as u64).to_le_bytes());
        for (index, side) in SIDES.iter().enumerate() {
            let size = usize::try_from(side / 4 * (side / 4)).expect("a small side") * block;
            let record = 0x90 + 24 * (SIDES.len() - 1 - index);
            let place = [file.len() as u64, (size * images as usize) as u64];
            file[record..record + 4].copy_from_slice(&side.to_le_bytes());
            file[record + 4..record + 8].copy_from_slice(&side.to_le_bytes());
            file[record + 8..record + 16].copy_from_slice(&place[0].to_le_bytes());
            file[record + 16..record + 24].copy_from_slice(&place[1].to_le_bytes());
            for layer in 0..images {
                let value = first + u8::try_from(layer).expect("few layers");
                file.extend(std::iter::repeat_n(value, size));
            }
        }
        file
    }

    /// An install with these textures, each in a file of its own.
    fn install(textures: &[(&str, Vec<u8>)]) -> tempfile::TempDir {
        const HEADER: usize = 0x90;
        let root = tempfile::tempdir().expect("tempdir");
        let content = root.path().join(crate::CONTENT_FOLDER);
        let (mut entries, mut offsets, mut text) = (Vec::new(), Vec::new(), Vec::new());
        for (number, (path, file)) in (0_u8..).zip(textures) {
            let key = [number + 1; 32];
            let name = format!("{:02x}", number + 1);
            let folder = content.join("store/blobs").join(&name);
            std::fs::create_dir_all(&folder).expect("folder");
            std::fs::write(folder.join(name.repeat(32)), file).expect("blob");
            let mut entry = [0_u8; 120];
            entry[0] = number;
            entry[24..56].copy_from_slice(&key);
            entry[96..104].copy_from_slice(&(file.len() as u64).to_le_bytes());
            entry[104] = 14;
            entry[112..116].fill(0xff);
            entries.extend(entry);
            offsets.extend(u32::try_from(text.len()).expect("short").to_le_bytes());
            text.extend(path.bytes());
        }
        offsets.extend(u32::try_from(text.len()).expect("short").to_le_bytes());
        let mut index = vec![0; HEADER];
        index[..4].copy_from_slice(b"FPAK");
        index[4] = 6;
        let entries_end = HEADER + entries.len();
        let text_at = entries_end + offsets.len();
        for (at, value) in [
            (0x10, text_at + text.len()),
            (0x20, HEADER),
            (0x28, textures.len()),
            (0x30, entries_end),
            (0x40, entries_end),
            (0x50, text_at),
        ] {
            index[at..at + 8].copy_from_slice(&(value as u64).to_le_bytes());
        }
        index.extend([entries, offsets, text].concat());
        std::fs::write(content.join(crate::INDEX_FILE), index).expect("index");
        root
    }

    fn words(file: &[u8], from: usize) -> Vec<u32> {
        let words = file[from..].as_chunks::<4>().0;
        words.iter().map(|word| u32::from_le_bytes(*word)).collect()
    }

    #[test]
    fn the_two_arrays_become_one() {
        let game = install(&[
            // The game writes its paths with capitals.
            (&PATHS[1].to_uppercase(), texture(3, 2, 10)),
            ("assets/other.png", texture(7, 0, 99)),
            (PATHS[0], texture(3, 2, 20)),
        ]);
        let game = crate::GameAssets::open(game.path()).expect("a store");
        let file = game.ground("layers", 8).expect("the arrays");
        assert_eq!(&file[..4], b"RDPT");
        // Version, format, sRGB, mips, layers.
        assert_eq!(words(&file, 4)[..5], [1, 3, 1, 2, 4]);
        // Mips of 8 and 4 pixels: 4 blocks and 1 block for each of the 4 layers.
        assert_eq!(words(&file, 32)[..8], [8, 8, 64, 256, 4, 4, 320, 64]);
        let layers = |from: usize, size: usize| -> Vec<u8> {
            (0..4).map(|layer| file[from + layer * size]).collect()
        };
        assert_eq!(layers(64, 64), [20, 21, 10, 11]);
        assert_eq!(layers(320, 16), [20, 21, 10, 11]);
        assert_eq!(file.len(), 384);
        // A limit below the smallest mip still gives that one.
        assert_eq!(words(&game.ground("layers", 0).expect("a mip"), 32)[0], 4);
    }

    #[test]
    fn a_missing_or_damaged_texture_is_an_error() {
        let mut short = texture(7, 0, 1);
        short.truncate(short.len() - 1);
        let game = install(&[
            (PATHS[0], texture(3, 2, 20)),
            (PATHS[1], texture(3, 3, 20)),
            (PATHS[2], short),
            (PATHS[4], texture(4, 65, 1)),
        ]);
        let game = crate::GameAssets::open(game.path()).expect("a store");
        assert!(matches!(
            game.ground("road-normal", 512),
            Err(crate::GameFilesError::Missing)
        ));
        assert!(matches!(
            game.ground("other", 512),
            Err(crate::GameFilesError::Missing)
        ));
        for name in ["road-color", "road-smoothness"] {
            assert!(matches!(
                game.ground(name, 512),
                Err(crate::GameFilesError::Damaged(_))
            ));
        }
        // The number of layers may differ, the size may not.
        assert!(game.ground("layers", 512).is_ok());
    }

    #[test]
    fn only_the_fixed_names_exist() {
        for name in ["layers", "road-color", "road-normal", "road-smoothness"] {
            let (parts, _) = parts(name).expect("a known name");
            assert!(PATHS.get(parts).is_some_and(|paths| !paths.is_empty()));
        }
        assert_eq!(parts(PATHS[0]), None);
        assert_eq!(parts(""), None);
    }
}
