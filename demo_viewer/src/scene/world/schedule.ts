/** Things that are due after some way. The camera passes thousands of sites, and most of
 * them are far from anything that would change, so only those that are due cost time. */
export class Schedule<T> {
  /** What is due in each metre. */
  private readonly metres = new Map<number, T[]>();
  /** The first metre that has not been asked for. */
  private next = 0;

  /** `at` must lie at least one metre after the way of the last `due`. */
  add(item: T, at: number): void {
    if (at === Infinity) return;
    const metre = Math.floor(at), items = this.metres.get(metre);
    if (items) items.push(item);
    else this.metres.set(metre, [item]);
  }

  /** Take everything that is due up to this way, at most one metre too early. */
  due(way: number): T[] {
    const items: T[] = [];
    for (; this.next <= way; this.next++) {
      for (const item of this.metres.get(this.next) ?? []) items.push(item);
      this.metres.delete(this.next);
    }
    return items;
  }

  clear(): void { this.metres.clear(); }
}
