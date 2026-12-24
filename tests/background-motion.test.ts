import { expect, test } from "bun:test";
import { DRIFT_RATE, MotionClock } from "../src/components/DynamicBG/BackgroundMotion.ts";

const run = (clock: MotionClock, seconds: number, input: { playing: boolean; reducedMotion?: boolean }) => {
  for (let i = 0; i < seconds * 60; i++) {
    clock.step({ dt: 1 / 60, position: 0, reducedMotion: false, calm: false, track: null, ...input });
  }
};

test("the background flows while playing and comes to a full stop when paused", () => {
  const clock = new MotionClock();
  run(clock, 5, { playing: true });
  expect(clock.rate).toBeGreaterThan(1);

  const pausedAt = clock.time;
  run(clock, 3, { playing: false });
  // It eases out rather than stopping dead.
  expect(clock.time).toBeGreaterThan(pausedAt + 0.5);
  run(clock, 2, { playing: false });
  expect(clock.rate).toBeLessThan(0.01);
});

test("reduced motion keeps the slow drift while playing, and still stops when paused", () => {
  const clock = new MotionClock();
  run(clock, 5, { playing: true, reducedMotion: true });
  expect(clock.rate).toBeCloseTo(DRIFT_RATE, 3);
  run(clock, 5, { playing: false, reducedMotion: true });
  expect(clock.rate).toBeLessThan(0.01);
});
