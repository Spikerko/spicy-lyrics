// A word sung in several syllables is one .word-group box. When its syllables
// together are wider than the line, the box would fill the whole row and the next
// word could not share its last wrapped row, so the group is dissolved
// (.WrapFlow, display: contents) and its syllables flow into the line themselves.
// A letter-split word (.letterGroup) wider than the line flows the same way, by its
// letters. Judged from the children's own widths, which don't change when the group does.
// A dissolved group can break between any two of its pieces, which suits Japanese or
// Chinese but would cut a Latin word in it ("gim" + "me") in half, so the pieces of a
// Latin word sit together in an .UnbrokenRun box.
const RUN_CLASS = "UnbrokenRun";
const ENDS_LATIN = /[\p{Script=Latin}\p{N}'’]$/u;
const STARTS_LATIN = /^[\p{Script=Latin}\p{N}'’]/u;

// The [first, last] indexes of pieces that belong to one Latin word. A word wider than
// the room is left out: it has to break somewhere.
export const FindUnbrokenRuns = (
  pieces: { text: string; width: number }[],
  room: number
): [number, number][] => {
  const runs: [number, number][] = [];
  let start = 0;
  let width = 0;
  for (let i = 0; i < pieces.length; i++) {
    width += pieces[i].width;
    const next = pieces[i + 1];
    if (next && ENDS_LATIN.test(pieces[i].text) && STARTS_LATIN.test(next.text)) continue;
    if (i > start && width <= room) runs.push([start, i]);
    start = i + 1;
    width = 0;
  }
  return runs;
};

// A group's syllables or letters, whether or not some sit in an .UnbrokenRun.
export const PiecesOf = (group: Element): HTMLElement[] =>
  Array.from(group.children).flatMap((child) =>
    child.classList.contains(RUN_CLASS) ? Array.from(child.children) : [child]
  ) as HTMLElement[];

const setRuns = (group: HTMLElement, pieces: HTMLElement[], runs: [number, number][]) => {
  const current = Array.from(group.children).filter((c) => c.classList.contains(RUN_CLASS));
  const unchanged =
    current.length === runs.length &&
    runs.every(
      ([first, last], i) =>
        current[i].firstElementChild === pieces[first] &&
        current[i].lastElementChild === pieces[last]
    );
  if (unchanged) return;
  for (const run of current) run.replaceWith(...run.children);
  for (const [first, last] of runs) {
    const run = document.createElement("span");
    run.classList.add(RUN_CLASS);
    pieces[first].before(run);
    run.append(...pieces.slice(first, last + 1));
  }
};

const widthOf = (element: Element): number => {
  if (!element.classList.contains("letterGroup")) return (element as HTMLElement).offsetWidth;
  let width = 0;
  for (const letter of PiecesOf(element)) width += letter.offsetWidth;
  return width;
};

export const FlowWideWordGroups = (Container: HTMLElement) => {
  const groups = Container.querySelectorAll<HTMLElement>(".word-group, .letterGroup");
  const available = new Map<HTMLElement, number>();
  const wide: { group: HTMLElement; pieces: HTMLElement[]; runs: [number, number][] }[] = [];
  const narrow: HTMLElement[] = [];
  for (const group of groups) {
    // A letter group can sit inside a .word-group, so its line isn't always its parent.
    const line = group.classList.contains("letterGroup")
      ? group.closest<HTMLElement>(".line")
      : group.parentElement;
    if (!line) continue;
    let room = available.get(line);
    if (room === undefined) {
      const style = getComputedStyle(line);
      room = line.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      available.set(line, room);
    }
    const pieces = PiecesOf(group);
    const widths = pieces.map(widthOf);
    let width = widths.reduce((sum, w) => sum + w, 0);
    // The space after the word's last syllable sits inside that syllable's box in flow mode.
    const last = pieces[pieces.length - 1];
    // A letter group's space isn't one of its letters, so it was never counted.
    if (last && !last.classList.contains("letterGroup")) {
      width -= parseFloat(getComputedStyle(last, "::after").marginRight) || 0;
    }
    if (width > room) {
      const measured = pieces.map((piece, i) => ({
        text: piece.textContent ?? "",
        width: widths[i],
      }));
      wide.push({ group, pieces, runs: FindUnbrokenRuns(measured, room) });
    } else {
      narrow.push(group);
    }
  }
  for (const { group, pieces, runs } of wide) {
    group.classList.add("WrapFlow");
    setRuns(group, pieces, runs);
  }
  for (const group of narrow) {
    if (!group.classList.contains("WrapFlow")) continue;
    group.classList.remove("WrapFlow");
    setRuns(group, PiecesOf(group), []);
  }
};
