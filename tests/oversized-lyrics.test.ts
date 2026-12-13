import { expect, test } from "bun:test";
import { BuildLyricPages, LyricPageOffset } from "../src/utils/Scrolling/OversizedLyricPages.ts";

const rows = (count: number) =>
  Array.from({ length: count }, (_, row) => ({
    top: row * 100,
    bottom: (row + 1) * 100,
    start: row * 1000,
  }));

test("lyrics that fit, or have no usable viewport, keep the normal anchor", () => {
  expect(BuildLyricPages(rows(3), 300)).toEqual([]);
  expect(BuildLyricPages(rows(3), 0)).toEqual([]);
});

test("waits for the first clipped row before showing the remainder as one page", () => {
  const pages = BuildLyricPages(rows(4), 240);
  expect(LyricPageOffset(pages, 1999)).toBe(0);
  expect(LyricPageOffset(pages, 2000)).toBe(160);
  expect(LyricPageOffset(pages, 3000)).toBe(160);
});

test("a single lyric can turn three pages and seeking finds the relevant page", () => {
  const pages = BuildLyricPages(rows(8), 240);
  expect(pages).toEqual([
    { start: 2000, offset: 200 },
    { start: 4000, offset: 400 },
    { start: 6000, offset: 560 },
  ]);
  for (const [position, offset] of [
    [8000, 560],
    [3999, 200],
    [4000, 400],
    [0, 0],
  ])
    expect(LyricPageOffset(pages, position)).toBe(offset);
});

test("overlapping syllable times cannot move a later page backwards", () => {
  const line = rows(6);
  line[4].start = 1500;
  expect(BuildLyricPages(line, 240)).toEqual([
    { start: 2000, offset: 200 },
    { start: 3000, offset: 360 },
  ]);
});
