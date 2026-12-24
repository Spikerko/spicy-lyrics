import { $lyricsContainerExists, $minimalLyricsMode, $seekFadeCompensation } from "../stores.ts";
import { $romanization } from "../uiState.ts";
import Global from "../../components/Global/Global.ts";
import { SpotifyPlayer } from "../../components/Global/SpotifyPlayer.ts";
import { Lyrics } from "./Animator/Main.ts";
import { PageContainer } from "../../components/Pages/PageView.ts";
import { Maid } from "../../modules/Maid.ts";
import { keepAwake, onAnimationFrame } from "../AnimationFrameLoop.ts";

export const ScrollingIntervalTime = Infinity;

export const getLyricsBetweenShow = () => ($minimalLyricsMode.get() ? 5 : 3);

export const SimpleLyricsMode_LetterEffectsStrengthConfig = {
  LongerThan: 1500,
  Longer: {
    Glow: 0.4,
    YOffset: 0.45,
    Scale: 1.103,
  },
  Shorter: {
    Glow: 0.285,
    YOffset: 0.1,
    Scale: 1.09,
  },
};

// Define types for lyrics objects
// Define the AnimatorStore interface for syllables
export interface SyllableAnimatorStore {
  Scale: any;
  YOffset: any;
  Glow: any;
  Opacity?: any;
  [key: string]: any;
}

// Define the AnimatorStore interface for letters
export interface LetterAnimatorStore {
  Scale: any;
  YOffset: any;
  Glow: any;
  [key: string]: any;
}

// Define the AnimatorStore interface for lines
export interface LineAnimatorStore {
  Glow: any;
  [key: string]: any;
}

// Define the Lead item interface for syllables
export interface SyllableLead {
  HTMLElement: HTMLElement;
  StartTime: number;
  EndTime: number;
  TotalTime: number;
  LetterGroup?: boolean;
  Letters?: Array<{
    HTMLElement: HTMLElement;
    StartTime: number;
    EndTime: number;
    AnimatorStore?: LetterAnimatorStore;
  }>;
  BGWord?: boolean;
  Dot?: boolean;
  // Keep Syllable Pace: the letters are timed by the joined word's own syllables.
  Paced?: boolean;
  // A romanized row's joined piece under Keep Syllable Pace: how much of it is
  // lit at each of its syllables' starts (RomanizedRow.ts PieceProgress).
  Pace?: [number, number][];
  AnimatorStore?: SyllableAnimatorStore;
  // Bloom: letters in the whole word this syllable belongs to.
  WordLetters?: number;
  // Bloom: a split syllable of a word sung in several. The whole word's
  // letters swell as one; this syllable's start at FlameOffset among them.
  FlameGroup?: {
    Letters: NonNullable<SyllableLead["Letters"]>;
    StartTime: number;
    EndTime: number;
  };
  FlameOffset?: number;
}

export interface LyricsSyllable {
  HTMLElement: HTMLElement;
  StartTime: number;
  EndTime: number;
  TotalTime?: number;
  Status?: string;
  Syllables?: {
    Lead: SyllableLead[];
  };
  DotLine?: boolean;
  BGLine?: boolean;
  AnimatorStore?: LineAnimatorStore;
  // State the animator last processed this line in, and whether its words are
  // still springing to their sung values after it ended.
  AnimatedState?: "NotSung" | "Active" | "Sung";
  // When the animator saw the line turn Sung (Bloom settles its words from then).
  SungAt?: number;
  // When the lead line's own singing ends; EndTime may run on to the next line.
  LeadEndTime?: number;
  Settling?: boolean;
}

export interface LyricsLine {
  HTMLElement: HTMLElement;
  StartTime: number;
  EndTime: number;
  TotalTime?: number;
  Status?: string;
  DotLine?: boolean;
  Syllables?: {
    Lead: SyllableLead[];
  };
  AnimatorStore?: LineAnimatorStore;
  LeadEndTime?: number;
}

export interface LyricsStatic {
  HTMLElement: HTMLElement;
}

export type LyricsType = "Syllable" | "Line" | "Static";

export const LyricsObject = {
  Types: {
    Syllable: {
      Lines: [] as LyricsSyllable[],
    },
    Line: {
      Lines: [] as LyricsLine[],
    },
    Static: {
      Lines: [] as LyricsStatic[],
    },
  },
};

export let CurrentLineLyricsObject = LyricsObject.Types.Syllable.Lines.length - 1;
export let LINE_SYNCED_CurrentLineLyricsObject = LyricsObject.Types.Line.Lines.length - 1;

export function SetWordArrayInAllLines() {
  LyricsObject.Types.Syllable.Lines.forEach((_, i) => {
    LyricsObject.Types.Syllable.Lines[i].Syllables = {
      Lead: [],
    };
  });
}

export function SetWordArrayInCurentLine() {
  CurrentLineLyricsObject = LyricsObject.Types.Syllable.Lines.length - 1;

  if (CurrentLineLyricsObject >= 0) {
    LyricsObject.Types.Syllable.Lines[CurrentLineLyricsObject].Syllables = {
      Lead: [],
    };
  }
}

export function SetWordArrayInCurentLine_LINE_SYNCED() {
  LINE_SYNCED_CurrentLineLyricsObject = LyricsObject.Types.Line.Lines.length - 1;

  if (LINE_SYNCED_CurrentLineLyricsObject >= 0) {
    LyricsObject.Types.Line.Lines[LINE_SYNCED_CurrentLineLyricsObject].Syllables = {
      Lead: [],
    };
  }
}

export function ClearLyricsContentArrays() {
  LyricsObject.Types.Syllable.Lines = [];
  LyricsObject.Types.Line.Lines = [];
  LyricsObject.Types.Static.Lines = [];
}

// const THROTTLE_TIME = 0;

// Using underscore prefix to indicate it's intentionally unused but kept for future use
// eslint-disable-next-line @typescript-eslint/no-unused-vars
/* const _LyricsInterval = new IntervalManager(THROTTLE_TIME, () => {
  if (!$lyricsContainerExists.get()) return;
  const progress = SpotifyPlayer.GetPosition();
  Lyrics.TimeSetter(progress);
  Lyrics.Animate(progress);
}).Start(); */
/* 
let lastLyric = "";

const logLyric = (lyric: string) => {
  if (lyric !== lastLyric) {
    console.log(lyric)
  }
  lastLyric = lyric;
}
 */
/** Where the lyrics were last animated to. */
let animatedPosition = -1;

const LyricsInterval = () => {
  /* { // Logging Line part
    const currentLyrics = storage.get("currentLyricsData") as string;
    if (currentLyrics != null && currentLyrics != "" && !currentLyrics?.includes("NO_LYRICS")) {
      const parsedLyricsData = JSON.parse(currentLyrics);
      const staticLyricsData = convertToStaticLyrics(parsedLyricsData);

      if (parsedLyricsData.Type !== "Static") {
        // Find the currently active line based on progress (ms) and Content's StartTime/EndTime (s)
        const currentTimeSec = progress / 1000;
        let activeLineIndex = -1;
        if (parsedLyricsData.Type === "Syllable") {
          // For Syllable type, StartTime and EndTime are in line.Lead
          activeLineIndex = parsedLyricsData.Content.findIndex(
            (line: { Lead?: { StartTime: number; EndTime: number } }) =>
              line.Lead &&
              currentTimeSec >= line.Lead.StartTime &&
              currentTimeSec <= line.Lead.EndTime
          );
        } else if (parsedLyricsData.Type === "Line") {
          // For Line type, StartTime and EndTime are directly on the line
          activeLineIndex = parsedLyricsData.Content.findIndex(
            (line: { StartTime: number; EndTime: number }) =>
              currentTimeSec >= line.StartTime && currentTimeSec <= line.EndTime
          );
        }
        /* console.log("active line index", activeLineIndex);
        console.log("currentTimeSec", currentTimeSec);
        console.log("static lyrics data", staticLyricsData);
        console.log("source lyrics data", parsedLyricsData); *
        if (
          activeLineIndex !== -1 &&
          activeLineIndex < staticLyricsData.Lines.length
        ) {
          const activeLine = staticLyricsData.Lines[activeLineIndex];
          console.log(activeLine.Text);
        }
      }
    }
  } */

  if ($lyricsContainerExists.get()) {
    const progress = SpotifyPlayer.GetPosition();
    // Every move leaves springs to settle, so after a pause or a paused seek the frames run on.
    if (progress !== animatedPosition) keepAwake();
    animatedPosition = progress;
    Lyrics.TimeSetter(progress);
    Lyrics.Animate(progress);
  }
};

// Paused and settled, the lyrics stand still. The position is checked as well as the play state,
// so a paused seek, or a play event that never came, still gets the lyrics moving.
onAnimationFrame(
  LyricsInterval,
  () =>
    !!$lyricsContainerExists.get() &&
    (SpotifyPlayer.IsPlaying || SpotifyPlayer.GetPosition() !== animatedPosition)
);

// While paused, these change what's on screen without the position moving.
for (const event of [
  "playback:playpause",
  "playback:songchange",
  "song:seek",
  "lyrics:apply",
  "page:open",
  "fullscreen:open",
  "fullscreen:exit",
  "compact-mode:enable",
  "compact-mode:disable",
  "nowbar:open",
  "nowbar:close",
  "nowbar:side-swap:after",
  "canvas-stage:change",
  "motion-artwork:verdict",
  "view-switch:changed",
]) {
  Global.Event.listen(event, () => keepAwake());
}
$lyricsContainerExists.listen(() => keepAwake());

// Scrolling mounts lines that haven't been animated yet, and a click or a key can change a setting.
for (const type of ["scroll", "wheel", "pointerdown", "pointerup", "keydown", "resize"]) {
  window.addEventListener(type, () => PageContainer && keepAwake(), { capture: true, passive: true });
}

// Define proper types for event listener variables
let LinesEvListenerMaid: Maid | null = null;
let LinesEvListenerExists: boolean = false;

// Spotify fades audio in for roughly this long after a seek, so landing exactly
// on a line's start swallows its first syllable on faster songs.
const SEEK_FADE_COMPENSATION_MS = 300;

function SeekToLineStart(startTime: number) {
  const target = $seekFadeCompensation.get()
    ? Math.max(0, startTime - SEEK_FADE_COMPENSATION_MS)
    : startTime;
  SpotifyPlayer.Seek(target);
  Global.Event.evoke("song:seek", target);
}

// Define proper type for event parameter
function LinesEvListener(e: MouseEvent) {
  const target = e.target as HTMLElement;
  if (target.classList.contains("line")) {
    let startTime: number | undefined;

    LyricsObject.Types.Line.Lines.forEach((line) => {
      if (line.HTMLElement === target) {
        startTime = line.StartTime;
        if (line.Syllables?.Lead && line.Syllables.Lead.length > 0) {
          startTime = line.Syllables.Lead[0].StartTime;
        }
      }
    });

    if (startTime !== undefined) SeekToLineStart(startTime);
  } else if (target.classList.contains("word")) {
    let startTime: number | undefined;

    LyricsObject.Types.Syllable.Lines.forEach((line) => {
      if (line.Syllables?.Lead) {
        line.Syllables.Lead.forEach((word, _, array) => {
          if (word.HTMLElement === target) {
            startTime = line.StartTime;
            if (array.length > 0) {
              startTime = array[0].StartTime;
            }
          }
        });
      }
    });

    if (startTime !== undefined) SeekToLineStart(startTime);
  } else if (target.classList.contains("Emphasis")) {
    let startTime: number | undefined;

    LyricsObject.Types.Syllable.Lines.forEach((line) => {
      if (line.Syllables?.Lead) {
        line.Syllables.Lead.forEach((word, _, array) => {
          if (word?.Letters) {
            word.Letters.forEach((letter) => {
              if (letter.HTMLElement === target) {
                startTime = line.StartTime;
                if (array.length > 0) {
                  startTime = array[0].StartTime;
                }
              }
            });
          }
        });
      }
    });

    if (startTime !== undefined) SeekToLineStart(startTime);
  }
}

export function addLinesEvListener() {
  if (LinesEvListenerExists) return;
  LinesEvListenerExists = true;

  LinesEvListenerMaid = new Maid();

  const el = PageContainer?.querySelector<HTMLElement>(
    ".LyricsContainer .LyricsContent"
  );
  if (!el) return;

  // Add event listener and store a reference to the handler function
  el.addEventListener("click", LinesEvListener);

  // Store a cleanup function in the Maid instead of the event listener result
  LinesEvListenerMaid.Give(() => {
    el.removeEventListener("click", LinesEvListener);
  });
}

export function removeLinesEvListener() {
  if (!LinesEvListenerExists) return;
  LinesEvListenerExists = false;

  const el = PageContainer?.querySelector<HTMLElement>(
    ".LyricsContainer .LyricsContent"
  );
  if (!el) return;

  el.removeEventListener("click", LinesEvListener);

  if (LinesEvListenerMaid) {
    LinesEvListenerMaid.Destroy();
    LinesEvListenerMaid = null;
  }
}

export let isRomanized = $romanization.get();

export const setRomanizedStatus = (val: boolean) => {
  isRomanized = val;
  $romanization.set(val);
};

export const preHiddenDotLineMs = 500;
export const getInterludeTimePadding = () => (preHiddenDotLineMs + 50) * -1;
// Bloom in Popup Lyrics and the Now Playing card scrolls to a line early.
// From then on, lines above it that have finished singing show as sung, even
// where their time runs on to the next line. -1 when nothing scrolled early.
export let EarlySungBefore = -1;
export const setEarlySungBefore = (index: number) => {
  EarlySungBefore = index;
};
