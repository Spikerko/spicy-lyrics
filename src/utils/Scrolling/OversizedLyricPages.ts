import type { LyricsLine } from "../Lyrics/lyrics.ts";

export type TimedRow = { top: number; bottom: number; start: number };
type Page = { start: number; offset: number };

export function BuildLyricPages(rows: TimedRow[], height: number): Page[] {
  const pages: Page[] = [];
  if (height <= 0 || !rows.length) return pages;
  const limit = rows.reduce((bottom, row) => Math.max(bottom, row.bottom), 0) - height;
  let offset = 0;
  let start = -Infinity;
  for (const row of rows) {
    start = Math.max(start, row.start);
    if (row.bottom <= offset + height) continue;
    const next = Math.min(row.top, limit);
    if (next <= offset) continue;
    // End-align the final page, keeping as much of the current lyric visible as possible.
    if (pages.at(-1)?.start === start) pages.pop();
    pages.push({ start, offset: next });
    offset = next;
  }
  return pages;
}

export function LyricPageOffset(pages: Page[], position: number): number {
  let lo = 0;
  let hi = pages.length;
  while (lo < hi) {
    const middle = (lo + hi) >>> 1;
    if (pages[middle].start <= position) lo = middle + 1;
    else hi = middle;
  }
  return pages[lo - 1]?.offset ?? 0;
}

function AddRow(rows: TimedRow[], row: TimedRow) {
  const previous = rows.at(-1);
  if (previous && row.top < (previous.top + previous.bottom) / 2) {
    previous.top = Math.min(previous.top, row.top);
    previous.bottom = Math.max(previous.bottom, row.bottom);
    previous.start = Math.min(previous.start, row.start);
  } else {
    rows.push(row);
  }
}

function MeasureRows(line: LyricsLine): TimedRow[] {
  const element = line.HTMLElement;
  const rows: TimedRow[] = [];
  for (const word of line.Syllables?.Lead ?? []) {
    if (word.Dot || word.BGWord) continue;
    for (const part of word.LetterGroup && word.Letters?.length ? word.Letters : [word]) {
      const height = part.HTMLElement.offsetHeight;
      if (!height || !part.HTMLElement.textContent?.trim()) continue;
      // Layout coordinates exclude the singing transforms, including Bloom's ripple.
      let top = 0;
      let node: HTMLElement | null = part.HTMLElement;
      while (node && node !== element) {
        top += node.offsetTop;
        node = node.offsetParent as HTMLElement | null;
      }
      if (node) AddRow(rows, { top, bottom: top + height, start: part.StartTime });
    }
  }
  if (!line.Syllables) {
    const bounds = element.getBoundingClientRect();
    const scale = bounds.height / element.offsetHeight || 1;
    const range = element.ownerDocument.createRange();
    // The line's own text nodes exclude romanization and translation below it.
    for (const node of element.childNodes) {
      if (node.nodeType !== Node.TEXT_NODE || !node.textContent?.trim()) continue;
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) {
        const top = (rect.top - bounds.top) / scale;
        AddRow(rows, { top, bottom: (rect.bottom - bounds.top) / scale, start: line.StartTime });
      }
    }
  }
  if (!rows.some((row) => row.start > rows[0].start)) {
    const span = Math.max(0, (line.LeadEndTime ?? line.EndTime) - line.StartTime);
    const height = Math.max(1, rows.at(-1)?.bottom ?? 0);
    for (const row of rows) row.start = line.StartTime + (span * Math.max(0, row.top)) / height;
  }
  return rows;
}

type PageLayout = { rows?: TimedRow[]; height: number; pages: Page[] };
type Viewport = { top: number; height: number };
const layouts = new Map<HTMLElement, PageLayout>();
let scrollElement: HTMLElement | null = null;
let sizeObserver: ResizeObserver | null = null;
let maskObserver: MutationObserver | null = null;
let maskElement: HTMLElement | null = null;
let viewport: Viewport | undefined;
const maskEvents = ["transitionrun", "transitionend", "transitioncancel"] as const;

function InvalidateViewport() {
  viewport = undefined;
}

function OnMaskTransition(event: TransitionEvent) {
  if (
    event.target === maskElement &&
    (event.propertyName === "--SL-LyricsContent_MaskTopPadding" ||
      event.propertyName === "--SL-LyricsContent_MaskBottomPadding")
  )
    InvalidateViewport();
}

export function LyricsMaskViewport(height: number, property: (name: string) => string): Viewport {
  const number = (name: string) => parseFloat(property(name)) || 0;
  const fade = (side: "Top" | "Bottom") => {
    const limit = property(`--SL-LyricsFade${side}Limit`).trim();
    const length = parseFloat(limit) || 0;
    return Math.min(
      number(`--SL-LyricsFade${side}`),
      limit.endsWith("%") ? (height * length) / 100 : length
    );
  };
  // Reserve an incoming overlay immediately and keep room for one still fading out.
  const top =
    fade("Top") +
    Math.max(number("--SL-LyricsMaskTopTarget"), number("--SL-LyricsContent_MaskTopPadding"));
  const bottom =
    fade("Bottom") +
    number("--PinnedCreditsLift") +
    Math.max(number("--SL-LyricsMaskBottomTarget"), number("--SL-LyricsFadeBottomReserve"));
  return { top, height: height - top - bottom };
}

function ReadViewport(container: HTMLElement, content: HTMLElement): Viewport {
  const style = content.ownerDocument.defaultView?.getComputedStyle(content);
  return LyricsMaskViewport(container.clientHeight, (name) => style?.getPropertyValue(name) ?? "");
}

export function ResetOversizedLyricPages() {
  layouts.clear();
  sizeObserver?.disconnect();
  maskObserver?.disconnect();
  for (const event of maskEvents) maskElement?.removeEventListener(event, OnMaskTransition);
  maskElement = null;
  scrollElement = null;
  sizeObserver = null;
  maskObserver = null;
  InvalidateViewport();
}

export function OversizedLyricOffset(
  container: HTMLElement,
  line: LyricsLine,
  position: number
): number | null {
  const element = line.HTMLElement;
  if (line.DotLine || !element.isConnected) return null;
  if (container !== scrollElement) {
    ResetOversizedLyricPages();
    scrollElement = container;
    const view = container.ownerDocument.defaultView;
    sizeObserver = view
      ? new view.ResizeObserver((entries) => {
          InvalidateViewport();
          if (entries.some(({ target }) => target === container)) {
            for (const layout of layouts.values()) {
              layout.height = -Infinity;
              layout.rows = undefined;
            }
          } else
            for (const { target } of entries) {
              const layout = layouts.get(target as HTMLElement);
              if (layout) {
                layout.height = -Infinity;
                layout.rows = undefined;
              }
            }
        })
      : null;
    sizeObserver?.observe(container);
    const box = container.closest(".LyricsContainer");
    maskElement = container.closest<HTMLElement>(".LyricsContent");
    for (const event of maskEvents) maskElement?.addEventListener(event, OnMaskTransition);
    maskObserver = view ? new view.MutationObserver(InvalidateViewport) : null;
    if (box) maskObserver?.observe(box, { attributes: true, attributeFilter: ["class", "style"] });
    if (maskElement && maskElement !== box)
      maskObserver?.observe(maskElement, { attributes: true, attributeFilter: ["class", "style"] });
    const page = container.closest("#SpicyLyricsPage");
    if (page)
      maskObserver?.observe(page, { attributes: true, attributeFilter: ["class", "style"] });
  }
  const visible = (viewport ??= ReadViewport(container, maskElement ?? container));
  let layout = layouts.get(element);
  if (!layout) {
    // Keep the sung line and the line Early Scroll proposes, without observing the song.
    if (layouts.size >= 2) {
      const oldest = layouts.keys().next().value!;
      sizeObserver?.unobserve(oldest);
      layouts.delete(oldest);
    }
    sizeObserver?.observe(element);
    layout = { height: -Infinity, pages: [] };
    layouts.set(element, layout);
  }
  if (layout.height !== visible.height) {
    layout.height = visible.height;
    if (visible.height > 0 && element.offsetHeight > visible.height) {
      layout.rows ??= MeasureRows(line);
      layout.pages = BuildLyricPages(layout.rows, visible.height);
    } else {
      layout.pages = [];
    }
  }
  return layout.pages.length ? LyricPageOffset(layout.pages, position) - visible.top : null;
}
