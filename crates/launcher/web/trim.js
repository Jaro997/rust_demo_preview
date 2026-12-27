"use strict";

/* The trim timeline of the launcher page. All times are whole milliseconds.
   The first part is plain arithmetic and text, so the tests can load it. */

const TrimLogic = (() => {
  const SECOND = 1000;
  const MINUTE = 60 * SECOND;

  /* Shortest part that can stay. */
  const shortest = (duration) => Math.min(SECOND, duration);
  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

  /* Milliseconds of a typed time: 12:30, 1:02:30, 12 or 12.5 (minutes), 90s.
     Empty is null, any other text is NaN. */
  function parse(text) {
    const value = text.trim().toLowerCase().replaceAll(",", ".");
    if (value === "") return null;
    let match = /^(\d+(?:\.\d+)?)\s*(s|sec|m|min)?$/.exec(value);
    if (match) return Math.round(Number(match[1]) * (match[2]?.startsWith("s") ? SECOND : MINUTE));
    match = /^(?:(\d+):(?=\d+:))?(\d+):([0-5]?\d(?:\.\d+)?)$/.exec(value);
    if (!match) return NaN;
    const [, hours, minutes, seconds] = match;
    if (hours !== undefined && Number(minutes) > 59) return NaN;
    return Math.round((Number(hours ?? 0) * 3600 + Number(minutes) * 60 + Number(seconds)) * SECOND);
  }

  /* m:ss or h:mm:ss, with a fraction only when there is one. */
  function format(ms) {
    const two = (value) => String(value).padStart(2, "0");
    const seconds = Math.floor(ms / SECOND), hours = Math.floor(seconds / 3600);
    const minutes = Math.floor(seconds / 60) % 60;
    const fraction = ms % SECOND ? `.${String(ms % SECOND).padStart(3, "0").replace(/0+$/, "")}` : "";
    const rest = `${two(seconds % 60)}${fraction}`;
    return hours > 0 ? `${hours}:${two(minutes)}:${rest}` : `${minutes}:${rest}`;
  }

  /* The end of a demo is shown in whole seconds. */
  const endText = (ms, duration) => format(ms === duration ? ms - (ms % SECOND) : ms);

  /* The part that both fields describe, or why they describe none. An empty
     field is that end of the demo, and a time past the end is the end. */
  function typed(startText, endTextValue, duration) {
    const from = parse(startText), to = parse(endTextValue);
    if (Number.isNaN(from) || Number.isNaN(to)) return { error: "Write a time such as 12:30, 1:02:30, 12 (minutes) or 90s (seconds)." };
    const start = from ?? 0;
    /* The shown end is rounded down; typing it means the end. */
    const end = to === null || to >= duration - (duration % SECOND) ? duration : to;
    if (start >= duration) return { error: `"From" is past the end. This demo is ${endText(duration, duration)} long.` };
    if (start >= end) return { error: '"From" must be before "To".' };
    return { start, end };
  }

  /* Move one edge. It stops before the other one. */
  function moveEdge(part, edge, value, duration) {
    const gap = shortest(duration);
    return edge === "start"
      ? { start: clamp(value, 0, part.end - gap), end: part.end }
      : { start: part.start, end: clamp(value, part.start + gap, duration) };
  }

  /* Move the whole part. Its length stays, except at the end of a demo: there
     the start stays a whole second and the part reaches the end. */
  function movePart(part, start, duration) {
    let length = part.end - part.start;
    /* A part up to the end has the fraction of the demo in it. It stays there. */
    if (part.end === duration && part.start % SECOND === 0) length -= length % SECOND;
    const last = duration - length, lastSecond = last - (last % SECOND);
    if (start >= lastSecond) return { start: lastSecond, end: duration };
    const from = Math.max(0, start);
    return { start: from, end: from + length };
  }

  /* A dragged time: whole seconds, and the exact end of the demo. */
  function snap(ms, duration) {
    const value = Math.round(ms / SECOND) * SECOND;
    return value >= duration - (duration % SECOND) || ms >= duration ? duration : Math.max(0, value);
  }

  /* Change of a time for one key, or null for a key without a meaning here. */
  function keyStep(key, shift) {
    const small = shift ? MINUTE : SECOND;
    const steps = { ArrowLeft: -small, ArrowDown: -small, ArrowRight: small, ArrowUp: small, PageDown: -MINUTE, PageUp: MINUTE, Home: -Infinity, End: Infinity };
    return steps[key] ?? null;
  }

  /* [labelled step, small step] in seconds. */
  const SCALES = [[1, 1], [2, 1], [5, 1], [10, 5], [15, 5], [30, 10], [60, 10], [120, 60], [300, 60], [600, 120], [900, 300], [1800, 600]];

  /* The finest scale whose labels have `room` pixels each. */
  function ticks(duration, width, room = 52) {
    const [major, minor] = SCALES.find(([step]) => (step * SECOND * width) / duration >= room) ?? SCALES.at(-1);
    const marks = [];
    for (let at = 0; at <= duration; at += minor * SECOND) marks.push({ at, major: at % (major * SECOND) === 0 });
    return marks;
  }

  return { parse, format, endText, typed, moveEdge, movePart, snap, keyStep, ticks };
})();

/* ---------------------- the control ---------------------- */

/* Timeline and the two time fields. `onChange(error)` runs after every change;
   the error is empty when the part is valid. */
function createTrimTimeline({ box, fields, length, onChange }) {
  const part = (selector) => box.querySelector(selector);
  const track = part(".tl-track"), selection = part(".tl-range"), labels = part(".tl-labels"), marks = part(".tl-ticks");
  const handles = { start: part('[data-edge="start"]'), end: part('[data-edge="end"]') };
  let duration = 0;
  let value = { start: 0, end: 0 };
  let drag = null;

  const percent = (ms) => `${(ms / duration) * 100}%`;
  const whole = () => value.start === 0 && value.end === duration;

  function describe(element, low, high, now, text) {
    element.setAttribute("aria-valuemin", String(low / 1000));
    element.setAttribute("aria-valuemax", String(high / 1000));
    element.setAttribute("aria-valuenow", String(now / 1000));
    element.setAttribute("aria-valuetext", text);
  }

  function draw() {
    handles.start.style.left = percent(value.start);
    handles.end.style.left = percent(value.end);
    selection.style.left = percent(value.start);
    selection.style.width = percent(value.end - value.start);
    const from = TrimLogic.format(value.start), to = TrimLogic.endText(value.end, duration);
    describe(handles.start, 0, value.end, value.start, from);
    describe(handles.end, value.start, duration, value.end, to);
    describe(selection, 0, duration - (value.end - value.start), value.start, `${from} to ${to}`);
    const kept = value.end - value.start;
    length.textContent = TrimLogic.format(kept - (kept % 1000));
  }

  /* `keep` leaves the text that somebody types as it is. */
  function set(next, keep = false) {
    value = next;
    draw();
    if (!keep) {
      fields.start.value = TrimLogic.format(value.start);
      fields.end.value = TrimLogic.endText(value.end, duration);
    }
    for (const field of Object.values(fields)) field.removeAttribute("aria-invalid");
    onChange("");
  }

  function drawScale() {
    const width = track.clientWidth;
    if (!duration || !width) return;
    const ticks = TrimLogic.ticks(duration, width);
    marks.replaceChildren(...ticks.map((tick) => {
      const mark = document.createElement("i");
      if (tick.major) mark.className = "major";
      mark.style.left = percent(tick.at);
      return mark;
    }));
    labels.replaceChildren(...ticks.filter((tick) => tick.major).map((tick) => {
      const label = document.createElement("span");
      label.textContent = TrimLogic.format(tick.at);
      label.style.left = percent(tick.at);
      return label;
    }));
  }

  /* Read both fields. Returns the part, or null after telling why there is none. */
  function commit(reformat = true) {
    const result = TrimLogic.typed(fields.start.value, fields.end.value, duration);
    if (result.error) {
      for (const field of Object.values(fields)) field.setAttribute("aria-invalid", "true");
      onChange(result.error);
      return null;
    }
    set(result, !reformat);
    return result;
  }

  for (const field of Object.values(fields)) {
    /* The handles follow while the time is typed; a half-written one waits. */
    field.addEventListener("input", () => {
      const result = TrimLogic.typed(fields.start.value, fields.end.value, duration);
      if (!result.error) set(result, true);
    });
    field.addEventListener("change", () => commit());
  }

  const timeAt = (clientX) => {
    const bounds = track.getBoundingClientRect();
    return ((clientX - bounds.left) / bounds.width) * duration;
  };

  function dragTo(clientX) {
    if (drag.edge === "range") set(TrimLogic.movePart(drag.from, TrimLogic.snap(drag.from.start + timeAt(clientX) - drag.at, duration), duration));
    else set(TrimLogic.moveEdge(value, drag.edge, TrimLogic.snap(timeAt(clientX) - drag.offset, duration), duration));
  }

  track.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !duration) return;
    event.preventDefault();
    const at = timeAt(event.clientX);
    let edge = event.target.dataset.edge;
    let offset = 0;
    if (edge) offset = at - value[edge];
    else if (event.target === selection && !whole()) edge = "range";
    /* A press beside the part brings the nearer edge there. */
    else edge = Math.abs(at - value.start) <= Math.abs(at - value.end) ? "start" : "end";
    drag = { edge, offset, at, from: value };
    (edge === "range" ? selection : handles[edge]).focus({ preventScroll: true });
    track.setPointerCapture(event.pointerId);
    box.classList.add("dragging");
    if (edge !== "range" && !event.target.dataset.edge) dragTo(event.clientX);
  });
  track.addEventListener("pointermove", (event) => { if (drag) dragTo(event.clientX); });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
    track.addEventListener(type, () => { drag = null; box.classList.remove("dragging"); });
  }

  for (const element of [handles.start, handles.end, selection]) {
    element.addEventListener("keydown", (event) => {
      const step = TrimLogic.keyStep(event.key, event.shiftKey);
      if (step === null || !duration) return;
      event.preventDefault();
      const edge = element.dataset.edge;
      set(edge ? TrimLogic.moveEdge(value, edge, value[edge] + step, duration)
        : TrimLogic.movePart(value, value.start + step, duration));
    });
  }

  new ResizeObserver(drawScale).observe(track);

  return {
    /* Show a demo of this length with everything selected. */
    open(ms) {
      duration = ms;
      drag = null;
      drawScale();
      set({ start: 0, end: ms });
    },
    commit,
    whole,
    get duration() { return duration; },
  };
}
