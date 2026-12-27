//! Product limits shared by the backend and the page.

/// Largest number of demos in one batch.
pub(crate) const MAX_DEMOS: usize = 8;

/// Default viewer port offered to the page.
pub(crate) const DEFAULT_VIEWER_PORT: u16 = 4173;

/// Shown for a demo that is longer than the program accepts.
const TOO_LONG: &str = "This demo is longer than 45 minutes. That is the limit.";
/// Shown for a demo file that is larger than the program accepts.
const TOO_LARGE: &str = "This demo is larger than 2.5 GB. That is the limit.";

/// Sentence for a demo above a limit, or `None` for every other message.
///
/// A conversion reports its errors as text only, so this reads the text.
pub(crate) fn above_limit(message: &str) -> Option<&'static str> {
    if message.contains("file size ") && message.contains(" bytes exceeds ") {
        return Some(TOO_LARGE);
    }
    let (_, rest) = message.split_once("duration ")?;
    let (duration, rest) = rest.split_once(" must be in [0, ")?;
    let (limit, _) = rest.split_once("] ms")?;
    // The same error covers a negative duration.
    (duration.parse::<i64>().ok()? > limit.parse::<i64>().ok()?).then_some(TOO_LONG)
}

/// Message for the page: the sentence about a limit, or the message itself.
pub(crate) fn readable(message: &str) -> String {
    above_limit(message).unwrap_or(message).to_owned()
}

#[cfg(test)]
mod tests {
    use demo_parser_core::demo::DemoError;

    use super::*;

    #[test]
    fn only_a_demo_above_a_limit_gets_the_sentence() {
        let duration = |duration| {
            DemoError::BadDuration {
                offset: 12,
                duration,
            }
            .to_string()
        };
        assert_eq!(above_limit(&duration(2_700_001)), Some(TOO_LONG));
        assert_eq!(
            above_limit(&format!("a.dem: {}", duration(9_000_000))),
            Some(TOO_LONG)
        );
        assert_eq!(above_limit(&duration(-1)), None);
        let large = DemoError::FileTooLarge {
            size: 3_000_000_000,
        };
        assert_eq!(above_limit(&large.to_string()), Some(TOO_LARGE));
        assert_eq!(readable("cut off"), "cut off");
    }
}
