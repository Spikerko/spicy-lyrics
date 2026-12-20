// A word sung in several syllables is one .word-group box. When its syllables
// together are wider than the line, the box would fill the whole row and the next
// word could not share its last wrapped row, so the group is dissolved
// (.WrapFlow, display: contents) and its syllables flow into the line themselves.
// A letter-split word (.letterGroup) wider than the line flows the same way, by its
// letters. Judged from the children's own widths, which don't change when the group does.
const widthOf = (element: Element): number => {
  if (!element.classList.contains("letterGroup")) return (element as HTMLElement).offsetWidth;
  let width = 0;
  for (const letter of element.children) width += (letter as HTMLElement).offsetWidth;
  return width;
};

export const FlowWideWordGroups = (Container: HTMLElement) => {
  const groups = Container.querySelectorAll<HTMLElement>(".word-group, .letterGroup");
  const available = new Map<HTMLElement, number>();
  const wide: HTMLElement[] = [];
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
    let width = 0;
    for (const child of group.children) width += widthOf(child);
    // The space after the word's last syllable sits inside that syllable's box in flow mode.
    const last = group.lastElementChild;
    // A letter group's space isn't one of its letters, so it was never counted.
    if (last && !last.classList.contains("letterGroup")) {
      width -= parseFloat(getComputedStyle(last, "::after").marginRight) || 0;
    }
    (width > room ? wide : narrow).push(group);
  }
  for (const group of wide) group.classList.add("WrapFlow");
  for (const group of narrow) group.classList.remove("WrapFlow");
};
