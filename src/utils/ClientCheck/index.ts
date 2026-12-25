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
const UNFINISHED_KEY = "SpicyLyrics_cv_unfinished";
const COMPACT_BELOW_PX = 340;
const FRESH_REJECT_WINDOW_MS = 120000;
const MAX_REFUSALS = 2;
const CALM_LEAD_MS = 700;
const BOX_RETRY_MS = 2000;
const ENABLED = true;

type Headers = Record<string, string>;
type Pass = { v: string; until: number; at: number };
type Unfinished = { at: number; n: number };
type Waiter = {
  done: (headers: Headers) => void;
  timer: ReturnType<typeof setTimeout> | null;
};
type Run = {
  pane: Pane | null;
  card: CheckCard | null;
  front: boolean;
  boxOpen: boolean;
  submitting: boolean;
  retried: boolean;
  refused: number;
  timer: ReturnType<typeof setTimeout> | null;
  waiters: Set<Waiter>;
  startedAt: number;
};

const logger = new Logger("Client Check");
const recheck = new Set<string>();

let run: Run | null = null;
let fails = 0;
let blockedUntil = 0;
let frontNext = false;
let missedUri: string | undefined;
let denied: { uri: string; sent: string | undefined } | undefined;
let freshRejects = 0;
let lastIssue: [string, number] | null = null;
const holds: [number, number | null][] = [];

function noteIssue(reason: string): void {
  lastIssue = [reason, Date.now()];
}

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

function readUnfinished(): Unfinished | null {
  const raw = readStorage(UNFINISHED_KEY);
  if (!raw) return null;
  try {
    const last = JSON.parse(raw) as Unfinished;
    if (typeof last?.at !== "number" || typeof last.n !== "number") return null;
    return last;
  } catch {
    return null;
  }
}

// Every other cooldown lives in memory, so if the widget takes the page down, each load would start the check
// and lose the page again. The record is written before the widget loads and cleared when the check ends; one
// still here at startup means the page went away in between. Counted from that check, so restarting doesn't extend it.
function resumeUnfinished(): void {
  const last = readUnfinished();
  if (!last) return;
  const { unfinishedBackoffBaseMs, unfinishedBackoffMaxMs } = tuning();
  const at = Math.min(last.at, Date.now());
  blockedUntil = at + Math.min(unfinishedBackoffBaseMs * 2 ** (last.n - 1), unfinishedBackoffMaxMs);
  lastIssue = [`page reloaded mid-check x${last.n}`, at];
  logger.warn("The page reloaded before the last check finished", { times: last.n, waitMs: Math.max(0, blockedUntil - Date.now()) });
}

resumeUnfinished();

const headersFor = (pass: Pass | null): Headers => (pass ? { [HEADER]: pass.v } : {});

function lyricsHost(): HTMLElement | null {
  return PageContainer?.querySelector<HTMLElement>(".LyricsContainer") ?? null;
}

const currentUri = (): string | undefined => Spicetify.Player?.data?.item?.uri;

function settle(active: Run, headers: Headers): void {
  for (const waiter of active.waiters) {
    if (waiter.timer) clearTimeout(waiter.timer);
    waiter.done(headers);
  }
  active.waiters.clear();
}

function close(active: Run, headers: Headers = {}): void {
  endHold();
  if (active.timer) clearTimeout(active.timer);
  active.timer = null;
  // A run that never loaded the widget says nothing about whether it's safe to load.
  if (active.pane) writeStorage(UNFINISHED_KEY, null);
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
    if (!active.pane?.element.isConnected) close(active);
    else if (active.front) fail(active, "timeout");
    else fallThrough(active, "timeout");
  }, tuning().runTimeoutMs);
}

function fail(active: Run, reason: string): void {
  const { failBackoffBaseMs, failBackoffMaxMs } = tuning();
  noteIssue(reason);
  fails += 1;
  blockedUntil = Date.now() + Math.min(failBackoffBaseMs * 2 ** (fails - 1), failBackoffMaxMs);
  logger.warn("Check failed", { reason, fails, backoffMs: blockedUntil - Date.now() });
  close(active);
}

function fallThrough(active: Run, reason: string): void {
  noteIssue(reason);
  frontNext = true;
  missedUri = currentUri();
  logger.info("Background check didn't pass, showing it on the next song", { reason });
  close(active);
}

function giveUp(active: Run, reason: string): void {
  if (active.front) fail(active, reason);
  else fallThrough(active, reason);
}

function restartSoon(active: Run, delayMs = BOX_RETRY_MS): void {
  if (active.timer) return;
  active.timer = setTimeout(() => {
    active.timer = null;
    if (run === active) active.pane?.restart();
  }, delayMs);
}

function onRefused(active: Run, reason: string): void {
  active.submitting = false;
  active.card?.idle();
  active.refused += 1;
  if (active.boxOpen) {
    noteIssue(reason);
    const delayMs = BOX_RETRY_MS * Math.min(2 ** (active.refused - 1), 16);
    logger.info("Pass refused, asking again", { refused: active.refused, delayMs });
    restartSoon(active, delayMs);
    return;
  }
  logger.info("Pass refused", { refused: active.refused, of: MAX_REFUSALS });
  if (active.refused >= MAX_REFUSALS) {
    giveUp(active, reason);
    return;
  }
  active.pane?.restart();
  armTimer(active);
}

function onWidgetError(active: Run, reason: string): void {
  logger.info("Handling widget error", { front: active.front, boxOpen: active.boxOpen, retried: active.retried });
  if (active.boxOpen) {
    noteIssue(reason);
    restartSoon(active);
    return;
  }
  if (active.retried) {
    giveUp(active, reason);
    return;
  }
  active.retried = true;
  active.pane?.restart();
  armTimer(active);
}

function openBox(active: Run): void {
  logger.info("Showing the check");
  active.boxOpen = true;
  active.pane?.keepVisible();
  if (active.timer) clearTimeout(active.timer);
  active.timer = null;
  placePane(active);
  if (!active.card?.connected) return;
  active.card.show();
  showPane(active);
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
      noteIssue("no session");
      close(active);
      return;
    }
    logger.info("Sending token to intake", { length: token.length });
    const res = await EdgeIntake({ t: token, s: session }, { timeoutMs: intakeTimeoutMs });
    const body = res.ok ? await res.json().catch(() => null) : null;
    if (run !== active) return;
    if (typeof body?.v !== "string") {
      logger.warn("Intake refused", res.status);
      onRefused(active, `intake ${res.status}${typeof body?.e === "string" ? ` ${body.e}` : ""}`);
      return;
    }
    storePass(body.v);
    logger.info("Intake issued a pass", { validForMs: (validPass()?.until ?? Date.now()) - Date.now() });
    onPassed(active);
  } catch (error) {
    logger.warn("Intake failed", error);
    if (run !== active) return;
    onRefused(active, "intake unreachable");
  }
}

function onPassed(active: Run): void {
  const wasBackground = !active.front;
  fails = 0;
  blockedUntil = 0;
  frontNext = false;
  missedUri = undefined;
  lastIssue = null;
  const pass = validPass();
  close(active, headersFor(pass));
  Global.Event.evoke("clientcheck:passed");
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
      if (active.boxOpen) return;
      if (!active.front) {
        fallThrough(active, "needs a click");
        return;
      }
      startHold();
      openBox(active);
      return;
    case PaneOp.Error:
      logger.warn("Widget error", data);
      if (data === "load") {
        fail(active, "load");
        return;
      }
      if (!active.submitting) onWidgetError(active, `widget ${String(data)}`);
      return;
    case PaneOp.Lapse:
      logger.warn("Widget lapsed");
      if (!active.submitting) onWidgetError(active, "lapse");
      return;
    case PaneOp.Unsupported:
      logger.warn("Browser unsupported by the widget");
      fails = Math.max(fails, 8);
      fail(active, "unsupported");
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
  if (!active.front && !active.waiters.size) return;
  const host = lyricsHost();
  if (!host || (active.card?.host === host && active.card.connected)) return;
  active.card?.destroy();
  active.card = new CheckCard(host, skip, (width) => {
    if (!active.submitting) fitPane(active, width);
  });
  if (active.boxOpen) active.card.show();
  else active.card.notice();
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
    noteIssue("no session");
    close(active);
    return;
  }
  writeStorage(UNFINISHED_KEY, JSON.stringify({ at: Date.now(), n: (readUnfinished()?.n ?? 0) + 1 }));
  active.pane = new Pane({ always: false, compact: false }, (op, data) => handle(active, op, data));
  active.pane.home(document);
  placePane(active);
  if (active.card) fitPane(active, active.card.host.clientWidth);
  if (!active.boxOpen) armTimer(active);
}

function startRun(front: boolean): Run {
  const active: Run = {
    pane: null,
    card: null,
    front,
    boxOpen: false,
    submitting: false,
    retried: false,
    refused: 0,
    timer: null,
    waiters: new Set(),
    startedAt: Date.now(),
  };
  run = active;
  logger.info("Check started", { front });
  void begin(active);
  return active;
}

function skip(): void {
  logger.info("Check skipped by the user");
  noteIssue("skipped");
  blockedUntil = Date.now() + tuning().skipCooldownMs;
  frontNext = false;
  if (run) close(run);
}

const showsNext = (uri: string | undefined): boolean =>
  frontNext && !!uri?.startsWith("spotify:track:") && uri !== missedUri && !validPass() && Date.now() >= blockedUntil;

export function ClientCheckRemount(): void {
  if (run) placePane(run);
}

export function ClientCheckYield(uri: string | undefined): void {
  if (run) placePane(run);
  else if (required() && showsNext(uri)) startRun(true);
}

export function ClientCheckNudge(): void {
  if (!required() || run || frontNext) return;
  const now = Date.now();
  if (now < blockedUntil) return;
  const pass = validPass();
  if (pass && pass.until - now > tuning().refreshBeforeMs) return;
  logger.info(pass ? "Refreshing the pass in the background" : "Checking in the background", { expiresInMs: pass ? pass.until - now : 0 });
  startRun(false);
}

export function WaitForClientCheck(uri: string): Promise<Headers> {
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
  if (!run && frontNext && !showsNext(uri)) return Promise.resolve({});

  const active = run ?? startRun(frontNext);

  return new Promise((resolve) => {
    const waiter: Waiter = { done: resolve, timer: null };
    if (!active.front) {
      waiter.timer = setTimeout(() => {
        active.waiters.delete(waiter);
        logger.info("Lyrics stopped waiting for the check", { afterMs: tuning().silentWaitMs });
        if (!active.waiters.size && !active.boxOpen) {
          active.card?.destroy();
          active.card = null;
        }
        resolve({});
      }, tuning().silentWaitMs);
    }
    active.waiters.add(waiter);
    placePane(active);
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
      noteIssue("pass rejected");
    }
  }
  denied = { uri, sent: sentPass };
  if (!run && !frontNext && !validPass() && Date.now() >= blockedUntil) startRun(false);
}

export function ClientCheckFetchDone(uri: string): void {
  if (denied?.uri !== uri) return;
  const { sent } = denied;
  denied = undefined;
  const pass = validPass();
  if (pass && pass.v !== sent && recheck.has(uri)) Global.Event.evoke("clientcheck:passed");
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
    const state = run.submitting ? "submitting" : run.boxOpen ? "box shown" : run.front ? "on screen" : "in background";
    parts.push(`checking for ${duration(now - run.startedAt)} (${state}${run.refused ? `, refused ${run.refused}` : ""}${run.retried ? ", retried" : ""})`);
  }
  if (fails) parts.push(`${fails} failed`);
  if (blockedUntil > now) parts.push(`backoff ${duration(blockedUntil - now)}`);
  if (freshRejects) parts.push(`${freshRejects} rejected`);
  if (frontNext) parts.push("on screen next");
  if (recheck.size) parts.push(`${recheck.size} recheck`);
  if (lastIssue) parts.push(`last: ${lastIssue[0]} ${duration(now - lastIssue[1])} ago`);
  return parts.join(", ");
}
