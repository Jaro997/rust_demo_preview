//! Voice records of a live session, for the page that plays them.
//!
//! They stay in memory. A `.rustreplay` archive and a `.rustpack` file never hold
//! them; `docs/live-playback.md` describes the reply.

use crate::demo::RecordSlice;

/// Packet type of a voice record.
const VOICE: u8 = 161;
/// `[u32 speaker][4 zero][u32 length]` in front of the payload.
const HEAD_BYTES: usize = 12;
/// Most bytes in one reply. A reader asks again for the rest.
const REPLY_BYTES: usize = 4 * 1024 * 1024;

/// The voice records found so far, each as `[u32 time][u32 speaker][u32 length]`
/// and its payload.
#[derive(Default)]
pub(super) struct Voices {
    bytes: Vec<u8>,
    /// End of each record.
    ends: Vec<usize>,
    /// No more records follow.
    complete: bool,
}

/// The voice records among `slices` in the form of [`Voices`].
pub(super) fn collect(data: &[u8], slices: &[RecordSlice]) -> Vec<Vec<u8>> {
    let voices = slices.iter().filter(|slice| slice.raw_type == VOICE);
    voices
        .filter_map(|slice| {
            let body = data.get(slice.body_start..slice.body_end)?;
            let (head, payload) = body.split_at_checked(HEAD_BYTES)?;
            let length = u32::try_from(payload.len()).ok()?;
            // The decoder reports a record with another layout.
            if head[4..8] != [0; 4] || head[8..] != length.to_le_bytes() {
                return None;
            }
            let time = u32::try_from(slice.t_ms).ok()?;
            Some([&time.to_le_bytes(), &head[..4], &head[8..], payload].concat())
        })
        .collect()
}

impl Voices {
    pub(super) fn extend(&mut self, records: Vec<Vec<u8>>) {
        for record in records {
            self.bytes.extend(record);
            self.ends.push(self.bytes.len());
        }
    }

    pub(super) fn finish(&mut self) {
        self.complete = true;
    }

    /// `[u32 next record][u32 1 at the end]`, then records from number `from` on.
    pub(super) fn reply(&self, from: usize) -> Vec<u8> {
        let from = from.min(self.ends.len());
        let start = from.checked_sub(1).map_or(0, |last| self.ends[last]);
        let next = self
            .ends
            .partition_point(|end| *end <= start.saturating_add(REPLY_BYTES))
            .clamp(from, self.ends.len());
        let end = next.checked_sub(1).map_or(0, |last| self.ends[last]);
        let last = u32::from(self.complete && next == self.ends.len());
        let number = u32::try_from(next).unwrap_or(u32::MAX);
        let mut reply = [number.to_le_bytes(), last.to_le_bytes()].concat();
        reply.extend_from_slice(&self.bytes[start..end.max(start)]);
        reply
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn slice(raw_type: u8, start: usize, end: usize) -> RecordSlice {
        RecordSlice {
            ordinal: 0,
            offset: 0,
            body_start: start,
            body_end: end,
            t_ms: 1500,
            raw_type,
        }
    }

    #[test]
    fn a_reader_gets_each_voice_record_once() {
        let mut data = vec![7, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0, 0xaa, 0xbb];
        let end = data.len();
        // The length of this one is wrong.
        data.extend([7, 0, 0, 0, 0, 0, 0, 0, 9, 0, 0, 0, 1]);
        let slices = [
            slice(VOICE, 0, end),
            slice(150, 0, end),
            slice(VOICE, end, data.len()),
        ];
        let mut voices = Voices::default();
        voices.extend(collect(&data, &slices));
        let record = [0xdc, 5, 0, 0, 7, 0, 0, 0, 2, 0, 0, 0, 0xaa, 0xbb];
        let reply = voices.reply(0);
        assert_eq!(reply[..8], [1, 0, 0, 0, 0, 0, 0, 0]);
        assert_eq!(reply[8..], record);
        voices.finish();
        assert_eq!(voices.reply(1), [1, 0, 0, 0, 1, 0, 0, 0]);
        assert_eq!(voices.reply(99), [1, 0, 0, 0, 1, 0, 0, 0]);
    }
}
