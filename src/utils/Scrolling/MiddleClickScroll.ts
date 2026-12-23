// Chromium's middle-click autoscroll moves a list without any wheel or touch event, so the
// only sign of this kind of hand scroll is the presses that start and end it.

/** How far, along either axis, the held button travels for letting go to end the scroll. */
const DRAG_PX = 15;

type Press = Event & { button: number; clientX: number; clientY: number };

export function WatchMiddleClickScroll(
  scroller: { contains(node: any): boolean },
  view: EventTarget
) {
  let scrolling = false;
  // Where the middle button went down, for as long as it's held.
  let held: { x: number; y: number; dragged: boolean } | null = null;

  const stop = () => {
    scrolling = false;
    held = null;
  };

  const listeners: Record<string, (event: Press) => void> = {
    pointerdown: (event) => {
      stop();
      if (event.button !== 1 || !scroller.contains(event.target)) return;
      scrolling = true;
      held = { x: event.clientX, y: event.clientY, dragged: false };
    },
    pointermove: (event) => {
      if (!held) return;
      const travel = Math.max(Math.abs(event.clientX - held.x), Math.abs(event.clientY - held.y));
      if (travel > DRAG_PX) {
        held.dragged = true;
      }
    },
    // A click in place leaves the list scrolling. A drag ends on release. The click that
    // later stops it reaches the page as a release with no press.
    pointerup: (event) => {
      if (held && !held.dragged && event.button === 1) held = null;
      else stop();
    },
    // Only sent where no scroll started, which is every platform without autoscroll.
    auxclick: (event) => {
      if (event.button === 1) stop();
    },
    pointercancel: stop,
    // Any key stops the scroll, and only its release reaches the page.
    keyup: stop,
  };

  for (const [type, listener] of Object.entries(listeners)) {
    view.addEventListener(type, listener as EventListener, true);
  }
  // Not captured: that would also catch every element losing focus.
  view.addEventListener("blur", stop);

  return {
    isScrolling: () => scrolling,
    destroy() {
      stop();
      for (const [type, listener] of Object.entries(listeners)) {
        view.removeEventListener(type, listener as EventListener, true);
      }
      view.removeEventListener("blur", stop);
    },
  };
}
