//! What the flags of an entity show and hide.
//!
//! The prefab says it with calls of Unity: "while this flag is set, show that object".

use serde::Serialize;

use super::system::path;
use crate::graph::{Graph, Value};

/// Parts of a prefab that a flag of the entity switches.
#[derive(Debug, PartialEq, Serialize)]
pub(super) struct Switch {
    /// Bits of the entity flags.
    flag: i64,
    /// One of the bits is enough.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    any: bool,
    /// None of these bits may be set.
    #[serde(skip_serializing_if = "Option::is_none")]
    without: Option<i64>,
    /// Paths of what shows while the switch is on, and only then.
    shows: Vec<String>,
    /// Paths of what shows while the switch is off, and only then.
    hides: Vec<String>,
}

/// A method that a call names, with its switch.
fn shown_by(method: &str, argument: bool) -> Option<bool> {
    match method {
        "SetActive" | "SetVisible" => Some(argument),
        "Play" => Some(true),
        "Stop" => Some(false),
        _ => None,
    }
}

/// Flags are whole numbers.
fn bits(value: Value) -> Option<i64> {
    match value {
        #[expect(clippy::cast_possible_truncation, reason = "a flag has 32 bits")]
        Value::Number(number) => Some(number as i64),
        Value::Long(number) => Some(number),
        _ => None,
    }
}

/// True when `whole` is `part` or lies below it.
pub(super) fn covers(part: &str, whole: &str) -> bool {
    whole
        .strip_prefix(part)
        .is_some_and(|rest| part.is_empty() || rest.is_empty() || rest.starts_with('/'))
}

/// The objects that a script shows or hides while its flag is set.
fn targets(graph: &Graph<'_>, script: usize) -> Vec<(usize, bool)> {
    let calls = graph.field(script, "onFlagEnabled");
    let calls = graph.member(graph.member(calls, "m_PersistentCalls"), "m_Calls");
    let target = |call| {
        let Value::Object(target) = graph.member(call, "m_Target") else {
            return None;
        };
        let Value::Text(method) = graph.member(call, "m_MethodName") else {
            return None;
        };
        let argument = graph.member(graph.member(call, "m_Arguments"), "m_BoolArgument");
        let on = shown_by(graph.text(method), graph.number(argument, 0.0) > 0.0)?;
        Some((graph.owner(target).unwrap_or(target), on))
    };
    graph.list(calls).filter_map(target).collect()
}

/// Whether these flags of an entity turn a switch on.
fn is_on(flags: i64, wanted: i64, any: bool, without: i64) -> bool {
    let set = flags & wanted;
    (if any { set != 0 } else { set == wanted }) && flags & without == 0
}

/// The objects that a script shows or hides for an entity with these flags.
pub(crate) fn switched(graph: &Graph<'_>, script: usize, flags: i64) -> Vec<(usize, bool)> {
    let Some(wanted) = bits(graph.field(script, "flag")) else {
        return Vec::new();
    };
    let any = graph.number(graph.field(script, "flagCheck"), 0.0) > 0.0;
    let without = bits(graph.field(script, "notFlag")).unwrap_or_default();
    let on = is_on(flags, wanted, any, without);
    let mut found = targets(graph, script);
    for (_, shows) in &mut found {
        *shows = *shows == on;
    }
    found
}

impl Switch {
    /// Read the switch of a script, if it is one and touches any of `parts`.
    pub(super) fn read(graph: &Graph<'_>, script: usize, parts: &[&str]) -> Option<Self> {
        let flag = bits(graph.field(script, "flag"))?;
        let (mut shows, mut hides) = (Vec::new(), Vec::new());
        for (object, on) in targets(graph, script) {
            let name = path(graph, object);
            if parts.iter().any(|part| covers(&name, part)) {
                if on { &mut shows } else { &mut hides }.push(name);
            }
        }
        (!shows.is_empty() || !hides.is_empty()).then(|| Self {
            flag,
            any: graph.number(graph.field(script, "flagCheck"), 0.0) > 0.0,
            without: bits(graph.field(script, "notFlag")).filter(|bits| *bits != 0),
            shows,
            hides,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::{covers, is_on, shown_by};

    #[test]
    fn a_switch_looks_at_its_flags() {
        assert!(is_on(24, 16, false, 0));
        assert!(!is_on(16, 24, false, 0));
        assert!(is_on(16, 24, true, 0));
        assert!(!is_on(8 | 8192, 8, false, 8192));
    }

    #[test]
    fn a_part_covers_itself_and_what_is_below() {
        assert!(covers("a/b", "a/b"));
        assert!(covers("a/b", "a/b/c"));
        assert!(covers("", "a"));
        assert!(!covers("a/b", "a/bc"));
        assert!(!covers("a/b/c", "a/b"));
    }

    #[test]
    fn calls_show_and_hide() {
        assert_eq!(shown_by("SetActive", true), Some(true));
        assert_eq!(shown_by("SetVisible", false), Some(false));
        assert_eq!(shown_by("Play", false), Some(true));
        assert_eq!(shown_by("SetEmissionEnabled", true), None);
    }
}
