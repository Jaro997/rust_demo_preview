//! Pictures of downloaded skins: PNG files that become plain textures with mips.

use std::io::Cursor;

use png::{ColorType, Transformations};

use crate::error::{GameFilesError, Result};
use crate::texture::{Format, write_file};

/// Number of the format that [`encode`] writes.
pub(crate) const FORMAT: u8 = Format::Rgba8 as u8;
/// Largest side of a picture.
const MAX_SIDE: u32 = 8192;
/// Most memory that one picture may take.
const MAX_BYTES: usize = 512 * 1024 * 1024;

const DAMAGED: GameFilesError = GameFilesError::Damaged("a picture of a skin");

struct Picture {
    width: usize,
    height: usize,
    /// Four bytes for each pixel, the bottom row first as in Unity.
    pixels: Vec<u8>,
}

/// The texture file for a PNG picture, without the mips above `limit` pixels. `srgb`
/// marks colours, which are averaged by their light.
pub(crate) fn encode(png: &[u8], srgb: bool, limit: u32) -> Result<Vec<u8>> {
    let mut picture = decode(png)?;
    let limit = usize::try_from(limit.max(1)).unwrap_or(usize::MAX);
    while picture.width.max(picture.height) > limit {
        picture = picture.halved(srgb);
    }
    let mut mips = vec![picture];
    while let Some(last) = mips.last().filter(|last| last.width.max(last.height) > 1) {
        mips.push(last.halved(srgb));
    }
    let side = |side: usize| u32::try_from(side).unwrap_or(u32::MAX);
    let mips: Vec<_> = mips
        .iter()
        .map(|mip| (side(mip.width), side(mip.height), mip.pixels.as_slice()))
        .collect();
    Ok(write_file(Format::Rgba8, srgb, 1, &mips))
}

fn decode(data: &[u8]) -> Result<Picture> {
    let limits = png::Limits { bytes: MAX_BYTES };
    let mut decoder = png::Decoder::new_with_limits(Cursor::new(data), limits);
    decoder.set_transformations(Transformations::normalize_to_color8());
    let mut reader = decoder.read_info().map_err(|_| DAMAGED)?;
    let (width, height) = (reader.info().width, reader.info().height);
    if width.max(height) > MAX_SIDE {
        return Err(GameFilesError::TooLarge("a picture of a skin"));
    }
    let mut raw = vec![0; reader.output_buffer_size().ok_or(DAMAGED)?];
    let frame = reader.next_frame(&mut raw).map_err(|_| DAMAGED)?;
    let channels = match frame.color_type {
        ColorType::Grayscale => 1,
        ColorType::GrayscaleAlpha => 2,
        ColorType::Rgb => 3,
        ColorType::Rgba => 4,
        ColorType::Indexed => return Err(DAMAGED),
    };
    let (width, height) = (width as usize, height as usize);
    let mut pixels = Vec::with_capacity(width * height * 4);
    for row in raw.chunks_exact(frame.line_size).take(height).rev() {
        for pixel in row.chunks_exact(channels).take(width) {
            pixels.extend(match *pixel {
                [grey] => [grey, grey, grey, 255],
                [grey, alpha] => [grey, grey, grey, alpha],
                [r, g, b] => [r, g, b, 255],
                [r, g, b, alpha] => [r, g, b, alpha],
                _ => [0; 4],
            });
        }
    }
    if pixels.len() != width * height * 4 {
        return Err(DAMAGED);
    }
    Ok(Picture {
        width,
        height,
        pixels,
    })
}

impl Picture {
    /// The picture at half the size: each pixel is the mean of four.
    fn halved(&self, srgb: bool) -> Self {
        let (width, height) = ((self.width / 2).max(1), (self.height / 2).max(1));
        let mut pixels = Vec::with_capacity(width * height * 4);
        for y in 0..height {
            let rows = [y * 2, y * 2 + 1].map(|row| row.min(self.height - 1) * self.width);
            for x in 0..width {
                let columns = [x * 2, x * 2 + 1].map(|column| column.min(self.width - 1));
                let four = [
                    rows[0] + columns[0],
                    rows[0] + columns[1],
                    rows[1] + columns[0],
                    rows[1] + columns[1],
                ];
                for channel in 0..4 {
                    let values = four.map(|at| u32::from(self.pixels[at * 4 + channel]));
                    let mean = if srgb && channel < 3 {
                        // Light grows about with the square of the stored value.
                        (values.iter().map(|value| value * value).sum::<u32>() / 4).isqrt()
                    } else {
                        (values.iter().sum::<u32>() + 2) / 4
                    };
                    pixels.push(u8::try_from(mean).unwrap_or(u8::MAX));
                }
            }
        }
        Self {
            width,
            height,
            pixels,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png(width: u32, height: u32, color: ColorType, pixels: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(color);
        let mut writer = encoder.write_header().expect("a header");
        writer.write_image_data(pixels).expect("pixels");
        drop(writer);
        out
    }

    #[test]
    fn a_picture_starts_with_its_bottom_row_and_gets_mips() {
        let file = png(1, 2, ColorType::Rgb, &[255, 0, 0, 0, 0, 255]);
        let out = encode(&file, false, 512).expect("a texture");
        assert_eq!(out[..4], *b"RDPT");
        // Two mips: the header, their records, then the pixels.
        let start = 32 + 2 * 16;
        assert_eq!(out[16], 2);
        assert_eq!(out[start..start + 8], [0, 0, 255, 255, 255, 0, 0, 255]);
        assert_eq!(out[start + 8..], [128, 0, 128, 255]);
    }

    #[test]
    fn a_limit_leaves_out_the_large_mips() {
        let file = png(4, 4, ColorType::Grayscale, &[100; 16]);
        let out = encode(&file, true, 2).expect("a texture");
        assert_eq!(out[16], 2);
        assert_eq!(out[32], 2);
        assert_eq!(out.last_chunk(), Some(&[100, 100, 100, 255]));
    }

    #[test]
    fn a_broken_picture_is_an_error() {
        assert!(encode(b"no picture", true, 512).is_err());
        let file = png(4, 4, ColorType::Rgba, &[9; 64]);
        assert!(encode(&file[..40], true, 512).is_err());
    }
}
