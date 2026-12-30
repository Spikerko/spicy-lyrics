import { afterAll, beforeAll, expect, mock, test } from "bun:test";

const URI = "spotify:track:clock";
const DURATION = 200_000;
const POLL_MS = 16;
let contentType = "track";
let offset = 0;

mock.module("../src/components/Global/SpotifyPlayer.ts", () => ({
  SpotifyPlayer: {
    IsPlaying: true,
    GetUri: () => URI,
    GetId: () => "clock",
    GetDuration: () => DURATION,
    GetContentType: () => contentType,
  },
}));
mock.module("../src/utils/songOffsets.ts", () => ({ lyricsOffsetMs: () => offset }));
mock.module("../src/utils/Logger.ts", () => ({
  default: class {
    warn() {}
    info() {}
    debug() {}
    error() {}
  },
}));

const real = {
  now: Date.now,
  setTimeout: globalThis.setTimeout,
  Spicetify: (globalThis as any).Spicetify,
};
let now = 1_000_000;
let poll: (() => void) | null = null;
// What getPositionState answers, and the player state seeks replace.
let audio: () => number = () => 0;
const player = {
  _state: { positionAsOfTimestamp: 0, timestamp: now },
  _contextPlayer: { getPositionState: async () => ({ position: audio() }) },
};

beforeAll(() => {
  Date.now = () => now;
  globalThis.setTimeout = ((callback: () => void) => {
    poll = callback;
    return 0;
  }) as unknown as typeof setTimeout;
  (globalThis as any).Spicetify = {
    Platform: { PlaybackAPI: { _isLocal: true }, PlayerAPI: player },
    Player: { isPlaying: () => true, getProgress: () => -1 },
  };
});
afterAll(() => {
  Date.now = real.now;
  globalThis.setTimeout = real.setTimeout;
  (globalThis as any).Spicetify = real.Spicetify;
});

const { default: GetProgress, requestPositionSync } = await import("../src/utils/Gets/GetProgress.ts");

// Polls for `ms`, reading the clock after every poll as a frame would.
async function run(ms: number): Promise<number> {
  let progress = 0;
  for (const end = now + ms; now < end; ) {
    now += POLL_MS;
    const callback = poll ?? requestPositionSync;
    poll = null;
    callback();
    await new Promise((resolve) => setImmediate(resolve));
    progress = GetProgress();
  }
  return progress;
}

// Moves the player state to `position`, as a seek or a repeat does.
const seekState = (position: number) => {
  player._state = { positionAsOfTimestamp: position, timestamp: now };
};
const playingFrom = (position: number) => {
  const from = now;
  return () => position + (now - from);
};
// The lead GetProgress adds to every position.
const LEAD = 100;

test.each([
  ["a seek back", 60_000, 10_000],
  ["a seek ahead", 60_000, 120_000],
  ["a repeat", 199_000, 0],
])("a stall right after %s follows the new position", async (_name, from, to) => {
  seekState(from);
  audio = playingFrom(from);
  await run(1000);

  // The audio side goes on reporting the old position for a few polls, then stops.
  seekState(to);
  const soughtAt = now;
  await run(80);
  const stuck = audio();
  audio = () => stuck;
  const progress = await run(1000);

  expect(Math.abs(progress - LEAD - (to + (now - soughtAt)))).toBeLessThan(50);
});

test("a stall in steady playback keeps to the audio, not the state's own offset", async () => {
  // On local files the state can sit about a second ahead of the audio.
  seekState(31_100);
  audio = playingFrom(30_000);
  await run(1000);
  const stuck = audio();
  const stuckAt = now;
  audio = () => stuck;
  const progress = await run(1000);

  expect(Math.abs(progress - LEAD - (stuck + (now - stuckAt)))).toBeLessThan(50);
});

test.each([
  ["an episode follows the synced clock and the lyrics offset", "episode", true],
  ["an ad keeps the player's own position", "ad", false],
])("%s", async (_name, type, synced) => {
  contentType = type;
  offset = 500;
  try {
    seekState(30_000);
    audio = playingFrom(30_000);
    const progress = await run(1000);

    if (synced) expect(Math.abs(progress - LEAD + offset - audio())).toBeLessThan(50);
    else expect(progress).toBe(-1);
  } finally {
    contentType = "track";
    offset = 0;
  }
});
