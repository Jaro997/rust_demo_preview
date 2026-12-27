//! How loud the player has the game: three lines of its settings file.

use std::collections::BTreeMap;

/// The settings file inside a game install.
pub(super) const SETTINGS: &str = "cfg/client.cfg";
/// The settings that count here, with their names in the answer.
const NAMES: [(&str, &str); 3] = [
    ("audio.master", "master"),
    ("audio.game", "game"),
    ("audio.voices", "voices"),
];

/// The volumes in the text of a settings file, as shares of the full level. A line is
/// like `audio.master "0.5"`.
pub(super) fn read(settings: &str) -> BTreeMap<&'static str, f64> {
    settings
        .lines()
        .filter_map(|line| {
            let (key, value) = line.trim().split_once(' ')?;
            let (_, name) = NAMES.iter().find(|(known, _)| *known == key)?;
            let value: f64 = value.trim().trim_matches('"').parse().ok()?;
            (value.is_finite() && value >= 0.0).then_some((*name, value))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_known_volumes_are_read() {
        let text = "audio.master \"0.17\"\r\naudio.mastering \"1\"\naudio.game \"loud\"\naudio.voices \"5\"\n";
        let read = read(text);
        assert_eq!(read.len(), 2);
        assert_eq!(read.get("master"), Some(&0.17));
        assert_eq!(read.get("voices"), Some(&5.0));
    }
}
