import { CopyText } from "../../../BugReport.ts";
import { GetLyricsAnswer, type LyricsAnswer } from "../../fetchLyrics.ts";
import { isExperimentEnabled } from "../../../experiments.ts";
import { getRemoteConfig } from "../../../remoteConfig.ts";
import { HoldAutoScroll } from "../../../Scrolling/ScrollToActiveLine.ts";

/**
 * Load Stats (experiment "loadStats"): one footnote line under the credits with how fast
 * the lyrics loaded, and a card with the details when it's clicked. The card is a top-layer
 * popover in the lyrics' own document (the popup window has its own), anchored to the line.
 * The server comes from the edge's bproxy-route-region header, and where it is from the
 * remote config (loadStats.servers).
 */

type Place = { region: string; country: string; continent: string };

/** Where a bproxy-route-region server is. One the config doesn't name is read from its own name (continent.country.city). */
function describeRegion(route: string): Place {
  const servers = getRemoteConfig().loadStats.servers;
  const served = Object.hasOwn(servers, route) ? servers[route] : undefined;
  const [, country = "", city = route] = route.split(".");
  return {
    region: served?.region || city.charAt(0).toUpperCase() + city.slice(1),
    country: served?.country || country.toUpperCase(),
    continent: served?.continent || "",
  };
}

const placeText = (place: Place) => [place.region, place.country].filter(Boolean).join(", ");

type Step = { key: string; label: string; ms: number };

type Stats = {
  /** The request alone, as DevTools times it; the load from start to finish when there was none. */
  headline: number;
  total: number;
  steps: Step[];
  source: string;
  node: Place | null;
  region: string | null;
  edge: string | null;
  bytes: number | null;
  /** Time the quick check sat on screen waiting for the user: shown, but no part of the load. */
  heldMs: number;
};

// The browser's own timing of each /query request, which is the time DevTools shows for it.
// Without Timing-Allow-Origin only the start and end are filled in, and that is all this needs.
const queryTimings: PerformanceResourceTiming[] = [];
const timingListeners = new Set<() => void>();
try {
  new PerformanceObserver((list) => {
    let found = false;
    for (const entry of list.getEntries() as PerformanceResourceTiming[]) {
      if (!entry.name.endsWith("/query")) continue;
      queryTimings.push(entry);
      found = true;
    }
    if (queryTimings.length > 16) queryTimings.splice(0, queryTimings.length - 16);
    if (found) for (const listener of timingListeners) listener();
  }).observe({ type: "resource" });
} catch {
  // No resource timing: the measured times are used instead.
}

/** The browser's duration for the request sent at `sentAt` (fetch() is called right after it). */
function browserDuration(sentAt: number): number | null {
  let best: PerformanceResourceTiming | null = null;
  for (const entry of queryTimings) {
    const off = Math.abs(entry.startTime - sentAt);
    if (off < 3 && (!best || off < Math.abs(best.startTime - sentAt))) best = entry;
  }
  return best ? best.duration : null;
}

const CACHE_READS_KEY = "SpicyLyrics_LoadStats_CacheReads";
const recordedReads = new WeakSet<LyricsAnswer>();

/**
 * The fastest of the last 20 cache reads, this one included. The read itself takes a few ms,
 * but one made while Spotify is busy changing songs waits behind it for hundreds, so a single
 * read says little about the cache. Kept across reloads.
 */
function usualCacheRead(answer: LyricsAnswer, ms: number): number {
  let reads: number[] = [];
  try {
    const saved = JSON.parse(localStorage.getItem(CACHE_READS_KEY) ?? "[]");
    if (Array.isArray(saved)) reads = saved.filter((n) => typeof n === "number" && n >= 0);
  } catch {
    // Unreadable: start over.
  }
  // Every re-render collects again; each load counts once.
  if (!recordedReads.has(answer)) {
    recordedReads.add(answer);
    reads = [...reads, ms].slice(-20);
    try {
      localStorage.setItem(CACHE_READS_KEY, JSON.stringify(reads));
    } catch {
      // Storage full or blocked: this session still has the read above.
    }
  }
  return Math.min(ms, ...reads);
}

function collect(answer: LyricsAnswer): Stats | null {
  const { startedAt, readyAt, query } = answer;
  if (startedAt === undefined || readyAt === undefined) return null;
  const total = Math.max(0, readyAt - startedAt);
  const base = { headline: total, total, node: null, region: null, edge: null, bytes: null, heldMs: 0 };

  if (answer.from === "cache") {
    return {
      ...base,
      headline: usualCacheRead(answer, total),
      source: "This device's cache",
      steps: [{ key: "local", label: "This read", ms: total }],
    };
  }
  if (answer.from === "Local DB") {
    return { ...base, source: "Local DB", steps: [{ key: "local", label: "Read from Local DB", ms: total }] };
  }
  if (!query) return { ...base, source: "Spicy Lyrics API", steps: [{ key: "trip", label: "Request", ms: total }] };

  // A stored pass answers at once; only a check that ran gets a row.
  const check = answer.check && answer.check.ms >= 1 ? answer.check : null;
  const checkMs = check ? Math.max(0, check.ms - check.heldMs) : 0;
  const region = query.region;
  // One row: without Timing-Allow-Origin the browser only gives the start and the end, so a
  // split at the headers would come from the JS clock and drift with main-thread delay.
  const request = Math.max(0, browserDuration(query.sentAt) ?? query.doneAt - query.sentAt);
  return {
    headline: request,
    total: total + checkMs,
    source: "Spicy Lyrics API",
    node: region ? describeRegion(region) : null,
    region,
    edge: query.edge,
    bytes: answer.bytes ?? null,
    heldMs: check?.heldMs ?? 0,
    steps: [
      ...(check ? [{ key: "check", label: "Client check", ms: checkMs }] : []),
      { key: "prep", label: "Getting ready", ms: query.sentAt - startedAt },
      { key: "trip", label: "Request", ms: request },
      { key: "process", label: "Processing", ms: readyAt - (query.sentAt + request) },
    ].map((step) => ({ ...step, ms: Math.max(0, step.ms) })),
  };
}

const formatMs = (ms: number) => (ms < 1 ? "<1" : String(Math.round(ms)));
function formatWait(ms: number): string {
  if (ms < 1000) return `${formatMs(ms)}ms`;
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${s % 60 ? ` ${s % 60}s` : ""}`;
}
const formatBytes = (bytes: number) =>
  bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`;

const BOLT_PATH = "M9.2 1 3 9.1h4.3L6.6 15 13 6.8H8.6z";

/** An API request under the served cutoff. Cache reads don't count: they never leave the device. */
const isFast = (stats: Stats) =>
  stats.steps.some((step) => step.key === "trip") && stats.headline <= getRemoteConfig().loadStats.fastMs;

function bolt(doc: Document, className: string): SVGSVGElement {
  const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add(className);
  const path = doc.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", BOLT_PATH);
  path.setAttribute("fill", "currentColor");
  svg.append(path);
  return svg;
}

function renderLine(trigger: HTMLElement, stats: Stats): void {
  trigger.replaceChildren(...(isFast(stats) ? [bolt(trigger.ownerDocument, "LoadStatsBolt")] : []), lineText(stats));
}

function lineText(stats: Stats): string {
  const where =
    (stats.node ? `Served from ${stats.node.region}` : null) ??
    (stats.source === "Local DB" ? "from Local DB" : stats.steps[0].key === "local" ? "from cache" : null);
  return `Loaded in ${formatMs(stats.headline)}ms${where ? ` · ${where}` : ""}`;
}

function copyText(stats: Stats): string {
  const parts = [`Spicy Lyrics loaded these lyrics in ${formatMs(stats.headline)}ms`];
  if (stats.node) parts.push(` from ${placeText(stats.node)}`);
  else if (stats.steps[0].key === "local") parts.push(` from ${stats.source === "Local DB" ? "the Local DB" : "the cache"}`);
  return `${parts.join("")}.`;
}

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const element = doc.createElement(tag);
  element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

// Spotify's Space shortcut would otherwise cancel the press and toggle playback.
function keepKeys(element: HTMLElement): void {
  element.addEventListener("keydown", (event) => {
    if (event.key === " " || event.key === "Enter") event.stopPropagation();
  });
}

function buildCard(doc: Document, stats: Stats): HTMLElement {
  const card = el(doc, "div", "SLLoadStatsCard");
  card.popover = "auto";
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-label", "Load stats");

  const head = el(doc, "div", "SLLS-Head");
  const total = el(doc, "div", "SLLS-Total");
  const number = el(doc, "span", "SLLS-Num", formatMs(stats.headline));
  if (isFast(stats)) total.append(bolt(doc, "SLLS-Bolt"));
  total.append(number, el(doc, "span", "SLLS-Unit", "ms"));
  const local = stats.steps[0].key === "local";
  const caption = stats.node
    ? `Served from ${placeText(stats.node)}`
    : local
      ? `From ${stats.source === "Local DB" ? "your Local DB" : "this device's cache"}, no request needed`
      : "For the lyrics request";
  head.append(total, el(doc, "p", "SLLS-Caption", caption));

  const group = (title: string) => {
    const section = el(doc, "section", "SLLS-Group");
    section.append(el(doc, "h3", "SLLS-GroupTitle", title));
    const list = el(doc, "dl", "SLLS-List");
    section.append(list);
    return { section, list };
  };

  // A waterfall: each step's bar starts where the one before it ended.
  const timing = group("Timing");
  const sum = stats.steps.reduce((all, step) => all + step.ms, 0) || 1;
  let start = 0;
  for (const step of stats.steps) {
    const row = el(doc, "div", "SLLS-Row");
    row.dataset.k = step.key;
    const track = el(doc, "span", "SLLS-Track");
    track.setAttribute("aria-hidden", "true");
    const bar = el(doc, "span", "SLLS-Bar");
    bar.style.setProperty("--start", String(start / sum));
    bar.style.setProperty("--share", String(step.ms / sum));
    track.append(bar);
    start += step.ms;
    row.append(el(doc, "dt", "", step.label), track, el(doc, "dd", "", `${formatMs(step.ms)}ms`));
    timing.list.append(row);
  }
  if (stats.steps.length > 1) {
    const row = el(doc, "div", "SLLS-Row SLLS-TotalRow");
    row.append(el(doc, "dt", "", "Start to finish"), el(doc, "dd", "", `${formatMs(stats.total)}ms`));
    timing.list.append(row);
  }
  if (stats.heldMs >= 1) {
    const row = el(doc, "div", "SLLS-Row SLLS-HeldRow");
    row.append(el(doc, "dt", "", "Waited for you"), el(doc, "dd", "", formatWait(stats.heldMs)));
    timing.list.append(row);
  }

  const request = group("Details");
  const fact = (label: string, value: string) => {
    const row = el(doc, "div", "SLLS-Row");
    row.append(el(doc, "dt", "", label), el(doc, "dd", "", value));
    request.list.append(row);
  };
  fact("Source", stats.source);
  if (stats.node?.continent) fact("Continent", stats.node.continent);
  if (stats.region) fact("Route", stats.region);
  if (stats.bytes) fact("Size", formatBytes(stats.bytes));

  const copy = el(doc, "button", "SLLS-Copy", "Copy stats");
  copy.type = "button";
  keepKeys(copy);
  copy.addEventListener("click", async () => {
    const copied = await CopyText(copyText(stats), copy);
    copy.textContent = copied ? "Copied" : "Couldn't copy";
    setTimeout(() => {
      copy.textContent = "Copy stats";
    }, 1600);
  });

  // From the cache, the caption already says where they came from.
  card.append(head, timing.section, ...(local ? [] : [request.section]), copy);

  // Counts up to the number each time it opens, while the bars fill in.
  // The lyrics hold still while it's open, so the line it hangs from doesn't scroll away.
  card.addEventListener("toggle", (event) => HoldAutoScroll((event as ToggleEvent).newState === "open"));

  card.addEventListener("toggle", (event) => {
    if ((event as ToggleEvent).newState !== "open") return;
    const view = doc.defaultView ?? window;
    if (view.matchMedia("(prefers-reduced-motion: reduce)").matches || stats.headline < 1) return;
    const from = view.performance.now();
    const duration = 480;
    const tick = (now: number) => {
      const t = Math.min(1, (now - from) / duration);
      number.textContent = formatMs(stats.headline * (1 - (1 - t) ** 3));
      if (t < 1) view.requestAnimationFrame(tick);
    };
    view.requestAnimationFrame(tick);
  });

  return card;
}

// One per document at most: the main window and the popup each have their own.
const cards = new WeakMap<Document, HTMLElement>();
const built = new Set<HTMLElement>();

/** Drops the cards with the lyrics they belong to, so none is left without its line. */
export function CleanUpLoadStats(): void {
  for (const card of built) card.remove();
  built.clear();
  // Removing an open card fires no toggle event.
  HoldAutoScroll(false);
}

/**
 * Built on the first click, in whichever document the line is in by then. Once the line is
 * the card's invoker, the browser opens and closes it, and a click on the line doesn't
 * count as an outside click that would close it only to open it again.
 */
function attachCard(trigger: HTMLButtonElement, stats: Stats): void {
  if (trigger.popoverTargetElement?.isConnected) return;
  const doc = trigger.ownerDocument;
  const old = cards.get(doc);
  if (old) {
    old.remove();
    built.delete(old);
  }
  const card = buildCard(doc, stats);
  doc.body.append(card);
  cards.set(doc, card);
  built.add(card);
  trigger.popoverTargetElement = card;
}

/** Adds the Load Stats line to the credits block, when the lyrics' load was timed. */
export function ApplyLoadStats(data: any, CreditsElement: HTMLElement): void {
  // Off builds no row: a hidden one would still be pinned and reserve space.
  if (!isExperimentEnabled("loadStats")) return;
  const answer = GetLyricsAnswer(data?.uri);
  let stats = answer && collect(answer);
  if (!answer || !stats) return;

  const row = el(document, "div", "LoadStats");
  const trigger = el(document, "button", "LoadStatsButton");
  trigger.type = "button";
  renderLine(trigger, stats);
  keepKeys(trigger);
  // Runs before the browser's own toggle, which then opens the card set here.
  trigger.addEventListener("click", () => attachCard(trigger, stats!));

  // The browser's timing can arrive after the lyrics are on screen: switch to it then.
  const sentAt = answer.query?.sentAt;
  if (sentAt !== undefined && browserDuration(sentAt) === null) {
    const stop = () => timingListeners.delete(listen);
    const listen = () => {
      if (!trigger.isConnected) return stop();
      if (browserDuration(sentAt) === null) return;
      stop();
      stats = collect(answer);
      if (stats) renderLine(trigger, stats);
    };
    timingListeners.add(listen);
    setTimeout(stop, 5000);
  }
  row.append(trigger);
  CreditsElement.append(row);
}
