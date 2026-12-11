// Keeps the main view's scroll position across a visit to the lyrics page.
//
// Spotify saves the outgoing page's scroll position while it renders the new
// route, which can be a few hundred milliseconds after the history change. The
// lyrics page mounts straight away and hides the main view's content, so by the
// time Spotify reads the position the scroller has collapsed to 0, and going
// back lands at the top. This saves the position before the page mounts and
// puts it back when back/forward returns to that same history entry.

const MAX_SAVED = 50;
// How long the position is held after the content last changed.
const SETTLE_MS = 400;
const GIVE_UP_MS = 3000;

// Keyed by the history entry's key, so a later visit to the same page from
// somewhere else doesn't inherit this position.
const saved = new Map<string, number>();

let cancelPending: (() => void) | null = null;

interface HistoryLocation {
  pathname: string;
  key?: string;
}

/** Call before the lyrics page mounts over `location`'s content. */
export function SaveMainViewScroll(
  location: HistoryLocation | null,
  scroller: HTMLElement | null
) {
  if (!location?.key || !scroller) return;
  const top = scroller.scrollTop;
  saved.delete(location.key);
  if (top <= 0) return;
  saved.set(location.key, top);
  if (saved.size > MAX_SAVED) saved.delete(saved.keys().next().value as string);
}

/** Stops a restore still waiting for content, e.g. when the user navigates again. */
export function CancelMainViewScrollRestore() {
  cancelPending?.();
  cancelPending = null;
}

/**
 * Call after the lyrics page is gone. Restores `location`'s saved position if
 * this navigation was a back/forward to it.
 *
 * The position is written from a MutationObserver callback, which runs after
 * Spotify's commit (and the layout effect that resets the scroller to 0) but
 * before the browser paints. So the first frame of the returning page is
 * already in place, instead of drawing at the top and jumping. Parts of the
 * page keep loading for a moment and can resize what sits above the rows, so
 * the position is held until the content has been still for SETTLE_MS.
 */
export function RestoreMainViewScroll(location: HistoryLocation, scroller: HTMLElement | null) {
  CancelMainViewScrollRestore();
  if (!scroller || !location.key || Spicetify.Platform?.History?.action !== "POP") return;
  const top = saved.get(location.key);
  if (top === undefined) return;

  let settleTimer: ReturnType<typeof setTimeout> | undefined;

  const stop = () => {
    observer.disconnect();
    clearTimeout(settleTimer);
    clearTimeout(giveUpTimer);
    document.removeEventListener("visibilitychange", onVisibility);
    scroller.removeEventListener("wheel", stop);
    scroller.removeEventListener("pointerdown", stop);
    window.removeEventListener("keydown", stop, true);
    if (cancelPending === stop) cancelPending = null;
  };

  const apply = (initial = false) => {
    if (!scroller.isConnected) return stop();
    // Not tall enough yet: writing now would clamp short of the target.
    if (scroller.scrollHeight < top + scroller.clientHeight) return;
    if (Math.abs(scroller.scrollTop - top) >= 1) scroller.scrollTop = top;
    // The first write doesn't start the settle: Spotify may still be about to render
    // the page, which the observer then catches. If nothing changes, GIVE_UP_MS ends it.
    if (initial) return;
    clearTimeout(settleTimer);
    settleTimer = setTimeout(stop, SETTLE_MS);
  };

  const observer = new MutationObserver(() => apply());
  observer.observe(scroller, { childList: true, subtree: true, attributes: true });

  // Any scrolling, clicking or key press from the user ends the hold.
  scroller.addEventListener("wheel", stop, { passive: true });
  scroller.addEventListener("pointerdown", stop);
  window.addEventListener("keydown", stop, true);
  // A hidden window renders nothing, so Spotify's rows don't load and the
  // content can't grow; the time limit only runs while the window is visible.
  let giveUpTimer: ReturnType<typeof setTimeout> | undefined;
  const onVisibility = () => {
    clearTimeout(giveUpTimer);
    if (document.visibilityState === "visible") giveUpTimer = setTimeout(stop, GIVE_UP_MS);
  };
  document.addEventListener("visibilitychange", onVisibility);
  onVisibility();

  cancelPending = stop;
  // The page may already be in place, with no change left for the observer to see.
  apply(true);
}
