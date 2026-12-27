//! The body, the face, and the hair of a player.

use serde::Serialize;

use super::random::{Appearance, HAIR_KINDS, Traits, pick};
use super::{asset, body, reference, text};
use crate::GameAssets;
use crate::error::{GameFilesError, Result};
use crate::graph::{AssetRef, Graph, Value};
use crate::material::{Look, Material, TextureUse};
use crate::path_id::path_id;
use crate::store::{Guid, Kind};
use crate::texture::Texture;

const DAMAGED: GameFilesError = GameFilesError::Damaged("a character");

/// Where short hair is painted on the skin.
#[derive(Clone, Serialize)]
struct Cap {
    map: TextureUse,
    /// Linear colour, and how much of it shows.
    color: [f32; 4],
}

/// The game's skin shader. Eyes use it too.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Skin {
    name: String,
    map: Option<TextureUse>,
    normal_map: Option<TextureUse>,
    /// Specular colour, and smoothness in alpha.
    surface_map: Option<TextureUse>,
    /// Occlusion in green, and how much light passes in red.
    scatter_map: Option<TextureUse>,
    detail_map: Option<TextureUse>,
    detail_scale: f32,
    detail_amount: f32,
    /// Factor of the colour.
    brightness: f32,
    tint: [f32; 3],
    /// Range of the specular strength.
    specular: [f32; 2],
    roughness: f32,
    /// Hair of the head by the second set of texture coordinates, and of the face
    /// by the third one.
    caps: [Option<Cap>; 2],
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Hair {
    part: String,
    /// Meshes that stand in below a hat, by the number of the shape less one.
    shapes: Option<String>,
    look: Option<Look>,
}

#[derive(Serialize)]
pub(super) struct Character {
    name: String,
    female: bool,
    /// Prefabs of head, torso, legs, feet, and hands.
    body: [Option<String>; 5],
    /// Hair of the head, the eyebrows, and the face.
    hair: [Option<Hair>; HAIR_KINDS],
    head: Skin,
    skin: Skin,
    eyes: Skin,
}

/// sRGB to linear for one channel.
fn linear(value: f64) -> f64 {
    if value <= 0.04045 {
        value / 12.92
    } else {
        ((value + 0.055) / 1.055).powf(2.4)
    }
}

fn color(graph: &Graph<'_>, value: Value) -> [f64; 4] {
    ["r", "g", "b", "a"].map(|key| graph.number(graph.member(value, key), 1.0))
}

fn narrow<const N: usize>(values: [f64; N]) -> [f32; N] {
    values.map(crate::model::narrow)
}

fn skin(game: &GameAssets, material: AssetRef, brightness: Option<f32>) -> Result<Skin> {
    let entry = game.store.find_kind(&material.0, Kind::Material)?;
    let material = Material::parse(&game.store.read(&entry.ok_or(DAMAGED)?)?)?;
    let find = |names: &[&str], srgb| -> Result<Option<TextureUse>> {
        for guid in names.iter().filter_map(|name| material.texture(name)) {
            if let Some(texture) = Texture::find(&game.store, &guid)? {
                return Ok(Some(texture.reference(srgb)));
            }
        }
        Ok(None)
    };
    Ok(Skin {
        map: find(&["_BaseColorMap", "_MainTex"], true)?,
        normal_map: find(&["_NormalMap", "_BumpMap"], false)?,
        surface_map: find(&["_SpecularMap"], true)?,
        scatter_map: find(&["_ScatterMap"], true)?,
        detail_map: find(&["_DetailNormalMap"], false)?,
        detail_scale: material.number("_DetailScale", 15.0),
        detail_amount: material.number("_DetailAmount", 0.3),
        brightness: brightness.unwrap_or_else(|| material.number("_BaseColorBrightness", 1.0)),
        tint: [1.0; 3],
        specular: [
            material.number("_SpecularMin", 0.0),
            material.number("_SpecularMax", 1.0),
        ],
        roughness: material.number("_Roughness", 1.0),
        caps: [None, None],
        name: material.name,
    })
}

/// The asset that a list of assets has at a value from zero to one.
fn picked(game: &GameAssets, guid: &Guid, list: &str, value: f32) -> Result<Guid> {
    let data = game.data(guid)?;
    let graph = Graph::parse(&data)?;
    let field = graph.field(body(&graph), list);
    let items: Vec<Value> = graph.list(field).collect();
    let item = items.get(pick(items.len(), value)).copied();
    Ok(item.and_then(asset).ok_or(DAMAGED)?.0)
}

/// One kind of hair and the paint that belongs to it.
fn hair(
    game: &GameAssets,
    set: &Guid,
    kind: &str,
    value: f32,
    dye: f32,
) -> Result<(Option<Hair>, Option<Cap>)> {
    let data = game.data(set)?;
    let graph = Graph::parse(&data)?;
    let entries: Vec<Value> = graph.list(graph.field(body(&graph), kind)).collect();
    let Some(&entry) = entries.get(pick(entries.len(), value)) else {
        return Ok((None, None));
    };
    let part = reference(&graph, graph.member(entry, "HairPrefab"))
        .and_then(|guid| game.prefab_path(&guid));
    let shapes = asset(graph.member(entry, "HairSet"));
    let mut hair = part.map(|part| Hair {
        part: part.to_owned(),
        shapes: shapes.map(super::asset_name),
        look: None,
    });
    let Some((colors, _)) = asset(graph.member(entry, "HairDyeCollection")) else {
        return Ok((hair, None));
    };
    let data = game.data(&colors)?;
    let graph = Graph::parse(&data)?;
    let object = body(&graph);
    let variations: Vec<Value> = graph.list(graph.field(object, "Variations")).collect();
    let Some(&dyed) = variations.get(pick(variations.len(), dye)) else {
        return Ok((hair, None));
    };
    if let Some(hair) = &mut hair
        && let Some((material, _)) = asset(graph.member(dyed, "sourceMaterial"))
    {
        hair.look = game.look(&material)?.map(|look| Look::clone(&look));
    }
    let mask = asset(graph.field(object, "capMask"))
        .filter(|_| graph.number(graph.field(object, "applyCap"), 0.0) != 0.0);
    let mask = match mask {
        Some((mask, _)) => Texture::find(&game.store, &mask)?,
        None => None,
    };
    let [r, g, b, a] = color(&graph, graph.member(dyed, "capBaseColor"));
    let cap = mask.map(|mask| Cap {
        map: mask.reference(false),
        color: narrow([linear(r), linear(g), linear(b), a]),
    });
    Ok((hair, cap))
}

/// The tint of the eyes.
fn eye_color(game: &GameAssets, colors: &Guid, value: f32) -> Result<[f32; 3]> {
    let data = game.data(colors)?;
    let graph = Graph::parse(&data)?;
    let colors: Vec<Value> = graph.list(graph.field(body(&graph), "Colours")).collect();
    let picked = colors.get(pick(colors.len(), value)).copied();
    let picked = picked.map(|picked| color(&graph, graph.member(picked, "Tint")));
    let [r, g, b, _] = picked.unwrap_or([1.0; 4]);
    Ok(narrow([r, g, b].map(linear)))
}

/// The set of a gender's characters, by the name of its field in the player prefab.
fn sets(game: &GameAssets, female: bool) -> Result<Guid> {
    let data = game.prefab_data(super::PLAYER)?;
    let graph = Graph::parse(&data)?;
    let key = if female { "FemaleSkin" } else { "MaleSkin" };
    let object = super::items::script(&graph, key).ok_or(DAMAGED)?;
    Ok(asset(graph.field(object, key)).ok_or(DAMAGED)?.0)
}

/// List of the underwear that players can choose.
const UNDERWEAR: &str = "assets/prefabs/clothes/skin/underwear/resources/underwearmanifest.asset";
/// The numbers of the parts that underwear replaces: torso and legs.
const COVERED: [f64; 2] = [4.0, 5.0];

/// The number that a demo has for underwear with this short name. The game takes it from
/// the lowercase name, and some of the names have capital letters.
fn number_of(shortname: &str) -> u32 {
    path_id(&shortname.to_lowercase())
}

/// The torso and the legs that come with chosen underwear. `None` for a part that stays
/// as it is.
fn underwear(game: &GameAssets, chosen: u32, female: bool) -> Result<[Option<String>; 2]> {
    let data = game.store.read(&game.skins.data(UNDERWEAR)?)?;
    let list = Graph::parse(&data)?;
    let kinds: Vec<Value> = list.list(list.field(body(&list), "underwears")).collect();
    for (kind, _) in kinds.into_iter().filter_map(asset) {
        let data = game.data(&kind)?;
        let graph = Graph::parse(&data)?;
        let object = body(&graph);
        if number_of(text(&graph, graph.field(object, "shortname"))) != chosen {
            continue;
        }
        let list = if female {
            "replacementsFemale"
        } else {
            "replacementsMale"
        };
        let parts: Vec<Value> = graph.list(graph.field(object, list)).collect();
        return Ok(COVERED.map(|part| {
            let own = parts.iter().find(|one| {
                (graph.number(graph.member(**one, "skinReplacementType"), 0.0) - part).abs() < 0.5
            })?;
            let guid = reference(&graph, graph.member(*own, "targetReplacement"))?;
            game.prefab_path(&guid).map(str::to_owned)
        }));
    }
    Ok([None, None])
}

/// `underwear` is the number that a demo has for it.
pub(super) fn character(
    game: &GameAssets,
    steam_id: u64,
    chosen: Option<Appearance>,
    underwear: Option<u32>,
) -> Result<Character> {
    let traits = Traits::new(steam_id, chosen);
    let meshes = picked(game, &sets(game, traits.female)?, "Skins", traits.mesh)?;
    let set = picked(game, &meshes, "SubSkins", traits.sub_mesh)?;
    let data = game.data(&set)?;
    let graph = Graph::parse(&data)?;
    let object = body(&graph);
    let linked = |key| asset(graph.field(object, key));
    let between = |low, high| {
        let read = |key| graph.number(graph.field(object, key), 1.0);
        let share = f64::from(traits.skin);
        crate::model::narrow(read(low) + (read(high) - read(low)) * share)
    };
    let bright = between("MinSkinBrightness", "MaxSkinBrightness");
    let material = |key, brightness| skin(game, linked(key).ok_or(DAMAGED)?, Some(brightness));
    let mut head = material("HeadMaterial", bright)?;
    let mut eyes = material(
        "EyeMaterial",
        between("MinEyeBrightness", "MaxEyeBrightness"),
    )?;
    if let Some((colors, _)) = linked("EyeColours") {
        eyes.tint = eye_color(game, &colors, traits.eyes)?;
    }
    let mut hairs = [None, None, None];
    if let Some((set, _)) = linked("HairCollection") {
        for (kind, name) in ["Head", "Eyebrow", "Facial"].into_iter().enumerate() {
            let (part, cap) = hair(game, &set, name, traits.hair[kind], traits.dye)?;
            hairs[kind] = part;
            match kind {
                0 => head.caps[0] = cap,
                2 => head.caps[1] = cap,
                _ => {}
            }
        }
    }
    // The game shows bodies without clothes only when a player switches that on.
    let parts = ["Head", "CensoredTorso", "CensoredLegs", "Feet", "Hands"];
    let mut body = parts.map(|key| {
        let guid = reference(&graph, graph.field(object, key))?;
        game.prefab_path(&guid).map(str::to_owned)
    });
    if let Some(chosen) = underwear {
        // The usual underwear stays when the game files do not have the chosen one.
        let own = self::underwear(game, chosen, traits.female).unwrap_or_default();
        for (part, own) in body[1..=2].iter_mut().zip(own) {
            *part = own.or_else(|| part.take());
        }
    }
    Ok(Character {
        name: text(&graph, graph.field(object, "m_Name")).to_owned(),
        female: traits.female,
        body,
        hair: hairs,
        head,
        skin: material("BodyMaterial", bright)?,
        eyes,
    })
}

#[cfg(test)]
mod tests {
    use super::number_of;

    #[test]
    fn underwear_has_the_number_that_demos_give() {
        assert_eq!(number_of("pinkbikini"), 359_039_573);
        assert_eq!(number_of("Coconutunderwear"), 3_797_783_720);
        assert_eq!(number_of("Grassskirtunderwear"), 4_122_325_535);
    }
}
