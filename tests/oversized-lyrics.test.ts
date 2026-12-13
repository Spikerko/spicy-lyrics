import { expect, test } from "bun:test";
import {
  BuildLyricPages,
  LyricPageOffset,
  LyricsMaskViewport,
} from "../src/utils/Scrolling/OversizedLyricPages.ts";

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

test("simultaneous and reversed row times select one destination", () => {
  const line = rows(4);
  line[1].start = 200;
  line[2].start = 200;
  line[3].start = 180;
  const pages = BuildLyricPages(line, 100);
  expect(pages).toEqual([{ start: 200, offset: 300 }]);
  expect(LyricPageOffset(pages, 199)).toBe(0);
  expect(LyricPageOffset(pages, 200)).toBe(300);
});

test("a row taller than the viewport keeps its start reachable", () => {
  const line = [
    { top: 0, bottom: 150, start: 0 },
    { top: 150, bottom: 300, start: 1000 },
  ];
  const pages = BuildLyricPages(line, 60);
  expect(LyricPageOffset(pages, 0)).toBe(0);
  expect(LyricPageOffset(pages, 1000)).toBe(150);
});

test("pinned credits and incoming or outgoing Up Next reserve the bottom once", () => {
  const properties: Record<string, string> = {
    "--SL-LyricsFadeTop": "64px",
    "--SL-LyricsFadeTopLimit": "64px",
    "--SL-LyricsFadeBottom": "56px",
    "--SL-LyricsFadeBottomLimit": "56px",
    "--PinnedCreditsLift": "74px",
    "--SL-LyricsMaskBottomTarget": "80px",
    "--SL-LyricsFadeBottomReserve": "12px",
  };
  const viewport = () => LyricsMaskViewport(380, (name) => properties[name] ?? "");
  expect(viewport()).toEqual({ top: 64, height: 106 });
  properties["--SL-LyricsMaskBottomTarget"] = "0px";
  properties["--SL-LyricsFadeBottomReserve"] = "80px";
  expect(viewport()).toEqual({ top: 64, height: 106 });
  properties["--SL-LyricsFadeBottomReserve"] = "0px";
  expect(viewport()).toEqual({ top: 64, height: 186 });
});

test("popup limits its fades to percentages of the viewport height", () => {
  const properties: Record<string, string> = {
    "--SL-LyricsFadeTop": "64px",
    "--SL-LyricsFadeTopLimit": "25%",
    "--SL-LyricsMaskTopTarget": "12px",
    "--SL-LyricsFadeBottom": "56px",
    "--SL-LyricsFadeBottomLimit": "20%",
    "--PinnedCreditsLift": "40px",
  };
  expect(LyricsMaskViewport(240, (name) => properties[name] ?? "")).toEqual({
    top: 72,
    height: 80,
  });
});
