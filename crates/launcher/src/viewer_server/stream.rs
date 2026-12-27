//! All files of the installed game over one WebSocket, `/local/stream`.
//!
//! A browser opens six connections to a server, and a base needs thousands of small
//! files. Here the page sends a text message for each file: its number, a space, and the
//! path without `/local/`. Several threads answer, each file as soon as it is ready, with
//! two binary messages: the number and the status as little endian `u32`, and the body.

use std::collections::VecDeque;
use std::io;
use std::ptr::null;
use std::sync::{Condvar, Mutex, PoisonError};
use std::time::{Duration, Instant};

use demo_parser_assets::LocalSource;
use windows_sys::Win32::Security::Cryptography::{BCRYPT_SHA1_ALG_HANDLE, BCryptHash};
use windows_sys::Win32::System::Threading::{
    GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_BELOW_NORMAL,
};

use super::connections::Connection;
use super::http::{Outcome, Request, write_status};
use super::local;

/// Path of the socket.
pub(super) const PATH: &str = "/local/stream";

/// Every key gets this text before its hash, as RFC 6455 says.
const KEY_END: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
/// Longest message. The name of a piece of a monument can have some kilobytes.
const MAX_MESSAGE: usize = 64 * 1024;
/// Most files that may wait. The page asks for far fewer at once.
const MAX_WAITING: usize = 1024;
/// Limits for the number of threads. The page needs the other half of the processor for
/// the pictures and for the replay.
const MIN_THREADS: usize = 2;
const MAX_THREADS: usize = 8;
/// Time after which a silent page is looked at again. It may stay silent for ever.
const SILENCE: Duration = Duration::from_secs(60);

const TEXT: u8 = 1;
const BINARY: u8 = 2;
const CLOSE: u8 = 8;
const PING: u8 = 9;
const PONG: u8 = 10;

/// Files that wait for a thread.
#[derive(Default)]
struct Queue {
    files: Mutex<(VecDeque<String>, bool)>,
    changed: Condvar,
}

impl Queue {
    /// False when too many wait already.
    fn push(&self, file: String) -> bool {
        let mut files = self.files.lock().unwrap_or_else(PoisonError::into_inner);
        files.0.push_back(file);
        self.changed.notify_one();
        files.0.len() <= MAX_WAITING
    }

    /// Wait for the next file. `None` once the page has gone.
    fn pop(&self) -> Option<String> {
        let files = self.files.lock().unwrap_or_else(PoisonError::into_inner);
        let mut files = self
            .changed
            .wait_while(files, |(files, ended)| files.is_empty() && !*ended)
            .unwrap_or_else(PoisonError::into_inner);
        if files.1 { None } else { files.0.pop_front() }
    }

    fn end(&self) {
        let mut files = self.files.lock().unwrap_or_else(PoisonError::into_inner);
        files.1 = true;
        self.changed.notify_all();
    }
}

/// Turn the connection into a WebSocket and answer until the page leaves.
pub(super) fn serve(connection: &Connection, request: &Request, source: &LocalSource) -> Outcome {
    let Some(accept) = request.socket_key.as_deref().and_then(accept_key) else {
        return write_status(connection, 400, &[]);
    };
    let head = format!(
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n"
    );
    let queue = Queue::default();
    // Held while the messages of one file go out.
    let writer = Mutex::new(());
    let work = || {
        stand_back();
        while let Some(message) = queue.pop() {
            let Some((number, target)) = message.split_once(' ') else {
                continue;
            };
            let Ok(number) = number.parse::<u32>() else {
                continue;
            };
            let (status, _, body) = local::answer(target, source);
            let head = [number, u32::from(status)].map(u32::to_le_bytes);
            let _writing = writer.lock().unwrap_or_else(PoisonError::into_inner);
            let sent = send(connection, BINARY, head.as_flattened())
                .and_then(|()| send(connection, BINARY, &body));
            if sent.is_err() {
                queue.end();
            }
        }
    };
    let threads = std::thread::available_parallelism().map_or(MIN_THREADS, usize::from) / 2;
    let result = connection.write_all(head.as_bytes()).and_then(|()| {
        std::thread::scope(|scope| {
            for _ in 0..threads.clamp(MIN_THREADS, MAX_THREADS) {
                scope.spawn(work);
            }
            let result = receive(connection, request.body_start.clone(), &queue, &writer);
            queue.end();
            result
        })
    });
    Outcome {
        status: 101,
        complete: result.is_ok(),
    }
}

/// Let the page go first when the processor is busy.
#[expect(unsafe_code, reason = "std has no thread priorities")]
fn stand_back() {
    // SAFETY: the handle always names the calling thread. A failure costs only smoothness.
    unsafe { SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL) };
}

/// Put the messages of the page into the queue until it closes the socket.
fn receive(
    connection: &Connection,
    mut bytes: Vec<u8>,
    queue: &Queue,
    writer: &Mutex<()>,
) -> io::Result<()> {
    let damaged = || io::Error::from(io::ErrorKind::InvalidData);
    let mut message = Vec::new();
    let mut chunk = vec![0; 16 * 1024];
    loop {
        while let Some(frame) = Frame::take(&mut bytes).map_err(|()| damaged())? {
            match frame.kind {
                CLOSE => return Ok(()),
                PING => {
                    let _writing = writer.lock().unwrap_or_else(PoisonError::into_inner);
                    send(connection, PONG, &frame.body)?;
                }
                PONG => {}
                // Text, or the next piece of one.
                0 | TEXT => {
                    message.extend(frame.body);
                    if message.len() > MAX_MESSAGE {
                        return Err(damaged());
                    }
                    if frame.last {
                        let text = String::from_utf8(std::mem::take(&mut message));
                        if !queue.push(text.map_err(|_| damaged())?) {
                            return Err(damaged());
                        }
                    }
                }
                _ => return Err(damaged()),
            }
        }
        match connection.read(&mut chunk, Instant::now() + SILENCE) {
            Ok(0) => return Ok(()),
            Ok(read) => bytes.extend_from_slice(&chunk[..read]),
            Err(error) if error.kind() == io::ErrorKind::TimedOut && !connection.stopped() => {}
            Err(error) => return Err(error),
        }
    }
}

/// One frame of the page.
#[derive(Debug, PartialEq)]
struct Frame {
    kind: u8,
    last: bool,
    body: Vec<u8>,
}

impl Frame {
    /// Take the first frame out of the received bytes, or `None` until it is complete.
    fn take(bytes: &mut Vec<u8>) -> Result<Option<Self>, ()> {
        let [first, second, rest @ ..] = &bytes[..] else {
            return Ok(None);
        };
        // A page has to mask what it sends. No extension uses the other bits.
        if second & 0x80 == 0 || first & 0x70 != 0 {
            return Err(());
        }
        let (length, rest) = match (second & 0x7f, rest) {
            (127, _) => return Err(()),
            (126, [high, low, rest @ ..]) => (usize::from(u16::from_be_bytes([*high, *low])), rest),
            (126, _) => return Ok(None),
            (length, rest) => (usize::from(length), rest),
        };
        let Some((mask, rest)) = rest.split_first_chunk::<4>() else {
            return Ok(None);
        };
        let Some(body) = rest.get(..length) else {
            return Ok(None);
        };
        let masks = mask.iter().cycle();
        let frame = Self {
            kind: first & 0x0f,
            last: first & 0x80 != 0,
            body: body
                .iter()
                .zip(masks)
                .map(|(byte, mask)| byte ^ mask)
                .collect(),
        };
        let used = bytes.len() - rest.len() + length;
        bytes.drain(..used);
        Ok(Some(frame))
    }
}

/// Send one message.
fn send(connection: &Connection, kind: u8, body: &[u8]) -> io::Result<()> {
    let mut head = vec![0x80 | kind];
    match (u8::try_from(body.len()), u16::try_from(body.len())) {
        (Ok(length), _) if length < 126 => head.push(length),
        (_, Ok(length)) => {
            head.push(126);
            head.extend(length.to_be_bytes());
        }
        _ => {
            head.push(127);
            head.extend((body.len() as u64).to_be_bytes());
        }
    }
    connection.write_all(&head)?;
    connection.write_all(body)
}

/// The answer to the key of a page, which shows that the server knows the protocol.
fn accept_key(key: &str) -> Option<String> {
    let text = format!("{key}{KEY_END}");
    let length = u32::try_from(text.len()).ok()?;
    let mut hash = [0_u8; 20];
    #[expect(unsafe_code, reason = "std has no SHA-1")]
    // SAFETY: both pointers name live buffers with the given lengths, and the algorithm
    // handle is a constant of the system.
    let status = unsafe {
        BCryptHash(
            BCRYPT_SHA1_ALG_HANDLE,
            null(),
            0,
            text.as_ptr(),
            length,
            hash.as_mut_ptr(),
            20,
        )
    };
    (status == 0).then(|| base64(&hash))
}

fn base64(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut text = String::new();
    for part in bytes.chunks(3) {
        let group = part.iter().chain([&0; 3]).take(3);
        let bits = group.fold(0, |bits, byte| bits << 8 | usize::from(*byte));
        for place in 0..4 {
            if place <= part.len() {
                text.push(char::from(DIGITS[bits >> (18 - 6 * place) & 63]));
            } else {
                text.push('=');
            }
        }
    }
    text
}

#[cfg(test)]
mod tests {
    use super::{Frame, TEXT, accept_key, base64};

    #[test]
    fn the_key_of_the_standard_gets_its_answer() {
        let accept = accept_key("dGhlIHNhbXBsZSBub25jZQ==");
        assert_eq!(accept.as_deref(), Some("s3pPLMBiTxaQ9kYGzzhZRbK+xOo="));
        assert_eq!(base64(b"ab"), "YWI=");
    }

    #[test]
    fn a_frame_waits_for_all_its_bytes() {
        let whole = [
            &[0x81, 0x85, 0x37, 0xfa, 0x21, 0x3d][..],
            &[0x7f, 0x9f, 0x4d, 0x51, 0x58],
        ]
        .concat();
        for end in 0..whole.len() {
            assert_eq!(Frame::take(&mut whole[..end].to_vec()), Ok(None), "{end}");
        }
        let mut two = [&whole[..], &[0x88]].concat();
        let frame = Frame {
            kind: TEXT,
            last: true,
            body: b"Hello".to_vec(),
        };
        assert_eq!(Frame::take(&mut two), Ok(Some(frame)));
        assert_eq!(two, [0x88]);
        assert_eq!(
            Frame::take(&mut vec![0x81, 0x05]),
            Err(()),
            "without a mask"
        );
    }
}
