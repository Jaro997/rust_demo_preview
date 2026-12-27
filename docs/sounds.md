# Sounds of the installed game

The viewer plays the recordings of the installed game. The launcher reads them on demand
(`crates/gamefiles/src/sounds.rs`), and nothing of them is copied to disk, into the repository, or into a
package. Without an installed game the viewer is silent.

## Requests

| Request | Reply |
| --- | --- |
| `/local/sound/mixer` | Groups of the mixer: name, parent, level in dB, filters. `volumes` has `audio.master`, `audio.game`, and `audio.voices` from `cfg/client.cfg` of the game, if they are there |
| `/local/sound/surfaces` | Effects below `assets/bundled/prefabs/fx/impacts/` by folder, for example `footstep/boots/metal` |
| `/local/sound/shoes` | Kind of step that a piece of clothing gives, by short name |
| `/local/sound/prefabs/<name>\|<name>` | What these prefabs play, 64 at most. A name is a lowercase path, `#<prefab number>`, or `@<short name of an item>` |
| `/local/sound/definition/<guid>` | One sound definition |
| `/local/sound/clip/<guid>.<id>` | A recording as Ogg Vorbis |
| `/local/sound/moments/<guid>.<id>` | What a movement triggers, and when, for example `LeftFoot`, with the asset that it hands over |
| `/local/sound/gestures` | What each gesture of the wheel plays, by its number: seconds from the start, and the end |
| `/local/sound/ambience` | Loops and single sounds of the world by biome, ground, hour, and weather, and the waves |
| `/local/sound/reverb/<name>\|<name>` | Places in these prefabs that echo, with the values of their echo. Names as for `prefabs` |

A **definition** has its recordings with their weights, the recordings for far listeners, the two sources of its
template (nearest and farthest distance and the curves for level, place, and spread), its class (groups in the
mixer, and what a wall does), variation of level and pitch, and the limits on voices.

A **prefab** has these members:

| Member | Content |
| --- | --- |
| `players` | Parts that play a definition, with the object that they stand in |
| `switches` | What a flag of the entity does to these parts: `show`, `hide`, `play`, `stop`, `fadeIn`, `fadeOut` |
| `steps` | Definitions of a soft, a normal, and a hard step |
| `fields`, `effects` | Definitions and effect prefabs that the code of the game plays, by the name of the field |
| `engines` | Loops of an engine with their turns per minute |
| `actions` | What the movements of a player trigger who holds this, for example at which second of a reload each part of it sounds |
| `door` | Seconds from the start of the movement of a door to each sound of it |
| `materials` | What its colliders are made of, the most frequent first |
| `reach` | The game does not start the effect farther away than this |
| `silencer`, `brake` | What a part on a weapon does to its sound |
| `voice` | The source that plays the voice of a player |

## Formats

A recording is `FACL` version 1 (type 16 of the store): `u32` samples at 0x18, `u32` rate at 0x24, and a section
(`u64` offset, `u64` length) at 0x38 that holds the file. 11,387 of 11,390 are Ogg Vorbis. The store gives all of
them the number 0.

The events of a movement (`FCLP` version 2) are a section at 0x50 with 32 bytes each: `f32` time, `f32` number,
`i32` number, `u32` unknown, and offset and length of the name and of the text in the section at 0x60. The section at
0x78 holds the assets that events hand over, 32 bytes each: `u32` number of the event, `u32` type, `i64` file id, GUID.


## How the page plays them

`demo_viewer/src/audio/` plays the sounds with Web Audio. `ReplaySound` is the way in. It gets the rows, effects,
and signals of each step, and the camera of each picture. `SoundWorld` is all that it knows of the scene.

From the game files:

- Recordings, their weights, variation of level and pitch, limits on voices, and the pause between two sounds.
- The curve from distance to level of each template, and the distance from which the far recordings play, with the
  second source of the template.
- The groups of the mixer with their levels, and the way in which explosions turn the rest down.
- How wide a sound is. The curve of `TimeBasedSoundSpread` replaces the spread of the source, so shots and explosions
  come from one side, although their source has a full circle.
- Which classes a wall covers, how much quieter they get, and the filter of their group behind a wall. Shots,
  explosions, steps, and engines are not covered by walls in Rust.
- The power 1.66096 from the volume of a sound to its level.
- The curve of a voice: level 0.5, full up to 3 m, silent from 60 m.
- When a foot comes down in each movement, and at which speed which movement shows (`gait.ts`). Crouching, climbing,
  and crawling have no such times in the third person, so they are silent.
- The sounds of the emotes and their moments. They are in the first movement of 20 gestures. The parts that repeat, all
  dances, and rock, paper, scissors have none in the third person.
- Which loops and single sounds of nature play in which biome and at which hour. The hour comes from the demo
  (`environment`), so crickets sing from about 20:30 to 3:30, and birds in the morning.
- The places that echo and the values of their echoes. The page makes the echo itself from these values.
- The pitch of sounds that move, and the horns of vehicles.
- What each piece of footwear and each ground sounds like, the times of reloads and doors, and what flags switch.

Estimates, because only the code of the server can be read:

- A step is hard from 4.15 m/s, the middle between jog and sprint.
- Cliffs, rocks, ice, and caves have the material of their colliders. How far each one reaches around its middle is an
  estimate (`rocks.ts`). Roads, monuments, and everything else above the terrain sound like concrete.
- An upgrade plays `promote_<grade>`. The game also has `construction_upgrade_<grade>`, and no readable file says which
  one the client uses. The server only sends the call `DoUpgradeEffect`.
- The weather is calm and dry, because the server does not send it. Whether a place is forest or beach comes from the
  shape and cover of the map.
- The sounds of an emote come from 1.3 m above the feet, and fade in 0.15 s when it is cancelled.
- Feet splash from a water level of 0.02. A landing sounds after 0.25 s in the air.
- The first piece of a broken entity lands after 0.45 s.
- The turns of an engine follow the speed. The ratio of the last compressor is 2.5.
- Sides are an equal-power pan, as on stereo speakers, so behind sounds like ahead.
- The main slider at 50 is as loud as the game on this PC: the volumes of `client.cfg` count as shares of the full
  level. Without that file the level is 10 dB below full.
- A wall counts when a building block, a closed door, a garage door, a shopfront, or the terrain is in between. The way
  to a sound ends 0.5 m above its place and 0.3 m before it. Six sounds are tested in each look, so a sound changes
  when the listener walks around a wall or a door opens. Roofs, stairs, rocks, monuments, and trees do not count yet.
- When pictures are slow, sounds wait up to 0.5 s, so that they keep their distances and beginnings. Then the wait gets
  shorter by 0.04 s in each second.

Missing: distortion and pitch filters of the mixer, dry fire, phones, radios, the horn of the cargo ship, rain, and the
emitters of single trees and rivers. The files or the demo do not say when these play, or they need more than a page
should do. Some effects have no sound in the game files, for example `boats/effects/splash` and all marks of bullets.

The random choices come from the number of the event, so a replay sounds the same each time.

## When sounds start and stop

- An event is planned when the state brings it, before the picture is drawn, so a slow picture does not make it late.
  A step is planned 70 ms ahead (`LEAD_MS`).
- Weapons that somebody carries, explosions, hits, and the effects of the last 15 s before a seek load ahead, three
  recordings at a time and after the files of the scene. A sound that is due loads before them. A sound at a place is
  one point, so its recording is kept as one channel. At most 320 MB stay in memory.
- A sound that is up to 0.12 s late plays from its beginning. After that, and after a seek, it plays the rest of its
  recording. Without a rest worth hearing it takes no voice.
- A single sound plays to its end. The silence at the end of a recording gives its voice back.
- There are 64 voices for single sounds and 32 for loops. A full pool takes the voice whose rest is the quietest, and
  only when the new sound is louder. A loop that gave way waits 1.5 s before it tries again.
- A loop ends when its entity goes, when its flag changes, or when it is out of reach.
- A reload stops when another movement begins before its last sound, or when the weapon changes. This is an estimate:
  0.1 s of fading.
- While the picture waits for data, the sounds go on.
- A pause closes the output in 20 ms and stops the audio clock, so the sounds go on where they were. A seek, another
  replay, and switching the sound off end everything, also what still echoes. Then a reload that began up to 5 s before
  goes on, and so do effects of the last 6 s.
- From 2x on, half of the voices play. Above 4x there are none, and nothing waits to be heard later.
- A sound that starts inside of its recording and a loop rise in 6 ms, and each end fades, so that nothing clicks.
- An echo is made of pieces of 0.5 s, one in each look, because the browser needs up to 20 ms for a long one.

`parts.steps` is a `StepSink`: whoever draws the feet of a player calls `drive(entity)` when it starts, then
`step(entity, foot, gait, tMs)`, and `drive(entity, false)` when it ends. Meanwhile the times in `gait.ts` are not
used for this player.

Voice recordings are played and never stored. Each packet is checked with its CRC32 and decoded by the browser.
