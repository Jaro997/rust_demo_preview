//! Materials of particles.

use serde::Serialize;

use super::curve::{linear, round};
use crate::GameAssets;
use crate::error::Result;
use crate::material::{Material, TextureUse};
use crate::store::{Guid, Kind};
use crate::texture::Texture;

/// How a particle is painted. The page knows what the shaders of the game do.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ParticleLook {
    name: String,
    /// File name of the shader without its extension.
    shader: String,
    /// Colour and cover. White without it.
    #[serde(skip_serializing_if = "Option::is_none")]
    map: Option<TextureUse>,
    /// Its own light.
    #[serde(skip_serializing_if = "Option::is_none")]
    glow_map: Option<TextureUse>,
    /// Light that arrives from above, from the right, and from the camera, and in the
    /// second picture from the left, from below, and from behind.
    #[serde(skip_serializing_if = "Option::is_none")]
    light_maps: Option<[TextureUse; 2]>,
    /// Linear.
    color: [f64; 4],
    tint: [f64; 4],
    glow: [f64; 3],
    /// Brightness of the shader: `_ColorMultiplier` or `_ColorStrength`.
    strength: f64,
    glow_scale: f64,
    highlight: f64,
    /// How fast a particle fades where it meets a surface, per metre. 0 for never.
    soft: f64,
    /// Smallest cover of a cut-out look, or 0.
    cutoff: f64,
    /// A mesh with this look covers what is behind it, whatever its picture says.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    whole: bool,
    /// Channels of the picture that give the cover, for the shader of blood.
    #[serde(skip_serializing_if = "Option::is_none")]
    mask: Option<[f64; 4]>,
}

/// Unity stores colours in sRGB. Those of a bright property are linear.
fn stored_color(value: [f32; 4]) -> [f64; 4] {
    let [r, g, b, a] = value.map(f64::from);
    let light = |value: f64| {
        round(if r.max(g).max(b) > 1.0 {
            value
        } else {
            linear(value)
        })
    };
    [light(r), light(g), light(b), round(a)]
}

/// The look of a material, or `None` when the game does not store it.
pub(super) fn read(game: &GameAssets, guid: &Guid) -> Result<Option<ParticleLook>> {
    let Some(entry) = game.store.find_kind(guid, Kind::Material)? else {
        return Ok(None);
    };
    let material = Material::parse(&game.store.read(&entry)?)?;
    let texture = |name: &str, color| -> Result<Option<TextureUse>> {
        let Some(guid) = material.texture(name) else {
            return Ok(None);
        };
        Ok(Texture::find(&game.store, &guid)?.map(|texture| texture.reference(color)))
    };
    let number = |name, default| round(f64::from(material.number(name, default)));
    let color = |name, default: f32| stored_color(material.vector(name).unwrap_or([default; 4]));
    let positive = texture("_LightmapPositive", false)?;
    let shader = material.shader_name().to_owned();
    // The shaders of smoke and of surfaces have a name each for the same thing.
    let standard = shader.starts_with("Standard") || shader.starts_with("PixelLit 6");
    let [r, g, b, _] = color(
        if standard {
            "_EmissionColor"
        } else {
            "_EmisColor"
        },
        0.0,
    );
    let multiplier = if shader.starts_with("Explosions") {
        "_ColorStrength"
    } else {
        "_ColorMultiplier"
    };
    Ok(Some(ParticleLook {
        glow_map: texture("_EmissionMap", true)?,
        light_maps: positive
            .zip(texture("_LightmapNegative", false)?)
            .map(|(positive, negative)| [positive, negative]),
        color: color("_Color", 1.0),
        tint: color("_TintColor", 1.0),
        glow: [r, g, b],
        strength: number(multiplier, 1.0),
        glow_scale: number("_EmissionScale", 1.0),
        highlight: number("_HighlightMultiplier", 1.0),
        soft: if material.number("_AllowSoftParticles", 1.0) > 0.0 {
            number("_InvFade", 1.0)
        } else {
            0.0
        },
        cutoff: if shader.starts_with("Standard") {
            round(f64::from(material.cutoff()))
        } else {
            0.0
        },
        whole: material.is_whole(),
        mask: material
            .vector("_ChannelMask")
            .map(|mask| mask.map(f64::from)),
        name: material.name.clone(),
        shader,
        map: texture("_MainTex", true)?,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dark_colours_are_srgb_and_bright_ones_are_linear() {
        let [r, _, b, a] = stored_color([0.5, 0.0, 1.0, 0.44]);
        assert!((r - 0.214).abs() < 1e-3 && (b - 1.0).abs() < 1e-9);
        assert!((a - 0.44).abs() < 1e-6, "cover is never converted");
        let [r, g, ..] = stored_color([8.0, 0.5, 0.1, 1.0]);
        assert!((r - 8.0).abs() < 1e-9 && (g - 0.5).abs() < 1e-9);
    }
}
