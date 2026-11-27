import { useStore } from "@nanostores/react";
import { atom } from "nanostores";
import { $experiment, isExperimentEnabled } from "../../../utils/experiments.ts";
import { $backgroundStyle, persistAtom } from "../../../utils/stores.ts";
import { Select, Slider, Toggle } from "../../ReactComponents/SettingsPanel/components.tsx";
import type { GroupDef, SectionDef } from "../../ReactComponents/SettingsPanel/model.ts";
import { getBackgroundStyle } from "../dynamicBackground.ts";

export const $snowAmount = persistAtom<number>("christmasSnowAmount", 100);
export const $snowFrost = persistAtom<boolean>("christmasSnowFrost", true);
export const $snowReactsToMusic = persistAtom<boolean>("christmasSnowReactsToMusic", true);

export const $snowAlways = persistAtom<boolean>("christmasSnowAlways", false);
export const $frostedLyrics = persistAtom<boolean>("christmasFrostedLyrics", true);

export type SnowWhen = "christmas" | "all" | "none";
const SNOW_WHEN: readonly SnowWhen[] = ["christmas", "all", "none"];
export const $snowWhen = persistAtom<SnowWhen>("christmasSnowWhen", "christmas");

export const $christmasEnabled = $experiment("christmas");

export function getSnowWhen(): SnowWhen {
  if (!isExperimentEnabled("christmas")) return "none";
  const when = $snowWhen.get();
  return SNOW_WHEN.includes(when) ? when : "christmas";
}

const useChristmasOff = () => {
  useStore($snowWhen);
  return getSnowWhen() === "none";
};

const useChristmasDisabled = () => useChristmasOff() && "Off: When to Snow is set to No songs.";

const useToggle = (store: typeof $snowFrost) => {
  const on = useStore(store);
  return !useChristmasOff() && on;
};

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const $reducedMotion = atom(reducedMotion.matches);
reducedMotion.addEventListener("change", (event) => $reducedMotion.set(event.matches));

const useSnowAlwaysNeeded = () => {
  useStore($backgroundStyle);
  const reduced = useStore($reducedMotion);
  return getBackgroundStyle() !== "dynamic" || reduced;
};

const useSnowAlwaysDisabled = () => {
  const off = useChristmasDisabled();
  const needed = useSnowAlwaysNeeded();
  return off || (!needed && "Not needed: snow already shows with the Animated background and without reduced motion.");
};

const group: GroupDef = {
  title: "Snow",
  settings: [
    {
      id: "christmasSnowWhen",
      label: "When to Snow",
      description: "Which songs it snows on. No songs turns off everything on this tab.",
      keywords: "christmas snow songs all none off season holiday",
      Control: ({ label }) => {
        useStore($snowWhen);
        return (
          <Select
            label={label}
            value={getSnowWhen()}
            options={[...SNOW_WHEN]}
            labels={["Christmas Songs Only", "All songs", "No songs"]}
            onChange={(v) => $snowWhen.set(v as SnowWhen)}
          />
        );
      },
    },
    {
      id: "christmasSnowAmount",
      label: "Snow Amount",
      description: "How heavily it snows.",
      keywords: "christmas snow flakes density amount",
      stacked: true,
      useDisabled: useChristmasDisabled,
      Control: ({ disabled, label }) => (
        <Slider
          label={label}
          value={useStore($snowAmount)}
          min={25}
          max={200}
          step={25}
          defaultValue={100}
          unit="%"
          onChange={(v) => $snowAmount.set(v)}
          disabled={disabled}
        />
      ),
    },
    {
      id: "christmasSnowReactsToMusic",
      label: "Snow Reacts to Music",
      description:
        "The snow falls faster and blows harder on loud parts, and eases off in quiet ones. Off, it falls at one steady pace.",
      keywords: "christmas snow music beat wind speed",
      useDisabled: useChristmasDisabled,
      Control: ({ disabled, label }) => (
        <Toggle
          label={label}
          checked={useToggle($snowReactsToMusic)}
          onChange={(v) => $snowReactsToMusic.set(v)}
          disabled={disabled}
        />
      ),
    },
    {
      id: "christmasSnowFrost",
      label: "Frost",
      description: "Frost around the edges of the page and the Now Playing sidebar while it snows.",
      keywords: "christmas snow frost ice edges",
      useDisabled: useChristmasDisabled,
      Control: ({ disabled, label }) => (
        <Toggle label={label} checked={useToggle($snowFrost)} onChange={(v) => $snowFrost.set(v)} disabled={disabled} />
      ),
    },
    {
      id: "christmasSnowAlways",
      label: "Always Show Snow",
      description:
        "Snow on the lyrics page whatever the background style, even when your system asks for reduced motion. Off, it only falls over the Animated background and stops for reduced motion.",
      keywords: "christmas snow always background static reduced motion accessibility",
      useDisabled: useSnowAlwaysDisabled,
      Control: ({ disabled, label }) => {
        const always = useToggle($snowAlways);
        const needed = useSnowAlwaysNeeded();
        return (
          <Toggle label={label} checked={always && needed} onChange={(v) => $snowAlways.set(v)} disabled={disabled} />
        );
      },
    },
  ],
};

const lyricsGroup: GroupDef = {
  title: "Lyrics",
  settings: [
    {
      id: "christmasFrostedLyrics",
      label: "Frosted Lyrics",
      description: "On Christmas songs, the glow on the words being sung turns icy. Off, it stays white.",
      keywords: "christmas frost lyrics glow ice line",
      useDisabled: useChristmasDisabled,
      Control: ({ disabled, label }) => (
        <Toggle
          label={label}
          checked={useToggle($frostedLyrics)}
          onChange={(v) => $frostedLyrics.set(v)}
          disabled={disabled}
        />
      ),
    },
  ],
};

const ChristmasIcon = (
  <svg
    width="16"
    height="16"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M8 1.75v12.5M2.6 4.875l10.8 6.25M2.6 11.125l10.8-6.25M6.25 2.75 8 4.25l1.75-1.5M6.25 13.25 8 11.75l1.75 1.5" />
  </svg>
);

export const christmasSection: SectionDef = {
  id: "christmas",
  title: "Christmas",
  icon: ChristmasIcon,
  intro: "Seasonal extras for Christmas songs, here until the new year.",
  $shown: $christmasEnabled,
  groups: () => [group, lyricsGroup],
};
