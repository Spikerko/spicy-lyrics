/**
 * Marks a chunked letter group (see Emphasize.ts) with the Wrapped class while it takes
 * more than one row. CSS can't tell a group that wrapped from one that fits, and only a
 * wrapped one should scale from the line's edge: one that fits keeps the origin that holds
 * it against the syllables it's joined to.
 *
 * Only chunked groups are watched, a few per song at most, and the observer runs when their
 * size changes, not every frame. It's released whenever the lyrics are cleared.
 */

let observer: ResizeObserver | null = null;

function update(entries: ResizeObserverEntry[]): void {
  for (const { target } of entries) {
    const group = target as HTMLElement;
    // Each chunk is one row tall, so a group past one and a half of them has wrapped.
    const row = (group.firstElementChild as HTMLElement | null)?.offsetHeight ?? 0;
    group.classList.toggle("Wrapped", row > 0 && group.offsetHeight > row * 1.5);
  }
}

export function WatchWrap(group: HTMLElement): void {
  observer ??= new ResizeObserver(update);
  observer.observe(group);
}

export function ReleaseWrapWatch(): void {
  observer?.disconnect();
  observer = null;
}
