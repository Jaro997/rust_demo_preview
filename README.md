# Rust Demo Preview

Rust Demo Preview is a Windows app to watch Rust `.dem` recordings in 3D. It also converts demos to
smaller files, exports chat and player lists, and trims demos.

**Demo video:** Click the thumbnail below to watch

[![Watch the Rust Demo Preview trailer](https://img.youtube.com/vi/yda7WwpxJXA/maxresdefault.jpg)](https://www.youtube.com/watch?v=yda7WwpxJXA)

## Quick Start

1. **Download the release:** Get the latest `RustDemoPreview-*.zip` from the
   [GitHub Releases page](https://github.com/jxtt-dev/rust_demo_preview/releases) and extract it
   to a folder.
2. **Start it:** Double-click `RustDemoPreview.exe`.
3. **Two folders:** The first page shows the Rust folder, which it finds by itself, and the output
   folder. Click **Continue**. The page does not come back; both folders are in **Settings**.
4. **Watch a demo:** Click **Watch** next to a demo. It opens in its own window and plays right away.
5. **Convert:** Tick demos and click **Convert**, or let **Convert…** at the bottom tick all of them. That is optional.

**Without Rust on this PC:** Click **I don't have Rust on this PC** on the first page, choose the folder
with your demos, and click **Download models** once.

## Watching

A demo starts in the view of the player who recorded it. The bar at the top says whose view it is. The other
buttons come when you move the mouse and go again while you watch.

| Mouse | Action |
| --- | --- |
| Click the picture | Look around, in every camera. `Esc` or `Tab` frees the mouse |
| Right-click a player | Menu: Follow, Player view, Go to player, and more |
| Right-click anywhere else | Menu of the picture |
| Double-click a player | Follow |
| Wheel | Fly speed, or the distance while you follow |

| Camera and players | Action |
| --- | --- |
| `W` `A` `S` `D` | Fly. Also leaves the player that you watch |
| `Shift` / `Ctrl` or `C` | Up / down |
| `F` / `V` | Follow / player view |
| `Q` / `E` | Previous / next player of the same clan, in the same view |
| `Tab` | Mouse pointer and player list. `Tab` again closes all panels |

| Time | Action |
| --- | --- |
| `Space` | Play or pause |
| `←` `→`, `J` `L` | Back or forward 5 or 10 seconds |
| `,` `.` | One single frame back or forward. A demo that plays stops for it |
| `↑` / `↓` | Faster / slower, from 0.05x to 4x. The play bar has speeds up to 100x |
| `R` | The last 5 seconds again at 0.25x, then on as before. `R` once more starts them again |
| `N` / `B` | Next / previous moment: your mark, a death of the player you watch, or many explosions |
| `Home` / `End` | Start / end |
| `Backspace` | Back to the time and the camera before the last jump |
| `Enter` | Mark this moment. The marks stand in **Events** |

| Picture and panels | Action |
| --- | --- |
| `I` / `X` | Names and squares away and back / what you see through walls |
| `U` | Lines from the eyes of the players to the wall that they look at |
| `H` | Clean picture without anything on it, for videos |
| `P` | Save a picture without names and panels |
| `M` / `F11` | Sound off and on / full screen |
| `T` / `O` | Events / settings |
| `F1` | All keys, and one search for settings, players, times such as `17:50`, and places |

`F` takes the player you point at, then the one you watched last, then the recorder. `V` always goes to the one you
watched last, as the bar at the top says. A click on a player opens his card while the pointer is there; **More** in the card shows everything that the demo knows about him. The player
list has one group for each clan; a click opens or closes it. The search finds a name, a Steam ID or a part of it, and
a link to a Steam profile. **More** in the player list has **Table**: everybody with clan, item, state, deaths, and
distance from the camera. A click on a head sorts by it. It needs a window of at least 1240 pixels.
The number behind a clan says how many can fight and how many are here, such as 20 / 35. In the picture, a player who
is dead, asleep, or offline is only a dim square, and a name with a light rim shoots right now.
The timeline marks the deaths of the player that you watch; a click on a mark starts 5 seconds before. The brown
bars behind them are the explosions of the raids, 10 seconds each. They come when the launcher has read the demo.
**Go to the explosions**, in the menu of a right click on the scene, flies to those of the last 15 seconds.
Click the clock to type a time. **Events** lists every death of the whole demo, and the chat up to now: click a
row to see it. **More** in Events has the filters and the export. The tab **Marks** has your own marks: a click brings
back the time and the camera. They belong to the recording, so its converted file has them too.
**Settings** begins with the ten settings that people change most. The other tabs and the search hold all of them,
and **Undo** takes back the last changes. **Quality** changes many settings at once, but never the resolution. The tab
**Demo** has the file, the map, and under **Technical details** the skipped records and problems, ready to copy.
**Frame generation**, in **Graphics**, is off at first. It computes a picture between two real ones, so movement looks
smoother, and the mouse reacts a little later. It works while the PC draws less than three quarters of the rate of the
monitor. The slower the PC, the more faults one sees. **Show FPS** tells both numbers, such as 76 FPS (151 shown).

In **Settings** of the launcher you can open demos in your browser in place of the app window. There
`Ctrl`+`W` closes the tab, so fly down with `C`.

## The List of Demos

Each demo says below its name whether it is converted, how large the converted file is, or why something
failed. The tabs show only the demos that are converted or not. The search finds names, maps, recorders, and the players of their team.

Click a demo to see its details: when the most rockets, C4, and satchels went off, and where on the map,
who recorded it, the clan and team, deaths, chat, and all its files. A click into the bars starts the demo
at that time. The bars in the list have one scale, so a long raid stands out.

The launcher reads these details once for each demo, in the background and one demo at a time. It stops
while you watch a demo and while a job runs. The results take a few kilobytes for each demo in
`%LOCALAPPDATA%\RustDemoPreview\details`. A demo does not name its server; the file name of its map often
tells it.

The launcher remembers where you were in each demo: **Go on from** in the details starts there, and **Watch**
starts at the beginning.

## Converting and More

- **Convert** stores a demo as a `.rustpack` file in the output folder. It opens faster and holds the
  original demo in compressed form, but plays without voice chat. **Watch the .dem** in the menu of the demo plays the
  original. The launcher never changes or deletes your demos.
- **The details of a demo**, a right click, or **…** have the rest: **Make a sharing copy** (replay only, the smallest
  file, which cannot be turned back into a `.dem`), **Restore .dem**, **Trim**, **Export chat**, **Export
  player list**, **Show in folder**, and the log of the last job. With several demos ticked, the menu
  works on all of them.
- **Trim** shows a timeline of the demo. Drag the two handles or the part between them, or type the
  times, such as `12:30` or `12` for minute 12. The new `.dem` goes to the output folder; no existing
  file is replaced.
- **Open a file** plays a `.dem` or `.rustpack` from any other folder. You can also drop it on the launcher or into the viewer.

You can watch a demo while others convert, and close the launcher window while a demo is open.

## Rust Folder

One folder supplies everything: demos from `Demos\`, maps from `maps\`, and models and textures from
the files of the game. Choose the folder that holds `RustClient.exe`, one inside it, or one that
contains it. The launcher only reads there. **Demo folder** and **Maps folder** in **Settings** replace
the folders of the game.

Models come from the game files while you watch, so nothing is downloaded or copied. If the game lacks
a model, the viewer takes the downloaded one, then a placeholder. This needs the client of December
2026 or later. An older client with a `Bundles\` folder, such as RustStaging, still supplies demos and
maps, but needs **Download models**. [docs/game-files.md](docs/game-files.md) has the details.

## Maps

A demo names its map but does not contain it. The launcher looks for the map file in its own map cache,
in the **Maps folder** that you can set, and in the `maps` folder of every installed Rust client, where
the game keeps the maps of the servers you joined. It recognizes a map by its checksum, so the file name
does not matter, and it never changes those folders. A demo without a map file says **No map file**.

In that case the launcher downloads the map from the URL in the demo. Many old URLs no longer work. Then
the demo gets approximate terrain, which is rebuilt from the trees, objects, and player positions in this
and other demos of the same map. Hills, coast, and biomes are about right, but roads, rivers, and most
monuments are missing. The viewer says so in the tab **Demo** of its settings.

**Keep a copy of used maps** (on by default) copies the map of each demo that you watch or export
from the Rust folder into the map cache, so it is still there when the game deletes it. That takes
about 60 MB per map.

> **Windows only.** Currently the project has only been tested on Windows 10/11.

## Demo Limits and Resource Usage

- **File limits:** Supports `.dem` files up to **2.5 GB** and recordings up to **45 minutes** long.
- **Memory (RAM):** Exporting a demo uses a large amount of RAM, roughly **6 to 7 times** the size
  of the `.dem` file. For example, a 350 MB demo can use more than 2 GB of RAM, and a maximum-size
  2.5 GB demo can require up to 16 GB. Exporting several demos at once multiplies memory usage, so
  export large demos one at a time if your PC has limited RAM.
- **Memory while you watch a demo:** The launcher keeps the decoded demo in memory until you close
  the viewer. A 330 MB demo needs about 1.5 GB at the start and less afterwards. At most two
  demos can be open.
- **Disk space:** The 3D models require about **260 MB** of disk space when you download them, and none
  when they come from the Rust folder. A `.rustpack` file with the original demo takes a quarter to a half
  of the size of a large `.dem`. A demo of a few megabytes can get larger, because the file also holds the
  terrain. The older `.rustreplay` files still open; see [docs/cli.md](docs/cli.md) to write them.
- **Graphics card:** Slow picture? Set **Quality** to **Low** in the settings of the viewer. Every part
  can also be set on its own: texture size, tree distance, water, shadows, grass, and more. The resolution is always
  100 % until you change it yourself.
- **Trees:** The viewer shows only the trees that the recording contains. Without a Rust folder it shows no
  rocks, trees, or monuments.

## Building from Source

**Toolchain:** Windows (MSVC), Rust `1.100` (`rust-toolchain.toml`), Node.js `>=22.13`, MSVC C++
build tools, CMake (`libz-ng-sys` / `zlib-ng`), and the WebView2 runtime (included in Windows 10/11).

**Build:**

```powershell
cd demo_viewer
npm ci
npm run build
cd ..
cargo build --release --locked -p demo_parser_launcher -p demo_parser_cli
```

**Runtime layout:** Outputs `target\release\RustDemoPreview.exe` and `target\release\rdp-cli.exe`.
`RustDemoPreview.exe` locates its project root from its own directory or up to two parent
directories containing `demo_viewer\`, serves `demo_viewer\dist\`, and reads fetched models from
`demo_viewer\public\assets\`. For a portable folder, place `RustDemoPreview.exe` alongside
`demo_viewer\dist\`.

**Release package:** `cargo xtask dist` builds the viewer and release binaries and packages
`target\package\RustDemoPreview-<version>.zip`. Remove `demo_viewer\public\assets` first; Vite
copies `public\` into `dist\`, and the packager rejects any `.glb` files.

Check [/docs](docs/) for more documentation, and see [CONTRIBUTING.md](CONTRIBUTING.md) to contribute.

## Planned Features + Changes
- [ ] Better player models
- Plus much more

## Third-party content

The viewer uses three.js, React, and zip.js. The programs use the Rust crates listed in
`Cargo.lock`. Each keeps its own license. `rdp-cli` and the launcher contain Zstandard (`zstd-sys`),
Copyright (c) Meta Platforms, Inc. and affiliates, under the BSD 3-Clause License.

This project is not affiliated with, sponsored by, or endorsed by Facepunch Studios. "Rust"
and all game assets are the property of Facepunch Studios.
