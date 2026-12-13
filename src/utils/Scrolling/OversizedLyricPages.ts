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

type PageLayout = { inset: number; pages: Page[] } | null;
const layouts = new Map<HTMLElement, PageLayout | undefined>();
let scrollElement: HTMLElement | null = null;
let sizeObserver: ResizeObserver | null = null;
let maskObserver: MutationObserver | null = null;
let maskElement: HTMLElement | null = null;

function InvalidateLayouts() {
  for (const element of layouts.keys()) layouts.set(element, undefined);
}

function OnMaskTransition(event: TransitionEvent) {
  if (event.target === maskElement && event.propertyName === "--SL-LyricsContent_MaskTopPadding")
    InvalidateLayouts();
}

export function ResetOversizedLyricPages() {
  layouts.clear();
  sizeObserver?.disconnect();
  maskObserver?.disconnect();
  maskElement?.removeEventListener("transitionend", OnMaskTransition);
  maskElement = null;
  scrollElement = null;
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
          if (entries.some(({ target }) => target === container)) InvalidateLayouts();
          else
            for (const { target } of entries) {
              if (layouts.has(target as HTMLElement)) layouts.set(target as HTMLElement, undefined);
            }
        })
      : null;
    sizeObserver?.observe(container);
    const box = container.closest(".LyricsContainer");
    maskElement = container.closest<HTMLElement>(".LyricsContent");
    maskElement?.addEventListener("transitionend", OnMaskTransition);
    maskObserver = view ? new view.MutationObserver(InvalidateLayouts) : null;
    if (box) maskObserver?.observe(box, { attributes: true, attributeFilter: ["class", "style"] });
  }
  if (layouts.get(element) === undefined) {
    // Keep the sung line and the line Early Scroll proposes, without observing the song.
    if (!layouts.has(element) && layouts.size >= 2) {
      const oldest = layouts.keys().next().value!;
      sizeObserver?.unobserve(oldest);
      layouts.delete(oldest);
    }
    if (!layouts.has(element)) sizeObserver?.observe(element);
    const height = container.clientHeight;
    const popup = !!container.closest(".spicy-pip-wrapper");
    const fade = popup ? Math.min(64, height * 0.25) : 64;
    const topFade =
      fade +
      (maskElement
        ? parseFloat(
            maskElement.ownerDocument.defaultView
              ?.getComputedStyle(maskElement)
              .getPropertyValue("--SL-LyricsContent_MaskTopPadding") ?? ""
          ) || 0
        : 0);
    const box = container.closest<HTMLElement>(".LyricsContainer");
    const nextUp =
      !popup && box?.classList.contains("NextUpRoom")
        ? parseFloat(box.style.getPropertyValue("--SL-NextUpRoom")) || 0
        : 0;
    const available = height - topFade - fade - nextUp;
    const rows = available > 0 && element.offsetHeight > available ? MeasureRows(line) : [];
    const pages = BuildLyricPages(rows, available);
    layouts.set(element, pages.length ? { inset: topFade, pages } : null);
  }
  const layout = layouts.get(element);
  return layout ? LyricPageOffset(layout.pages, position) - layout.inset : null;
}
