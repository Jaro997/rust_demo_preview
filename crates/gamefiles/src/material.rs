//! Render materials (`FMTL` version 2) and how the viewer should draw them.

use std::collections::{HashMap, HashSet};

use serde::Serialize;

use crate::bytes::{Section, Strings, array, floats, index_at, u8_at, u16_at, u32_at};
use crate::error::{GameFilesError, Result};
use crate::store::Guid;

const VERSION: u16 = 2;
const TEXTURE_BYTES: usize = 72;
const PROPERTY_BYTES: usize = 24;
/// Kinds of texture slots; the others are not set or not flat.
const FLAT_TEXTURE: u32 = 1;
const MISSING_TEXTURE: u32 = 4;
/// Colour of skin whose texture the game picks per player, in linear light.
const SKIN_COLOR: [f32; 3] = [0.36, 0.19, 0.12];
/// Tint of desert rocks, in linear light. The picture itself is a dark grey.
const ARID_GROUND: [f32; 3] = [1.5, 1.08, 0.72];

/// Scale and offset of texture coordinates.
pub(crate) type UvTransform = [f32; 4];
const PLAIN_UV: UvTransform = [1.0, 1.0, 0.0, 0.0];

/// A material as the game stores it.
#[derive(Clone)]
pub(crate) struct Material {
    pub(crate) name: String,
    /// Unity path of the shader.
    shader: String,
    class: u8,
    cull: u8,
    cutoff: f32,
    color: [f32; 4],
    uv: UvTransform,
    base: Option<Guid>,
    normal: Option<Guid>,
    textures: HashMap<String, (Guid, UvTransform)>,
    /// Slots that name a texture which the game does not ship.
    missing: HashSet<String>,
    properties: HashMap<String, [f32; 4]>,
    keywords: Vec<String>,
}

impl Material {
    pub(crate) fn parse(data: &[u8]) -> Result<Self> {
        if data.get(..4) != Some(b"FMTL".as_slice()) {
            return Err(GameFilesError::Damaged("a material has another type"));
        }
        let version = u16_at(data, 4).unwrap_or_default();
        if version != VERSION {
            return Err(GameFilesError::Unsupported {
                what: "material",
                version,
            });
        }
        Self::fields(data).ok_or(GameFilesError::Damaged("a material table"))
    }

    fn fields(data: &[u8]) -> Option<Self> {
        let section = |index: usize, size| Section::read(data, 0xb0 + 16 * index, size);
        let strings = Strings::read(data, 0xb0 + 16 * 5)?;
        let text = |index: usize| strings.get(data, index).to_owned();
        let slots = section(0, TEXTURE_BYTES)?;
        // The number of a slot that is not set lies past the end of the table.
        let slot = |index: usize| -> Option<Guid> {
            let at = slots.record(index, TEXTURE_BYTES)?;
            if u32_at(data, at + 4)? != FLAT_TEXTURE {
                return None;
            }
            array(data, at + 8)
        };
        let mut textures = HashMap::new();
        let mut missing = HashSet::new();
        for index in 0..slots.count {
            let at = slots.record(index, TEXTURE_BYTES)?;
            let name = text(index_at(data, at)?);
            if u32_at(data, at + 4)? == MISSING_TEXTURE {
                missing.insert(name);
            } else if let Some(guid) = slot(index) {
                textures.insert(name, (guid, floats(data, at + 56)?));
            }
        }
        let table = section(1, PROPERTY_BYTES)?;
        let mut properties = HashMap::new();
        for index in 0..table.count {
            let at = table.record(index, PROPERTY_BYTES)?;
            properties.insert(text(index_at(data, at)?), floats(data, at + 8)?);
        }
        let words = section(2, 4)?;
        Some(Self {
            name: text(0),
            shader: text(1),
            class: u8_at(data, 0x60)?,
            cull: u8_at(data, 0x62)?,
            color: floats(data, 0x6c)?,
            uv: floats(data, 0x7c)?,
            base: index_at(data, 0x8c).and_then(slot),
            normal: index_at(data, 0x90).and_then(slot),
            cutoff: floats::<1>(data, 0x94)?[0],
            textures,
            missing,
            properties,
            keywords: (0..words.count)
                .map(|index| Some(text(index_at(data, words.record(index, 4)?)?)))
                .collect::<Option<_>>()?,
        })
    }

    /// The material with the changes of a skin, which the game makes in the same way.
    pub(crate) fn painted(&self, paint: &Paint) -> Self {
        /// Below this the game does not cut anything out.
        const LEAST_CUTOFF: f32 = 0.1;
        let mut own = self.clone();
        for (name, value) in &paint.floats {
            own.properties.insert(name.clone(), [*value, 0.0, 0.0, 0.0]);
            // A see-through material blends as before.
            if name == "_Cutoff" && own.class <= 1 {
                let cuts = *value > LEAST_CUTOFF;
                own.class = u8::from(cuts);
                own.cutoff = if cuts { *value } else { 0.0 };
            }
        }
        for (name, [r, g, b]) in &paint.colors {
            let color = [*r, *g, *b, 1.0];
            if name == "_Color" {
                own.color = linear_color(color);
            }
            own.properties.insert(name.clone(), color);
        }
        for (name, texture) in &paint.textures {
            match name.as_str() {
                "_MainTex" => own.base = *texture,
                "_BumpMap" => own.normal = *texture,
                "_EmissionMap" if texture.is_some() && !own.keyword("_EMISSION") => {
                    own.keywords.push("_EMISSION".to_owned());
                }
                _ => {}
            }
            own.missing.remove(name);
            match texture {
                Some(texture) => {
                    let uv = own.uv_of(name);
                    own.textures.insert(name.clone(), (*texture, uv));
                }
                None => drop(own.textures.remove(name)),
            }
        }
        own
    }

    pub(crate) fn number(&self, name: &str, default: f32) -> f32 {
        self.properties.get(name).map_or(default, |value| value[0])
    }

    pub(crate) fn vector(&self, name: &str) -> Option<[f32; 4]> {
        self.properties.get(name).copied()
    }

    fn keyword(&self, name: &str) -> bool {
        self.keywords.iter().any(|word| word == name)
    }

    pub(crate) fn texture(&self, name: &str) -> Option<Guid> {
        self.textures.get(name).map(|(guid, _)| *guid)
    }

    /// Smallest cover of a cut-out material.
    pub(crate) fn cutoff(&self) -> f32 {
        self.cutoff
    }

    /// Nothing shines through it. The cover of its picture means something else then.
    pub(crate) fn is_whole(&self) -> bool {
        self.class == 0
    }

    fn uv_of(&self, name: &str) -> UvTransform {
        self.textures.get(name).map_or(PLAIN_UV, |(_, uv)| *uv)
    }

    /// File name of the shader without its extension.
    pub(crate) fn shader_name(&self) -> &str {
        let name = self.shader.rsplit('/').next().unwrap_or("");
        name.strip_suffix(".shader").unwrap_or(name)
    }
}

/// Changes that a skin makes to a material. The names are those of the shader.
#[derive(Debug, Default)]
pub(crate) struct Paint {
    pub(crate) floats: Vec<(String, f32)>,
    /// As in the editor: sRGB, and linear for light.
    pub(crate) colors: Vec<(String, [f32; 3])>,
    /// `None` takes a texture away.
    pub(crate) textures: Vec<(String, Option<Guid>)>,
}

/// How the alpha channel is used.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Mode {
    Opaque,
    Mask,
    Blend,
}

/// A texture that a material uses.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct TextureUse {
    /// Name of the texture on the asset server.
    pub(crate) id: String,
    /// Where each channel comes from: `r`, `g`, `b`, `a`, `0`, or `1`.
    pub(crate) channels: String,
    /// Number of the block format, as in the texture file.
    pub(crate) format: u8,
}

/// A second surface painted over the first through a mask.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Layer {
    pub(crate) map: Option<TextureUse>,
    pub(crate) uv: UvTransform,
    /// The picture uses the second set of texture coordinates.
    pub(crate) map_second: bool,
    pub(crate) color: [f32; 4],
    pub(crate) mask: Option<TextureUse>,
    pub(crate) mask_uv: UvTransform,
    /// The mask uses the second set of texture coordinates.
    pub(crate) mask_second: bool,
    pub(crate) invert: bool,
    /// Channel of the vertex colours that scales the mask.
    pub(crate) vertex: usize,
    pub(crate) factor: f32,
    pub(crate) falloff: f32,
}

/// A fine tiled picture that multiplies the surface. It is grey on average, and its
/// middle grey changes nothing.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Grain {
    pub(crate) map: TextureUse,
    pub(crate) normal_map: Option<TextureUse>,
    pub(crate) uv: UvTransform,
    /// It uses the second set of texture coordinates.
    pub(crate) second: bool,
    pub(crate) strength: f32,
    pub(crate) normal_scale: f32,
}

/// What decides where the ground around an object covers it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum CoverBy {
    /// Surfaces that face upwards.
    Slope,
    /// The painted vertex data, in alpha.
    Paint,
    /// A mask texture.
    Mask,
}

/// Snow, grass, or sand from the ground on top of a rock.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct Cover {
    pub(crate) by: CoverBy,
    pub(crate) mask: Option<TextureUse>,
    /// Weight of the upward part of the normal.
    pub(crate) up: f32,
    pub(crate) factor: f32,
    pub(crate) falloff: f32,
}

/// Light that shines through leaves.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct Leaf {
    /// Black where the plant is solid, as on its bark.
    pub(crate) map: TextureUse,
    pub(crate) color: [f32; 3],
}

/// A material that is reduced to one colour for each vertex.
pub(crate) struct FlatPaint {
    /// Linear light, and how much of the surface is there.
    pub(crate) base: [f32; 4],
    layers: Vec<FlatLayer>,
}

struct FlatLayer {
    color: [f32; 3],
    mask: f32,
    vertex: usize,
    falloff: f32,
}

impl FlatPaint {
    /// Linear colour and cover of a vertex with this painted data.
    pub(crate) fn at(&self, painted: [u8; 4]) -> [f32; 4] {
        let [mut r, mut g, mut b, cover] = self.base;
        for layer in &self.layers {
            let amount = layer.mask * f32::from(painted[layer.vertex]) / 255.0;
            let amount = amount.max(0.0).powf(layer.falloff).min(1.0);
            let mix = |own: f32, over: f32| own + (over - own) * amount;
            r = mix(r, layer.color[0]);
            g = mix(g, layer.color[1]);
            b = mix(b, layer.color[2]);
        }
        [r, g, b, cover]
    }
}

/// Everything the viewer needs to draw a material.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "each one is an independent switch of the material"
)]
pub(crate) struct Look {
    pub(crate) name: String,
    pub(crate) mode: Mode,
    pub(crate) cutoff: f32,
    pub(crate) double_sided: bool,
    /// A thin layer on another surface.
    pub(crate) decal: bool,
    /// Linear colour and opacity.
    pub(crate) color: [f32; 4],
    pub(crate) uv: UvTransform,
    pub(crate) map: Option<TextureUse>,
    pub(crate) normal_map: Option<TextureUse>,
    pub(crate) normal_scale: f32,
    pub(crate) occlusion_map: Option<TextureUse>,
    pub(crate) occlusion_strength: f32,
    /// Smoothness in alpha, and either metalness in red or the specular colour.
    pub(crate) surface_map: Option<TextureUse>,
    /// The surface map or colour gives the specular colour instead of the metalness.
    pub(crate) specular_workflow: bool,
    pub(crate) smoothness: f32,
    pub(crate) metalness: f32,
    pub(crate) specular: [f32; 3],
    pub(crate) emission: [f32; 3],
    pub(crate) emission_map: Option<TextureUse>,
    /// The colours of the vertices multiply the material.
    pub(crate) vertex_colors: bool,
    /// Which parts of the vertex colours do: colour and opacity.
    #[serde(skip)]
    pub(crate) vertex_parts: (bool, bool),
    pub(crate) layers: Vec<Layer>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) grains: Vec<Grain>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) cover: Option<Cover>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) leaf: Option<Leaf>,
    /// Factors for the alpha of the small mips of a leaf, from `average::solid_shares`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) solid: Option<[f32; 4]>,
}

impl Look {
    /// The painted vertex data says where something shows.
    pub(crate) fn is_painted(&self) -> bool {
        !self.layers.is_empty() || matches!(&self.cover, Some(cover) if cover.by == CoverBy::Paint)
    }

    /// Some picture uses the second set of texture coordinates.
    pub(crate) fn wants_second_uv(&self) -> bool {
        let mut layers = self.layers.iter();
        layers.any(|layer| layer.mask_second || layer.map_second)
            || self.grains.iter().any(|grain| grain.second)
    }

    /// Every texture that the material uses.
    pub(crate) fn textures(&self) -> impl Iterator<Item = &TextureUse> {
        [
            &self.map,
            &self.normal_map,
            &self.occlusion_map,
            &self.surface_map,
            &self.emission_map,
        ]
        .into_iter()
        .chain(
            self.layers
                .iter()
                .flat_map(|layer| [&layer.map, &layer.mask]),
        )
        .flatten()
        .chain(self.grains.iter().map(|grain| &grain.map))
        .chain(
            self.grains
                .iter()
                .filter_map(|grain| grain.normal_map.as_ref()),
        )
        .chain(self.cover.iter().filter_map(|cover| cover.mask.as_ref()))
        .chain(self.leaf.iter().map(|leaf| &leaf.map))
    }

    /// The material without its pictures. `mean` gives the mean pixel of a texture.
    pub(crate) fn flat_paint(
        &self,
        mut mean: impl FnMut(&str) -> Result<[f32; 4]>,
    ) -> Result<FlatPaint> {
        let base = match &self.map {
            Some(map) => self.mean(map, mean(&map.id)?),
            None => self.color,
        };
        let mut layers = Vec::with_capacity(self.layers.len());
        for layer in &self.layers {
            let picture = match &layer.map {
                Some(map) => mean(&map.id)?.map(linear),
                None => [1.0; 4],
            };
            let mask = match &layer.mask {
                Some(mask) => mean(&mask.id)?[0],
                None => 1.0,
            };
            layers.push(FlatLayer {
                color: std::array::from_fn(|k| layer.color[k] * picture[k]),
                mask: if layer.invert { 1.0 - mask } else { mask } * layer.factor,
                vertex: layer.vertex,
                falloff: layer.falloff,
            });
        }
        Ok(FlatPaint { base, layers })
    }

    /// The colour of the whole material, when `texture` is the mean of its picture.
    fn mean(&self, map: &TextureUse, texture: [f32; 4]) -> [f32; 4] {
        let srgb = map.id.ends_with('s');
        let mut channels = map.channels.chars().map(|source| {
            let at = "rgba".find(source);
            match at {
                Some(at) if srgb && at < 3 => linear(texture[at]),
                Some(at) => texture[at],
                None if source == '1' => 1.0,
                None => 0.0,
            }
        });
        self.color.map(|own| own * channels.next().unwrap_or(1.0))
    }

    /// Plain grey, for a material that the game files lack.
    pub(crate) fn name(&self) -> &str {
        &self.name
    }

    pub(crate) fn unknown() -> Self {
        Self {
            name: String::new(),
            mode: Mode::Opaque,
            cutoff: 0.0,
            double_sided: false,
            decal: false,
            color: [0.3, 0.3, 0.3, 1.0],
            uv: PLAIN_UV,
            map: None,
            normal_map: None,
            normal_scale: 1.0,
            occlusion_map: None,
            occlusion_strength: 1.0,
            surface_map: None,
            specular_workflow: false,
            smoothness: 0.2,
            metalness: 0.0,
            specular: [0.0; 3],
            emission: [0.0; 3],
            emission_map: None,
            vertex_colors: false,
            vertex_parts: (false, false),
            layers: Vec::new(),
            grains: Vec::new(),
            cover: None,
            leaf: None,
            solid: None,
        }
    }
}

/// Glow of fires, which the prefabs hold as if they burned. The game puts them out
/// until someone lights them, and the viewer does not know who did.
const FIRES: [&str; 14] = [
    "AttackHeli Cockpit",
    "BBQ",
    "BBQ_NoRain",
    "ElectricFurnace",
    "LegacyFurnaceCampfire_Lit",
    "LegacyFurnace_Lit",
    "charcoal_furnacet2",
    "charcoal_refinery",
    "cooking_workbench",
    "deployable_cannon_fuse",
    "electric_heater_main",
    "furnace_v3_lit",
    "molotov_cocktail_cloth_flame",
    "skull_fire_pit_on",
];

/// Shader families that need their own treatment.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Family {
    /// Unity's standard lighting and everything close to it.
    Standard,
    /// Nothing the viewer should show: light glows, lens flares, screen effects,
    /// and layers that only change normals.
    Effect,
    /// Leaves, bark, and grass, which keep their tint in `_BaseColor`.
    Foliage,
    Skin,
    Hair,
    /// Desert rocks, which name their textures in their own way.
    Cliff,
}

fn family(shader: &str) -> Family {
    const EFFECTS: [&str; 15] = [
        "Additive",
        "Particle Add",
        "PixelAdd",
        "Flare",
        "Beam",
        "NormalsOnly",
        "BackgroundBlur",
        "Explosions",
        "Cloud",
        "WaterDrop",
        "DebugHighlight",
        "BRZone",
        "Blood",
        "VertexLit Blended",
        // Keeps the sea out of boats without a colour of its own.
        "WaterDepthMask",
    ];
    if EFFECTS.iter().any(|name| shader.contains(name)) || shader == "Refraction" {
        Family::Effect
    } else if shader.starts_with("Foliage") {
        Family::Foliage
    } else if shader == "Skin" {
        Family::Skin
    } else if shader == "Hair" {
        Family::Hair
    } else if shader.starts_with("Cliff") {
        Family::Cliff
    } else {
        Family::Standard
    }
}

/// sRGB to linear for one channel. Values above one are HDR and already linear.
fn linear(value: f32) -> f32 {
    if value > 1.0 {
        value
    } else if value <= 0.04045 {
        value / 12.92
    } else {
        ((value + 0.055) / 1.055).powf(2.4)
    }
}

fn linear_color([r, g, b, a]: [f32; 4]) -> [f32; 4] {
    [linear(r), linear(g), linear(b), a]
}

impl Material {
    /// Describe the material for the viewer, or `None` when it shows nothing.
    /// `texture` looks up a texture; its second argument is false for vectors, which
    /// are never stored as sRGB.
    pub(crate) fn look(
        &self,
        mut texture: impl FnMut(&Guid, bool) -> Result<Option<TextureUse>>,
    ) -> Result<Option<Look>> {
        let shader = self.shader_name();
        let family = family(shader);
        let mode = match self.class {
            1 if self.cutoff > 0.0 => Mode::Mask,
            // A cutoff of zero cuts nothing.
            0 | 1 => Mode::Opaque,
            _ => Mode::Blend,
        };
        // A deferred decal is a box that projects its picture onto what is inside.
        // The viewer has no such pass, and the box itself must not show.
        let projected = shader == "DeferredDecal";
        if family == Family::Effect || projected || (mode == Mode::Blend && self.color[3] <= 0.0) {
            return Ok(None);
        }
        // The cliffs' shader has names of its own for its tiled pictures.
        let cliff = family == Family::Cliff;
        let normal = self
            .normal
            .or_else(|| cliff.then(|| self.texture("_RockNormal")).flatten());
        let base = self
            .base
            .or_else(|| cliff.then(|| self.texture("_RockAlbedo")).flatten());
        let grains = self.grains(&mut texture)?;
        let normal_map = match normal {
            Some(guid) => texture(&guid, false)?,
            None => None,
        };
        let mut find = |guid: Option<Guid>| match guid {
            Some(guid) => texture(&guid, true),
            None => Ok(None),
        };
        // `_SPECGLOSSMAP` stays switched on when somebody changes the shader, so it
        // does not tell which of the two a material uses.
        let specular_workflow =
            shader.contains("Specular") || self.keyword("_MATERIALTYPE_SPECULAR_COLOR");
        let surface_name = if specular_workflow {
            "_SpecGlossMap"
        } else {
            "_MetallicGlossMap"
        };
        let surface = self.texture(surface_name);
        // Without its map, a scale of one would turn wood into chrome.
        // `Generic.shader` packs its channels in an order that nobody documented.
        let unmapped = self.missing.contains(surface_name)
            || (surface.is_none() && self.textures.contains_key("_PackedMap"));
        // These two are lists of choices: 0 is off, and 2 is something else that
        // only opaque materials use.
        let applies = |name| (self.number(name, 0.0) - 1.0).abs() < 0.5;
        let layers = self.layers(&mut find)?;
        let vertex_parts = (
            // With layers the colours say where these show and tint nothing.
            layers.is_empty() && applies("_ApplyVertexColor"),
            mode != Mode::Opaque && applies("_ApplyVertexAlpha"),
        );
        let emission = self.emission();
        let emits = emission.iter().any(|value| *value > 0.0);
        Ok(Some(Look {
            name: self.name.clone(),
            mode,
            cutoff: self.cutoff,
            double_sided: self.cull == 0,
            decal: mode == Mode::Blend && shader.contains("Decal"),
            color: self.tint(family),
            uv: if self.keyword("_OFFSETEMISSIONONLY_ON") {
                // The offset turns the light of a beacon, not its pictures.
                [self.uv[0], self.uv[1], 0.0, 0.0]
            } else if cliff {
                self.uv_of("_RockAlbedo")
            } else {
                self.uv
            },
            map: find(base)?.map(|mut map| {
                if cliff {
                    // Only the shades are meant; the rest belongs to the tinting.
                    "ggg1".clone_into(&mut map.channels);
                }
                map
            }),
            normal_map,
            normal_scale: self.number("_BumpScale", 1.0),
            occlusion_map: find(self.texture("_OcclusionMap"))?,
            occlusion_strength: self.number("_OcclusionStrength", 1.0),
            surface_map: find(surface)?,
            specular_workflow,
            smoothness: if unmapped {
                0.3
            } else {
                self.number("_Glossiness", 0.5).clamp(0.0, 1.0)
            },
            metalness: if unmapped {
                0.0
            } else {
                self.number("_Metallic", 0.0).clamp(0.0, 1.0)
            },
            specular: {
                let [r, g, b, _] =
                    linear_color(self.vector("_SpecColor").unwrap_or([0.2, 0.2, 0.2, 1.0]));
                [r, g, b]
            },
            emission,
            emission_map: if emits {
                find(self.texture("_EmissionMap"))?
            } else {
                None
            },
            vertex_colors: vertex_parts.0 || vertex_parts.1,
            vertex_parts,
            layers,
            grains,
            cover: self.cover(&mut find)?,
            leaf: self.leaf(family, &mut find)?,
            solid: None,
        }))
    }

    /// The light that shines through the leaves of a plant.
    fn leaf(
        &self,
        family: Family,
        find: &mut impl FnMut(Option<Guid>) -> Result<Option<TextureUse>>,
    ) -> Result<Option<Leaf>> {
        if family != Family::Foliage {
            return Ok(None);
        }
        let [r, g, b, _] = self.vector("_Translucency").unwrap_or([1.0; 4]);
        let map = find(self.texture("_TranslucencyMap"))?;
        Ok(map.map(|map| Leaf {
            map,
            color: [r, g, b],
        }))
    }

    /// The fine pictures on rocks. Other materials have some too, but the viewer
    /// leaves them out there.
    fn grains(
        &self,
        texture: &mut impl FnMut(&Guid, bool) -> Result<Option<TextureUse>>,
    ) -> Result<Vec<Grain>> {
        let mut grains = Vec::new();
        if !self.shader_name().contains("TerrainBlend") {
            return Ok(grains);
        }
        for (switch, prefix, set) in [
            ("_DETAILLAYER_ON", "_Detail", "_UVSec"),
            (
                "_SECONDARYDETAILLAYER_ON",
                "_SecondaryDetail_",
                "_SecondaryDetail_UVSet",
            ),
        ] {
            let name = |suffix: &str| format!("{prefix}{suffix}");
            let map = self
                .texture(&name("AlbedoMap"))
                .filter(|_| self.keyword(switch));
            let Some(map) = map.map(|map| texture(&map, true)).transpose()?.flatten() else {
                continue;
            };
            let normal = self.texture(&name("NormalMap"));
            grains.push(Grain {
                map,
                normal_map: match normal {
                    Some(normal) => texture(&normal, false)?,
                    None => None,
                },
                uv: self.uv_of(&name("AlbedoMap")),
                second: self.number(set, 0.0) > 0.0,
                strength: self.vector(&name("Color")).map_or(1.0, |color| color[3]),
                normal_scale: self.number(&name("NormalMapScale"), 1.0),
            });
        }
        Ok(grains)
    }

    /// Where the ground covers the object. The formulas are inferred from the values
    /// that the game's materials have.
    fn cover(
        &self,
        find: &mut impl FnMut(Option<Guid>) -> Result<Option<TextureUse>>,
    ) -> Result<Option<Cover>> {
        if !self.keyword("_TERRAINLAYER_ON") || !self.shader_name().contains("TerrainBlend") {
            return Ok(None);
        }
        let mask = find(self.texture("_TerrainLayer_BlendMask"))?;
        let choice = self.number("_TerrainLayer_BlendType", 0.0);
        let by = if choice < 0.5 {
            CoverBy::Slope
        } else if choice < 1.5 {
            CoverBy::Paint
        } else if choice > 2.5 && mask.is_some() {
            CoverBy::Mask
        } else {
            return Ok(None);
        };
        Ok(Some(Cover {
            by,
            mask: mask.filter(|_| by == CoverBy::Mask),
            up: self
                .vector("_TerrainLayer_WorldDirection")
                .map_or(1.0, |v| v[1]),
            factor: self.number("_TerrainLayer_BlendFactor", 1.0),
            falloff: self.number("_TerrainLayer_BlendFalloff", 1.0).max(0.1),
        }))
    }

    /// The light that the material gives off.
    fn emission(&self) -> [f32; 3] {
        if !self.keyword("_EMISSION") || FIRES.contains(&self.name.as_str()) {
            return [0.0; 3];
        }
        let [r, g, b, _] = self.vector("_EmissionColor").unwrap_or_default();
        // The game's lights are far brighter than white. The viewer has no
        // exposure control, so the brightest channel becomes one.
        let brightest = [r, g, b].into_iter().fold(1.0, f32::max);
        [r, g, b].map(|value| value / brightest)
    }

    /// The colour that multiplies the picture.
    fn tint(&self, family: Family) -> [f32; 4] {
        let [r, g, b, alpha] = self.color;
        let named = |name| self.vector(name).map(linear_color);
        let color = match family {
            // The main colour is a remnant of the shader these had before.
            // This one is an HDR colour, which the game keeps in linear light.
            Family::Foliage => self.vector("_BaseColor").map(|[r, g, b, _]| [r, g, b]),
            Family::Hair => named("_BaseColor")
                .or_else(|| named("_DyeColor"))
                .map(|dye| [r * dye[0], g * dye[1], b * dye[2]]),
            Family::Skin if self.base.is_none() => Some(SKIN_COLOR),
            // The game takes this from the ground around the cliff.
            Family::Cliff if self.keyword("_BIOMELAYER_ON") => Some(ARID_GROUND),
            _ => None,
        };
        let [r, g, b] = color.unwrap_or([r, g, b]);
        [r, g, b, alpha]
    }

    /// The painted layers that are switched on.
    fn layers(
        &self,
        find: &mut impl FnMut(Option<Guid>) -> Result<Option<TextureUse>>,
    ) -> Result<Vec<Layer>> {
        let mut layers = Vec::new();
        // Artists paint where each layer shows into red, green, and blue of the
        // vertex colours, and into alpha for the detail layer.
        let painted = (1..=3).map(|index| {
            (
                format!("_BLENDLAYER{index}_ON"),
                format!("_BlendLayer{index}_"),
                index - 1,
            )
        });
        // The detail map is painted the same way when it has a mask. Otherwise it
        // is fine grain that is grey on average, which the viewer leaves out.
        let detail = (!self.keyword("_DETAIL_MULX2"))
            .then(|| ("_DETAILBLENDLAYER_ON".to_owned(), "_Detail".to_owned(), 3));
        for (switch, prefix, vertex) in detail.into_iter().chain(painted) {
            let name = |suffix: &str| format!("{prefix}{suffix}");
            if !self.keyword(&switch) {
                continue;
            }
            let factor = self.number(&name("BlendFactor"), 1.0);
            // A factor of zero hides the layer.
            if factor <= 0.0 {
                continue;
            }
            let uv_set = name("UVSet");
            let map = find(self.texture(&name("AlbedoMap")))?;
            let mask = find(self.texture(&name("BlendMaskMap")))?;
            // Without a picture and a mask the layer has nothing to paint, and
            // without a picture that it names it would paint plain white.
            if (map.is_none() && mask.is_none()) || self.missing.contains(&name("AlbedoMap")) {
                continue;
            }
            layers.push(Layer {
                map,
                uv: self.uv_of(&name("AlbedoMap")),
                map_second: self.number(
                    if prefix == "_Detail" {
                        "_UVSec"
                    } else {
                        uv_set.as_str()
                    },
                    0.0,
                ) > 0.0,
                color: linear_color(self.vector(&name("Color")).unwrap_or([1.0; 4])),
                mask,
                mask_uv: self.uv_of(&name("BlendMaskMap")),
                mask_second: self.number(&name("BlendMaskUVSet"), 0.0) > 0.0,
                invert: self.number(&name("BlendMaskMapInvert"), 0.0) > 0.0,
                vertex,
                factor,
                falloff: self.number(&name("BlendFalloff"), 1.0),
            });
        }
        Ok(layers)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PICTURE: Guid = [7; 16];

    fn material(
        shader: &str,
        textures: &[&str],
        properties: &[(&str, [f32; 4])],
        keywords: &[&str],
    ) -> Look {
        look(&stored(shader, textures, properties, keywords))
    }

    fn stored(
        shader: &str,
        textures: &[&str],
        properties: &[(&str, [f32; 4])],
        keywords: &[&str],
    ) -> Material {
        Material {
            name: "test".to_owned(),
            shader: format!("Assets/Content/Shaders/{shader}.shader"),
            class: 0,
            cull: 2,
            cutoff: 0.0,
            color: [1.0; 4],
            uv: PLAIN_UV,
            base: Some(PICTURE),
            normal: None,
            textures: textures
                .iter()
                .map(|name| ((*name).to_owned(), (PICTURE, [7.0, 7.0, 0.0, 0.0])))
                .collect(),
            missing: HashSet::new(),
            properties: properties
                .iter()
                .map(|(name, value)| ((*name).to_owned(), *value))
                .collect(),
            keywords: keywords.iter().map(|name| (*name).to_owned()).collect(),
        }
    }

    fn look(material: &Material) -> Look {
        let found = material.look(|_, srgb| {
            Ok(Some(TextureUse {
                id: if srgb { "s" } else { "l" }.to_owned(),
                channels: "rgba".to_owned(),
                format: 7,
            }))
        });
        found.expect("a readable material").expect("a visible one")
    }

    const fn number(value: f32) -> [f32; 4] {
        [value, 0.0, 0.0, 0.0]
    }

    #[test]
    fn rocks_have_grain_and_a_cover_of_ground() {
        let properties = [
            ("_DetailColor", [1.0, 1.0, 1.0, 0.7]),
            ("_UVSec", number(1.0)),
            ("_TerrainLayer_WorldDirection", [0.0, 0.4, 0.0, 0.0]),
            ("_TerrainLayer_BlendFactor", number(0.7)),
            ("_TerrainLayer_BlendFalloff", number(32.0)),
        ];
        let textures = ["_DetailAlbedoMap", "_DetailNormalMap"];
        let switches = ["_DETAILLAYER_ON", "_TERRAINLAYER_ON"];
        let rock = "Standard/Standard-TerrainBlend-Specular";
        let look = material(rock, &textures, &properties, &switches);
        let [grain] = look.grains.as_slice() else {
            panic!("one grain");
        };
        assert_eq!(grain.uv, [7.0, 7.0, 0.0, 0.0]);
        assert!((grain.strength - 0.7).abs() < 1e-6 && grain.second);
        assert_eq!(
            grain.normal_map.as_ref().map(|map| map.id.as_str()),
            Some("l")
        );
        assert!(look.wants_second_uv() && !look.is_painted());
        let cover = look.cover.expect("a cover");
        assert_eq!(cover.by, CoverBy::Slope);
        assert!((cover.up - 0.4).abs() < 1e-6 && (cover.falloff - 32.0).abs() < 1e-6);

        let off = material(rock, &textures, &properties, &[]);
        assert!(off.grains.is_empty() && off.cover.is_none());
        let other = material("Standard/Standard", &textures, &properties, &switches);
        assert!(other.grains.is_empty() && other.cover.is_none());
    }

    #[test]
    fn painted_covers_need_the_vertex_data() {
        let properties = [("_TerrainLayer_BlendType", number(1.0))];
        let look = material(
            "Standard/Standard-TerrainBlend",
            &[],
            &properties,
            &["_TERRAINLAYER_ON"],
        );
        assert!(look.is_painted());
    }

    #[test]
    fn a_flat_paint_mixes_the_layers_by_the_painted_data() {
        let properties = [("_BlendLayer1_BlendFalloff", number(1.0))];
        let textures = ["_BlendLayer1_AlbedoMap"];
        let look = material(
            "Standard/Blend",
            &textures,
            &properties,
            &["_BLENDLAYER1_ON"],
        );
        assert_eq!(look.layers.len(), 1);
        // The base picture is black, and the layer over it white.
        let mut means = [[0.0, 0.0, 0.0, 1.0], [1.0; 4], [1.0; 4]].into_iter();
        let paint = look.flat_paint(|_| Ok(means.next().unwrap_or([1.0; 4])));
        let paint = paint.expect("a paint");
        assert_eq!(paint.at([0; 4]), [0.0, 0.0, 0.0, 1.0]);
        let [red, .., cover] = paint.at([255, 0, 0, 0]);
        assert!(red > 0.9 && (cover - 1.0).abs() < 1e-6);
    }

    #[test]
    fn a_skin_changes_only_what_it_names() {
        let own = [
            ("_Glossiness", number(0.4)),
            ("_EmissionColor", [0.0, 0.0, 0.0, 1.0]),
        ];
        let slots = ["_SpecGlossMap", "_OcclusionMap"];
        let door = stored("Standard/Standard (Specular setup)", &slots, &own, &[]);
        let name = |text: &str| text.to_owned();
        let glow = door.painted(&Paint {
            floats: vec![(name("_Cutoff"), 0.3), (name("_BumpScale"), 0.5)],
            colors: vec![
                (name("_Color"), [0.5, 1.0, 0.0]),
                (name("_EmissionColor"), [2.0, 1.0, 0.0]),
            ],
            textures: vec![
                (name("_EmissionMap"), Some([1; 16])),
                (name("_OcclusionMap"), None),
            ],
        });
        let glow = look(&glow);
        assert_eq!((glow.mode, glow.cutoff), (Mode::Mask, 0.3));
        assert!((glow.normal_scale - 0.5).abs() < 1e-6);
        assert!((glow.smoothness - 0.4).abs() < 1e-6);
        assert!((glow.color[0] - linear(0.5)).abs() < 1e-6);
        assert_eq!(glow.emission, [1.0, 0.5, 0.0]);
        assert!(glow.emission_map.is_some() && glow.occlusion_map.is_none());
        assert!(glow.surface_map.is_some() && glow.map.is_some());

        // The game cuts nothing out below a tenth.
        let whole = door.painted(&Paint {
            floats: vec![(name("_Cutoff"), 0.1)],
            textures: vec![(name("_MainTex"), None)],
            ..Paint::default()
        });
        let whole = look(&whole);
        assert_eq!((whole.mode, whole.map), (Mode::Opaque, None));
    }

    #[test]
    fn leaves_keep_their_linear_colour_and_let_light_through() {
        let properties = [
            ("_BaseColor", [0.4, 2.0, 0.6, 1.0]),
            ("_Translucency", [0.5, 0.6, 0.7, 1.0]),
        ];
        let look = material("Standard/Foliage", &["_TranslucencyMap"], &properties, &[]);
        assert_eq!(look.color, [0.4, 2.0, 0.6, 1.0]);
        assert_eq!(look.leaf.map(|leaf| leaf.color), Some([0.5, 0.6, 0.7]));
    }
}
