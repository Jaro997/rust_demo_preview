//! What the viewer window remembers: its settings, clan names, marks, and so on.
//!
//! The storage of a page belongs to its port, and the viewer gets another port when
//! its usual one is taken. So the launcher keeps a copy of each value.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use demo_parser_core::fsutil::write_atomic;
use serde_json::{Map, Value, json};

use crate::rpc::escape_js_json;

/// Saved values in the settings folder.
const FILE: &str = "viewer.json";

/// Start of the storage keys that the viewer uses.
const KEY_PREFIX: &str = "rust-demo-preview.";
/// Longest key and longest value that are kept.
const MAX_KEY_BYTES: usize = 64;
const MAX_VALUE_BYTES: usize = 1 << 20;
/// Values that are kept.
const MAX_VALUES: usize = 32;

/// Copies of the values that the viewer page stores, by their storage key.
pub(super) struct ViewerStore {
    file: PathBuf,
    values: BTreeMap<String, Map<String, Value>>,
}

/// Time of a value. One without a time counts as the oldest.
fn saved_at(value: &Map<String, Value>) -> f64 {
    value.get("savedAt").and_then(Value::as_f64).unwrap_or(0.0)
}

impl ViewerStore {
    /// Read the values in `data_dir`.
    pub(super) fn new(data_dir: &Path) -> Self {
        let file = data_dir.join(FILE);
        let values = fs::read(&file).ok();
        let values = values.and_then(|text| serde_json::from_slice(&text).ok());
        Self {
            file,
            values: values.unwrap_or_default(),
        }
    }

    /// Keep a value of the page, unless the known one is newer.
    pub(super) fn set(&mut self, key: &str, text: &str) {
        let fits = key.starts_with(KEY_PREFIX)
            && key.len() <= MAX_KEY_BYTES
            && text.len() <= MAX_VALUE_BYTES
            && (self.values.contains_key(key) || self.values.len() < MAX_VALUES);
        let Some(value) = fits.then(|| serde_json::from_str(text).ok()).flatten() else {
            return;
        };
        let known = self.values.get(key).map_or(0.0, saved_at);
        if saved_at(&value) < known {
            return;
        }
        self.values.insert(key.to_owned(), value);
        // A failure only means that the page has the only copy.
        if let Ok(text) = serde_json::to_vec_pretty(&self.values) {
            let _ = write_atomic(&self.file, &text);
        }
    }

    /// Script that gives the values to a new page, as the text that it stored.
    pub(super) fn script(&self) -> String {
        let texts = self.values.iter();
        let texts: Map<String, Value> = texts
            .map(|(key, value)| (key.clone(), json!(json!(value).to_string())))
            .collect();
        format!(
            "window.__kept = {};",
            escape_js_json(&json!(texts).to_string())
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SETTINGS: &str = "rust-demo-preview.viewer.2";

    #[test]
    fn the_newer_value_wins_and_survives_a_restart() {
        let dir = tempfile::tempdir().expect("temp dir");
        let mut store = ViewerStore::new(dir.path());
        assert_eq!(store.script(), "window.__kept = {};");
        store.set(SETTINGS, r#"{"set":{"fov":80}}"#);
        store.set(SETTINGS, r#"{"savedAt":20,"set":{"fov":90}}"#);
        store.set(SETTINGS, r#"{"savedAt":10,"set":{"fov":70}}"#);
        store.set(SETTINGS, r#"{"set":{"fov":60}}"#);
        store.set("rust-demo-preview.clans", r#"{"savedAt":5}"#);
        let script = ViewerStore::new(dir.path()).script();
        assert_eq!(script, store.script());
        let kept = script
            .strip_prefix("window.__kept = ")
            .and_then(|text| text.strip_suffix(';'));
        let kept: Value = serde_json::from_str(kept.expect("script")).expect("json");
        let text = kept[SETTINGS].as_str().expect("text");
        let settings: Value = serde_json::from_str(text).expect("settings");
        assert_eq!(settings["set"]["fov"], 90);
        assert_eq!(kept.as_object().map(Map::len), Some(2));
    }

    #[test]
    fn only_values_of_the_viewer_are_kept() {
        let dir = tempfile::tempdir().expect("temp dir");
        let mut store = ViewerStore::new(dir.path());
        store.set("other", "{}");
        store.set(&format!("{KEY_PREFIX}{}", "x".repeat(MAX_KEY_BYTES)), "{}");
        store.set(SETTINGS, "[1]");
        store.set(SETTINGS, "{");
        store.set(
            SETTINGS,
            &json!({ "a": "x".repeat(MAX_VALUE_BYTES) }).to_string(),
        );
        assert!(store.values.is_empty());
        for index in 0..=MAX_VALUES {
            store.set(&format!("{KEY_PREFIX}{index}"), "{}");
        }
        assert_eq!(store.values.len(), MAX_VALUES);
    }
}
