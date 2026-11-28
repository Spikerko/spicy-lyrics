import Global from "../../Global/Global.ts";
import { PageContainer } from "../../Pages/PageView.ts";
import { IsWinterTrack } from "./WinterSnow.ts";
import { $winterAnswers } from "./WinterTracks.ts";
import { $winterAvailable, $frostedLyrics, $snowWhen, getSnowWhen } from "./WinterSnowSettings.tsx";

export function UpdateWinterPage() {
  if (!PageContainer) return;
  const on = getSnowWhen() !== "none" && $frostedLyrics.get() && IsWinterTrack();
  PageContainer.classList.toggle("WinterFrostedLyrics", on);
  watchFinishedLines(on ? PageContainer : null);
}

const FADING_CLASS = "FrostFading";
const FADE_MS = 900;
const ACTIVE = /(^|\s)Active(\s|$)/;

const fadeTimers = new WeakMap<Element, ReturnType<typeof setTimeout>>();

const finishedLines = new MutationObserver((records) => {
  for (const { target, oldValue } of records) {
    if (!(target instanceof HTMLElement) || !target.classList.contains("line")) continue;
    if (!oldValue || !ACTIVE.test(oldValue) || target.classList.contains("Active")) continue;
    target.classList.add(FADING_CLASS);
    clearTimeout(fadeTimers.get(target));
    fadeTimers.set(target, setTimeout(() => target.classList.remove(FADING_CLASS), FADE_MS));
  }
});
let watched: HTMLElement | null = null;

function watchFinishedLines(page: HTMLElement | null) {
  if (page === watched) return;
  finishedLines.disconnect();
  watched = page;
  if (page) finishedLines.observe(page, { subtree: true, attributeFilter: ["class"], attributeOldValue: true });
}

Global.Event.listen("page:open", UpdateWinterPage);
Global.Event.listen("playback:songchange", UpdateWinterPage);
$frostedLyrics.listen(UpdateWinterPage);
$winterAvailable.listen(UpdateWinterPage);
$snowWhen.listen(UpdateWinterPage);
$winterAnswers.listen(UpdateWinterPage);
