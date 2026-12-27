/** Numbers of a draw: first particle, number of particles, look, and the area of large
 * smoke, or zero. */
export const RANGE = 4;

/** Places in the order at which the small picture can count the smoke that follows. */
export const PLACES = 4;
/** A draw that is behind all large smoke, and one that is in front of all of it. */
export const BEHIND = -2, IN_FRONT = -1;

/** All large smoke becomes one picture, but sharp things are behind some of it and in
 * front of the rest. The small picture counts what lies in front of up to four places in
 * the order. This gives each sharp draw its place, or says that it needs none. Large
 * smoke gets the number of places before it. Returns how many places there are. */
export function placesOf(ranges: readonly number[], out: number[]): number {
  const draws = ranges.length / RANGE, area = (i: number): number => ranges[i * RANGE + 3];
  let last = -1, first = -1;
  for (let i = 0; i < draws; i++) if (area(i) > 0) {
    if (first < 0) first = i;
    last = i;
  }
  // Smoke between two neighbouring groups of sharp draws. With too many groups, those
  // with the least smoke between them share a place.
  const gaps: number[] = [];
  for (let i = first + 1, open = false; i < last; i++) {
    if (area(i) > 0) {
      if (gaps.length) gaps[gaps.length - 1] += area(i);
      open = false;
    } else if (!open) {
      gaps.push(0);
      open = true;
    }
  }
  const kept = gaps.length > PLACES ? gaps.slice(0, -1).sort((a, b) => b - a)[PLACES - 2] : -1;
  let place = -1, group = -1, open = false, starts = true, more = PLACES;
  for (let i = 0; i < draws; i++) {
    if (area(i) > 0) {
      out[i] = place + 1;
      open = false;
    } else if (i < first || i > last || first < 0) out[i] = i < first ? BEHIND : IN_FRONT;
    else {
      if (!open) {
        if (starts && more > 0) {
          place++;
          more--;
        }
        starts = gaps[++group] >= kept;
        open = true;
      }
      out[i] = place;
    }
  }
  return place + 1;
}
