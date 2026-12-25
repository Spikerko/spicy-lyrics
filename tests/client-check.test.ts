import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import type * as ClientCheck from "../src/utils/ClientCheck/index.ts";

const MINUTE = 60_000;
const KEY = "SpicyLyrics_cv_unfinished";
const FIRST = "spotify:track:first";
const SECOND = "spotify:track:second";
const enum Op {
  Token = 3,
  Error = 4,
  Hold = 5,
}

// The widgets the current page has loaded, and what the page is told about each.
type FakePane = { send: (op: Op, data?: unknown) => void };
let panes: FakePane[] = [];
let session: string | null = "session";

mock.module("../src/utils/ClientCheck/pane.ts", () => ({
  PaneOp: { Start: 2, Token: 3, Error: 4, Hold: 5, Release: 6, Lapse: 7, Unsupported: 8, Rendered: 9 },
  paneSize: () => ({ width: 300, height: 65 }),
  Pane: class {
    element = { isConnected: true };
    compact = false;
    constructor(_config: unknown, handler: (op: Op, data: unknown) => void) {
      panes.push({ send: (op, data) => handler(op, data) });
    }
    home() {}
    show() {}
    restart() {}
    setCompact() {}
    keepVisible() {}
    destroy() {}
  },
}));
mock.module("../src/components/Global/Global.ts", () => ({ default: { Event: { evoke() {} } } }));
mock.module("../src/components/Pages/PageView.ts", () => ({ PageContainer: undefined }));
mock.module("../src/utils/SessionManager/index.ts", () => ({ sessionManager: { ensureSession: async () => {} } }));
mock.module("../src/utils/SessionManager/state.ts", () => ({ getTk: () => session }));
mock.module("../src/utils/API/Query.ts", () => ({ Query: async () => [] }));
mock.module("../src/utils/API/EdgeService.ts", () => ({
  EdgeIntake: async () => new Response(JSON.stringify({ v: `h.${btoa(JSON.stringify({ iat: 0, exp: 3600 }))}.s` })),
}));
mock.module("../src/utils/Logger.ts", () => ({
  default: class {
    warn() {}
    info() {}
    debug() {}
    error() {}
  },
}));
mock.module("../src/utils/remoteConfig.ts", () => ({
  getRemoteConfig: () => ({
    client_requirements: { bt: true },
    clientChecks: {
      silentWaitMs: 15_000,
      runTimeoutMs: 25_000,
      refreshBeforeMs: 30 * MINUTE,
      intakeTimeoutMs: 10_000,
      sessionWaitMs: 10_000,
      failBackoffBaseMs: MINUTE,
      failBackoffMaxMs: 30 * MINUTE,
      skipCooldownMs: 30 * MINUTE,
      unfinishedBackoffBaseMs: 30 * MINUTE,
      unfinishedBackoffMaxMs: 24 * 60 * MINUTE,
    },
  }),
}));

const globals = globalThis as any;
const real = {
  now: Date.now,
  setTimeout: globalThis.setTimeout,
  clearTimeout: globalThis.clearTimeout,
  localStorage: globals.localStorage,
  document: globals.document,
  Spicetify: globals.Spicetify,
};
let now = 0;
let uri = FIRST;
let timers = new Map<number, { at: number; callback: () => void }>();
let timerId = 0;
const stored = new Map<string, string>();

beforeAll(() => {
  Date.now = () => now;
  globals.setTimeout = (callback: () => void, ms = 0) => {
    timers.set(++timerId, { at: now + ms, callback });
    return timerId;
  };
  globals.clearTimeout = (id: number) => timers.delete(id);
  globals.localStorage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
  };
  globals.document = {};
  globals.Spicetify = { Player: { get data() { return { item: { uri } }; } } };
});
afterAll(() => {
  Date.now = real.now;
  globals.setTimeout = real.setTimeout;
  globals.clearTimeout = real.clearTimeout;
  globals.localStorage = real.localStorage;
  globals.document = real.document;
  globals.Spicetify = real.Spicetify;
});
beforeEach(() => {
  now = 1_800_000_000_000;
  uri = FIRST;
  session = "session";
  stored.clear();
});

const settle = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

async function pass(ms: number): Promise<void> {
  const end = now + ms;
  await settle();
  for (;;) {
    const next = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
    if (!next) break;
    timers.delete(next[0]);
    now = Math.max(now, next[1].at);
    next[1].callback();
    await settle();
  }
  now = end;
}

// The page goes away for `ms`, taking its timers with it.
function gone(ms: number): void {
  timers = new Map();
  now += ms;
}

// A page load: memory starts over, storage stays.
let loads = 0;
async function load(): Promise<typeof ClientCheck> {
  timers = new Map();
  panes = [];
  return await import(`../src/utils/ClientCheck/index.ts?load=${++loads}`);
}

// Loads the page and starts the check, leaving its widget running.
async function loadAndCheck() {
  const check = await load();
  check.ClientCheckNudge();
  await pass(1000);
  return check;
}

test("a check the page never came back from isn't started again until the wait is over", async () => {
  await loadAndCheck();
  expect(panes.length).toBe(1);
  await pass(6000);

  const check = await loadAndCheck();
  expect(panes.length).toBe(0);
  expect(await check.WaitForClientCheck(FIRST)).toEqual({});
  check.NoteClientCheckDenied(FIRST, {});
  await pass(1000);
  expect(panes.length).toBe(0);
  expect(check.DescribeClientCheck()).toContain("page reloaded mid-check x1");

  await pass(30 * MINUTE);
  check.ClientCheckNudge();
  await pass(1000);
  expect(panes.length).toBe(1);
});

test("reloading during the wait neither ends it nor extends it", async () => {
  await loadAndCheck();
  for (let i = 0; i < 2; i++) {
    gone(10 * MINUTE);
    await loadAndCheck();
    expect(panes.length).toBe(0);
  }
  gone(10 * MINUTE);
  await loadAndCheck();
  expect(panes.length).toBe(1);
});

test("each unfinished check in a row doubles the wait, up to a day", async () => {
  let wait = 30 * MINUTE;
  for (let i = 0; i < 8; i++) {
    await loadAndCheck();
    expect(panes.length).toBe(1);
    gone(wait - 5000);
    await loadAndCheck();
    expect(panes.length).toBe(0);
    gone(5000);
    wait = Math.min(wait * 2, 24 * 60 * MINUTE);
  }
  expect(wait).toBe(24 * 60 * MINUTE);
});

test("a check that ends by itself leaves no wait for the next load", async () => {
  const endings: Record<string, () => Promise<void>> = {
    passed: async () => {
      panes[0].send(Op.Token, "token");
      await pass(100);
      expect(stored.has("SpicyLyrics_cv_pass")).toBe(true);
    },
    "timed out": () => pass(25_000),
    "failed to load": async () => panes[0].send(Op.Error, "load"),
    "needs a click": async () => panes[0].send(Op.Hold),
  };
  for (const [name, end] of Object.entries(endings)) {
    stored.clear();
    await loadAndCheck();
    expect(stored.has(KEY), name).toBe(true);
    await end();
    expect(stored.has(KEY), name).toBe(false);

    stored.delete("SpicyLyrics_cv_pass");
    await loadAndCheck();
    expect(panes.length, name).toBe(1);
  }
});

test("a page lost while the card waits for a click counts too", async () => {
  const check = await loadAndCheck();
  panes[0].send(Op.Hold);
  uri = SECOND;
  check.ClientCheckYield(SECOND);
  await pass(1000);
  expect(panes.length).toBe(2);
  panes[1].send(Op.Hold);
  expect(check.DescribeClientCheck()).toContain("box shown");
  expect(stored.has(KEY)).toBe(true);

  gone(10 * MINUTE);
  await loadAndCheck();
  expect(panes.length).toBe(0);
  gone(20 * MINUTE);
  await loadAndCheck();
  expect(panes.length).toBe(1);
});

test("a run that never loads the widget keeps the count", async () => {
  await loadAndCheck();
  gone(31 * MINUTE);
  session = null;
  await loadAndCheck();
  expect(panes.length).toBe(0);
  expect(JSON.parse(stored.get(KEY) ?? "null")?.n).toBe(1);
});

test("a clock set back doesn't stretch the wait, and a broken record is ignored", async () => {
  stored.set(KEY, JSON.stringify({ at: now + 1000 * MINUTE, n: 1 }));
  const check = await loadAndCheck();
  expect(panes.length).toBe(0);
  await pass(30 * MINUTE);
  check.ClientCheckNudge();
  await pass(1000);
  expect(panes.length).toBe(1);

  stored.set(KEY, "{");
  await loadAndCheck();
  expect(panes.length).toBe(1);
});
