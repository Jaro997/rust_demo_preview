"use strict";

/* Launcher page: first start, the list of demos, one demo in detail, and one bar that
   says what a click will do. Texts are in text.js, the panel in details.js. */

const POLL_BUSY_MS = 200;
const POLL_IDLE_MS = 1000;
/* The list is read again when the window gets the focus, but not more often. */
const REFRESH_MS = 2000;
const MAX_LOG_CHARS = 200000;
/* The launcher reads chat and players of this many demos at once. */
const MAX_EXPORT = 8;

const state = {
  rows: [],
  folders: {},
  /* Ticked rows. */
  selected: new Set(),
  /* The row in the details panel. */
  shown: null,
  tab: "all",
  search: "",
  sort: { key: "date", down: true },
  busy: false,
  tasks: [],
  summary: null,
  /* What the running or last job was: "convert", "sharing", "restore", "extract", "trim". */
  job: null,
  /* Rows that were there before the job, so its new files can be found. */
  before: new Set(),
  mapStatus: {},
  /* What the background reader found in each recording, and what it does now. */
  details: {},
  /* Where somebody was in each demo. */
  watched: {},
  reader: {},
  pictures: {},
  assets: {},
  fetching: false,
  ready: false,
  /* Why the demo folder cannot be read. */
  folderError: "",
};

const $ = (id) => document.getElementById(id);
const $$ = (selector) => [...document.querySelectorAll(selector)];

/* ---------------------- requests ---------------------- */

const pending = new Map();
let nextId = 1;

function call(method, args = null) {
  return new Promise((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    window.ipc.postMessage(JSON.stringify({ id, method, args }));
  });
}

window.__launcherResolve = (id, result) => {
  const resolve = pending.get(id);
  if (!resolve) {
    /* An unreadable request has no pending id; still show its error. */
    if (result && result.ok === false && result.error) showError(result.error);
    return;
  }
  pending.delete(id);
  resolve(result);
};

/* An open dialog covers the page, so the message goes into it. */
function showError(message) {
  const dialog = [...$$("dialog[open]")].at(-1);
  (dialog ?? document.body).prepend($("error-banner"));
  $("error-text").textContent = String(message);
  $("error-banner").hidden = false;
}

function clearError() { $("error-banner").hidden = true; }

/* Show the error of a failed reply and report false. */
function ok(reply) {
  if (reply?.ok === true) {
    clearError();
    return true;
  }
  if (!reply?.cancelled) showError(reply?.error ?? "The launcher did not answer.");
  return false;
}

/* ---------------------- rows ---------------------- */

/* A demo above a limit can only fail. */
const unreadable = (row) => row.demo !== null && headerOf(row)?.state === "error" && !headerOf(row).duration_ms;
const aboveLimit = (row) => row.demo !== null && Boolean(headerOf(row)?.limit);
const isWhole = (pack) => Boolean(pack) && !pack.problem && !pack.outdated;
const isGood = (pack) => isWhole(pack) && !pack.incomplete;
const canConvert = (row) => row.demo !== null && !unreadable(row) && !isGood(row.pack);
const selectedRows = () => state.rows.filter((row) => state.selected.has(row.id));
const rowById = (id) => state.rows.find((row) => row.id === id);
/* Size of the file that a row has on the disk now. */
const rowBytes = (row) => row.bytes ?? row.pack?.bytes ?? row.sharing?.bytes ?? 0;

const headerOf = (row) => (row.demo ? state.mapStatus[row.demo] : null);
/* Length in milliseconds, null when it is unknown, or undefined while the demo is
   still being read. */
function rowLength(row) {
  /* The demo itself comes first: a file with its name can hold another recording. */
  const length = headerOf(row)?.duration_ms || row.duration_ms;
  if (length) return length;
  return row.demo && !headerOf(row) ? undefined : null;
}
/* Start of the recording. A file date is wrong after unpacking or copying. */
const recordedAt = (row) => headerOf(row)?.recorded_at ?? state.details[row.id]?.recordedAt ?? row.mtime ?? 0;
const mapName = (row) => {
  const header = headerOf(row), details = state.details[row.id];
  const file = mapFileName(header), seed = header?.level_seed ?? details?.levelSeed;
  if (file) return file;
  return seed ? `Seed ${seed}` : header?.level ?? details?.level ?? "";
};

/* Names start at A; everything else with the newest, the longest, or the most. */
const SORTS = {
  date: { label: "Recording date", compare: (a, b) => recordedAt(a) - recordedAt(b) },
  name: { label: "Name", compare: (a, b) => a.id.localeCompare(b.id, undefined, { numeric: true, sensitivity: "base" }) },
  length: { label: "Length", compare: (a, b) => rowLength(a) - rowLength(b), known: (row) => Boolean(rowLength(row)) },
  size: { label: "Size", compare: (a, b) => rowBytes(a) - rowBytes(b) },
  raid: { label: "Explosions", compare: (a, b) => explosivesOf(state.details[a.id]) - explosivesOf(state.details[b.id]), known: (row) => explosivesOf(state.details[row.id]) !== null },
  map: { label: "Server map", compare: (a, b) => mapName(b).localeCompare(mapName(a), undefined, { numeric: true, sensitivity: "base" }), known: (row) => mapName(row) !== "" },
};

const isConverted = (row) => Boolean(row.pack || row.sharing);
const TABS = {
  all: { label: "All", has: () => true },
  open: { label: "Not converted", has: (row) => row.demo !== null && !isGood(row.pack) },
  done: { label: "Converted", has: (row) => isConverted(row) },
  job: { label: "Last job", has: (row) => Boolean(taskOf(row)) },
};

/* The search finds the name, the map, the recorder, and the team. */
function matches(row, words) {
  const details = state.details[row.id];
  const people = [details?.recorder, ...(details?.mates ?? [])].filter(Boolean);
  const text = [row.id, mapName(row), headerOf(row)?.level, ...people.flatMap((one) => [one.name, one.steamId])].join("\n").toLowerCase();
  return words.every((word) => text.includes(word));
}

const searchWords = () => state.search.toLowerCase().split(/\s+/).filter(Boolean);

function visibleRows() {
  const { key, down } = state.sort, { compare, known = () => true } = SORTS[key], words = searchWords();
  const rows = state.rows.filter((row) => TABS[state.tab].has(row) && matches(row, words));
  const sorted = rows.filter(known).sort(compare);
  if (down) sorted.reverse();
  /* A demo without a known value is last in both directions. */
  return [...sorted, ...rows.filter((row) => !known(row))];
}

const taskOf = (row) => state.tasks.find((task) => task.name === row.demo || task.name === row.pack?.name || task.name === row.sharing?.name);
const wasStopped = (task) => task.status_text === "Failed: Stopped";

const elements = new Map();

function buildRow(id) {
  const element = document.createElement("div");
  element.className = "row";
  element.tabIndex = -1;
  element.setAttribute("role", "listitem");
  element.innerHTML = `
    <input type="checkbox" tabindex="-1">
    <div class="name"><span class="title"><span></span><span></span></span><span class="state"><i class="mark"></i><span class="state-text"></span><button class="link row-log" tabindex="-1" hidden>Show log</button></span></div>
    <svg class="strip" aria-hidden="true"></svg>
    <span class="map-name"></span>
    <span class="when"><span class="date"></span><span class="size"></span></span>
    <div class="row-actions"><button class="btn watch" tabindex="-1">Watch</button><button class="btn more" tabindex="-1" aria-label="More actions" title="More actions">…</button></div>
    <div class="row-progress" hidden><div></div></div>`;
  const part = (selector) => element.querySelector(selector);
  part("input").addEventListener("click", (event) => { event.stopPropagation(); toggle(id, event.shiftKey); });
  part(".watch").addEventListener("click", (event) => { event.stopPropagation(); watch(rowById(id)); });
  part(".row-log").addEventListener("click", (event) => { event.stopPropagation(); showLog(rowById(id)); });
  part(".more").addEventListener("click", (event) => {
    event.stopPropagation();
    const bounds = event.currentTarget.getBoundingClientRect();
    openMenu(rowById(id), bounds.right - 260, bounds.bottom + 2, element);
  });
  element.addEventListener("click", (event) => {
    if (event.ctrlKey || event.shiftKey) toggle(id, event.shiftKey);
    else show(id, true);
  });
  element.addEventListener("dblclick", (event) => {
    if (!event.ctrlKey && !event.shiftKey && !event.target.closest("input, button")) watch(rowById(id));
  });
  element.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    const bounds = element.getBoundingClientRect();
    const byKey = event.clientX === 0 && event.clientY === 0;
    openMenu(rowById(id), byKey ? bounds.left + 40 : event.clientX, byKey ? bounds.bottom : event.clientY, element);
  });
  element.addEventListener("keydown", (event) => {
    if (event.target !== element) return;
    const rows = [...$("list").children], at = rows.indexOf(element);
    const go = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: rows.length - 1, PageDown: Math.min(rows.length - 1, at + 8), PageUp: Math.max(0, at - 8) }[event.key];
    if (go !== undefined) { rows[go]?.focus(); if (rows[go]) show(rows[go].dataset.id); }
    else if (event.key === "Enter") watch(rowById(id));
    else if (event.key === " ") toggle(id, event.shiftKey);
    else return;
    event.preventDefault();
  });
  element.dataset.id = id;
  return element;
}

let lastTicked = null;

/* Tick a row. With Shift, every row from the last one to this one gets the same. */
function toggle(id, range = false) {
  const on = !state.selected.has(id), ids = visibleRows().map((row) => row.id);
  const from = ids.indexOf(lastTicked), to = ids.indexOf(id);
  const all = range && from >= 0 ? ids.slice(Math.min(from, to), Math.max(from, to) + 1) : [id];
  for (const one of all) { if (on) state.selected.add(one); else state.selected.delete(one); }
  lastTicked = id;
  /* A tick starts something new, so the result of the last job goes. */
  if (!state.busy) endJob();
  render();
  /* The bar below the list grows with the first tick. */
  elements.get(id)?.scrollIntoView({ block: "nearest" });
}

/* Tick every row that the list shows and that can be converted. */
function chooseToConvert() {
  for (const row of visibleRows()) if (canConvert(row)) state.selected.add(row.id);
  render();
}

function endJob() {
  state.job = null;
  state.summary = null;
  if (state.tab === "job") state.tab = "all";
}

const setText = (element, text) => { if (element.textContent !== text) element.textContent = text; };

/* Seconds until a task is done, from what it did so far. */
function secondsLeft(name, fraction) {
  const now = Date.now(), start = starts.get(name);
  if (!fraction || fraction >= 1) return null;
  if (!start) { starts.set(name, { at: now, fraction }); return null; }
  const done = fraction - start.fraction, seconds = (now - start.at) / 1000;
  return done > 0.03 && seconds > 2 ? ((1 - fraction) * seconds) / done : null;
}
const starts = new Map();

/* What a row says below its name, and the mark before it: "none", "ok", "part" for
   something in between, "run", or "bad". */
function rowState(row) {
  const task = taskOf(row);
  if (task?.state === "running") {
    if (!task.fraction) return { kind: "run", text: task.status_text === "Waiting" ? "Waiting for its turn" : `${task.status_text}…` };
    const left = leftText(secondsLeft(task.name, task.fraction));
    return { kind: "run", text: [`${task.status_text} ${Math.floor(task.fraction * 100)} %`, left].filter(Boolean).join(", ") };
  }
  if (task?.state === "failed" && !wasStopped(task)) return { kind: "bad", text: task.status_text, log: true };
  if (task?.state === "done" && task.status_text.startsWith("Stored without")) return { kind: "part", text: task.status_text, log: true };
  const converted = convertedState(row), header = headerOf(row);
  if (converted) return converted;
  if (header?.state === "error") return { kind: "bad", text: header.limit ? header.detail : "Cannot be read. The file is damaged or no demo", title: header.detail };
  return { kind: "none", text: row.trimmed ? "Trimmed demo, not converted" : "Not converted" };
}

function renderRow(element, row, top) {
  const part = (selector) => element.querySelector(selector);
  const selected = state.selected.has(row.id), shown = state.shown === row.id;
  element.classList.toggle("selected", selected);
  element.classList.toggle("shown", shown);
  element.setAttribute("aria-current", String(shown));
  element.tabIndex = shown ? 0 : -1;
  const box = part("input");
  box.checked = selected;
  box.setAttribute("aria-label", `Select ${stem(row.id)}`);
  /* Parts of a recording differ only at the end, so the end always stays in sight. */
  const name = stem(row.id), cut = name.length > 24 ? name.length - 9 : name.length;
  setText(part(".title").firstElementChild, name.slice(0, cut));
  setText(part(".title").lastElementChild, name.slice(cut));
  part(".title").title = row.id;
  const status = rowState(row);
  part(".state").className = `state ${status.kind}`;
  setText(part(".state-text"), status.text);
  part(".state-text").title = status.title ?? status.text;
  part(".row-log").hidden = !status.log;
  const recorded = headerOf(row)?.recorded_at;
  setText(part(".date"), dateText(recordedAt(row)));
  part(".date").title = `${recorded ? "Recorded" : "File"}: ${fullDateText(recordedAt(row))}`;
  const length = rowLength(row);
  setText(part(".size"), [length ? clockText(length) : "", sizeText(rowBytes(row))].filter(Boolean).join(", "));
  setText(part(".map-name"), mapName(row));
  part(".map-name").title = mapName(row);
  const strip = part(".strip"), events = state.details[row.id]?.events;
  /* The same height means the same number of explosions in every row. */
  const key = events ? String(top) : "";
  if (strip.dataset.key !== key) {
    strip.dataset.key = key;
    drawBars(strip, events?.raidTimeline ?? [0], 40, { top, power: 0.7 });
  }
  part(".watch").disabled = !row.watch;
  const task = taskOf(row), progress = part(".row-progress");
  /* A waiting demo has no bar yet. */
  progress.hidden = task?.state !== "running" || !task.fraction;
  if (!progress.hidden) progress.firstElementChild.style.width = `${task.fraction * 100}%`;
}

/* The highest bar of all rows. */
function highestBar() {
  const highest = state.rows.map((row) => Math.max(0, ...toBars(state.details[row.id]?.events?.raidTimeline ?? [0], 40)));
  return Math.max(1, ...highest);
}

function renderList() {
  const list = $("list"), rows = visibleRows();
  const known = new Set(state.rows.map((row) => row.id)), visible = new Set(rows.map((row) => row.id));
  for (const [id, element] of elements) {
    if (!visible.has(id)) element.remove();
    if (!known.has(id)) { elements.delete(id); state.selected.delete(id); }
  }
  const top = highestBar();
  rows.forEach((row, index) => {
    let element = elements.get(row.id);
    if (!element) elements.set(row.id, element = buildRow(row.id));
    renderRow(element, row, top);
    /* Only a row at another place moves, so focus and scrolling stay. */
    if (list.children[index] !== element) list.insertBefore(element, list.children[index] ?? null);
  });
  /* The list can be reached with the Tab key without a shown row in it. */
  if (rows.length > 0 && !visible.has(state.shown)) list.firstElementChild.tabIndex = 0;
  renderTools();
  renderEmpty(rows.length);
}

function renderTools() {
  const words = searchWords();
  for (const [key, { label, has }] of Object.entries(TABS)) {
    const tab = document.querySelector(`[data-tab="${key}"]`);
    const count = state.rows.filter((row) => has(row) && matches(row, words)).length;
    setText(tab.querySelector("b"), key === "job" && state.busy ? "Running job" : label);
    setText(tab.querySelector("span"), String(count));
    tab.setAttribute("aria-pressed", String(state.tab === key));
    if (key === "job") tab.hidden = !state.job;
  }
  $("sort").value = state.sort.key;
  setText($("sort-direction"), state.sort.down ? "↓" : "↑");
  const direction = state.sort.down ? "Descending" : "Ascending";
  $("sort-direction").setAttribute("aria-label", `${direction}. Change the direction`);
  const left = state.reader.left ?? 0;
  $("reader").hidden = left === 0 || state.reader.paused;
  setText($("reader"), `Reading details, ${demos(left)} left`);
}

/* The list has nothing to show: say why, and what to do. */
function renderEmpty(count) {
  const none = state.rows.length === 0;
  $("tools").hidden = none;
  $("list-box").hidden = count === 0;
  $("empty").hidden = count > 0;
  if (count > 0) return;
  const folder = state.folders.demo_dir ?? "this folder";
  const [title, text, button] = none
    ? state.folderError
      ? ["The demo folder cannot be opened", `${folder} does not exist or cannot be read. Choose the folder with your .dem files.`, "folder"]
      : ["No demos yet", "Record one in Rust: press F1 and type demo.record with a name. Type demo.stop at the end.\nThe demo then shows up here by itself.", "folder"]
    : state.search ? [...nothingFound(state.search, state.reader), "search"]
      : state.tab === "done" ? ["Nothing is converted yet", CONVERT_TEXT, "convert"]
        : ["Everything is converted", "New demos show up here by themselves.", "all"];
  setText($("empty-title"), title);
  setText($("empty-text"), text);
  $("empty-text").title = state.folderError;
  for (const one of $$("#empty [data-empty]")) one.hidden = one.dataset.empty !== button;
}

/* ---------------------- details of one demo ---------------------- */

const wide = window.matchMedia("(min-width: 961px)");
let selectTimer = 0;

/* Show a row in the panel. In a narrow window the panel covers the list, so only a
   click opens it there. */
function show(id, open = false) {
  if (open) $("app").classList.add("details-open");
  if (state.shown === id) return render();
  state.shown = id;
  render();
  /* Arrow keys pass many rows; only the last one is read first. */
  clearTimeout(selectTimer);
  selectTimer = setTimeout(askPicture, 150);
}

/* The map picture can still be on its way, so the page asks again. */
async function askPicture() {
  const name = state.shown;
  if (name === null || state.pictures[name]) return;
  const reply = await call("select_demo", { name });
  if (reply?.ok !== true || !reply.picture) return;
  state.pictures[name] = reply.picture;
  render();
}

function closeDetails() {
  $("app").classList.remove("details-open");
  elements.get(state.shown)?.focus();
}

function clearSearch() {
  state.search = "";
  $("search").value = "";
  render();
}

let detailsKey = "";

function renderDetails() {
  const row = rowById(state.shown) ?? visibleRows()[0] ?? null;
  $("details").hidden = !row;
  if (!row) return;
  if (state.shown !== row.id) { state.shown = row.id; void askPicture(); }
  const view = {
    row,
    header: headerOf(row),
    details: state.details[row.id],
    picture: state.pictures[row.id],
    length: rowLength(row),
    goOn: goOnTime(state.watched[row.id], rowLength(row)),
    status: rowState(row),
    busy: state.busy,
    convertible: canConvert(row),
    unreadable: unreadable(row),
    reading: state.reader.reading === row.id,
    paused: state.reader.paused,
  };
  /* A panel that is built again loses its focus and its open parts. */
  const { picture, ...rest } = view, key = JSON.stringify([rest, Boolean(picture)]);
  if (key === detailsKey) return;
  const box = $("details-body"), same = box.dataset.id === row.id;
  const focused = same ? [...box.querySelectorAll("button, summary")].indexOf(document.activeElement) : -1;
  const team = same && box.querySelector(".team")?.open, scroll = same ? box.scrollTop : 0;
  detailsKey = key;
  fillDetails(box, view, {
    watch: () => watch(row),
    watchFrom: (ms) => watch(row, ms),
    convert: () => convert([row]),
    share: () => convert([row], "replay"),
    trim: () => openTrim(row),
    chat: () => extract([row], "chat"),
    players: () => extract([row], "players"),
    restore: () => restore(row),
    show: showFile,
  });
  box.dataset.id = row.id;
  if (team && box.querySelector(".team")) box.querySelector(".team").open = true;
  box.scrollTop = scroll;
  if (focused >= 0) [...box.querySelectorAll("button, summary")][focused]?.focus();
}

/* ---------------------- bottom bar ---------------------- */

const JOB_TEXT = { convert: "Converting", sharing: "Making a sharing copy", restore: "Restoring the demo", extract: "Exporting", trim: "Trimming" };
const DONE_TEXT = { restore: "The .dem file is back in your demo folder.", extract: "The export is in your output folder.", trim: "The trimmed demo is in your output folder and in this list." };

function summaryText({ total, done, failed, demo_bytes: before, pack_bytes: after }) {
  const good = done - failed;
  if (failed > 0) return `${good} converted, ${failed} failed. The reasons are in the list.`;
  const one = total === 1;
  if (state.job === "sharing") {
    return one ? `Sharing copy made: ${sizeText(after)}. Your friend opens it with Rust Demo Preview.`
      : `${total} sharing copies made: ${sizeText(after)}. Your friends open them with Rust Demo Preview.`;
  }
  const what = `${demos(total)} converted: ${sizeText(after)}.`;
  if (after > before) return `${what} That is larger than the original${one ? "" : "s"} (${sizeText(before)}), because the map is inside.`;
  return `${what} The original${one ? "" : "s"} (${sizeText(before)}) ${one ? "is" : "are"} still there.`;
}

/* The file that the last job made, when it was one. */
function resultRow() {
  if (state.tasks.length !== 1) return null;
  if (state.job === "trim" || state.job === "restore") return state.rows.find((row) => !state.before.has(row.id)) ?? null;
  return state.job === "extract" ? null : rowById(state.tasks[0].name) ?? null;
}

/* Sizes of the files that are converted already, for the estimate. */
const knownSizes = () => state.rows.filter((row) => row.bytes && isWhole(row.pack)).map((row) => ({ before: row.bytes, after: row.pack.bytes }));

/* What the bar says and which buttons it has. */
function barState() {
  const { tasks, summary } = state;
  if (state.busy && state.fetching && !tasks.some((task) => task.state === "running")) {
    return { main: `Downloading the models, ${Math.floor((state.assets.fetch_progress ?? 0) * 100)} %`, sub: "You can watch demos when this is done.", fraction: state.assets.fetch_progress ?? 0 };
  }
  if (state.busy) {
    const finished = tasks.filter((task) => task.state !== "running").length;
    const fraction = tasks.reduce((sum, task) => sum + (task.state === "running" ? task.fraction ?? 0 : 1), 0) / Math.max(1, tasks.length);
    const what = tasks.length > 1 ? `, ${finished} of ${tasks.length} done` : tasks[0] ? `: ${stem(tasks[0].name)}` : "";
    const left = leftText(secondsLeft("all", fraction));
    return { main: `${JOB_TEXT[state.job] ?? "Working"}${what}`, sub: [`${Math.floor(fraction * 100)} %`, left].filter(Boolean).join(", "), fraction };
  }
  if (state.job && tasks.length > 0) {
    if (tasks.some(wasStopped)) {
      const good = tasks.filter((task) => task.state === "done").length;
      return { main: "Stopped", sub: tasks.length > 1 ? `${good} of ${tasks.length} are done.` : "", result: true };
    }
    const failed = tasks.filter((task) => task.state === "failed").length;
    if (summary) return { main: summaryText(summary), result: true, folder: failed < tasks.length, retry: failed > 0 };
    return failed > 0
      ? { main: "That did not work", sub: "The reason is in the list.", result: true }
      : { main: DONE_TEXT[state.job] ?? "Done", result: true, folder: state.job !== "restore" };
  }
  const selected = selectedRows(), work = selected.filter(canConvert);
  if (selected.length === 0) {
    /* An empty tab still says how many demos there are. */
    const shown = visibleRows(), rows = shown.length > 0 ? shown : state.rows;
    const bytes = rows.reduce((sum, row) => sum + rowBytes(row), 0);
    return { main: rows.length > 0 ? `${demos(rows.length)}, ${sizeText(bytes)}` : "No demos", quiet: true, choose: shown.some(canConvert) };
  }
  if (work.length === 0) return { main: selected.some(unreadable) ? "Cannot be converted" : "Already converted", sub: "Right-click for more, such as a sharing copy.", work };
  const bytes = work.reduce((sum, row) => sum + (row.bytes ?? 0), 0), skipped = selected.length - work.length;
  return {
    main: `Convert ${demos(work.length)} (${sizeText(bytes)}) into the output folder, about ${roughSize(estimateBytes(bytes, knownSizes()))}`,
    sub: skipped > 0 ? `${skipped === 1 ? "1 ticked file is" : `${skipped} ticked files are`} converted already or cannot be converted.` : CONVERT_TEXT,
    work,
  };
}

function renderBar() {
  const bar = barState();
  $("bar").classList.toggle("quiet", bar.quiet === true);
  $("bar-output").hidden = bar.quiet === true;
  $("bar-choose").hidden = !bar.choose;
  $("bar-open").hidden = !bar.quiet;
  setText($("bar-main"), bar.main);
  setText($("bar-sub"), bar.sub ?? "");
  const progress = $("bar-progress");
  progress.hidden = bar.fraction === undefined;
  if (bar.fraction !== undefined) {
    progress.firstElementChild.style.width = `${bar.fraction * 100}%`;
    progress.setAttribute("aria-valuenow", String(Math.round(bar.fraction * 100)));
  }
  const made = bar.result ? resultRow() : null;
  $("bar-show").hidden = !(made || bar.folder);
  $("bar-watch").hidden = !made?.watch;
  $("bar-done").hidden = !bar.result;
  $("bar-retry").hidden = !bar.retry;
  $("bar-clear").hidden = state.busy || Boolean(bar.result) || state.selected.size === 0;
  $("stop-btn").hidden = !state.busy;
  const button = $("convert-btn"), work = bar.work ?? [];
  button.hidden = !bar.work;
  button.disabled = work.length === 0;
  setText(button, work.length === 0 ? "Convert" : `Convert ${work.length}`);
  const rows = visibleRows(), ticked = rows.filter((row) => state.selected.has(row.id)).length, all = $("select-all");
  all.checked = ticked > 0 && ticked === rows.length;
  all.indeterminate = ticked > 0 && !all.checked;
  setText($("select-text"), state.selected.size > 0 ? `${state.selected.size} ticked` : "Tick all");
}

function render() {
  if (!state.ready) return;
  renderList();
  renderDetails();
  renderBar();
  renderTrim();
}

/* ---------------------- actions ---------------------- */

/* Watch a row. Without a start time, a demo that is open already plays on. */
async function watch(row, startMs = null, name = row?.watch) {
  if (!name) return;
  opened(await call("watch_demo", { name, start_ms: startMs === null ? null : Math.round(startMs) }));
}

/* The demo opened. A note tells about another port than the chosen one. */
function opened(reply) {
  if (ok(reply) && reply.note) showError(reply.note);
}

/* Port of the viewer in the browser. An empty field takes any free one. */
function renderPort() {
  $("port-row").hidden = document.querySelector('input[name="viewer"]:checked')?.value !== "browser";
  const empty = $("viewer-port").value.trim() === "";
  $("port-note").hidden = empty;
}

async function savePort() {
  const text = $("viewer-port").value.trim();
  const port = text === "" ? null : Number(text);
  const reply = await call("set_viewer_port", { port: Number.isNaN(port) ? text : port });
  const note = $("port-note");
  note.classList.toggle("bad", reply?.ok !== true);
  setText(note, reply?.ok !== true ? reply?.error ?? "The launcher did not answer."
    : `Another port starts with fresh viewer settings.${reply.later ? " It is used the next time the viewer starts." : ""}`);
  renderPort();
}

/* Start a job and show it at once. */
async function start(job, request) {
  if (state.busy) return false;
  state.busy = true;
  const reply = await request;
  if (!ok(reply)) { state.busy = false; render(); return false; }
  state.job = job;
  state.summary = null;
  state.before = new Set(state.rows.map((row) => row.id));
  state.selected.clear();
  starts.clear();
  await poll();
  return true;
}

const convert = (rows, contents = "full") =>
  start(contents === "full" ? "convert" : "sharing", call("start_export", { demo_names: rows.map((row) => row.demo), contents }));

function restore(row) {
  const { name } = row.pack;
  return start("restore", call("restore_pack", { name }));
}

const extract = (rows, kind) => start("extract", call("start_extract", { demo_names: rows.map((row) => row.demo), extract_kind: kind }));

async function showFile(name) {
  ok(await call("show_file", { name }));
}
const fileOf = (row) => row.demo ?? row.pack?.name ?? row.sharing?.name;

/* Name of the task whose log is open, and all its lines. */
let logTask = "";
let logLines = [];

async function copyLog() {
  const button = $("log-copy");
  try {
    await navigator.clipboard.writeText([logTask, ...logLines].join("\n"));
    button.textContent = "Copied";
  } catch {
    button.textContent = "Cannot copy";
  }
  setTimeout(() => { button.textContent = "Copy"; }, 1500);
}

async function showLog(row) {
  const task = taskOf(row);
  if (!task) return;
  logTask = task.name;
  $("log-name").textContent = task.name;
  if (!(await fillLog())) return;
  $("log").showModal();
  $("log-text").scrollTop = $("log-text").scrollHeight;
}

/* The open log grows with its job. It follows the end only from the end, so
   nobody loses the line they read. */
async function fillLog() {
  const reply = await call("get_task_log", { demo_name: logTask });
  if (!ok(reply)) return false;
  logLines = reply.lines;
  /* The line for programs is only in the copy. */
  const text = reply.lines.filter((line) => !(line.startsWith("{") && line.includes('"outputBytes"'))).join("\n") || (state.tasks.find((task) => task.name === logTask)?.status_text ?? "");
  const box = $("log-text");
  const atEnd = box.scrollTop + box.clientHeight >= box.scrollHeight - 4;
  setText(box, text.slice(-MAX_LOG_CHARS));
  if (atEnd) box.scrollTop = box.scrollHeight;
  return true;
}

/* ---------------------- row menu ---------------------- */

let menuOwner = null;

function closeMenu() {
  if ($("menu-layer").hidden) return;
  $("menu-layer").hidden = true;
  menuOwner?.focus({ preventScroll: true });
}

function openMenu(row, x, y, owner) {
  menuOwner = owner;
  /* The menu of a ticked row works on every ticked row. */
  const picked = state.selected.has(row.id) ? selectedRows() : [row];
  const many = picked.length > 1;
  const withDemo = picked.filter((one) => one.demo !== null);
  const work = picked.filter(canConvert);
  const count = (label, rows) => (many ? `${label} (${rows.length})` : label);
  const needsDemo = withDemo.length === 0 || state.busy;
  const tooMany = withDemo.length > MAX_EXPORT;
  const limit = tooMany ? `max. ${MAX_EXPORT}` : "";
  const canRestore = Boolean(row.pack) && !row.pack.problem && row.demo === null;
  const restoreHint = canRestore || many ? "" : row.pack && row.demo ? "The .dem is still there"
    : row.sharing && !row.demo ? "The original is not inside" : "Only for converted demos";
  const entries = [
    ["Watch", () => watch(row), !row.watch || many],
    ...(row.demo && row.watch !== row.demo ? [["Watch the .dem", () => watch(row, null, row.demo), many, "With voice chat, opens slower"]] : []),
    null,
    [count("Convert", work), () => convert(work), state.busy || work.length === 0, "Opens faster, without voice chat"],
    [count("Make a sharing copy", withDemo), () => convert(withDemo, "replay"), needsDemo, "Smallest .rustpack, without the original"],
    ["Restore .dem", () => restore(row), state.busy || many || !canRestore, restoreHint],
    ["Trim…", () => openTrim(row), needsDemo || many],
    null,
    [count("Export chat", withDemo), () => extract(withDemo, "chat"), needsDemo || tooMany, limit || "Text file (.jsonl)"],
    [count("Export player list", withDemo), () => extract(withDemo, "players"), needsDemo || tooMany, limit || "Names and Steam IDs (.json)"],
    ["Show in folder", () => showFile(fileOf(row)), many],
    ["Show log", () => showLog(row), !taskOf(row), taskOf(row) ? "" : "Only for the last job"],
  ];
  const menu = $("menu");
  menu.setAttribute("aria-label", stem(row.id));
  menu.replaceChildren(...entries.map((entry) => {
    if (!entry) return document.createElement("hr");
    const [label, run, disabled, hint] = entry;
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("role", "menuitem");
    button.disabled = disabled;
    button.textContent = label;
    if (hint) {
      const small = document.createElement("small");
      small.textContent = hint;
      button.append(small);
    }
    button.addEventListener("click", () => { closeMenu(); run(); });
    return button;
  }));
  $("menu-layer").hidden = false;
  menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - menu.offsetHeight - 8))}px`;
  menu.focus();
}

function menuKey(event) {
  const items = [...$("menu").querySelectorAll("button:not(:disabled)")];
  const at = items.indexOf(document.activeElement);
  if (event.key === "ArrowDown") items[(at + 1) % items.length]?.focus();
  else if (event.key === "ArrowUp") items.at(at <= 0 ? -1 : at - 1)?.focus();
  else if (event.key === "Escape" || event.key === "Tab") closeMenu();
  else return;
  event.preventDefault();
}

/* ---------------------- trim ---------------------- */

let trimRow = null;
let trimTimeline = null;
let trimBusy = false;

function trimError(text) {
  $("trim-error").textContent = text;
  $("trim-error").hidden = text === "";
}

function trimChanged(error) {
  trimError(error);
  renderTrimButton();
}

/* Nothing to cut while everything is selected. */
function renderTrimButton() {
  const ready = !$("trim-time").hidden && !trimTimeline.whole() && !trimBusy && !state.busy;
  $("trim-btn").disabled = !ready;
  $("trim-btn").title = !ready && !$("trim-time").hidden && trimTimeline.whole() ? "Move a handle to cut something off." : "";
}

/* The length comes from the header, which can still be on its way. */
function renderTrim() {
  if (!$("trim").open) return;
  if ($("trim-time").hidden) {
    const length = rowLength(trimRow);
    if (length) {
      $("trim-time").hidden = false;
      $("trim-wait").hidden = true;
      trimTimeline.open(length);
      renderTrimPlace(length);
    } else {
      $("trim-wait").hidden = false;
      setText($("trim-wait"), length === undefined ? "Reading the demo…" : headerOf(trimRow)?.detail ?? "The length of this demo is unknown, so it cannot be trimmed.");
    }
  }
  renderTrimButton();
}

/* The place in the viewer, as a link for each end of the cut. */
function renderTrimPlace(length) {
  const at = state.watched[trimRow.id]?.ms ?? 0, whole = at - (at % 1000);
  for (const link of $$("[data-place]")) {
    link.hidden = whole === 0 || whole >= length;
    link.textContent = `${TrimLogic.format(whole)} from the viewer`;
    link.onclick = () => {
      const field = $(link.dataset.place);
      field.value = TrimLogic.format(whole);
      field.dispatchEvent(new Event("change"));
    };
  }
}

function openTrim(row) {
  trimRow = row;
  $("trim-name").textContent = row.demo;
  $("trim-time").hidden = true;
  const events = state.details[row.id]?.events;
  $("trim-raid").toggleAttribute("hidden", !events);
  if (events) drawBars($("trim-raid"), events.raidTimeline, 120);
  trimError("");
  $("trim").showModal();
  renderTrim();
  if (!$("trim-time").hidden) document.querySelector('.tl-handle[data-edge="start"]').focus();
}

async function startTrim() {
  if (trimBusy || $("trim-time").hidden) return;
  const part = trimTimeline.commit();
  if (!part || trimTimeline.whole()) return;
  const style = document.querySelector('input[name="trim-style"]:checked').value;
  /* An end of the demo is not sent, so the cut reaches it exactly. */
  const from = part.start > 0 ? String(part.start / 1000) : null;
  const to = part.end < trimTimeline.duration ? String(part.end / 1000) : null;
  trimBusy = true;
  renderTrimButton();
  const reply = await call("start_trim", { demo_name: trimRow.demo, start_sec: from, end_sec: to, style });
  trimBusy = false;
  renderTrimButton();
  if (reply?.ok !== true) { trimError(reply?.error ?? "The launcher did not answer."); return; }
  $("trim").close();
  start("trim", reply);
}

/* ---------------------- folders and settings ---------------------- */

function applyPage(reply) {
  if (reply.folders) state.folders = reply.folders;
  if (reply.rows) {
    state.rows = reply.rows;
    /* The list says that the demo folder cannot be read. */
    state.folderError = reply.error ?? "";
  }
  renderFolders();
  render();
}

const setupWithoutRust = () => state.folders.rust_found !== true && $("no-rust").dataset.chosen === "true";

function renderFolders() {
  const folders = state.folders;
  for (const kind of ["rust", "demo", "output", "maps"]) {
    const path = folders[`${kind}_dir`] || (kind === "rust" ? (folders.rust_refused ? "Not used" : "Not chosen") : "None");
    for (const element of $$(`[data-folder="${kind}"] [data-path]`)) { setText(element, path); element.title = path; }
  }
  for (const id of ["rust-status", "setup-rust-status"]) {
    setText($(id), folders.rust_found !== null ? folders.rust_status
      : folders.rust_refused ? "With Rust you get your demos, the maps, and the models."
      : "Rust was not found. It gives you your demos, the maps, and the models.");
    $(id).classList.toggle("bad", folders.rust_found === false);
  }
  for (const button of $$('[data-change="rust"]')) {
    const first = folders.rust_found !== true && !setupWithoutRust() && button.closest("#setup") !== null;
    button.classList.toggle("btn-primary", first);
    setText(button, folders.rust_found === true ? "Change" : "Choose Rust folder");
  }
  for (const button of $$("[data-clear]")) button.hidden = folders[`${button.dataset.clear}_chosen`] !== true;
  $("without-rust").hidden = !folders.rust_dir;
  setText($("demo-path"), folders.demo_dir ?? "");
  $("demo-path").title = `Your demos are in ${folders.demo_dir ?? ""}. Change the folder in Settings.`;
  const without = setupWithoutRust();
  setText($("setup-lead"), without ? "Choose your demos and download the models." : "Two folders, then you are ready.");
  $("no-rust").hidden = folders.rust_found === true || without;
  $("setup-demo").hidden = !without;
  $("setup-models").hidden = !without;
  $("setup-continue").disabled = folders.rust_found !== true && !without;
  renderSetupButtons();
}

/* The folders were taken, even when the demo folder cannot be read. */
function takeFolders(reply) {
  if (!reply?.folders) return ok(reply);
  clearError();
  applyPage(reply);
  return true;
}

async function change(kind) {
  if (takeFolders(await call("browse_folder", { kind, current_path: state.folders[`${kind}_dir`] ?? "" })) && kind === "rust") await poll();
}

async function clearFolder(kind) {
  if (takeFolders(await call("clear_folder", { kind })) && kind === "rust") await poll();
}

/* One bright button at a time: the next step. */
function renderSetupButtons() {
  const models = setupWithoutRust() && state.assets.ok !== true;
  document.querySelector("#setup-models button").classList.toggle("btn-primary", models);
  $("setup-continue").classList.toggle("btn-primary", !models && !$("setup-continue").disabled);
}

function renderAssets() {
  const { assets } = state;
  const text = assets.fetch_active ? `Downloading… ${Math.floor((assets.fetch_progress ?? 0) * 100)} %` : assets.status_text ?? "";
  for (const element of $$("[data-models-status]")) setText(element, text);
  for (const button of $$("[data-download-models]")) {
    button.disabled = Boolean(assets.fetch_active || assets.checking || state.busy);
    setText(button, assets.ok ? "Download again" : "Download models");
    button.hidden = assets.ok === true && button.closest("#setup") !== null;
  }
  renderSetupButtons();
}

/* The download stops a demo that runs, so it asks first. */
function askDownload() {
  if (state.assets.in_use) $("download-ask").showModal();
  else void downloadModels();
}

async function downloadModels() {
  if (!ok(await call("fetch_assets"))) return;
  state.tasks = [];
  state.job = null;
  await poll();
}

/* ---------------------- polling ---------------------- */

let timer = 0;
let lastRefresh = 0;

async function refresh() {
  lastRefresh = Date.now();
  const reply = await call("list_files");
  if (reply?.rows) applyPage(reply);
  else ok(reply);
}

async function poll() {
  clearTimeout(timer);
  const reply = await call("poll_state");
  if (reply?.ok === true) {
    const wasBusy = state.busy;
    applyPoll(reply);
    if (wasBusy && $("log").open) await fillLog();
    if (wasBusy && !state.busy) await refresh();
  }
  schedule();
}

function applyPoll(reply) {
  state.busy = reply.busy;
  state.fetching = reply.assets.fetch_active;
  if (reply.tasks.length > 0 && state.job) state.tasks = reply.tasks;
  if (state.job) state.summary = reply.convert_summary;
  state.assets = reply.assets;
  Object.assign(state.mapStatus, reply.map_status_new);
  Object.assign(state.details, reply.details_new);
  Object.assign(state.watched, reply.watched_new);
  state.reader = reply.details;
  if (reply.viewer_logs_new.length > 0) {
    const log = $("viewer-log");
    log.textContent = `${log.textContent}${reply.viewer_logs_new.join("\n")}\n`.slice(-MAX_LOG_CHARS);
  }
  const { count, bytes, note, folder } = reply.kept_maps;
  $("keep-maps-label").title = `${folder}\nTurning this off deletes nothing.`;
  setText($("keep-maps-info"), note || `For when Rust deletes them. ${count > 0 ? `${count === 1 ? "1 map" : `${count} maps`}, ${sizeText(bytes)}` : "About 60 MB for each map"}`);
  renderAssets();
  render();
  const shown = rowById(state.shown);
  if (shown && !state.busy && headerOf(shown)?.state === "found") void askPicture();
}

function schedule() {
  clearTimeout(timer);
  /* A hidden window needs no progress. The jobs go on. */
  if (!document.hidden) timer = setTimeout(poll, state.busy ? POLL_BUSY_MS : POLL_IDLE_MS);
}

/* ---------------------- closing ---------------------- */

const CLOSING = {
  job: ["A job is still running", "What is finished stays. Start the rest again later."],
  browser: ["The viewer in your browser will stop", "The demo there needs this window."],
};

window.__launcherCloseRequested = (reason) => {
  const [title, text] = CLOSING[reason] ?? CLOSING.job;
  $("closing-title").textContent = title;
  $("closing-text").textContent = text;
  if (!$("closing").open) $("closing").showModal();
};

window.__launcherShown = () => { void poll(); };

/* Somebody drags a demo file over the window, or drops one. The layer lies above an
   open dialog too. */
window.__launcherDrag = (over) => { $("drop").togglePopover(over); };
window.__launcherDropped = (reply) => { window.__launcherDrag(false); opened(reply); };

function openSettings() {
  closeMenu();
  if (!$("settings").open) $("settings").showModal();
}

/* The viewer asked for this dialog. */
window.__launcherSettings = openSettings;

/* ---------------------- start ---------------------- */

function showApp(setupDone) {
  $("setup").hidden = setupDone;
  $("app").hidden = !setupDone;
}

function bind() {
  $("error-close").addEventListener("click", clearError);
  for (const button of $$("[data-change]")) button.addEventListener("click", () => change(button.dataset.change));
  for (const button of $$("[data-clear]")) button.addEventListener("click", () => clearFolder(button.dataset.clear));
  for (const button of $$("[data-download-models]")) button.addEventListener("click", askDownload);
  $("download-yes").addEventListener("click", () => { $("download-ask").close(); void downloadModels(); });
  for (const button of $$("[data-close]")) button.addEventListener("click", () => button.closest("dialog").close());
  for (const dialog of $$("dialog")) {
    /* A press beside the dialog closes it. The dialog itself has no padding. */
    dialog.addEventListener("close", () => { if (dialog.contains($("error-banner"))) document.body.prepend($("error-banner")); });
    dialog.addEventListener("pointerdown", (event) => { if (event.target === dialog) dialog.close(); });
  }
  $("no-rust").addEventListener("click", () => { $("no-rust").dataset.chosen = "true"; renderFolders(); });
  $("setup-continue").addEventListener("click", async () => {
    if (takeFolders(await call("finish_setup"))) showApp(true);
  });
  $("settings-btn").addEventListener("click", openSettings);
  $("demo-path").addEventListener("click", openSettings);
  const openOutput = async () => { ok(await call("open_output")); };
  for (const id of ["open-output", "bar-open"]) $(id).addEventListener("click", openOutput);
  $("bar-choose").addEventListener("click", chooseToConvert);
  $("details-close").addEventListener("click", closeDetails);
  $("details").addEventListener("keydown", (event) => { if (event.key === "Escape" && !wide.matches) closeDetails(); });
  $("open-file").addEventListener("click", async () => { opened(await call("open_file")); });
  for (const [key, { label }] of Object.entries(SORTS)) $("sort").add(new Option(label, key));
  $("sort").addEventListener("change", (event) => { state.sort = { key: event.target.value, down: event.target.value !== "name" }; render(); });
  $("sort-direction").addEventListener("click", () => { state.sort.down = !state.sort.down; render(); });
  for (const tab of $$("[data-tab]")) tab.addEventListener("click", () => { state.tab = tab.dataset.tab; render(); });
  $("search").addEventListener("input", (event) => { state.search = event.target.value.trim(); render(); });
  $("search").addEventListener("keydown", (event) => {
    if (event.key === "Escape") clearSearch();
    else if (event.key === "ArrowDown") $("list").querySelector(".row")?.focus();
    else return;
    event.preventDefault();
  });
  const toConvert = () => { state.tab = "open"; chooseToConvert(); };
  const EMPTY = { search: clearSearch, convert: toConvert, all: () => { state.tab = "all"; render(); } };
  for (const button of $$("#empty [data-empty]")) if (EMPTY[button.dataset.empty]) button.addEventListener("click", EMPTY[button.dataset.empty]);
  document.addEventListener("keydown", (event) => {
    if (event.key === "F5") { if (!state.busy) void refresh(); }
    else if (event.ctrlKey && event.key === "f" && $$("dialog[open]").length === 0) $("search").select();
    else return;
    event.preventDefault();
  });
  $("bar-show").addEventListener("click", () => {
    const made = resultRow();
    /* A sharing copy or a trimmed demo is not the first file of its row. */
    const file = state.job === "sharing" ? made?.sharing?.name : state.job === "convert" ? made?.pack?.name : made?.demo;
    if (file) void showFile(file);
    else void openOutput();
  });
  $("bar-watch").addEventListener("click", () => watch(resultRow()));
  $("bar-done").addEventListener("click", () => { endJob(); render(); });
  $("bar-clear").addEventListener("click", () => { state.selected.clear(); render(); });
  $("bar-retry").addEventListener("click", () => {
    convert(state.rows.filter((row) => row.demo && taskOf(row)?.state === "failed"), state.job === "sharing" ? "replay" : "full");
  });
  $("convert-btn").addEventListener("click", () => convert(barState().work ?? []));
  $("stop-btn").addEventListener("click", async () => { ok(await call("stop_run")); await poll(); });
  $("select-all").addEventListener("click", () => {
    const rows = visibleRows();
    if (rows.some((row) => state.selected.has(row.id))) state.selected.clear();
    else for (const row of rows) state.selected.add(row.id);
    if (!state.busy) endJob();
    render();
  });
  $("menu-layer").addEventListener("pointerdown", (event) => { if (event.target === event.currentTarget) closeMenu(); });
  $("menu-layer").addEventListener("contextmenu", (event) => event.preventDefault());
  $("menu").addEventListener("keydown", menuKey);
  $("keep-maps").addEventListener("change", async (event) => { ok(await call("set_keep_maps", { keep: event.target.checked })); });
  for (const input of $$('input[name="viewer"]')) {
    input.addEventListener("change", async () => { ok(await call("set_viewer_in_browser", { on: input.value === "browser" })); renderPort(); });
  }
  $("viewer-port").addEventListener("input", renderPort);
  $("viewer-port").addEventListener("change", savePort);
  $("log-copy").addEventListener("click", copyLog);
  trimTimeline = createTrimTimeline({
    box: $("trim-timeline"),
    fields: { start: $("trim-start"), end: $("trim-end") },
    length: $("trim-length"),
    onChange: trimChanged,
  });
  $("trim-btn").addEventListener("click", startTrim);
  $("trim").addEventListener("keydown", (event) => { if (event.key === "Enter" && event.target.type === "text") startTrim(); });
  $("closing-yes").addEventListener("click", () => call("close_window"));
  document.addEventListener("visibilitychange", () => { if (document.hidden) clearTimeout(timer); else void poll(); });
  /* A demo that was recorded in the meantime shows up without a button. */
  window.addEventListener("focus", () => { if (state.ready && !state.busy && Date.now() - lastRefresh > REFRESH_MS) void refresh(); });
}

async function init() {
  bind();
  const reply = await call("get_initial_state");
  if (!ok(reply)) return;
  state.ready = true;
  lastRefresh = Date.now();
  $("keep-maps").checked = reply.keep_maps;
  document.querySelector(`input[name="viewer"][value="${reply.viewer_in_browser ? "browser" : "window"}"]`).checked = true;
  $("viewer-port").value = reply.viewer_port ?? "";
  $("project").textContent = `Rust Demo Preview ${reply.version ?? ""} on GitHub`;
  $("cli-note").hidden = reply.cli_found !== true;
  renderPort();
  showApp(reply.setup_done);
  applyPoll(reply);
  applyPage(reply);
  schedule();
}

init();
