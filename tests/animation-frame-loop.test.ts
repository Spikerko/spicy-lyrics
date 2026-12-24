import { expect, test } from "bun:test";

const queue: ((timestamp: number) => void)[] = [];
Object.assign(globalThis, {
  window: globalThis,
  Spicetify: { LocalStorage: { get: () => null, set: () => {} } },
  requestAnimationFrame: (callback: (timestamp: number) => void) => queue.push(callback),
});

// Runs whatever frames are queued, `count` times over, 100 ms apart.
let now = 0;
const frames = (count: number) => {
  for (let i = 0; i < count; i++) for (const callback of queue.splice(0)) callback((now += 100));
};

test("the loop stops asking for frames while nothing has work, and picks up again", async () => {
  const { onAnimationFrame, requestCappedFrame } = await import("../src/utils/AnimationFrameLoop.ts");
  let busy = false;
  let calls = 0;
  onAnimationFrame(() => calls++, () => busy);

  frames(3);
  expect(queue.length).toBe(0);

  busy = true;
  await Bun.sleep(150);
  frames(3);
  expect(queue.length).toBe(1);
  expect(calls).toBeGreaterThanOrEqual(3);

  busy = false;
  frames(2);
  expect(queue.length).toBe(0);

  // A one-shot request wakes it at once, without waiting for the idle check.
  let fired = false;
  requestCappedFrame(() => (fired = true));
  expect(queue.length).toBe(1);
  frames(2);
  expect(fired).toBe(true);
  expect(queue.length).toBe(0);
});

test("keepAwake keeps the frames coming with nothing to draw, then lets the loop sleep", async () => {
  const { keepAwake } = await import("../src/utils/AnimationFrameLoop.ts");
  frames(2);
  expect(queue.length).toBe(0);

  keepAwake(60);
  frames(3);
  expect(queue.length).toBe(1);

  await Bun.sleep(80);
  frames(2);
  expect(queue.length).toBe(0);
});
