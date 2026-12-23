import { expect, test } from "bun:test";
import { WatchMiddleClickScroll } from "../src/utils/Scrolling/MiddleClickScroll.ts";

function setup(inside = true) {
  const view = new EventTarget();
  const watch = WatchMiddleClickScroll({ contains: () => inside }, view);
  const send = (type: string, props: Record<string, unknown> = {}) =>
    view.dispatchEvent(
      Object.assign(new Event(type), { button: 0, clientX: 0, clientY: 0 }, props)
    );
  return { watch, send };
}

test("a middle click keeps scrolling until the next click lets go", () => {
  const { watch, send } = setup();
  send("pointerdown", { button: 1 });
  send("pointerup", { button: 1 });
  send("pointermove", { clientY: 100 });
  expect(watch.isScrolling()).toBe(true);
  // The stopping click's press is swallowed by the browser.
  send("pointerup");
  expect(watch.isScrolling()).toBe(false);
});

test("holding and dragging ends on release", () => {
  const { watch, send } = setup();
  send("pointerdown", { button: 1 });
  send("pointermove", { clientY: 100 });
  expect(watch.isScrolling()).toBe(true);
  send("pointerup", { button: 1 });
  expect(watch.isScrolling()).toBe(false);
});

test("a short diagonal wobble is still a click", () => {
  const { watch, send } = setup();
  send("pointerdown", { button: 1 });
  send("pointermove", { clientX: 11, clientY: 11 });
  send("pointerup", { button: 1 });
  expect(watch.isScrolling()).toBe(true);
});

test("without autoscroll the auxclick cancels it", () => {
  const { watch, send } = setup();
  send("pointerdown", { button: 1 });
  send("pointerup", { button: 1 });
  send("auxclick", { button: 1 });
  expect(watch.isScrolling()).toBe(false);
});

test("a key release and losing the window end it", () => {
  for (const [type, props] of [
    ["keyup", {}],
    ["blur", {}],
  ] as const) {
    const { watch, send } = setup();
    send("pointerdown", { button: 1 });
    send("pointerup", { button: 1 });
    send(type, props);
    expect(watch.isScrolling()).toBe(false);
  }
});

test("left clicks and middle clicks elsewhere don't start it", () => {
  const left = setup();
  left.send("pointerdown");
  expect(left.watch.isScrolling()).toBe(false);
  const outside = setup(false);
  outside.send("pointerdown", { button: 1 });
  expect(outside.watch.isScrolling()).toBe(false);
});
