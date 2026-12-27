"use strict";

/* The panel beside the list: everything about one demo, and what can be done with it. */

const make = (tag, className = "", text = "") => {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text) element.textContent = text;
  return element;
};

const actionButton = (label, run, { primary = false, disabled = false, title = "" } = {}) => {
  const button = make("button", primary ? "btn btn-primary" : "btn", label);
  button.type = "button";
  button.disabled = disabled;
  button.title = title;
  button.addEventListener("click", run);
  return button;
};

/* A list of facts. An empty value leaves its line out. */
function factList(facts) {
  const list = make("dl", "facts");
  for (const [name, value, title] of facts) {
    if (value === null || value === undefined || value === "") continue;
    const text = make("dd");
    text.append(value);
    if (title) text.title = title;
    list.append(make("dt", "", name), text);
  }
  return list;
}

function section(title, ...content) {
  const box = make("section");
  box.append(make("h3", "", title), ...content.filter(Boolean));
  return box;
}

/* Name with the Steam ID behind it, ready to copy. */
function personLine({ name, steamId }) {
  const line = make("span", "person");
  line.append(make("span", "", name ?? "Unknown name"), make("span", "id", steamId));
  return line;
}

/* Seconds of a raid that nobody wants to miss. */
const BEFORE_RAID = 10000;

function raidSection(details, duration, watchFrom) {
  const { events } = details;
  if (!events) return section("Explosions", make("p", "note", "This file holds no original demo, so explosions and deaths cannot be counted."));
  const total = explosivesOf(details);
  if (total === 0) return section("Explosions", make("p", "note", "This recording has no explosions in it."));
  const chart = make("div", "raid-chart");
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", `Explosions over time. ${events.raid ? `Most of them from ${clockText(events.raid.startMs)}.` : ""}`);
  drawBars(svg, events.raidTimeline, 90);
  chart.append(svg);
  const labels = make("div", "raid-times");
  for (const at of timeMarks(duration)) {
    const label = make("span", "", clockText(at));
    label.style.left = `${(at / duration) * 100}%`;
    labels.append(label);
  }
  if (events.raid) {
    /* Three minutes: the time that the biggest raid was looked for in. */
    const window = make("div", "raid-window");
    window.style.left = `${(events.raid.startMs / duration) * 100}%`;
    window.style.width = `${Math.min(1 - events.raid.startMs / duration, 180000 / duration) * 100}%`;
    chart.prepend(window);
  }
  /* A click into the bars starts there. The button below does the same for the keyboard. */
  const timeAt = (event) => { const bounds = chart.getBoundingClientRect(); return Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)) * duration; };
  chart.addEventListener("pointermove", (event) => { chart.title = `Watch from ${clockText(timeAt(event))}`; });
  chart.addEventListener("click", (event) => watchFrom(timeAt(event)));
  let busiest = null;
  if (events.raid) {
    const start = Math.max(0, events.raid.startMs - BEFORE_RAID);
    busiest = make("button", "link raid-link", `Watch the heaviest part, from ${clockText(start)}`);
    busiest.type = "button";
    busiest.addEventListener("click", () => watchFrom(start));
  }
  return section("Explosions", make("p", "note", explosivesText(events.explosives)), chart, labels, busiest);
}

function mapSection(header, details, picture) {
  const size = header?.level_size ?? details?.levelSize;
  const seed = header?.level_seed ?? details?.levelSeed;
  const raid = details?.events?.raid;
  let map = null;
  if (picture) {
    map = make("div", "map");
    const image = make("img");
    image.src = picture;
    image.alt = raid ? "Map of the demo. A ring marks the place with the most explosions." : "Map of the demo";
    map.append(image);
    if (raid && size) {
      const mark = make("i", "raid-mark");
      mark.style.left = `${(raid.x / size + 0.5) * 100}%`;
      mark.style.top = `${(0.5 - raid.z / size) * 100}%`;
      mark.title = `Most explosions from ${clockText(raid.startMs)}`;
      map.append(mark);
    }
  }
  const found = header?.state === "found" ? header.text
    : header?.state === "missing" ? "Not on this PC, so the terrain may be approximate" : null;
  const facts = factList([
    ["Name", header?.level ?? details?.level],
    ["Server map", mapFileName(header), "The demo does not name the server. This file name of its map often tells it."],
    ["Size", size ? numberText(size) : null],
    ["Seed", seed ? String(seed) : null],
    ["Map file", found, header?.detail],
  ]);
  return map || facts.childElementCount > 0 ? section("Map", map, facts) : null;
}

function peopleSection(details) {
  const { recorder, mates, players, chat, events } = details;
  let team = null;
  if (mates.length > 0) {
    team = make("details", "team");
    team.append(make("summary", "", plural(mates.length, "player")), ...mates.map(personLine));
  }
  return section("Players", factList([
    ["Recorded by", recorder ? personLine(recorder) : "Unknown"],
    ["Clan and team", team ?? (events ? "Nobody seen" : null)],
    ["Players seen", numberText(players)],
    ["Deaths", events?.deaths !== undefined ? `${numberText(events.deaths)}${events.recorderDeaths > 0 ? `, ${numberText(events.recorderDeaths)} of the recorder` : ""}` : null, "Deaths of real players. The demo does not say who killed them."],
    ["Chat", plural(chat, "message")],
  ]));
}

/* One file on the disk: what it is, and where. */
function fileLine(title, bytes, text, show) {
  const line = make("div", "file");
  const words = make("div", "file-text");
  const head = make("b", "", title);
  head.append(make("span", "", sizeText(bytes)));
  words.append(head, make("span", "note", text));
  line.append(words);
  if (show) line.append(actionButton("Show", show, { title: "Show this file in its folder" }));
  return line;
}

/* One thing that can be done, with a sentence about it. */
function taskLine(label, text, run, disabled) {
  const button = make("button", "task");
  button.type = "button";
  button.disabled = disabled;
  button.append(make("b", "", label), make("span", "", text));
  button.addEventListener("click", run);
  return button;
}

/* Fill the panel. `view` has the row and everything known about it; `act` has the
   functions behind the buttons. */
function fillDetails(box, view, act) {
  const { row, header, details, picture, length, status, busy, reading } = view;
  const watchable = Boolean(row.watch);
  const head = make("div", "details-head");
  const name = make("h2", "", stem(row.id));
  name.title = row.id;
  const state = make("p", `state ${status.kind}`);
  state.append(make("i", "mark"), make("span", "", status.text));
  head.append(name, state);
  const main = make("div", "details-actions");
  main.append(actionButton("Watch", act.watch, { primary: true, disabled: !watchable }));
  if (view.convertible) main.append(actionButton("Convert", act.convert, { disabled: busy, title: CONVERT_TEXT }));
  head.append(main);
  if (view.goOn !== null && watchable) {
    const goOn = make("button", "link go-on", `Go on from ${clockText(view.goOn)}`);
    goOn.type = "button";
    goOn.addEventListener("click", () => act.watchFrom(view.goOn));
    head.append(goOn);
  }

  const recorded = header?.recorded_at ?? details?.recordedAt;
  const facts = factList([
    recorded ? ["Recorded", dateText(recorded), `${fullDateText(recorded)}, from the demo itself`] : ["File date", dateText(row.mtime), fullDateText(row.mtime)],
    ["Length", length ? clockText(length) : null],
  ]);

  let more = [];
  if (details && !details.error) {
    more = [length ? raidSection(details, length, act.watchFrom) : null, mapSection(header, details, picture), peopleSection(details)];
  } else {
    const text = details?.error ? "The rest of this file cannot be read." : reading ? "Reading the demo: players, deaths, explosions…"
      : view.paused ? "Players, deaths, and explosions appear when nothing else runs." : "Players, deaths, and explosions follow in a moment.";
    more = [text ? make("p", "note wait", text) : null, header?.state === "error" ? null : mapSection(header, null, picture)];
  }

  const files = section("Files",
    row.demo ? fileLine(row.trimmed ? "Trimmed demo" : "Original demo", row.bytes, row.demo, () => act.show(row.demo)) : null,
    row.pack ? fileLine("Converted", row.pack.bytes, row.pack.problem ? "Damaged" : `${dateText(row.pack.mtime)}, with the original inside`, () => act.show(row.pack.name)) : null,
    row.sharing ? fileLine("Sharing copy", row.sharing.bytes, row.sharing.problem ? "Damaged" : `${dateText(row.sharing.mtime)}, without the original`, () => act.show(row.sharing.name)) : null);

  const tasks = make("div", "tasks");
  if (row.demo) {
    tasks.append(
      taskLine("Make a sharing copy", "Smallest file to send to a friend. It cannot be turned back into a .dem.", act.share, busy || view.unreadable),
      taskLine("Trim", "Cut out one part as a new, shorter .dem.", act.trim, busy || view.unreadable),
      taskLine("Export chat", "All chat messages as a text file (.jsonl).", act.chat, busy || view.unreadable),
      taskLine("Export player list", "Names and Steam IDs (.json).", act.players, busy || view.unreadable));
  } else if (row.pack && !row.pack.problem) {
    tasks.append(taskLine("Restore the .dem", "Writes the original demo back into your demo folder.", act.restore, busy));
  }
  box.replaceChildren(head, facts, ...more.filter(Boolean), files, ...(tasks.childElementCount > 0 ? [section("More", tasks)] : []));
}
