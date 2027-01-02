// Syllables and emphasized letters are inline-blocks, and the browser shapes each
// one on its own. The font's kerning between the last letter of one piece and the
// first of the next ("To" + "day", "A" + "V") never happens, so a word sung in
// several syllables shows gaps that the same word written whole doesn't have.
// Each glued seam gets that kerning back as a margin on the piece before it: the
// two pieces' joined width minus their separate widths, in em so it follows the
// lyrics size.

import { FlowWideWordGroups, PiecesOf } from "./FlowWideWordGroups.ts";

const REFERENCE_PX = 100;
const MAX_KERN = 0.3;
const widths = new Map<string, number>();
let context: CanvasRenderingContext2D | null = null;
// Raised when the fonts change, so rows that already have their margins get new ones.
let generation = 0;
const watchedDocuments = new WeakSet<Document>();

function measure(font: string, text: string): number {
  const key = `${font}\u0000${text}`;
  let width = widths.get(key);
  if (width === undefined) {
    context ??= document.createElement("canvas").getContext("2d");
    if (!context) return NaN;
    context.font = font;
    context.fontKerning = "normal";
    width = context.measureText(text).width;
    widths.set(key, width);
  }
  return width;
}

function fontOf(el: HTMLElement): string {
  const style = getComputedStyle(el);
  return `${style.fontStyle} ${style.fontWeight} ${REFERENCE_PX}px ${style.fontFamily}`;
}

function lettersOf(group: Element): HTMLElement[] {
  return PiecesOf(group).filter((piece) => piece.classList.contains("letter"));
}

// The pieces that sit side by side with nothing between them, in reading order.
function runsIn(root: HTMLElement): HTMLElement[][] {
  const runs: HTMLElement[][] = [];
  for (const group of root.querySelectorAll<HTMLElement>(".word-group")) {
    const run: HTMLElement[] = [];
    for (const child of PiecesOf(group)) {
      if (child.classList.contains("letterGroup")) run.push(...lettersOf(child));
      else run.push(child);
    }
    runs.push(run);
  }
  for (const group of root.querySelectorAll<HTMLElement>(".letterGroup")) {
    if (!group.closest(".word-group")) runs.push(lettersOf(group));
  }
  return runs;
}

const pendingFonts = new WeakSet<HTMLElement>();

// A width only holds for the font that was there when it was taken. Before the lyrics
// font's stylesheet arrives, document.fonts.check() passes and the canvas measures a
// fallback, so neither a width nor a margin made from it may outlive a change of fonts.
export const RedoSeamKerning = (root: HTMLElement) => {
  generation += 1;
  widths.clear();
  context = null;
  KernSyllableSeams(root);
  // Which words are too wide for their row was judged in the old font too.
  if (root.isConnected) FlowWideWordGroups(root);
};

function watchFonts(doc: Document) {
  if (watchedDocuments.has(doc)) return;
  watchedDocuments.add(doc);
  doc.fonts.addEventListener("loadingdone", () => RedoSeamKerning(doc.body));
}

export const KernSyllableSeams = (root: HTMLElement) => {
  if (!root.isConnected) return;
  // Before the first measurement, so no load can go unnoticed.
  watchFonts(document);
  watchFonts(root.ownerDocument);
  const mark = String(generation);
  const runs = runsIn(root).filter((run) => run.length > 1 && run[0].dataset.seamsKerned !== mark);
  if (runs.length === 0) return;

  // A font still loading measures as its fallback; wait for it once.
  const fonts = new Set<string>();
  for (const run of runs) for (const piece of run) fonts.add(fontOf(piece));
  // The canvas measures with this document's fonts; in the popup the rows use their own's.
  const unloaded = [...new Set([document.fonts, root.ownerDocument.fonts])].flatMap((set) =>
    [...fonts].filter((font) => !set.check(font)).map((font) => () => set.load(font))
  );
  if (unloaded.length > 0 && !pendingFonts.has(root)) {
    pendingFonts.add(root);
    Promise.all(unloaded.map((load) => load()))
      .catch(() => {})
      .then(() => {
        KernSyllableSeams(root);
        // Which words are too wide for their row was judged in the fallback font too.
        if (root.isConnected) FlowWideWordGroups(root);
      });
    return;
  }

  for (const run of runs) {
    run[0].dataset.seamsKerned = mark;
    for (let i = 0; i < run.length - 1; i++) {
      const before = run[i];
      const after = run[i + 1];
      const a = before.textContent ?? "";
      const b = after.textContent ?? "";
      before.style.marginInlineEnd = "";
      if (!a.trim() || !b.trim() || /\s$/.test(a) || /^\s/.test(b)) continue;
      const font = fontOf(before);
      if (font !== fontOf(after)) continue;
      const kern = (measure(font, a + b) - measure(font, a) - measure(font, b)) / REFERENCE_PX;
      // Real kerning is a fraction of an em. Anything larger means the joined text
      // shaped differently from its parts (a font fallback splitting a syllable
      // into loose letters, say), and the difference isn't a kern to copy.
      if (Number.isFinite(kern) && Math.abs(kern) > 0.001 && Math.abs(kern) <= MAX_KERN) {
        before.style.marginInlineEnd = `${kern.toFixed(4)}em`;
      }
    }
  }
};
