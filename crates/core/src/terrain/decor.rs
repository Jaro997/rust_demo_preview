//! Map decor selection.
//!
//! `select_decor` keeps every placement that can show something: rocks and other
//! pinned decor, monuments, tunnels, power lines, and small props. A viewer whose user
//! has the game installed draws them all. Any other viewer draws the pinned decor
//! prefabs and ignores the rest.
//!
//! The list of pinned prefabs comes from the pinned prefab catalog (`data/prefabs.json`,
//! revision [`crate::catalog::CATALOG_REVISION`]): every ID names a prefab under
//! `assets/bundled/prefabs/autospawn/decor/`. This list is the single source:
//! the assets crate reads [`decor_prefab_ids`] for its decor kind, model
//! selection, and tests.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use serde::Deserialize;

use crate::contract::DecorPlacement;

use super::map_file::PrefabPlacement;

/// Manifest byte budget reserved for decor placements.
const DECOR_BYTE_BUDGET: usize = 2 * 1024 * 1024;

/// Worst-case manifest JSON bytes of one placement.
///
/// A placement is `{"prefabId":4294967295,"position":[...],"rotation":[...],
/// "scale":[...]}`. A float32 can print as `-3.4028235e38` (13 bytes), so one
/// triple array is `3 * 13 + 2` brackets `+ 2` commas = 43 bytes. The three
/// arrays take 129 bytes, and the key names, separators, and braces take about
/// 56 more, so the constant rounds the 185-byte worst case up to 190.
const DECOR_PLACEMENT_BYTES: usize = 190;

/// Largest number of decor placements kept in one manifest.
///
/// `DECOR_BYTE_BUDGET / DECOR_PLACEMENT_BYTES` = 11,037 placements fill the
/// 2 MiB reserved for decor. The cap is rounded down to the next 1,000, which
/// leaves 7 KiB of slack in that budget and 2 MiB of the 4 MiB manifest limit
/// for the indexes and required assets. `finish` drops more placements when the
/// rest of the manifest is still too large.
pub(crate) const MAX_DECOR_PLACEMENTS: usize =
    DECOR_BYTE_BUDGET / DECOR_PLACEMENT_BYTES / 1_000 * 1_000;

/// Map prefab IDs with viewer models, sorted for binary search.
const DECOR_PREFAB_IDS: [u32; 64] = [
    84_019_840,
    162_783_028,
    272_246_892,
    276_134_416,
    291_142_845,
    294_952_495,
    317_461_090,
    342_332_366,
    364_300_142,
    506_347_060,
    598_565_442,
    728_010_131,
    732_484_098,
    835_824_009,
    1_077_083_573,
    1_220_149_082,
    1_309_014_915,
    1_507_700_658,
    1_526_282_761,
    1_591_169_581,
    1_606_325_609,
    1_636_154_180,
    1_657_861_052,
    1_698_435_108,
    1_737_704_643,
    1_840_273_428,
    1_938_976_908,
    2_175_806_731,
    2_257_766_461,
    2_263_966_948,
    2_387_271_197,
    2_506_672_559,
    2_515_908_409,
    2_534_567_777,
    2_631_061_500,
    2_663_389_168,
    2_701_343_650,
    2_713_318_896,
    2_741_295_605,
    2_766_539_350,
    2_939_550_396,
    2_971_042_728,
    3_024_342_991,
    3_043_824_457,
    3_049_282_811,
    3_101_594_928,
    3_156_217_868,
    3_185_742_535,
    3_195_658_030,
    3_297_956_486,
    3_464_059_523,
    3_500_620_592,
    3_529_635_362,
    3_572_220_154,
    3_631_964_820,
    3_806_991_594,
    3_830_715_959,
    3_990_389_305,
    3_998_037_335,
    4_006_178_246,
    4_033_141_811,
    4_034_610_259,
    4_072_435_111,
    4_080_196_877,
];

/// Map prefabs without anything to see: sounds, spawners, triggers, volumes, loot
/// spawns, and markers. Sorted for binary search. The IDs come from the prefabs of an
/// installed game that have no visible mesh.
const INVISIBLE_PREFAB_IDS: [u32; 195] = [
    2_933_198,
    22_434_726,
    71_402_610,
    79_883_367,
    98_396_018,
    131_040_489,
    137_501_265,
    168_697_730,
    178_719_473,
    184_172_545,
    193_278_483,
    244_382_885,
    251_735_616,
    270_471_765,
    276_720_697,
    283_778_897,
    313_020_919,
    316_558_065,
    322_083_179,
    330_621_420,
    366_633_507,
    372_889_267,
    408_078_464,
    427_381_544,
    432_403_891,
    469_679_773,
    506_215_165,
    508_508_557,
    514_467_937,
    593_331_354,
    618_453_427,
    619_264_397,
    623_395_831,
    624_857_933,
    641_683_255,
    644_059_193,
    694_658_441,
    749_938_070,
    765_798_322,
    781_396_105,
    781_838_418,
    787_806_833,
    791_054_733,
    807_780_360,
    810_824_759,
    816_064_497,
    833_428_709,
    865_560_838,
    918_345_874,
    922_765_448,
    936_524_901,
    1_033_686_136,
    1_049_750_369,
    1_076_121_145,
    1_140_854_216,
    1_165_979_067,
    1_173_758_165,
    1_203_064_475,
    1_206_870_171,
    1_208_949_576,
    1_251_165_925,
    1_289_331_656,
    1_307_604_950,
    1_311_846_197,
    1_322_793_967,
    1_324_214_617,
    1_380_367_973,
    1_394_398_568,
    1_396_337_127,
    1_408_914_555,
    1_428_457_674,
    1_440_656_070,
    1_451_466_989,
    1_454_965_913,
    1_474_768_327,
    1_502_152_781,
    1_510_201_832,
    1_519_523_927,
    1_536_678_829,
    1_556_864_240,
    1_565_772_976,
    1_572_428_470,
    1_587_311_116,
    1_600_431_034,
    1_643_113_117,
    1_654_744_457,
    1_714_545_561,
    1_716_199_441,
    1_720_269_660,
    1_723_356_008,
    1_724_395_471,
    1_796_863_809,
    1_843_973_720,
    1_862_420_473,
    1_960_680_350,
    1_994_910_014,
    1_995_839_277,
    2_042_207_134,
    2_051_117_882,
    2_112_318_415,
    2_119_241_862,
    2_119_696_825,
    2_148_869_167,
    2_202_522_086,
    2_208_164_178,
    2_224_594_050,
    2_225_407_879,
    2_229_438_315,
    2_273_694_285,
    2_291_464_081,
    2_301_026_555,
    2_330_599_089,
    2_337_729_470,
    2_368_952_222,
    2_389_956_165,
    2_408_525_936,
    2_462_819_549,
    2_486_800_063,
    2_499_231_611,
    2_559_516_484,
    2_580_542_738,
    2_637_346_832,
    2_646_180_559,
    2_678_767_843,
    2_727_267_833,
    2_749_405_185,
    2_789_666_127,
    2_807_973_727,
    2_855_395_577,
    2_857_743_587,
    2_889_146_340,
    2_906_248_906,
    2_913_715_266,
    2_997_114_422,
    3_000_049_339,
    3_000_280_940,
    3_009_986_025,
    3_021_867_098,
    3_038_524_223,
    3_063_802_692,
    3_071_563_544,
    3_073_835_983,
    3_114_132_903,
    3_143_506_515,
    3_151_392_034,
    3_170_087_903,
    3_173_379_894,
    3_191_505_458,
    3_217_429_507,
    3_224_970_585,
    3_266_774_276,
    3_276_026_193,
    3_282_300_153,
    3_298_043_281,
    3_381_066_643,
    3_402_722_009,
    3_453_089_031,
    3_462_129_927,
    3_467_658_707,
    3_478_105_708,
    3_490_200_534,
    3_521_578_167,
    3_527_151_681,
    3_540_480_189,
    3_571_862_586,
    3_581_403_810,
    3_587_544_848,
    3_590_920_894,
    3_594_420_605,
    3_610_922_497,
    3_698_016_822,
    3_789_233_041,
    3_797_870_717,
    3_816_007_512,
    3_843_853_141,
    3_872_496_644,
    3_903_362_521,
    3_909_183_346,
    3_914_301_164,
    3_950_246_854,
    3_954_780_668,
    3_960_558_419,
    3_968_427_313,
    4_038_256_162,
    4_069_184_361,
    4_078_398_842,
    4_098_988_556,
    4_102_731_676,
    4_104_619_618,
    4_122_326_176,
    4_131_904_318,
    4_139_387_202,
    4_190_049_974,
    4_223_683_492,
    4_230_594_938,
];

/// Pinned decor prefab IDs, in ascending order.
///
/// The asset classifier and model selection read this list, so the decor set
/// has one source.
#[must_use]
pub fn decor_prefab_ids() -> &'static [u32] {
    &DECOR_PREFAB_IDS
}

/// True when `prefab_id` is one of the pinned decor prefabs.
#[must_use]
pub fn is_decor_prefab(prefab_id: u32) -> bool {
    DECOR_PREFAB_IDS.binary_search(&prefab_id).is_ok()
}

/// How much a map loses without a placement. Lower ranks stay longest when the
/// placements exceed a limit.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Rank {
    /// Pinned decor, which every viewer can draw.
    Landmark,
    /// Monuments and the like. Most of them are not in the pinned catalog.
    Place,
    /// Trees and small things that the map author put down one by one.
    Prop,
}

impl Rank {
    fn of(prefab_id: u32) -> Self {
        if is_decor_prefab(prefab_id) {
            return Self::Landmark;
        }
        if props().contains(&prefab_id) {
            Self::Prop
        } else {
            Self::Place
        }
    }
}

/// Prefabs of the pinned catalog that are neither monuments nor landscape.
fn props() -> &'static HashSet<u32> {
    static PROPS: OnceLock<HashSet<u32>> = OnceLock::new();
    PROPS.get_or_init(|| read_props(crate::catalog::PREFABS_JSON).unwrap_or_default())
}

fn read_props(json: &str) -> Option<HashSet<u32>> {
    #[derive(Deserialize)]
    struct File {
        prefabs: HashMap<String, Prefab>,
    }
    #[derive(Deserialize)]
    struct Prefab {
        path: String,
    }
    let file: File = serde_json::from_str(json).ok()?;
    let props = file
        .prefabs
        .into_iter()
        .filter_map(|(id, Prefab { path })| {
            let prop = !path.starts_with(PLACES) || path.starts_with(PLANTS);
            prop.then(|| id.parse().ok()).flatten()
        });
    Some(props.collect())
}

/// Folder of the prefabs that the map generator places.
const PLACES: &str = "assets/bundled/prefabs/autospawn/";
/// Folder of the trees, bushes, and ores among them.
const PLANTS: &str = "assets/bundled/prefabs/autospawn/resource/";

/// Keep the placements that can show something as manifest-ready values, the most
/// important ones first.
///
/// Stops at [`MAX_DECOR_PLACEMENTS`] and appends one warning to `warnings` when
/// placements are dropped. `finish` drops from the end when the manifest is too large.
pub(crate) fn select_decor(
    placements: &[PrefabPlacement],
    warnings: &mut Vec<String>,
) -> Vec<DecorPlacement> {
    let mut ranks = HashMap::new();
    let mut kept: Vec<(Rank, &PrefabPlacement)> = placements
        .iter()
        .filter(|placement| {
            INVISIBLE_PREFAB_IDS
                .binary_search(&placement.prefab_id)
                .is_err()
        })
        .map(|placement| {
            let id = placement.prefab_id;
            (*ranks.entry(id).or_insert_with(|| Rank::of(id)), placement)
        })
        .collect();
    // The sort keeps the order of the map inside each rank.
    kept.sort_by_key(|(rank, _)| *rank);
    let dropped = kept.len().saturating_sub(MAX_DECOR_PLACEMENTS);
    if dropped > 0 {
        warnings.push(format!(
            "{dropped} decor placement(s) dropped at the limit of {MAX_DECOR_PLACEMENTS}."
        ));
    }
    kept.truncate(MAX_DECOR_PLACEMENTS);
    kept.into_iter()
        .map(|(_, placement)| DecorPlacement {
            prefab_id: placement.prefab_id,
            position: placement.position,
            rotation: placement.rotation,
            scale: placement.scale,
        })
        .collect()
}

#[cfg(test)]
mod tests;
