import { useStore } from "@nanostores/react";
import { atom, computed } from "nanostores";
import { getRemoteConfig, onRemoteConfigChange } from "../../../utils/remoteConfig.ts";
import { $backgroundStyle, persistAtom } from "../../../utils/stores.ts";
import { $ttmlReviewer } from "../../../utils/ttmlReviewer.ts";
import { Select, Slider, Toggle } from "../../ReactComponents/SettingsPanel/components.tsx";
import type { GroupDef, SectionDef } from "../../ReactComponents/SettingsPanel/model.ts";
import { getBackgroundStyle } from "../dynamicBackground.ts";
import { ClearWinterTrackCache } from "./WinterTracks.ts";

export const $snowAmount = persistAtom<number>("winterSnowAmount", 100);
export const $snowFrost = persistAtom<boolean>("winterSnowFrost", true);
export const $snowReactsToMusic = persistAtom<boolean>("winterSnowReactsToMusic", true);

export const $snowAlways = persistAtom<boolean>("winterSnowAlways", false);
export const $frostedLyrics = persistAtom<boolean>("winterFrostedLyrics", true);

export type SnowWhen = "winter" | "all" | "none";
const SNOW_WHEN: readonly SnowWhen[] = ["winter", "all", "none"];
export const $snowWhen = persistAtom<SnowWhen>("winterSnowWhen", "winter");

const $remoteOn = atom(getRemoteConfig().pebbles.enabled);
onRemoteConfigChange((config) => $remoteOn.set(config.pebbles.enabled));

/** The Winter tab and everything on it exist only while the remote config turns them on, and never in TTML Reviewer mode. */
export const $winterAvailable = computed([$remoteOn, $ttmlReviewer], (remote, reviewer) => remote && !reviewer);

/** The user's choice, even while something else keeps the snow off. */
const chosenSnowWhen = (): SnowWhen => {
  const when = $snowWhen.get();
  return SNOW_WHEN.includes(when) ? when : "winter";
};

export function getSnowWhen(): SnowWhen {
  if (!$winterAvailable.get()) return "none";
  return chosenSnowWhen();
}

const useWinterDisabled = () => useStore($snowWhen) === "none" && "Off: When to Snow is set to No songs.";

// The stored choice, also while the row is disabled, so turning everything off doesn't look like a reset.
const useToggle = (store: typeof $snowFrost) => useStore(store);

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const $reducedMotion = atom(reducedMotion.matches);
reducedMotion.addEventListener("change", (event) => $reducedMotion.set(event.matches));

const useSnowAlwaysNeeded = () => {
  useStore($backgroundStyle);
  const reduced = useStore($reducedMotion);
  return getBackgroundStyle() !== "dynamic" || reduced;
};

const useSnowAlwaysDisabled = () => {
  const off = useWinterDisabled();
  const needed = useSnowAlwaysNeeded();
  return off || (!needed && "Not needed: snow already shows with the Animated background and without reduced motion.");
};

const group: GroupDef = {
  title: "Snow",
  settings: [
    {
      id: "winterSnowWhen",
      label: "When to Snow",
      description: "Which songs it snows on. No songs turns off everything on this tab.",
      keywords: "winter snow songs all none off season holiday",
      Control: ({ label }) => {
        useStore($snowWhen);
        return (
          <Select
            label={label}
            value={chosenSnowWhen()}
            options={[...SNOW_WHEN]}
            labels={["Winter Songs Only", "All songs", "No songs"]}
            onChange={(v) => $snowWhen.set(v as SnowWhen)}
          />
        );
      },
    },
    {
      id: "winterSnowAmount",
      label: "Snow Amount",
      description: "How heavily it snows.",
      keywords: "winter snow flakes density amount",
      stacked: true,
      useDisabled: useWinterDisabled,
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
      id: "winterSnowReactsToMusic",
      label: "Snow Reacts to Music",
      description:
        "The snow falls faster and blows harder on loud parts, and eases off in quiet ones. Off, it falls at one steady pace.",
      keywords: "winter snow music beat wind speed",
      useDisabled: useWinterDisabled,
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
      id: "winterSnowFrost",
      label: "Frost",
      description: "Frost around the edges of the page and the Now Playing sidebar while it snows.",
      keywords: "winter snow frost ice edges",
      useDisabled: useWinterDisabled,
      Control: ({ disabled, label }) => (
        <Toggle label={label} checked={useToggle($snowFrost)} onChange={(v) => $snowFrost.set(v)} disabled={disabled} />
      ),
    },
    {
      id: "winterSnowAlways",
      label: "Always Show Snow",
      description:
        "Snow on the lyrics page whatever the background style, even when your system asks for reduced motion. Off, it only falls over the Animated background and stops for reduced motion.",
      keywords: "winter snow always background static reduced motion accessibility",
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
      id: "winterFrostedLyrics",
      label: "Frosted Lyrics",
      description: "On winter songs, the glow on the words being sung turns icy. Off, it stays white.",
      keywords: "winter frost lyrics glow ice line",
      useDisabled: useWinterDisabled,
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

const WinterIcon = (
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
    {[0, 60, 120].map((angle) => (
      <path
        key={angle}
        transform={`rotate(${angle} 8 8)`}
        d="M8 1.5v13M6.6 2.2 8 3.6l1.4-1.4M6.6 13.8 8 12.4l1.4 1.4"
      />
    ))}
  </svg>
);

const cacheGroup: GroupDef = {
  title: "Winter Songs",
  settings: [
    {
      id: "winterClearCache",
      label: "Clear Winter Song Cache",
      description: "Forget which songs are on the winter list, so each one is checked again when it plays.",
      keywords: "winter songs cache clear reset list",
      Control: () => (
        <button type="button" className="sl-sp-btn" onClick={() => void ClearWinterTrackCache()}>
          Clear
        </button>
      ),
    },
  ],
};

export const winterSection: SectionDef = {
  id: "winter",
  title: "Winter",
  icon: WinterIcon,
  intro: "Seasonal extras for winter songs, here until the new year.",
  $shown: $winterAvailable,
  groups: () => [group, lyricsGroup, cacheGroup],
};
