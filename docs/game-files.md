# Asset files of the installed game

The viewer can take its models and textures straight from an installed Rust client. This document
describes the files that `crates/gamefiles` reads, the files that it gives to the page, and the
choices behind the picture.

Facepunch does not publish these formats. Everything here was worked out from the files on disk
(client of 2026-12-18/19). Nothing was encrypted. Every blob has a version number, and the reader
refuses a version that it does not know, so a game update leads to an error and not to a wrong
picture. The older Unity client (`Bundles\`), such as RustStaging, is not supported.

1. [How the tool uses the files](#how-the-tool-uses-the-files)
2. [Files of the page](#files-of-the-page)
3. [Objects of the map](#objects-of-the-map)
4. [Players](#players)
5. [Ground](#ground)
6. [Materials](#materials)
7. [Light, sky, and picture](#light-sky-and-picture)
8. [Skins](#skins), also for clothes and held items
9. [Detail levels](#detail-levels), and what to do after a game update
10. [The formats of the game](#the-formats-of-the-game)

## How the tool uses the files

- The launcher opens the store for shared reading when the viewer starts, builds each model when the
  page asks for it, and copies nothing to disk. Answers carry `Cache-Control: no-store`.
- The state of the store is the length and write time of `client.fpack`. It is compared after every
  answer. When the game was updated meanwhile, the store is opened again and the request repeated,
  up to three times.
- `/local/catalog.json` names the local models, with the selection rules of the downloaded set.
  Prefabs without anything to show are left out, or a variant takes their place.
- `/local/stream` is a WebSocket for all of the files below. The page sends the number and the path of each file it
  needs, the most urgent first, and gets each one as soon as it is ready. Without it every file is a request of its own,
  and a browser has only six at once.
- `/local/model/<prefab path without .prefab>?level=N` gives a model without the levels finer than N,
  and `/local/texture/<name>?limit=N` a texture without the mips above N pixels.
- `/local/scene/<prefab id>` tells what a prefab of the map consists of, see
  [Objects of the map](#objects-of-the-map).
- `/local/sound/...` gives what the page needs to play sounds, see [sounds.md](sounds.md).
- `/local/ground/<name>?limit=N` gives the pictures of the terrain, the roads, and the water. Only the
  names in the table exist, see [Ground](#ground).
- `/local/skin/<skin id>` tells what a skin changes, see [Skins](#skins). 404 for an unknown one.
- The page uses, for each model: the local one, else the downloaded one, else a placeholder. It needs
  a GPU with BC1, BC4/BC5, and BC7 textures; without them it uses only the downloaded models.
- Files and textures of players go before all others, then those of walls, floors and doors, then the
  rest. Players within 40 m get their clothes before anybody looks at them. While a player or a model
  loads, nothing stands in for it; the plain body and the wire box show only when the game has no
  model, or when the clothes of a player do not come within 15 s.
- The corrections for the downloaded models (`modelFixes.ts`) do not touch local ones.

## Files of the page

All are little endian and start with a magic and `u32` version 1.

**Model, `RDPM`:** magic, version, length of the JSON text, a zero word, the text padded to four
bytes, then vertex and index data. Offsets in the text count from the start of that data. The text
has the bounds, `levels` (error in metres and triangles), `materials`, `materialIds` (the GUID of each
material, for skins), and `parts`. A part is one draw
call: material, vertex count, offsets of position (3 f32), normal, uv, optional second uv, colour and
paint, index offset, `wide` (u32 indices), and first index and count for each level.

**Texture, `RDPT`:** magic, version, block format, sRGB flag, number of mips, number of layers, two
zero words, then width, height, offset, and size of each mip from the largest on, then the blocks of
the game unchanged. A mip of a texture array holds all layers, one after the other. Rows run from bottom to top. The name is the GUID with `s` (sRGB) or `l` (linear).

**Scene, `RDPS`:** magic, version, length of the JSON text, a zero word, the text padded to four bytes,
then 12 f32 for each place: the x, y, and z axes and the position, already mirrored like the models. The
text has `path`, the bounding sphere (`center`, `radius`), `shell` (a model name or null), and `groups`. A
group is one model with its own sphere and the `first` and `count` of its places. With `biome` (0 arid,
1 temperate, 2 tundra, 3 arctic) it stands only there, and at `end` metres the game hides it. `root` is the
scale of the root of the prefab, already part of the places. `growth` (`least`, `most`) holds the limits of the
size that the game gives each spawned plant and ore, and `stages` the models of an ore that players mine.

**Effect, JSON** (`/local/effect/<prefab id or lowercase path>`): what a prefab plays instead of what it
draws. `systems` are its particle systems, `looks` and `solids` the materials and meshes that they name by
index, `lamps` its lights, `streaks` the lines behind flying things, `flight` drag and gravity of a projectile, `mark`
the picture that it leaves on a surface, `links` the prefabs that its scripts name (for example `attackFX` of a weapon
and `smokeEffectPrefab` of a grenade), `growth` its scale by distance, `distance` where the game hides it, and `life`
the seconds until the game removes it. `path` is the prefab's own path, which the demo leaves out for some effects, and
`muzzle` the place and axes of the end of the barrel in a weapon. Lengths, directions, and turns keep the axes of the game; colours are linear. A
number that changes is written as a number, `[low, high]` for a random choice, `{line}` with values at even steps of
its time, or `{line, other}` for a random choice between two lines.
`switches` say which parts belong to the flags of the entity: the objects in `shows` are there while it has `flag` (or
one bit of it with `any`) and none of `without`, and those in `hides` while that is not so. `off` lists objects that
are off until something shows them, `health` is that of a new entity, and `spot` marks a lamp with one direction.
`/local/effect/broken/<prefab id>`, with `.<grade>` for a part of a building, has the pieces of a broken entity in
`bodies`, each with its look, its mesh, and its place on the entity. A look with `whole` lets nothing
shine through on a mesh, and the cover of its picture means nothing then.

## Objects of the map

The map file and the demo name prefabs by id. The launcher finds the path by hashing the paths of the
index, and `place.rs` decides what the prefab consists of:

- A small prefab, or one with few meshes (up to 4 meshes, or a radius up to 22 m and 150 meshes), is
  one model. A larger one is split into its meshes. Equal meshes with equal materials become one model with
  many places, so a wall that stands in ten monuments loads once and draws in one call.
- The name of such a piece starts with `~` and holds everything that the model needs: mesh, chain, and
  materials. The page passes it to `/local/model/` like a path and never reads it. What cannot be split,
  such as rigged meshes, is the model `~rest/<prefab id>`.
- A prefab with more than 100 places also has a **shell**, `~shell/<prefab id>`: one coarse mesh of the
  whole monument with the mean colour of each material and its painted layers in the vertex colours (the
  square root of linear light). Alpha is the share that a grid or a leaf card covers.
- The trees, bushes, and ores that the game spawns have no mesh in their own prefab. Their meshes are in
  the prefab with the same file name under `assets/content/nature/` [V: all 280 resolve].
- Their size comes from a script with `MinScale` and `MaxScale`: 0.5 to 0.6 for ores, 0.4 to 0.6 for most pines.
  The place and the seed of the map pick the value between them (`growthShare` in `world/vegetation.ts`)
  [V: some 36 000 recorded scales of trees lie between the limits but for 190 of one prefab; the formula gives 836
  tested ones to 2e-6 after an added number of 2 to 5, mostly 4, which the viewer always takes]. Recordings have no
  scale for ores [I: the same script].
- Some prefabs, such as tracks and cliffs, have parts of which a script shows one for each biome. Those parts are
  groups with `biome`; `~bare/<prefab>` is the model of the rest. A jungle takes the temperate one [I].

In the page, `decorObjects.ts` asks for the scene of every placement of the map and of every plant and ore
that the demo recorded (`world/vegetation.ts`), and for the track tiles along the rail lines
(`world/rails.ts`, 18 m long, and 9 m in tight bends). Within 300 m a monument is made of its pieces; beyond, the shell shows. The shell opens
pixel by pixel once all pieces in reach have loaded. An object ends when its radius falls below 3 pixels
at a render distance of 800 m; twice the distance halves that size. Over the last 12 % it shrinks. The
inside of tunnels and underwater labs loads only for a camera that is down there. A prefab that neither the
game nor the downloaded set knows shows nothing.

## Doors

A door at rest is one model. `/local/model/<path>~open` is the same prefab in its open state, and `~flags16` shows
it as with a lock that is locked. While a door swings, the page draws `~static` for what stands still and `~part0`,
`~part1`, … for each object that the Animator moves. `door.rs` finds them from the movements of the states `open` and
`close`.

`/local/motion/<path>` is JSON: `parts` and `frame` say which of those models exist, `open` and `close` hold the
seconds and, for each frame, one transform per part. `bones` are the places on which other entities hang, such as a
code lock, by the number that the demo has for the name of the bone (the first four bytes of its MD5 digest). A bone
with `part` swings along. A transform is three rows of four numbers with x already mirrored.

`seat` is there when players can sit on the prefab: `at` is the `mountAnchor`, where the feet and the turn of the body
belong, and `eyes` the `eyePositionOverride`. The seats of a vehicle are entities and prefabs of their own. A demo has
the place of a player a little later than that of the vehicle, so the page puts the player on the seat instead. The view
of a player who sits is recorded in the world, also on something that is the parent.

## Players

`crates/gamefiles/src/people.rs` reads what the page needs to draw players. All answers come from `/local/player/`:

| Path | Answer |
|---|---|
| `rig` | JSON: the 82 bones that every body, garment, and movement shares, the state machine of the movements, the movements of players who lie down, and the emotes by their number |
| `look/<Steam ID>?packed=…&extra=…&underwear=…` | JSON: the character of a player. The first two numbers are the choice in the recording and win over the Steam ID. The last one is the underwear: the first four bytes of the MD5 digest of its lowercase short name, as listed in `UnderwearManifest`; its prefabs take the place of torso and legs |
| `item/<short name>` | JSON: the item as it is worn (parts of the body that it hides) and as it is held (model, movements, place on the back, muzzle) |
| `part/<prefab>#<shapes>/<number>` | A mesh on the skeleton with all detail levels. The number picks how hair lies below a hat |
| `clip/<name>` | A movement, sampled |
| `view/<short name>` | JSON: the model of a held item for the first person, with its own bones and state machine, where the eye goes for aiming (`aim`), the muzzle, and the `sockets` for attachments |
| `view-part/<short name>/own` | The mesh of that model |
| `view-part/<short name>/hands`, `view-part/<short name>/<prefab>` | Bare hands, or gloves, on its bones |
| `view-clip/<short name>/<clip>` | A movement of it, sampled |
| `attachment/<entity path>` | JSON: a sight or another part for a weapon, seen by others and by the player, with its own `aim`; a scope names the picture that covers the screen |

The meshes keep one common rest pose with x mirrored, so the page needs one set of bone transforms for each player.
A mesh file starts with `RDPS`, a movement with `RDPC`. Both then have `u32 version` (1), `u32 length` of the JSON, and
`u32 0`; the JSON follows at byte 16 and its offsets count from its end. Positions are `f32x3`, normals `i16x4`, bones and
weights `u8x4`. A movement has one track for each moving bone with 4 (rotation) or 3 (position) `f32` for each key.

The state machine is the game's own: layers with a mask of bones, states with a movement or a tree of movements, and
transitions with conditions. `demo_viewer/src/scene/players/` plays it. The game turns the spine and the head towards the
view by code, so `motion.ts` does the same: with a weapon in the hands the barrel ends up in the direction of the view.

### Movement over time

The code that moves other players between two packets is in the client only, so all of this is our own way and not known
from the game:

- [I] A place that a packet repeats (every packet with the whole entity does) is no new sample. The place and the view of the
  recording player come in two packets and are one sample.
- [I] Position, yaw, and pitch follow a smooth curve through the samples. It meets each one at its time and never swings
  past it (`replay/pose.ts`).
- [I] The legs get the speed of a line through the samples of 0.3 s before and after (`replay/pace.ts`). The time of a
  packet swings by about 30 ms around an even run in some recordings and 10 ms in others, and the server's own time in the
  packets swings as much, so the speed between two samples alone is of no use.
- [I] Every sample of an even run moves by up to 40 ms to the time that a line through its neighbours gives it
  (`replay/sampleTime.ts`). The places stay exact, only the times are our estimate. Nothing moves where a run begins, ends,
  bends, jumps, or falls, on anything with a parent, and near a shot of the player. With `MAX_SHIFT_MS` 0 every sample
  keeps its recorded time.
- A figure below 110 pixels keeps its pose until a limb would jump 4 pixels, for at most 4 pictures.

From the files: the steps of a movement have a fixed length. Above 5 m/s the sprint plays at one rate, whatever the speed
is, and a change between walking and crouching begins the new movement at its start. Even a perfectly even run therefore
lets a foot slide by about 4 to 12 cm on the ground.

### The engine and the upper body

The server has the same engine build as the game, so its code shows how the state machine runs:

- A tree with directions uses gradient bands in polar form, or the two neighbours of the direction (`blendTree.ts`).
- The time scale of a child of a tree has no effect. A state is as long as the mean of its movements by their weights.
- While a transition runs, no other begins, unless `m_InterruptionSource` (`cutBy`) names the states whose transitions may
  cut it short. A trigger waits until a transition takes it. The page drops it after half a second.
- A script on a state can move a parameter to a value or along a curve (`drives`).

The prefab of a held thing says what its arms do (`people/arms.rs`, `arms.ts`):

| Component | JSON | Meaning |
|---|---|---|
| `HoldAnimationOverride` | `clips` | Other movements for the layer of the hands. Guns, bows, and spears have it |
| child of `ChildAnimatorSubSystem` | `arms` | Tools, blades, grenades, and small weapons have a state machine of their own, with a mask for the right arm and one for both. `RightArmLayerWeight` and `BothArmsLayerWeight` are the shares |
| `PlayerVelocityMultiplier` | `bySpeed`, `cap` | Share of the right arm by speed, 0.8 from `PlayerVelocityCap` on. The hand and the thing stay firm |
| `SpineLookAtSpeedCap` | `lookSpeed` | Below this speed the upper body turns to the view |
| `HeldEntitySprintModifier` | `sprint` | 28 long weapons: a pose for the right arm that begins at 65 % of 5.5 m/s and is complete at 5.5 m/s |

The code that adds these up is in the client only. These parts are inferences:

- [I] An attack covers both arms after the right one, by the two shares above.
- [I] The left arm swings with the body while the right one has the pose of a fast run. That pose has the left arm behind
  the body, and the pose of the hands would leave it in the air.
- [I] The turn of the view goes to the head, the chest, the spine, and the pelvis, in the order of the angles in the
  player prefab (`TurnHead`, `TurnChest`, `TurnSpine`, `TurnPelvis`). The formula of their share is in the server's code.
- [I] The head looks along the view while the pose of the hands holds the neck. In the run without a weapon the neck makes
  up for nearly all of the turn of the chest.
- [I] The change between the usual hold and the one for a run takes 0.25 s. The trees of the game do it within 5.2 to
  5.4 m/s, and a runner at that speed would throw the weapon from one into the other.
- [I] Arms with a weapon hang behind the body when it rises, as a spring with `ArmStiffness` and `ArmDamping`.

`3p_ak47_run_relax` has a jump of 43 degrees in the left forearm in its last two pictures. That is in the file of the game.
Other relaxed runs have none.

### Emotes

`assets/prefabs/player/gestures/gesturecollection.asset` lists all `GestureConfig` assets in `AllGestures`, 42 in December
2026. The page gets these fields of each:

| Field | JSON | Meaning |
|---|---|---|
| `gestureId` | key | The number in the recording (`dem-format.md`, section "149: RPC") |
| `gestureCommand` | `state` | Name of the state with which the emote begins |
| `playerModelLayer` | `full` | Layer of the state machine: 3 is `PlayerGestureUpperBody` with a mask from `spine1` up, 4 is `PlayerGestureFullBody` for the dances, the kick, and the landing with a parachute |
| `animationType` | `looped` | 0 ends after `duration` seconds (`seconds`), 1 goes on until a cancel |
| `hideHeldEntity` | `hidesHeld` | The thing in the hands is not visible meanwhile. Missing means yes |
| `forceAllowSpineMovement` | `turns` | See below |

All 42 names are states of the layer that the asset names. No transition leads to them, so the game starts them by name.
The surrender goes on to `friendly-loop`, and the trigger `endGestureLoop` lets the hands down. `rps_start` goes on to
`rps_idle`, and there `rps_madeSelection` with `rps_selection` shows the hand and `rps_win` the joy or the grief. A dance or a
surrender also has `unequipHeldEntity`: the server empties the hands, and the recording shows that by itself.

`emotes.ts` plays them. The code of the game that does so is in the client only, so these parts are inferences:

- [I] The emote covers the other movements within 0.25 s and gives them back within 0.25 s. Most movements begin and end
  in the same relaxed pose, so nothing else is visible.
- [I] An emote of the whole body also stops the turn of the spine to the view, unless `forceAllowSpineMovement` is set.
- [I] The thing in the hands comes back as soon as the emote ends, before the hands are down.
- [I] The hands of `OnRPSResult` show when it arrives, in the order of the parameters above.
- A player who comes into view during a dance begins it then: the recording does not say when it began.

What a player carries hangs on a bone by the weapon's `holsterInfo`, or by its backpack values with a backpack on. Clothes
and backpacks add `Offsets` for each place of the body, and the highest `priority` wins: the positions are added, and the
rotation of the clothes comes after the one of the weapon. With a backpack, `backpackSlot` 1 (tools) is its right side.
[I: of the possible orders only this one lays 16 weapons flat along the backpack.]
A hat's `deformHair` counts from one, the list of shapes in the hair set from zero. A mesh without vertex colours is white.

Below about 135 pixels a player is one mesh (`farBody.ts`): the coarse shapes in one geometry, and the colours, occlusion,
roughness, and metal of all materials in the tiles of two small textures. That mesh casts the shadow at every distance.

Up to 16 such players share one vertex buffer, two textures, and one texture with the transforms of their bones, so one
call draws them all, and one more per map their shadows (`crowd.ts`). Occlusion and metal may load after the tiles were
painted; the tiles of that player are then painted again.

## Ground

| Name | Texture of the game | Content |
|---|---|---|
| `layers` | `terrain4_albedo_array.asset`, then `terrain4_normal_array.asset` in `Assets/Content/Nature/Terrain/Atlas` | 16 layers BC3, sRGB |
| `road-color` | `road_a_bc.png` in `Assets/Content/Textures/Generic/road_a` | BC7, sRGB; alpha is the ragged edge |
| `road-normal` | `road_a_nrm.png` | BC5, x and y |
| `road-smoothness` | `road_a_mg.png` | BC4 |
| `water-waves`, `water-swell` | `fallback-normals1.tif`, `fallback-normals2.tif` | normals of small and large waves |
| `water-foam` | `default-foam.tif` | foam |

The scan of the index at the start remembers these entries, so no request searches for a path.

The layers are dirt, snow, sand, rock, grass, forest, stones, and gravel, first the colours and then
the surfaces:

- Layer 0 to 7: colour, and in alpha x of the normal.
- Layer 8 to 15: red smoothness, green height, blue occlusion, and in alpha y of the normal.
- Red, green, and blue are sRGB in both arrays, also the three masks. Alpha is linear.

[V: decoded and compared with the single textures of the older client, which were exported as linear
images. Correlation of alpha with x 0.74 to 0.97 and y 0.91 to 0.98, of green with the height 0.77 to
0.99, of blue with the occlusion 0.69 to 0.97, and of red with the smoothness 0.45 to 0.80. The mean
height of dirt is 186 in the file and 125 after decoding; the linear image has 128. The slope of the
height falls along x and y in every layer (correlation -0.47 to -0.76), so both axes point along u and
v of rows that run from bottom to top.]

Metres per repeat, tints for each biome, and overlays such as snow come from
`Assets/Content/Nature/Terrain/Config/Terrain4.asset`. Their numbers stand in
`demo_viewer/src/scene/world/groundTextures.ts`. How the game computes an overlay is not known;
`pow(height + BlendFactor, BlendFalloff)` fits all values [I].

Without a game, `builtinTextures.ts` draws pictures of its own with the same packing and the same mean
colours.

## Materials

- **Colour space.** The game stores no flag. Normal maps and textures with one or two channels are
  linear, everything else is sRGB. Colour properties are sRGB; the colour in the header and HDR values
  above 1 are linear.
- **Blend layers** 1, 2, and 3 are scaled by the red, green, and blue vertex colour, the detail blend
  by alpha: `saturate(pow(mask * vertex * factor, falloff))`. `_BlendLayerN_UVSet` and `_UVSec` above 0
  mean the second uv set. A mesh painted this way does not use its vertex colours as a tint.
- **Leaves.** The smaller mips of a leaf picture are more solid than the large one: `bush_willow_snow` covers
  13.5 % close by and more than twice as much at mip 3. `solid` in a look has a factor of the alpha for the mips with
  256, 128, 64, and 32 pixels, with which they cover the same share as the first mip (`average.rs`).
- **Water.** `world/water.ts` has the numbers of the game: the sea from `beaufort_5.asset`, rivers from `river.mat`.
  Lakes look like rivers, and there is no refraction or mirror image of objects.
- `_ApplyVertexColor` = 1 tints, `_ApplyVertexAlpha` = 1 makes see-through.
- The keyword `_SPECGLOSSMAP` can be left over. The specular workflow counts only when the shader name
  has "Specular" or `_MATERIALTYPE_SPECULAR_COLOR` is set.
- `_OFFSETEMISSIONONLY_ON`: the offset of the base texture is for emission only.
- Foliage takes `_BaseColor`, not the leftover `_Color`. It is an HDR colour and so already linear [I: it
  exceeds 1 on snowy firs, and pines are far too dark otherwise]. `_TranslucencyMap` with `_Translucency` says how
  much light comes through; it is black on bark. `Cliff.shader` takes `_RockAlbedo` as shades of
  gray with its own tiling, and a constant ground tint with `_BIOMELAYER_ON`.
- **Rocks** (`Standard-TerrainBlend`): `_DetailAlbedoMap` and `_SecondaryDetail_AlbedoMap` are grey pictures
  that multiply the surface by twice their value, with the alpha of `_DetailColor` as strength. With
  `_TERRAINLAYER_ON` the ground lies on top. `_TerrainLayer_BlendType` 0 covers what faces upwards
  (`pow(direction.y * normal.y + factor, falloff)`), 1 what the alpha of the vertex colours says, and 3 what a mask
  says [I, from the values]. The colour is the mean of the ground at that place (`world/groundCover.ts`).
  In the viewer, only faces that point upwards take a cover from a mask, and the relief of the grains is
  weaker than their numbers say, by eye against the game (`GRAIN_RELIEF` in `localMaterial.ts`).
- Hidden: effect and deferred decal shaders, and meshes that only game code shows, such as the blur
  of a turning rotor. The triangular armored hatch is stored open and is closed by constants.
  Also hidden: the groups `*_Event_Xmas` of the outpost and the bandit camp, which the prefabs have switched on
  all year, and `powerline_pole_snapped_cables`, loose ends that need the wires between the poles.
- **Shadows** (`world/shadows.ts`, `world/shadowCasters.ts`): two maps of 2048 pixels, 320 m and 1280 m wide, lie in one
  depth texture. They are drawn over several frames, only when the camera has left the middle or an object
  has changed. What moves is drawn onto a copy of the fine map. The ground, far stand-ins, and glass cast none.
- Texture slots of kind 4 name a texture that the game does not ship.
- Not drawn as in the game: reflections, wetness, the snow of the weather, and rust. Lamps always show their lit look.

## Light, sky, and picture

The values come from data assets, the formulas from the SPIR-V modules and the code in `RustClient.exe`. The viewer copies the grade
(`world/grade.ts`) and the colours of the sun and the sky (`world/atmosphere.ts`).

* **Grade per biome**, `Assets/Content/Image Effects/postfx_volumes/<biome>_RRP.asset` for temperate, arid, tundra, arctic, and jungle,
  used by `effects - color grading.prefab`: exposure +0.5 stops, white balance, saturation, contrast, the custom film curve (toe, shoulder),
  lift, and gamma. All values stand in `tests/unit/grade.test.ts`,
  which also holds the fit of the viewer to 4 of 255 steps at most, and to half a step on average. [V]
* **Order of the grade** (module `PostLut`), in linear light: white balance, saturation around Rec. 709 brightness, contrast as a power around
  0.18, film curve, sRGB, `pow(c * gain + lift, 1 / gamma)`. The formulas are those of Unity's Post Processing 2. [V: decompiled]
  Lift and gamma can also come in linear light before the curve; which one is usual was not found. Before, the darkest possible colour of a
  temperate place would be (27, 13, 20) of 255, after (4, 2, 3). The menu videos of the game (`data/streaming/MenuVideo`) and a
  screenshot from inside a base go below 15, so the viewer takes the second. [I]
  Roads and pavements in the videos of temperate places are (128, 117, 104); without this grade they are gray in warm light, as they should be.
* **Eye**, `main_base_RRP.asset`: progressive, from -0.75 to 5 stops, `2^0.5 * key / mean brightness`. The usual key was not found. The viewer
  does not adapt; its `EXPOSURE` is set by eye. `building_exposure_RRP.asset` has a compensation of 2.25 inside bases, not used. [V values]
* **Bloom** 0.15 above 1.5, not used. **Vignette** 0.08, black. **Sharpening** 0.75, at most 0.05 of the brightness, against the four next
  pixels (`sharpen_vignette_RRP.asset`, module `PostOutput`). Players switch them with `effects.bloom`, `effects.vignet`, `effects.sharpen`. Not used. [V]
* **Ambient occlusion**, `SSAOPreset Default.asset`: strength 0.6, radius 0.3 m, tint (0.031, 0.035, 0.051), not used. [V]
* **Sun and sky by time of day**, `Assets/Prefabs/Engine/Sky Dome.prefab`: sunlight 8, by day (1, 0.966, 0.936) in sRGB, (0.604, 0.258, 0.153)
  at the horizon; sun 1.25 degrees wide. `Assets/Content/Properties/Weather/Clear.asset`: Rayleigh 1.05, Mie 0.95, directionality 0.7,
  fogginess 0.35. [V]
* **Scattering of the sky** (modules `SkyTransmittance`, `SkyMultipleScattering`, `SkyView`), per kilometre: air (0.005802, 0.013558, 0.0331) with a scale
  height of 8 km, dust 0.003996 scattered of 0.0044, times `1 + 60 * haze^2`, ozone (0.00065, 0.001881, 0.000085) around 25 km; dust shines forward with
  `g = 0.6 + 0.3 * directionality`. `haze` was taken as the fogginess [I]. `skyHaze` is a fit to this for a sun 42 degrees high. Its strength is set
  by eye, as are the density of the haze and the light from the sky. [I]
* **Indoors**, `Assets/Content/Properties/Camera/Environment Properties.asset`: factors 0.03 to 0.5 for the ambient light by kind of volume, not used. [V]

## Skins

A skin has a number: the workshop id, or a small one for the skins that Facepunch made. The game
replaces **materials**, wherever a renderer of the item uses them. So the same skin fits the object
in the world, the item in a hand, and clothes on a body. The launcher looks in this order:

1. `Assets/skins.asset`, for the small numbers: materials for the item, or a `Redirect` to another item
   with a model of its own (the arctic suit is a skin of the hazmat suit).
2. `skins/<n>/skins.<n>.fpack` with `n = (id / 100000000) % 10`, for approved workshop skins. The files are
   `Assets/Skins/<id>/manifest.txt`, `icon.png`, and the textures.
3. The folder of the item in Steam's workshop, `workshop/content/252490/<id>`, with the same files as PNG.

The manifest names the item (`ItemType`, the name of a `*.skinnable.asset`) and has a group of textures,
floats, and colours for each material of that asset. A group changes only what it names. A `_Cutoff` above 0.1 makes
the material a cutout, an `_EmissionMap` makes it glow, and `none` takes a texture away. Fires, such as
`furnace_v3_lit`, stay dark like the unpainted ones, because the viewer does not know which burn.

**Building parts** are different: their skins (adobe, shipping container, and so on) are prefabs, and the catalog
binds them by the name of the skin (`SKINS` in `crates/assets/src/pins.rs`).

The answer of `/local/skin/<id>`:

```json
{ "item": "wall.frame.garagedoor",
  "paints": [{ "material": "<GUID>", "look": { } }],
  "redirect": { "item": "hazmatsuit.arcticsuit", "entity": "assets/….prefab", "world": "assets/….prefab" } }
```

`look` is the same record as in `materials` of a model, or null for a part that disappears. `redirect` is there only
for a skin with another model. Textures of skins have the names `k<pack>-<GUID><s|l>` and
`w<skin id>-<file><-s|-l>`; PNG files become RGBA8 with mips.

### For the page

`scene/skins.ts` and `AssetLibrary` offer two ways, both for any item:

- **A whole model:** `skinnedModel(modelKey, skinId)` gives a key for everything that takes a model key, such as
  `assets.acquire`, `ModelBatches`, or `Desired.model`. `resolveAsset` does this for entities. The model shares its
  geometry with the plain one and is instanced like any other. `game:` keys work too, for example
  `game:assets/prefabs/weapons/ak47u/ak47u.entity`. Redirects are followed.
- **Only the materials**, for a mesh that the caller draws, such as a `SkinnedMesh`:

  ```ts
  const skin = await assets.skinMaterials(skinId, materialIds);
  skin?.materials.forEach((material, index) => {
    if (material === null) meshes[index].visible = false;
    else if (material) meshes[index].material = material;
  });
  // skin?.redirect names the prefab to load instead. Call skin?.release() when the meshes are gone.
  ```

  `materialIds` are the GUIDs of the materials on that mesh, as `materialIds` of a model file gives them. Flat models have
  them in `mesh.userData.materialId`. The materials are shared, so do not change or dispose them.

A skin that the files do not have leaves the usual look: the model says so with `skinMissing`, and `skinMaterials` gives
undefined. Colour and glow of skins load with up to 1024 pixels, the rest with 512. When the skins in use hold more than
256 MB, new ones get half of that, and above 512 MB a quarter.

Not done: the detail and microfibre maps of skins, and the random variants of a skin (`MaterialRandomisation`); the first is used.

## Detail levels

The game keeps reduced meshes with the distance between their surface and the original. That number
says nothing about parts that vanish or about a level that carries another picture. So
`tools/levels/measure.mjs` draws each level next to the full model at falling sizes, from three sides,
and notes the error from which on both pictures agree. `crates/gamefiles/data/levels.txt` holds these
numbers and nothing else: prefab, triangles of each level, and the error in metres of each level after
the first, or `-` for a level that never passes. The limits, for a picture of `n` pixels: at most
20 % + 200/n of the pixels change by more than 8 of 255 and 3 % + 40/n by more than 32; the mean colour
moves by at most 4; the covered area changes by at most 5 % + 60/n; and in no small block does the
tint move by more than 6. No side shows a model from below, so a ceiling that loses its relief passes;
`LEVEL_RULES` in `demo_viewer/src/scene/detailLevels.ts` holds such exceptions.

**After a game update**, a model keeps its measured levels as long as the triangles of its levels stay
the same. A changed or new model uses four times the error that the game notes, which is enough for
three of four levels. The parts of the map (`autospawn` and `content/nature`) always use twice that error,
and the page lets them deviate by 0.8 pixels: a view over the map has thousands of rocks, and the measured
distances would draw most of them in full. To measure the other models:

```powershell
node tools/levels/measure.mjs "D:\SteamLibrary\steamapps\common\Rust"
```

It needs Cargo, the packages of `demo_viewer`, and Chrome, prints how many models changed, and measures
only those: about 20 seconds for 40 models, about 20 minutes for all. Then build the tool again. A
change of textures alone is not noticed; empty `levels.txt` first to measure everything.

## The formats of the game

Offsets are bytes from the start of the blob unless noted. All values are little endian. A "section"
is a pair `u64 offset, u64 count`. Marks: **[V]** verified (how is stated), **[I]** inferred from values
that fit, **[?]** unknown.

### Store

| File | Content |
|---|---|
| `client.fpack` (85 MB) | index: 350 476 entries, path strings, shard table |
| `store/<type>/<shard:04>.fblk` | blobs back to back; an entry gives shard, offset, size |
| `store/blobs/XX/<key hex>` | large blobs as single files (`shard == 0xFFFFFFFF`), named after their SHA-256 |

#### Index, `FPAK` version 6, header 0x90 bytes

| Offset | Field |
|---|---|
| 0x00 | `FPAK`, u16 version 6, u16 flags 2, u32 28 [?], u32 header size, u64 file size at 0x10 |
| 0x20 | entries (120 B each), sorted by GUID (as two u64) [V: whole table] |
| 0x30 | path hash table, 16 B: u64 hash, u32 entry, u32 0. Hash algorithm unknown [?]; not needed |
| 0x40 / 0x50 | string offsets (u32) / string blob; string *i* is the path of entry *i* [V] |
| 0x60 | 4 string ids: cook version text (`ferrite-cook/3 cooked-format/1 ...`), commit, "data-only", type table |
| 0x80 | shards, 24 B: u32 type, u32 shard, u64 size, u64 hash |

Entry: `guid[16]`, `i64 sub` (Unity file id or a derived id), `key[32]` = SHA-256 of the blob [V on 3 blobs],
`hash[32]` [?], `u64 offset`, `u64 size`, `u32 type` (low 16 bits; high bits are flags [?]), `u32 index`, `u32 shard`, `u32 0`.

The prefab id used in demos is the first u32 of `md5(lowercase path)` [V: 500 of 500 against catalog.json].

#### Types

| Id | Type | Entries | MB | Magic, version |
|---|---|---|---|---|
| 1 | prefab | 17 588 | 1 835 | FCAB 3 |
| 2 | scene | 353 | 2 360 | FCAB 3 |
| 3 | data (ScriptableObjects, materials as Unity objects) | 21 826 | 1 102 | FCAB 3 |
| 4 | string-pool | 1 | 4 | FCAB 1 |
| 5 | model | 15 404 | 243 | FCAB 3 |
| 6 | mesh | 60 583 | 1 547 | FMSH 2 |
| 7, 21, 22 | convex mesh, triangle BVH | 8 610 | 261 | FCOL 2 |
| 9 | clip | 4 623 | 292 | FCLP 2 |
| 11 | texture (CPU side) | 1 005 | 855 | FTEX 1 |
| 13 | render-mesh | 140 582 | 2 843 | FRMS 5 |
| 14 | gpu-texture | 19 372 | 35 813 | FGTX 1 |
| 15 | render-material | 8 927 | 61 | FMTL 2 |
| 16, 23 | audio, video | 11 526 | 1 403 | FACL 1, FVCL 1 |
| 18 | terrain-data | 17 | 77 | FTRD 1 |
| 26 | lod-chain | 39 893 | 14 | FCAB 1 |

Also present once each: script-index 8, asset-index 10, lod-meshes 17, prefab-attributes 20; 162 text blobs (12).
All blobs start with magic, `u16 version`, `u16 type`. FCAB version 1 blobs are **not** object graphs; each has its own layout.

### Prefab, scene, data, model: `FCAB` version 3

A flattened Unity object graph that still has the serialized field names. Nested prefabs are already resolved.
Nine sections from 0x18:

0. objects, 64 B: `i64 file id, i64 [?], u32 class id, u32 class name (string), u32 flags [?], i32 owner GameObject, i32 parent
   GameObject, u32 first+count components, u32 first+count children, u32 first node, u32 node count, i32 script`
1. link list (u32 object indices); component and child ranges point into this list
2. nodes, 12 B: `u8 kind, u8 sub, u16, u32 a, u32 b`
3. u32 key (string id) per node, 4. string offsets, 5. string blob
6. external references, 16 B: `i64 file id, u32 guid index, u32 type`; 7. GUIDs; 8. sorted id table

Node kinds: 1 scalar (sub 1 int in b, 3/4 float bits in b, otherwise string a), 2 map (a first child, b count), 3 sequence,
4 external reference, 5 local reference (a = object index), 6 null.
[V: all 17 588 prefabs parse; owner/parent links checked on the metal door, 73 of 73]

Some viewmodels hold orphaned renderers with owner -1 (67 prefabs); they have no GameObject and are skipped.

**What to draw** (this gives the bounds of the downloaded models): active in the hierarchy, `m_Enabled`,
`m_CastShadows != 3`, and level 0 of a `LODGroup` (`m_LODs[].renderers[]`) or of a MonoBehaviour with
`States[] {distance, renderer | mesh}`. The root's own position and rotation are ignored, its scale is kept.
Some renderers are only switched by game code, e.g. the rotor blur discs of helicopters (enabled in the prefab).

### Render mesh: `FRMS` version 5

`guid` 0x18, `i64 Unity mesh file id` 0x28, u32 vertices 0x30, triangles 0x34, meshlets 0x38, *stored* vertices 0x3c,
u8 level 0x44 (0 or 0xFF base, 1.. generated), bounds centre 0x50, half extent 0x5c, radius 0x68. Sections from 0x78:

0. streams, 48 B: `u8 semantic, u8 format, u8 components, u8 bytes per component, u32 stride, u64 file offset, f32x4 bias, f32x4 scale`
1. submeshes, **56 B**: `u32 first index, u32 index count, u32 first meshlet, u32 meshlet count`, bounds
2. meshlets, 64 B: sphere and cone, `u32 vertex offset` 0x30, `u32 triangle byte offset` 0x34, `u32` 0x38 (another, tighter offset [?]),
   `u8 vertices` 0x3c, `u8 triangles` 0x3d, `u8 submesh` 0x3e
3. meshlet vertex list (u16), 4. local triangle indices (u8), 6. vertex data, 7. name, 8. bones (64 B: 3x4 row-major bind pose, sphere)

There is no classic index buffer: index = `vertexList[meshlet.vertexOffset + local]`.
Stored vertices = 0 means a generated level: it only has meshlets and uses the vertices of the base mesh with the same GUID and file id.

Semantics: 0 position, 1 normal, 3 colour, 4.. UV0.., 12 weights, 13 bone indices, 14 [?].
Formats: 0 f32, 2 unorm8, 4 unorm16, 8 **u16** (`v * scale + bias`, raw for bone indices), 9 octahedral normal, 2 x snorm16.

[V: positions of one wall mesh against its FMSH float copy, max. error 2.8e-5; all prefabs export without an index out of range.
Not checked: meshes above 65 535 vertices are read as u32 lists by size only]

Unity's built-in primitives (GUID all zero except the last byte; ids 10202 cube, 10206 cylinder, 10207 sphere, 10209 plane, 10210 quad)
are not in the pack and must be generated.

`FMSH` 2 (type 6) is a plain float mesh, mostly positions only for collision. Not needed for drawing.

### Chain of detail levels (type 26, `FCAB` version 1)

Section at 0x38: levels, 40 B: `guid, i64 mesh id` 16, `f32 error` 24, `u32 triangles` 28, `u16 first
material` 32, `u16 material count` 34, `u8 level of the artist` 36, `u8 reduction` 37, `u16` 38 [?].
Section at 0x48: materials, 24 B: `guid, i64 file id`. Each level has its own range of them. Section at
0x58: an `FLD1` blob [?].
[V: of 10 490 renderers, 10 313 have a chain and its level 0 is always their own mesh. 177 name a chain
that does not exist; they stay at full detail. Skinned meshes have no chain.]
The error is in metres before the scale of the renderer. The switch distances of the artists
correspond to about 0.85 pixels at 1080p.

### Texture: `FGTX` version 1 and 2

`guid` 0x18, u32 width, height, mips 0x30, u8 format 0x3c, u8x4 swizzle 0x3d, then wrap/filter/anisotropy [I], number of layers 0x5c (0 for a plain texture, 6 for a cube),
mip table (offset, count) 0x60, data 0x70, name 0x80. Mip record, 24 B: `u32 width, u32 height, u64 offset, u64 size`.
**Mip offsets count from the start of the file** and the smallest mip comes first, so "all mips up to N" is one contiguous read.
The record of an array counts the bytes of all layers, which follow each other [V: size and pictures].

Version 2, in the packs of the skins, differs in one thing: a mip whose stored size is smaller than its pixels need is one
Zstandard frame [V: the textures of 540 skins from demos]. In these packs the entry table is also padded to a multiple of 16 bytes.

Formats: 1 BC1, 3 BC3 (only the 12 arrays of the terrain), 4 BC4, 5 BC5, 7 BC7, 8 RGBA8. Swizzle values: 0 same channel, 1 zero, 2 one, 3 R.
Usual pairs: occlusion BC4 `R R R 1`, metallic/smoothness BC4 `0 0 0 R`, normal BC5 (z rebuilt in the shader).
There is no sRGB flag that I found; the material slot decides (base colour, specular colour and emission are sRGB).
[V: 3 823 textures of the current model set convert to KTX2 with untouched blocks; the ones in the sample upload in WebGL without errors]

### Material: `FMTL` version 2

Shader GUID 0x18; state 0x60: `u8 class` (0 opaque, 1 cutout, 2 transparent, 3 UI/refraction [?]), `u8` [?],
`u8 cull` (0 off, 1 front, 2 back), `u8 0`; queue 0x64; linear base colour 0x6c; base texture scale/offset 0x7c;
index of the base texture slot 0x8c and normal slot 0x90 (0xFFFFFFFF = none); effective alpha cutoff 0x94.
Sections from 0xb0: textures (72 B: name, kind, GUID, id, GUID, id, scale/offset; kind 0 not set, 1 a flat texture, 4 not shipped), properties
(24 B: name, type 0 float / 2 vector, f32x4), keywords, tags, disabled passes, string offsets, string blob.
String 0 is the material name, string 1 the Unity shader path.

[V: all 8 927 parse; class and cull agree with `_ALPHATEST_ON`, `_Mode`, `_Cull`. For foliage the cutoff at 0x94 differs from `_Cutoff`]

So the class, cull mode, and cutoff that the engine itself uses can be read directly.

### Particle systems

`ParticleSystem` and `ParticleSystemRenderer` keep Unity's serialized fields. What is not obvious:

* `minMaxState` of a number: 0 `scalar`, 1 `scalar` times `maxCurve`, 2 between `minScalar * minCurve` and
  `scalar * maxCurve`, 3 between `minScalar` and `scalar`. Of a colour: 0 `maxColor`, 1 `maxGradient`, 2 and 3 between two
  of them, 4 one colour of the gradient. A gradient has eight fixed keys; `ctimeN` and `atimeN` count to 65535.
* `moveWithTransform` 0 keeps particles in the frame of the system, 1 in the world, in spite of its name.
* `scalingMode` 0 uses the scale of all parents for shape, size, and speed, 1 only the own one, 2 all parents for the shape only.
* `m_ApplyActiveColorSpace` 1 means that the particle colours are sRGB; 0 means that they reach the shader as they are.
* Scripts beside a system hold the distances: `maxDistance` for all below, `Distance` or `States[] {distance, quality}`
  (quality -1 hides) for one system, `scaleStartDistance` to `scaleEndDistance` for growth. A `maxDistance` next to
  `bounceScale` belongs to the camera shake, and one next to `attackRadius` is the reach of a melee weapon.
* Scripts with `flag`, `flagCheck` (0 all bits, 1 any bit), `notFlag`, and `onFlagEnabled` show and hide objects by the
  flags of the entity. The calls name their object in `m_Target` and `SetActive`, `SetVisible`, `Play`, or `Stop` in
  `m_MethodName`.
* `gibSource` names a file with one mesh for each piece of a broken entity. Its objects are a `model` asset (kind 5),
  which has the format of a prefab. A part of a building has the field in the prefabs of its variants (`prefab` of the
  scripts that also have `IsImportant`), such as the full wall.
* The first custom data stream of the smoke in explosions multiplies its emission, for example from 200 down to 4.
* `_LightmapPositive` and `_LightmapNegative` hold the light that reaches a picture of smoke from six sides.
* The pooled string number of an effect in a demo is its prefab id.

[V: 2 554 effects with 3 757 systems parse, 21 systems use a built-in material]

### Shaders

* No shader code in the pack. The only shader asset is `Shaders.shadervariants` (a list of Unity keywords).
* `RustClient.exe` contains 372 SPIR-V modules (59 MB) and a JSON description for each of 7 surface materials:
  `opaque_lit, alpha_tested, transparent, transparent_kinds, unlit, impostor, impostor_card` (Slang, SPIR-V 1.6, Vulkan 1.3). No DXBC or DXIL.
* All Unity shaders are mapped onto one record, `FerriteMaterial` (384 B): colour, scale/offset, flags, base, normal, surface, occlusion and
  emission texture, specular, emission, detail maps, rust, wetness, shore, 3 blend layers.
* `fossilize.*.foz` in the game folder is a Fossilize pipeline cache; 92 entries (6.5 MB) look like shader modules [I, by the tag number and size].

**Not usable in a browser:** 359 of 372 modules read their data through raw GPU addresses (`PhysicalStorageBufferAddresses`), and the material
modules index one array of 65 536 textures. WebGL2 and WebGPU have neither. They are also the game's own code and should not be copied.
What is useful is the material data (see [Materials](#materials)). The look of layered shaders has to be rebuilt by hand.


### Coordinates

Unity space, left-handed. For glTF: negate x of positions and normals, flip the triangle order, mirror matrices as `S * M * S`.
UVs need no flip. Skinned meshes: `sum(weight * bone world * bind pose)`. [V: bounds and pictures]

### Still open

Path hash; second hash in the entries; entry flag bits; stream semantic 14; material state byte 1 and class 3; `FLD1`; `FTRD`, `FCLP`, `FCOL`;
which of the pack's formats change with a game update (every blob has a version number, so a reader can refuse an unknown one).
