# Direct demo playback

The viewer can play a `.dem` file without an export. The launcher decodes the
demo in its own process, and the viewer reads the decoded timeline from the
launcher's viewer server while the decode still runs. The result is the same
state that the exported `.rustreplay` gives.

The browser alone cannot do this. A `.dem` file needs the launcher; without it,
the viewer says so and opens only `.rustpack` and `.rustreplay` files.

A [`.rustpack`](rustpack-format.md) holds a finished session. The browser reads a picked file
itself. A file of the output folder plays through a session, so the browser loads only the parts
that it needs.

## Parts

| Part | Task |
| --- | --- |
| `crates\core\src\replay\export\pipeline\live.rs` (`LiveReplay`) | Decode a demo with the export pipeline and keep the timeline in memory |
| `crates\launcher\src\live.rs` (`LiveSessions`) | Open and close sessions, find the terrain |
| `crates\launcher\src\viewer_server\api.rs` | The requests below |
| `demo_viewer\src\replay\liveArchive.ts` (`LiveArchive`) | Read a session through the same `ReplaySource` interface as an archive |

A live session uses the wave decoder, the normalizer, and the limits of the
export. Only the end differs: rows go into memory in a compact form instead of a
ZIP archive.

## Session

- The launcher holds two decoded sessions and eight pack files at most. A decoded
  session can use several times the size of its demo in memory; a pack file uses
  almost none. A pack file without a replay is decoded like a demo. A session belongs to the viewer tab that opened
  it. It ends five seconds after its last update stream closes.
- The first frame needs only the first part of the timeline. A seek past the
  decoded part waits until that part is there.
- Terrain loads on its own thread and arrives later. It comes from the map file,
  or, without one, from the ground points in this and other recordings of the map.
  When both fail, the demo plays without terrain. Five seconds later the exact map
  of a Rust install is copied into the map cache, on a thread with low priority.
- A demo that breaks off stays playable up to that point, and the viewer lists
  the problem as a coverage warning.

## Requests

The server listens on `127.0.0.1` only, and checks `Host`, `Origin`, and
`Sec-Fetch-Site` for every request. A session id has 128 random bits. A request
can open only a demo that the demo folder lists, or bytes that the page sends.

| Request | Reply |
| --- | --- |
| `GET /api/demos` | `{"demos":[{"name","mtime","size_bytes"}]}` of the demo folder |
| `GET /api/overview?demo=<name>` | What the launcher knows about a demo, a converted demo, or a sharing copy of its list: explosions and deaths over time, as in `events` of `rdp-cli summary`. 404 when it was not read yet |
| `POST /api/live?demo=<name>` | Open a demo of the demo folder or a pack file of the output folder: `{"id"}` |
| `POST /api/live` with the file as the body | Open these bytes. `Content-Length` is required, and 2.5 GB is the limit |
| `GET /api/live/<id>/updates?from=<n>` | Update lines from number `n` on. The reply stays open and keeps the session |
| `GET /api/live/<id>/events?from=<a>&to=<b>` | Event chunks `a` to `b`, 256 at most |
| `GET /api/live/<id>/file?from=<a>&to=<b>` | Bytes of the pack file, 64 MiB at most |
| `GET /api/live/<id>/checkpoint?base=<a>&index=<b>` | Change from checkpoint `a` to checkpoint `b` |
| `GET /api/live/<id>/terrain/metadata`, `heights`, `surface`, or `ground` | One terrain file as in an archive. 404 when there is none |
| `GET /api/live/<id>/voices?from=<n>` | What players said, from record `n` on. See [Voices](#voices) |

An error reply is `{"error":"<message>"}`. `POST` needs an `Origin` header with
the server's own address.

The viewer opens a demo of the demo folder with `?demo=<name>` in its address.
The **Watch** button of the launcher uses this address. `&start=<milliseconds>` starts it
at that time.

**Open a file** and a drop on the launcher play a file of any folder. The page and the server
learn only its name. Until the next **Watch**, this name means the chosen file, also when a file of
the folders has the same one. `/api/overview` does not know it.

## App window

The viewer window of the launcher and its page talk to each other. A browser has none of this.

The page asks with `window.ipc.postMessage(<text>)`. `demo_viewer\src\state\host.ts` holds all
requests, and `crates\launcher\src\window.rs` answers them. Everything else is ignored.

| Request | What happens |
| --- | --- |
| `fullscreen` | Full screen on or off |
| `open:<address>` | Opens a Steam profile or the page of the author in the browser |
| `launcher` | Pauses the demo and shows the launcher, also when its window was closed |
| `launcher:settings` | The same, with the settings of the launcher open |
| `cursor:<x>,<y>` | Puts the arrow of Windows at this point of the page, in pixels of the display: CSS pixels times `devicePixelRatio`. The page asks only while it has the focus, and after the mouse lock has ended, because Windows then puts the arrow back where it was |
| `at:<ms>:<file name>` | The person is at this time. Sent on pause, after a jump, and every 10 seconds. The launcher offers to go on there |
| `keep:<key>:<JSON object>` | Keeps a copy of a value of the page storage. `savedAt` in it is the time in milliseconds; an older value never replaces a newer one. The key starts with `rust-demo-preview.` |

The window gives the page:

| Name | Content |
| --- | --- |
| `window.__display` | `{refresh}`: pictures per second of the display. Set before the page runs |
| `window.__kept` | The kept values as text, by key. Set before the page runs. The page takes the newer of both copies |
| `window.__openDemo(name, startMs, again)` | Set by the page. Shows a demo. `startMs` is `null` without a start time. `again` tells that the page got this very file last: the demo then plays on, or jumps to `startMs` |
| `window.__pauseDemo()` | Set by the page. Pauses the demo |
| `window.__fileSaved(name, folder)` | Set by the page. A file that the page saved is in this folder now. `name` is `null` when that failed |

The launcher keeps the times in `watched.json` and the values in `viewer.json`, beside its
`settings.json` in `%LOCALAPPDATA%\RustDemoPreview`. A time belongs to the demo, so it is also there for
its converted file. The last 500 demos are kept.

## Update lines

Each line is one JSON object. Fields have the meaning that
[replay-format.md](replay-format.md) gives them.

| `type` | Content |
| --- | --- |
| `file` | `bytes`. The session is a pack file, which the viewer reads with `file` requests. The only line of such a session |
| `open` | `manifest` without timeline entries and coverage. The first line of a decoded demo |
| `events` | `entries`: one `[firstTMs, lastTMs, firstSeq, lastSeq, records, bytes]` per new chunk, and `chat`: the chat events in them |
| `activity` | `rows` of the activity log |
| `checkpoint` | `tMs`, `afterSeq`, `entities` of the next 30-second checkpoint |
| `players` | `players` and `recorderId`. Sent early with the players so far, and again at the end |
| `terrain` | `present`, `decor`, `warnings`. When `present` is true, the terrain files can be read |
| `done` | `coverage`. The timeline is complete |
| `error` | `message`. The decode stopped, and earlier parts stay readable |

The events of one decode step come before its activity rows and its checkpoint.
An `events`, `activity`, `checkpoint`, or `done` line therefore confirms that
everything before the previous events is complete.

Checkpoint 0 is the empty world. The first chunk of a checkpoint reply holds the
keys of removed entities, and the others hold the changed
`{entity, components}` rows.

## Voices

The voice records of a demo stay in memory and leave the launcher only for its own page. No
archive and no pack file holds them, so voices play only while the demo itself is open.

A reply is `[u32 next record][u32 last]` and then, for each record, `[u32 tMs][u32 network ID of the
speaker][u32 length][payload]`. `last` is 1 when the demo is read to its end and the reply has the last
record; until then the page asks again from `next record` on. The payload is a Steam voice packet:

```text
u64 Steam ID
u8 type, then its data:
    11  u16 sample rate
    6   u16 length, then frames: [u16 length][u16 number][Opus packet]. A length of 0xffff
        ends a stream and starts the numbers again
    0   u16 number of silent samples
u32 CRC-32 of everything before it
```

## Chunk layout

Events and checkpoints use packed rows, because reading them takes a fraction of
the time that JSON text needs. A reply is a list of chunks. All numbers are
little-endian.

| Bytes | Content |
| --- | --- |
| 0 to 15 | Four `u32`: chunk size, row count, offset of the strings, offset of the shapes |
| 16 to strings | Rows, one value each |
| strings to shapes | JSON array of the strings that the rows use |
| shapes to end | JSON array of key lists, one per object shape |

Each value starts with a tag byte:

| Tag | Value |
| --- | --- |
| `0`, `1`, `2` | `null`, `false`, `true` |
| `3`, `4` | Unsigned integer, or negative integer as its absolute value, as a varint |
| `5` | `f64` |
| `6` | String, varint index |
| `7` | Array, varint length, then the items |
| `8` | Object, `u16` shape index, then one value per key |
| `9` | Array with three items |
| `0x10` + e | `i32` divided by 10^e, for a decimal number with e digits after the point |
| `0x40` + i | String with an index below 64 |
| `0x80` + n | Integer below 128 |

The `source` field of an event is left out, because the viewer does not use it.
`crates\core\tests\fixtures\live-chunk.json` holds one chunk and its rows; the
tests of both sides read it.

## Test server

`RustDemoPreview.exe --serve <project folder> <demo folder> <maps folder> <port>`
starts the viewer server without the launcher window. It writes the request log
to standard output and stops when standard input closes. The maps folder is also
the map cache, so a downloaded map is written there. It does not copy maps of a
Rust install.
