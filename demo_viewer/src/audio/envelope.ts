/** Seconds of one step of the course of a recording. */
const STEP = 0.02;
/** Only each such sample is looked at, which is enough for the loudness. */
const SKIP = 4;
/** A rest this much below the loudest part of the recording is silence: 60 decibels. */
const NOTHING = 0.001;

/** For each step of a recording, the loudest part from there to the end. */
const courses = new WeakMap<object, Float32Array>();

/** The loudest sample from each step to the end, between 0 and 1 of the whole. */
export function courseOf(channels: readonly Float32Array[], rate: number): Float32Array {
  const step = Math.max(1, Math.round(STEP * rate)), length = channels[0]?.length ?? 0;
  const course = new Float32Array(Math.ceil(length / step));
  let most = 0;
  for (let k = course.length - 1; k >= 0; k--) {
    const end = Math.min(length, (k + 1) * step);
    for (const samples of channels) for (let i = k * step; i < end; i += SKIP) most = Math.max(most, Math.abs(samples[i]));
    course[k] = most;
  }
  if (most > 0) for (let k = 0; k < course.length; k++) course[k] = course[k] < most * NOTHING ? 0 : course[k] / most;
  return course;
}

export function measure(buffer: AudioBuffer): void {
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, k) => buffer.getChannelData(k));
  courses.set(buffer, courseOf(channels, buffer.sampleRate));
}

/** How loud the rest of a recording gets after `seconds`, as a share of its loudest part.
 * It is 0 when only silence is left, and 1 for a recording that nobody measured. */
export function restOf(buffer: object, seconds: number): number {
  const course = courses.get(buffer);
  return course ? course[Math.max(0, Math.floor(seconds / STEP))] ?? 0 : 1;
}

/** Both sides of a recording as one. A sound at a place is one point, so this is what is
 * heard of it, and it needs half of the memory. */
export function fold(buffer: AudioBuffer): AudioBuffer {
  if (buffer.numberOfChannels !== 2) return buffer;
  const left = buffer.getChannelData(0), right = buffer.getChannelData(1);
  const one = new AudioBuffer({ length: buffer.length, numberOfChannels: 1, sampleRate: buffer.sampleRate }), out = one.getChannelData(0);
  for (let i = 0; i < out.length; i++) out[i] = (left[i] + right[i]) / 2;
  return one;
}
