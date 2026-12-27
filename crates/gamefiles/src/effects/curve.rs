//! Numbers and colours of a particle system that change over time or by chance.

use serde::Serialize;

use crate::graph::{Graph, Value};

/// Steps of a curve that is not a straight line. The page reads between them.
const STEPS: u32 = 48;
/// Unity counts the time in a gradient in these steps.
const GRADIENT_TIME: f64 = 65535.0;
/// Most keys of a gradient.
const GRADIENT_KEYS: usize = 8;

/// A number as Unity's particle systems describe it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(untagged)]
pub(super) enum Curve {
    Constant(f64),
    /// Each particle takes a number between the two.
    Range([f64; 2]),
    /// Values at even steps from the start to the end.
    Line {
        line: Vec<f64>,
    },
    /// Each particle takes a line between the two.
    Lines {
        line: Vec<f64>,
        other: Vec<f64>,
    },
}

/// Three digits after the first one are more than the eye sees.
pub(super) fn round(value: f64) -> f64 {
    if value == 0.0 || !value.is_finite() {
        return 0.0;
    }
    let digits = 10_f64.powf(4.0 - value.abs().log10().ceil());
    (value * digits).round() / digits
}

struct Key {
    time: f64,
    value: f64,
    /// Rise before and after the key. An endless one makes a step.
    slopes: [f64; 2],
}

fn keys(graph: &Graph<'_>, curve: Value) -> Vec<Key> {
    let list = graph.list(graph.member(curve, "m_Curve"));
    list.map(|key| {
        let number = |name| graph.number(graph.member(key, name), 0.0);
        Key {
            time: number("time"),
            value: number("value"),
            slopes: [number("inSlope"), number("outSlope")],
        }
    })
    .collect()
}

fn value_at(keys: &[Key], time: f64) -> f64 {
    let next = keys.partition_point(|key| key.time <= time);
    match (
        next.checked_sub(1).map(|index| &keys[index]),
        keys.get(next),
    ) {
        (Some(from), Some(to)) => {
            let span = to.time - from.time;
            let (rise, fall) = (from.slopes[1] * span, to.slopes[0] * span);
            if !rise.is_finite() || !fall.is_finite() {
                return from.value;
            }
            let t = (time - from.time) / span;
            let (t2, t3) = (t * t, t * t * t);
            (2.0 * t3 - 3.0 * t2 + 1.0) * from.value
                + (t3 - 2.0 * t2 + t) * rise
                + (3.0 * t2 - 2.0 * t3) * to.value
                + (t3 - t2) * fall
        }
        (Some(key), None) | (None, Some(key)) => key.value,
        (None, None) => 0.0,
    }
}

/// Values of an animation curve at even steps, or one value when it is level.
pub(crate) fn line(graph: &Graph<'_>, curve: Value, scale: f64) -> Vec<f64> {
    let keys = keys(graph, curve);
    let first = keys.first().map_or(0.0, |key| key.value);
    // Unity draws no line between equal keys without slopes.
    if keys.iter().all(|key| {
        key.value.to_bits() == first.to_bits() && key.slopes.iter().all(|slope| slope.abs() < 1e-9)
    }) {
        return vec![round(first * scale)];
    }
    (0..=STEPS)
        .map(|step| round(value_at(&keys, f64::from(step) / f64::from(STEPS)) * scale))
        .collect()
}

impl Curve {
    pub(super) fn read(graph: &Graph<'_>, curve: Value) -> Self {
        let number = |key| graph.number(graph.member(curve, key), 0.0);
        let high = number("scalar");
        match graph.number(graph.member(curve, "minMaxState"), 0.0) {
            state if state < 0.5 => Self::Constant(round(high)),
            state if state < 1.5 => Self::line(graph, graph.member(curve, "maxCurve"), high),
            state if state < 2.5 => Self::Lines {
                line: line(graph, graph.member(curve, "maxCurve"), high),
                other: line(graph, graph.member(curve, "minCurve"), number("minScalar")),
            },
            _ => Self::Range([round(number("minScalar")), round(high)]),
        }
    }

    /// An animation curve between the times 0 and 1, multiplied with `scale`.
    pub(super) fn line(graph: &Graph<'_>, curve: Value, scale: f64) -> Self {
        let line = line(graph, curve, scale);
        match line[..] {
            [constant] => Self::Constant(constant),
            _ => Self::Line { line },
        }
    }

    /// True for a constant with this value.
    pub(super) fn is(&self, value: f64) -> bool {
        matches!(self, Self::Constant(own) if (own - value).abs() < 1e-9)
    }
}

/// Linear colour and cover.
type Color = [f64; 4];

/// The colour of particles.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Colors {
    /// One colour, or colours at even steps from the start to the end.
    line: Vec<Color>,
    /// Each particle takes colours between `line` and these.
    #[serde(skip_serializing_if = "Option::is_none")]
    other: Option<Vec<Color>>,
    /// Each particle takes one colour of the line.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pick: bool,
}

pub(super) fn linear(value: f64) -> f64 {
    if value <= 0.04045 {
        value / 12.92
    } else {
        ((value + 0.055) / 1.055).powf(2.4)
    }
}

/// Reads colours. Some renderers turn them from sRGB into linear light.
pub(super) struct Palette<'g, 'a> {
    pub(super) graph: &'g Graph<'a>,
    pub(super) srgb: bool,
}

impl Palette<'_, '_> {
    fn finish(&self, [r, g, b, a]: Color) -> Color {
        let light = |value: f64| round(if self.srgb { linear(value) } else { value });
        [light(r), light(g), light(b), round(a)]
    }

    fn color(&self, value: Value) -> Color {
        ["r", "g", "b", "a"].map(|key| self.graph.number(self.graph.member(value, key), 1.0))
    }

    /// Colours at even steps. Colour and cover have keys of their own.
    fn gradient(&self, gradient: Value) -> Vec<Color> {
        let graph = self.graph;
        let number = |key: &str| graph.number(graph.member(gradient, key), 0.0);
        let keys = |count: &str,
                    time: &str,
                    channels: std::ops::Range<usize>|
         -> Vec<(f64, Color)> {
            (0..GRADIENT_KEYS)
                .take_while(|index| crate::model::narrow(number(count)) > narrow_index(*index))
                .map(|index| {
                    let color = self.color(graph.member(gradient, &format!("key{index}")));
                    let kept =
                        std::array::from_fn(|k| if channels.contains(&k) { color[k] } else { 0.0 });
                    (number(&format!("{time}{index}")) / GRADIENT_TIME, kept)
                })
                .collect()
        };
        let colors = keys("m_NumColorKeys", "ctime", 0..3);
        let covers = keys("m_NumAlphaKeys", "atime", 3..4);
        // Mode 1 keeps each colour until the next key.
        let steps = (number("m_Mode") - 1.0).abs() < 0.5;
        let at = |keys: &[(f64, Color)], time: f64| -> Color {
            let next = keys.partition_point(|key| key.0 < time);
            match (next.checked_sub(1).map(|index| keys[index]), keys.get(next)) {
                (Some(from), Some(to)) if !steps => {
                    let share = (time - from.0) / (to.0 - from.0).max(1e-9);
                    std::array::from_fn(|k| from.1[k] + (to.1[k] - from.1[k]) * share)
                }
                (_, Some(key)) => key.1,
                (Some(key), None) => key.1,
                (None, None) => [1.0; 4],
            }
        };
        let line: Vec<Color> = (0..=STEPS)
            .map(|step| {
                let time = f64::from(step) / f64::from(STEPS);
                let ([r, g, b, _], [.., a]) = (at(&colors, time), at(&covers, time));
                self.finish([r, g, b, a])
            })
            .collect();
        if line.windows(2).all(|pair| same(&pair[0], &pair[1])) {
            return vec![line[0]];
        }
        line
    }

    /// The colours of a gradient that stands alone.
    pub(super) fn gradient_only(&self, gradient: Value) -> Colors {
        Colors {
            line: self.gradient(gradient),
            other: None,
            pick: false,
        }
    }

    pub(super) fn read(&self, value: Value) -> Colors {
        let member = |key| self.graph.member(value, key);
        let single = |key| vec![self.finish(self.color(member(key)))];
        let state = self.graph.number(member("minMaxState"), 0.0);
        let (line, other) = match state {
            state if state < 0.5 => (single("maxColor"), None),
            state if state < 1.5 => (self.gradient(member("maxGradient")), None),
            state if state < 2.5 => (single("maxColor"), Some(single("minColor"))),
            state if state < 3.5 => (
                self.gradient(member("maxGradient")),
                Some(self.gradient(member("minGradient"))),
            ),
            _ => (self.gradient(member("maxGradient")), None),
        };
        Colors {
            line,
            other,
            pick: state > 3.5,
        }
    }
}

/// Colours were rounded, so equal ones have the same bits.
fn same(a: &Color, b: &Color) -> bool {
    a.map(f64::to_bits) == b.map(f64::to_bits)
}

fn narrow_index(index: usize) -> f32 {
    f32::from(u8::try_from(index).unwrap_or(u8::MAX))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(time: f64, value: f64, slope: f64) -> Key {
        Key {
            time,
            value,
            slopes: [slope; 2],
        }
    }

    #[test]
    fn curves_follow_their_slopes_and_stay_level_outside() {
        let straight = [key(0.25, 1.0, 2.0), key(0.75, 2.0, 2.0)];
        for (time, expected) in [(0.0, 1.0), (0.25, 1.0), (0.5, 1.5), (0.75, 2.0), (1.0, 2.0)] {
            assert!(
                (value_at(&straight, time) - expected).abs() < 1e-9,
                "{time}"
            );
        }
        let smooth = [key(0.0, 0.0, 0.0), key(1.0, 1.0, 0.0)];
        assert!(value_at(&smooth, 0.1) < 0.05, "it starts slowly");
        let step = [key(0.0, 3.0, f64::INFINITY), key(1.0, 5.0, f64::INFINITY)];
        assert!((value_at(&step, 0.9) - 3.0).abs() < 1e-9);
    }

    #[test]
    fn rounding_keeps_four_digits() {
        for (value, expected) in [(0.0, 0.0), (1.234_567, 1.235), (-0.012_345_6, -0.012_35)] {
            assert!((round(value) - expected).abs() < 1e-12);
        }
        assert!((round(123_456.0) - 123_500.0).abs() < 1e-6);
        assert!(round(f64::NAN).abs() < 1e-12);
    }
}
