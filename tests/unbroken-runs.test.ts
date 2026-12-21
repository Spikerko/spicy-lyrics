import { expect, test } from "bun:test";
import { FindUnbrokenRuns } from "../src/utils/Lyrics/Applyer/Utils/FlowWideWordGroups.ts";

const pieces = (...texts: string[]) => texts.map((text) => ({ text, width: text.length * 10 }));

test("keeps a Latin word's syllables together and leaves the Japanese around it free", () => {
  expect(FindUnbrokenRuns(pieces("一", "生", "gim", "me"), 100)).toEqual([[2, 3]]);
  expect(FindUnbrokenRuns(pieces("gim", "me", "な", "ba", "by"), 100)).toEqual([
    [0, 1],
    [3, 4],
  ]);
});

test("judges the seam, not the whole syllable", () => {
  expect(FindUnbrokenRuns(pieces("生gim", "me!", "な"), 100)).toEqual([[0, 1]]);
  expect(FindUnbrokenRuns(pieces("don", "'t"), 100)).toEqual([[0, 1]]);
  expect(FindUnbrokenRuns(pieces("oh ", "yeah"), 100)).toEqual([]);
});

test("a Latin word wider than the room can still break", () => {
  expect(FindUnbrokenRuns(pieces("な", "gim", "me"), 40)).toEqual([]);
});

test("text without Latin letters has no runs", () => {
  expect(FindUnbrokenRuns(pieces("そ", "れ", "故"), 100)).toEqual([]);
});
