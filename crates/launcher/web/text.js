"use strict";

/* Texts and small pictures of the launcher page. Nothing here changes the page. */

const NUMBERS = new Intl.NumberFormat("en");
const numberText = (value) => NUMBERS.format(value);
const plural = (count, one, many = `${one}s`) => `${numberText(count)} ${count === 1 ? one : many}`;
const demos = (count) => plural(count, "demo");
const stem = (name) => name.replace(/\.(dem|rustpack)$/i, "");

/* File name of the map without its ending. The one of a generated map only repeats
   the size and the seed. */
function mapFileName(header) {
  const file = (header?.map_file ?? "").replace(/\.map$/i, "");
  return /^procedural/i.test(file) ? "" : file;
}

function sizeText(bytes) {
  if (bytes === null || bytes === undefined) return "";
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024, unit = 0;
  while (value >= 1000 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${value < 10 && unit > 0 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

/* What a conversion gives, and what it costs. */
const CONVERT_TEXT = "Converted demos open faster and are usually smaller. They have no voice chat. Your demos stay.";

/* What a row with converted files says about them, or null without one. */
function convertedState({ demo, demo_gone: gone, pack, sharing }) {
  const problem = pack?.problem ?? sharing?.problem;
  if (problem) return { kind: "bad", text: `The converted file is damaged${demo ? ". Convert again" : ""}`, title: problem };
  if (pack?.outdated) return { kind: "part", text: demo ? "Converted by another version. Convert again" : "Converted by another version" };
  if (pack?.incomplete) {
    const text = `Converted with an incomplete list of deaths${demo ? ". Convert again" : gone ? ". The .dem is only inside" : ""}`;
    return { kind: "part", text, title: `${text}.\nThis file lists only the first death of each player.` };
  }
  const size = (file) => [sizeText(file.bytes), dateText(file.mtime)].filter(Boolean).join(", ");
  if (pack) {
    const text = gone ? `Converted: ${sizeText(pack.bytes)}. The .dem is only inside` : `Converted: ${size(pack)}`;
    return { kind: "ok", text, title: "The replay and the original demo are inside. It can be turned back into the .dem file." };
  }
  if (sharing) return demo
    ? { kind: "part", text: `Sharing copy: ${size(sharing)}`, title: "The sharing copy has no original inside. Convert keeps both." }
    : { kind: "ok", text: `Sharing copy: ${size(sharing)}. No demo here`, title: "Replay only. It cannot be turned back into a .dem file." };
  return null;
}

/* Where somebody can go on in a demo, or null at its start and at its end. */
const EDGE = 30000;
const goOnTime = (place, length) => {
  const at = place?.go_on_ms ?? 0;
  return at >= EDGE && length && at <= length - EDGE ? at : null;
};

/* Title and text of a search without a result. `left` demos are not read yet. */
function nothingFound(search, { left = 0, paused = false }) {
  if (left === 0) return ["Nothing found", `No name, map, recorder, or team member here contains "${search}".`];
  const are = left === 1 ? "is" : "are";
  return ["Nothing found yet", paused
    ? `${demos(left)} ${are} not read. This goes on when no demo is open and no job runs.`
    : `${demos(left)} ${are} still being read.`];
}

/* An estimate has no more than two digits. */
function roughSize(bytes) {
  const megabytes = bytes / 1024 / 1024;
  if (megabytes >= 950) return `${(megabytes / 1024).toFixed(1)} GB`;
  const step = megabytes >= 100 ? 50 : 10;
  return `${Math.max(step, Math.round(megabytes / step) * step)} MB`;
}

const dateFormat = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const fullDateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "full", timeStyle: "short" });
const longDateFormat = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });

function dateText(seconds) {
  if (seconds === null || seconds === undefined) return "";
  const date = new Date(seconds * 1000);
  return (date.getFullYear() === new Date().getFullYear() ? dateFormat : longDateFormat).format(date);
}
const fullDateText = (seconds) => (seconds ? fullDateFormat.format(new Date(seconds * 1000)) : "");

function clockText(ms) {
  const seconds = Math.floor(ms / 1000), hours = Math.floor(seconds / 3600);
  const two = (value) => String(value).padStart(2, "0");
  const minutes = Math.floor(seconds / 60) % 60;
  return hours > 0 ? `${hours}:${two(minutes)}:${two(seconds % 60)}` : `${minutes}:${two(seconds % 60)}`;
}

/* Time left in words that do not jump with every poll. */
function leftText(seconds) {
  if (seconds === null) return "";
  if (seconds < 8) return "a few seconds left";
  if (seconds < 55) return `about ${Math.ceil(seconds / 10) * 10} seconds left`;
  return `about ${plural(Math.max(1, Math.round(seconds / 60)), "minute")} left`;
}

/* Size of converted demos before they exist. The demos that are converted already
   give the ratio, else the usual one: a half, with the map inside. */
function estimateBytes(bytes, known) {
  const before = known.reduce((sum, one) => sum + one.before, 0), after = known.reduce((sum, one) => sum + one.after, 0);
  return bytes * (before > 0 ? after / before : 0.5);
}

/* ---------------------- explosions over time ---------------------- */

const explosivesOf = (details) => {
  const all = details?.events?.explosives;
  return all ? all.rockets + all.c4 + all.satchels + all.other : null;
};

/* The timeline in `count` bars. A short demo keeps its own steps. */
function toBars(timeline, count) {
  const bars = Math.min(count, timeline.length);
  const values = new Array(bars).fill(0);
  timeline.forEach((value, index) => { values[Math.min(bars - 1, Math.floor((index * bars) / timeline.length))] += value; });
  return values;
}

/* SVG path of the bars, which stand on the bottom edge. */
function barsPath(values, height, top, power) {
  return values.map((value, index) => {
    if (value === 0 || top === 0) return "";
    const bar = Math.max(1, Math.min(1, value / top) ** power * height);
    return `M${index + 0.1} ${height}V${(height - bar).toFixed(2)}H${index + 0.9}V${height}Z`;
  }).join("");
}

const SVG = "http://www.w3.org/2000/svg";

/* Draw bars into an <svg>. `top` is the value of a full bar, without one the largest
   of this timeline. A `power` below 1 keeps small raids visible beside large ones. */
function drawBars(svg, timeline, count, { top = 0, power = 1 } = {}) {
  const values = toBars(timeline, count), height = 24;
  let path = svg.querySelector("path");
  if (!path) svg.append(path = document.createElementNS(SVG, "path"));
  svg.setAttribute("viewBox", `0 0 ${values.length} ${height}`);
  svg.setAttribute("preserveAspectRatio", "none");
  path.setAttribute("d", barsPath(values, height, top || Math.max(...values), power));
}

/* Times below a timeline: the start, the end, and round minutes between them. */
function timeMarks(duration) {
  const minutes = duration / 60000;
  const step = [1, 2, 5, 10, 15].find((one) => minutes / one <= 5) ?? 15;
  const marks = [];
  for (let at = step; at < minutes - step * 0.4; at += step) marks.push(at * 60000);
  return [0, ...marks, duration];
}

/* What the explosions of a demo are, in words. */
function explosivesText({ rockets, c4, satchels, other }) {
  const parts = [];
  if (rockets > 0) parts.push(plural(rockets, "rocket"));
  if (c4 > 0) parts.push(`${numberText(c4)} C4`);
  if (satchels > 0) parts.push(plural(satchels, "satchel"));
  if (other > 0) parts.push(`${numberText(other)} other`);
  return parts.length > 0 ? parts.join(", ") : "No explosives";
}
