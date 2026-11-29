import Global from "../../components/Global/Global.ts";
import { PageContainer } from "../../components/Pages/PageView.ts";
import { EdgeIntake } from "../API/EdgeService.ts";
import { Query } from "../API/Query.ts";
import Logger from "../Logger.ts";
import { getRemoteConfig } from "../remoteConfig.ts";
import { sessionManager } from "../SessionManager/index.ts";
import { getTk } from "../SessionManager/state.ts";
import { CheckCard } from "./card.ts";
import { Pane, PaneOp, paneSize } from "./pane.ts";

const HEADER = "SL-ClientValidation";
const PASS_KEY = "SpicyLyrics_cv_pass";
const COMPACT_BELOW_PX = 340;
const FRESH_REJECT_WINDOW_MS = 120000;
const MAX_REFUSALS = 2;
const CALM_LEAD_MS = 700;
const ENABLED = true;

type Headers = Record<string, string>;
type Pass = { v: string; until: number; at: number };
type Waiter = {
  done: (headers: Headers) => void;
  isStale: () => boolean;
  timer: ReturnType<typeof setTimeout> | null;
};
type Run = {
  pane: Pane | null;
  card: CheckCard | null;
  attached: boolean;
  always: boolean;
  boxOpen: boolean;
  submitting: boolean;
  retried: boolean;
  refused: number;
  noticing: boolean;
  noticeTimer: ReturnType<typeof setTimeout> | null;
  timer: ReturnType<typeof setTimeout> | null;
  waiters: Set<Waiter>;
  startedAt: number;
};

const logger = new Logger("Client Check");
const recheck = new Set<string>();

let run: Run | null = null;
let fails = 0;
let blockedUntil = 0;
let heldRetryAt = 0;
let forceBox = false;
let freshRejects = 0;
const holds: [number, number | null][] = [];

function startHold(): void {
  if (holds.at(-1)?.[1] === null) return;
  holds.push([performance.now(), null]);
  if (holds.length > 8) holds.shift();
}

function endHold(): void {
  const last = holds.at(-1);
  if (last && last[1] === null) last[1] = performance.now();
}

const tuning = () => getRemoteConfig().clientChecks;
const required = () => ENABLED && getRemoteConfig().client_requirements.bt;

export const IsClientCheckEnabled = (): boolean => ENABLED;

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch (error) {
    logger.warn("Storage write failed", error);
  }
}

function readPass(): Pass | null {
  const raw = readStorage(PASS_KEY);
  if (!raw) return null;
  try {
    const pass = JSON.parse(raw) as Pass;
    if (typeof pass?.v !== "string" || typeof pass.until !== "number") return null;
    return pass;
  } catch {
    return null;
  }
}

function storePass(token: string): void {
  const [, payload] = token.split(".");
  const claims = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/")));
  const now = Date.now();
  writeStorage(PASS_KEY, JSON.stringify({ v: token, at: now, until: now + (claims.exp - claims.iat) * 1000 }));
}

function validPass(): Pass | null {
  const pass = readPass();
  return pass && pass.until > Date.now() ? pass : null;
}

const headersFor = (pass: Pass | null): Headers => (pass ? { [HEADER]: pass.v } : {});

function lyricsHost(): HTMLElement | null {
  return PageContainer?.querySelector<HTMLElement>(".LyricsContainer") ?? null;
}

const hasLiveWaiter = (active: Run) => [...active.waiters].some((waiter) => !waiter.isStale());

function settle(active: Run, headers: Headers): void {
  for (const waiter of active.waiters) {
    if (waiter.timer) clearTimeout(waiter.timer);
    waiter.done(headers);
  }
  active.waiters.clear();
}

function armNotice(active: Run): void {
  if (active.noticing || active.boxOpen || active.noticeTimer) return;
  active.noticeTimer = setTimeout(() => {
    active.noticeTimer = null;
    if (run !== active || active.boxOpen || !hasLiveWaiter(active)) return;
    active.noticing = true;
    active.card?.notice();
  }, tuning().noticeDelayMs);
}

function dropNotice(active: Run): void {
  if (hasLiveWaiter(active)) return;
  if (active.noticeTimer) clearTimeout(active.noticeTimer);
  active.noticeTimer = null;
  if (!active.noticing) return;
  active.noticing = false;
  active.card?.hide();
}

function close(active: Run, headers: Headers = {}): void {
  endHold();
  if (active.timer) clearTimeout(active.timer);
  active.timer = null;
  if (active.noticeTimer) clearTimeout(active.noticeTimer);
  active.noticeTimer = null;
  active.pane?.destroy();
  active.pane = null;
  active.card?.destroy();
  active.card = null;
  if (run === active) {
    run = null;
    Global.Event.evoke("background:calm", false);
  }
  settle(active, headers);
}

function armTimer(active: Run): void {
  if (active.timer) clearTimeout(active.timer);
  active.timer = setTimeout(() => {
    active.timer = null;
    if (active.boxOpen || active.submitting) return;
    if (active.pane?.element.isConnected) fail(active);
    else close(active);
  }, tuning().runTimeoutMs);
}

function fail(active: Run, showBoxNext = true): void {
  const { failBackoffBaseMs, failBackoffMaxMs } = tuning();
  fails += 1;
  blockedUntil = Date.now() + Math.min(failBackoffBaseMs * 2 ** (fails - 1), failBackoffMaxMs);
  forceBox = showBoxNext;
  logger.warn("Check failed", { fails, backoffMs: blockedUntil - Date.now(), showBoxNext });
  close(active);
}

function onRefused(active: Run): void {
  active.refused += 1;
  logger.info("Pass refused", { refused: active.refused, of: MAX_REFUSALS });
  active.submitting = false;
  active.card?.idle();
  if (active.refused >= MAX_REFUSALS) {
    fail(active);
    return;
  }
  active.pane?.restart();
  if (!active.boxOpen) armTimer(active);
}

function onWidgetError(active: Run): void {
  logger.info("Handling widget error", { always: active.always, boxOpen: active.boxOpen, retried: active.retried });
  if (active.always) {
    fail(active, false);
    return;
  }
  if (active.boxOpen) {
    if (active.retried) fail(active, false);
    active.retried = true;
    return;
  }
  if (active.retried) {
    fail(active);
    return;
  }
  active.retried = true;
  active.pane?.restart();
  armTimer(active);
}

function openBox(active: Run): boolean {
  if (!active.attached || !active.card?.connected || !hasLiveWaiter(active)) return false;
  logger.info("Showing the check card");
  active.boxOpen = true;
  active.noticing = false;
  active.card.show();
  active.pane?.keepVisible();
  showPane(active);
  if (active.noticeTimer) clearTimeout(active.noticeTimer);
  active.noticeTimer = null;
  if (active.timer) clearTimeout(active.timer);
  active.timer = null;
  for (const waiter of active.waiters) {
    if (waiter.timer) clearTimeout(waiter.timer);
    waiter.timer = null;
  }
  return true;
}

async function submit(active: Run, token: string): Promise<void> {
  active.submitting = true;
  active.card?.busy();
  try {
    const { sessionWaitMs, intakeTimeoutMs } = tuning();
    await waitForSession(sessionWaitMs);
    const session = getTk();
    if (!session) {
      logger.warn("No session for intake");
      close(active);
      return;
    }
    logger.info("Sending token to intake", { length: token.length });
    const res = await EdgeIntake({ t: token, s: session }, { timeoutMs: intakeTimeoutMs });
    const body = res.ok ? await res.json().catch(() => null) : null;
    if (run !== active) return;
    if (typeof body?.v !== "string") {
      logger.warn("Intake refused", res.status);
      onRefused(active);
      return;
    }
    storePass(body.v);
    logger.info("Intake issued a pass", { validForMs: (validPass()?.until ?? Date.now()) - Date.now() });
    onPassed(active);
  } catch (error) {
    logger.warn("Intake failed", error);
    if (run !== active) return;
    onRefused(active);
  }
}

function onPassed(active: Run): void {
  const wasBackground = !active.attached;
  fails = 0;
  blockedUntil = 0;
  heldRetryAt = 0;
  forceBox = false;
  const pass = validPass();
  close(active, headersFor(pass));
  if (wasBackground && pass) {
    void Query([{ operation: "ext_version" }], headersFor(pass)).catch(() => undefined);
  }
}

function handle(active: Run, op: PaneOp, data: unknown): void {
  if (run !== active) return;
  logger.info("Pane message", { op, data: op === PaneOp.Token ? "[token]" : data });
  switch (op) {
    case PaneOp.Token:
      endHold();
      if (typeof data === "string") void submit(active, data);
      return;
    case PaneOp.Hold:
      startHold();
      // Already waiting on the user, even while the page is closed: nothing new to do.
      if (active.boxOpen) return;
      if (!openBox(active)) {
        logger.info("Interaction needed in the background, stopped until the next lyrics fetch");
        heldRetryAt = Date.now() + tuning().heldRetryMs;
        close(active);
      }
      return;
    case PaneOp.Rendered:
      if (active.always) openBox(active);
      return;
    case PaneOp.Error:
      logger.warn("Widget error", data);
      if (data === "load") {
        fail(active, false);
        return;
      }
      if (!active.submitting) onWidgetError(active);
      return;
    case PaneOp.Lapse:
      logger.warn("Widget lapsed");
      if (!active.submitting) onWidgetError(active);
      return;
    case PaneOp.Unsupported:
      logger.warn("Browser unsupported by the widget");
      fails = Math.max(fails, 8);
      fail(active, false);
      return;
    case PaneOp.Release:
      endHold();
      return;
    default:
      return;
  }
}

function waitForSession(timeoutMs: number): Promise<void> {
  if (getTk()) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    void sessionManager
      .ensureSession()
      .catch(() => undefined)
      .finally(() => {
        clearTimeout(timer);
        resolve();
      });
  });
}

function fitPane(active: Run, width: number): void {
  // A closed or hidden page measures 0, and a size change restarts the widget.
  if (!active.pane || width <= 0) return;
  active.pane.setCompact(width < COMPACT_BELOW_PX);
  active.card?.sizeSlot(paneSize(active.pane.compact));
}

function showPane(active: Run): void {
  if (active.card) active.pane?.show({ slot: active.card.slot, clip: active.card.element });
}

// The iframe never moves into the card: it floats over the card's slot, so view changes and page rebuilds don't reload it.
function placePane(active: Run): void {
  if (!active.pane) return;
  const host = active.attached ? lyricsHost() : null;
  if (!host || active.card?.host === host) return;
  active.card?.destroy();
  active.card = new CheckCard(host, skip, (width) => {
    if (!active.submitting) fitPane(active, width);
  });
  if (active.boxOpen) active.card.show();
  else if (active.noticing) active.card.notice();
  fitPane(active, host.clientWidth);
  if (active.boxOpen) showPane(active);
}

async function begin(active: Run): Promise<void> {
  Global.Event.evoke("background:calm", true);
  await Promise.all([
    waitForSession(tuning().sessionWaitMs),
    new Promise((resolve) => setTimeout(resolve, CALM_LEAD_MS)),
  ]);
  if (run !== active) return;
  if (!getTk()) {
    logger.warn("No session, check not started");
    close(active);
    return;
  }
  active.pane = new Pane({ always: active.always, compact: false }, (op, data) => handle(active, op, data));
  active.pane.home(document);
  placePane(active);
  if (!active.boxOpen) armTimer(active);
}

function startRun(attached: boolean): Run {
  const active: Run = {
    pane: null,
    card: null,
    attached,
    always: attached && forceBox,
    boxOpen: false,
    submitting: false,
    retried: false,
    refused: 0,
    noticing: false,
    noticeTimer: null,
    timer: null,
    waiters: new Set(),
    startedAt: Date.now(),
  };
  run = active;
  logger.info("Check started", { attached, always: active.always });
  void begin(active);
  return active;
}

function skip(): void {
  logger.info("Check skipped by the user");
  blockedUntil = Date.now() + tuning().skipCooldownMs;
  forceBox = false;
  if (run) close(run);
}

export function ClientCheckRemount(): void {
  if (!run?.pane || !run.attached) return;
  placePane(run);
}

export function ClientCheckYield(): void {
  if (!run) return;
  if (run.boxOpen && !hasLiveWaiter(run)) close(run);
  else dropNotice(run);
}

export function ClientCheckNudge(): void {
  if (!required() || run) return;
  const now = Date.now();
  if (now < blockedUntil || now < heldRetryAt) return;
  const pass = validPass();
  if (pass && pass.until - now > tuning().refreshBeforeMs) return;
  logger.info(pass ? "Refreshing the pass in the background" : "Checking in the background", { expiresInMs: pass ? pass.until - now : 0 });
  startRun(false);
}

export function WaitForClientCheck(isStale: () => boolean): Promise<Headers> {
  if (!required()) return Promise.resolve({});
  const pass = validPass();
  if (pass) {
    logger.debug("Using stored pass", { expiresInMs: pass.until - Date.now() });
    return Promise.resolve(headersFor(pass));
  }
  if (Date.now() < blockedUntil) {
    logger.info("No pass, check in backoff", { remainingMs: blockedUntil - Date.now() });
    return Promise.resolve({});
  }

  const active = run ?? startRun(true);
  active.attached = true;
  placePane(active);

  return new Promise((resolve) => {
    const waiter: Waiter = { done: resolve, isStale, timer: null };
    if (!active.boxOpen) {
      waiter.timer = setTimeout(() => {
        active.waiters.delete(waiter);
        logger.info("Lyrics stopped waiting for the check", { afterMs: tuning().silentWaitMs });
        resolve({});
        dropNotice(active);
      }, tuning().silentWaitMs);
    }
    active.waiters.add(waiter);
    armNotice(active);
  });
}

export function NoteClientCheckDenied(uri: string, sent: Headers): void {
  if (!ENABLED) return;
  const sentPass = sent[HEADER];
  logger.info("API denied the check", { uri, headerSent: sentPass !== undefined });
  recheck.add(uri);
  if (!required()) return;
  const pass = readPass();
  if (sentPass !== undefined && pass?.v === sentPass) {
    writeStorage(PASS_KEY, null);
    if (Date.now() - pass.at < FRESH_REJECT_WINDOW_MS && ++freshRejects > 1) {
      const { failBackoffBaseMs, failBackoffMaxMs } = tuning();
      fails += 1;
      blockedUntil = Date.now() + Math.min(failBackoffBaseMs * 2 ** (fails - 1), failBackoffMaxMs);
    }
  }
  if (!run && !validPass() && Date.now() >= blockedUntil) startRun(false);
}

export function NoteClientCheckCleared(uri: string): void {
  freshRejects = 0;
  recheck.delete(uri);
}

export function ClientCheckHeldMs(from: number, to: number): number {
  let held = 0;
  for (const [start, end] of holds) held += Math.max(0, Math.min(end ?? to, to) - Math.max(start, from));
  return held;
}

export function IsClientCheckRecheck(uri: string): boolean {
  return ENABLED && recheck.has(uri) && validPass() !== null;
}

function duration(ms: number): string {
  const total = Math.max(1, Math.ceil(ms / 60000));
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return `${hours ? `${hours}h` : ""}${minutes || !hours ? `${minutes}m` : ""}`;
}

function describePass(pass: Pass | null, now: number): string {
  if (!pass) return "no pass";
  const issued = typeof pass.at === "number" ? `, issued ${duration(now - pass.at)} ago, lasts ${duration(pass.until - pass.at)}` : "";
  if (pass.until <= now) return `pass expired ${duration(now - pass.until)} ago${issued}`;
  const refreshIn = pass.until - tuning().refreshBeforeMs - now;
  return `pass ${duration(pass.until - now)} left, refresh ${refreshIn > 0 ? `in ${duration(refreshIn)}` : "due"}${issued}`;
}

export function DescribeClientCheck(): string {
  if (!ENABLED) return "off";
  const now = Date.now();
  const pass = readPass();
  const parts = [
    required() ? "required" : "not required",
    describePass(pass, now),
  ];
  if (run) {
    const state = run.submitting ? "submitting" : run.boxOpen ? "box shown" : run.noticing ? "notice shown" : run.attached ? "running" : "in background";
    parts.push(`checking for ${duration(now - run.startedAt)} (${state}${run.refused ? `, refused ${run.refused}` : ""}${run.retried ? ", retried" : ""})`);
  }
  if (fails) parts.push(`${fails} failed`);
  if (blockedUntil > now) parts.push(`backoff ${duration(blockedUntil - now)}`);
  if (heldRetryAt > now) parts.push(`held ${duration(heldRetryAt - now)}`);
  if (freshRejects) parts.push(`${freshRejects} rejected`);
  if (forceBox) parts.push("box next");
  if (recheck.size) parts.push(`${recheck.size} recheck`);
  return parts.join(", ");
}
