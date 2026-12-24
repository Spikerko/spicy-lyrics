import BlobURLMaker from "../../utils/BlobURLMaker.ts";
import { GetCurrentLyricsContainerInstance } from "../../utils/Lyrics/Applyer/CreateLyricsContainer.ts";
import { FormatPlaybackTime, SongProgressBar } from "./../../utils/Lyrics/SongProgressBar.ts";
import { QueueForceScroll, ResetLastLine } from "../../utils/Scrolling/ScrollToActiveLine.ts";
import {
  $releaseYearPosition,
  $showVolumeSlider,
  $timelineOutsideMediaContent,
} from "../../utils/stores.ts";
import { GetReleaseYear, PeekReleaseYear, type ReleaseYearQuery } from "../../utils/releaseYear.ts";
import { onExperimentChange } from "../../utils/experiments.ts";
import { $isNowBarOpen, $nowBarSide } from "../../utils/uiState.ts";
import Global from "../Global/Global.ts";
import Session from "../Global/Session.ts";
import { SpotifyPlayer } from "../Global/SpotifyPlayer.ts";
import PageView, { PageContainer } from "../Pages/PageView.ts";
import { Icons } from "../Styling/Icons.ts";
import Fullscreen, {
  CleanupMediaBox,
  IsFullscreenClosing,
  SetControlsDragLock,
} from "./Fullscreen.ts";
import { IsPIP } from "./PopupLyrics.ts";
import { IsCompactMode } from "./CompactMode.ts";
import { Maid } from "../../modules/Maid.ts";
import Scheduler from "../../modules/Scheduler.ts";
import Whentil from "../../modules/Whentil.ts";
import Logger from "../../utils/Logger.ts";

const nowBarLogger = new Logger("Now Bar");

// Spicetify's wrapper rescans every element's computed style on each childList
// mutation, and textContent always replaces the text node. Editing it in place doesn't.
function setText(el: HTMLElement, text: string): void {
  const node = el.firstChild;
  if (node && node === el.lastChild && node.nodeType === Node.TEXT_NODE) {
    if (node.nodeValue !== text) node.nodeValue = text;
  } else if (el.textContent !== text) {
    el.textContent = text;
  }
}

// The readout over a hovered or dragged track: what a click there would set. It follows
// the pointer through `translate`, so tracking never touches layout; CSS places the other axis.
function CreateScrubPreview(host: HTMLElement, keepInsideHost: boolean) {
  const el = document.createElement("div");
  el.className = "ScrubPreview";
  el.setAttribute("aria-hidden", "true");
  host.appendChild(el);

  return {
    /** `point` is the screen coordinate on the track's long axis the preview points at. */
    Show: (text: string, point: number, vertical: boolean) => {
      setText(el, text);
      el.classList.toggle("Vertical", vertical);
      // Undo any scale on the overlay (the artwork's press shrink) to get layout px.
      const rect = host.getBoundingClientRect();
      const scale = vertical
        ? rect.height / (host.offsetHeight || 1)
        : rect.width / (host.offsetWidth || 1);
      const offset = (point - (vertical ? rect.top : rect.left)) / (scale || 1);
      if (vertical) {
        el.style.translate = `0 ${offset}px`;
      } else if (!keepInsideHost) {
        el.style.translate = `${offset}px 0`;
      } else {
        // Measured each time: the host reads above have already laid the page out, so
        // this costs no extra layout, and it follows the type when the window resizes it.
        const half = el.offsetWidth / 2;
        const max = host.offsetWidth - half;
        el.style.translate = `${Math.max(half, Math.min(max, offset))}px 0`;
      }
      el.classList.add("Visible");
    },
    Hide: () => el.classList.remove("Visible"),
  };
}

// Define interfaces for our control instances
interface PlaybackControlsInstance {
  Apply: () => void;
  CleanUp: () => void;
  GetElement: () => HTMLElement;
}

interface SongProgressBarInstance {
  Apply: () => void;
  CleanUp: () => void;
  GetElement: () => HTMLElement;
}

interface VolumeControlInstance {
  Apply: () => void;
  CleanUp: () => void;
  GetElement: () => HTMLElement;
  /** Render an externally-originated level without echoing it back to Spotify. */
  SetVolume: (volume: number) => void;
  IsDragging: () => boolean;
}

let ActivePlaybackControlsInstance: PlaybackControlsInstance | null = null;
let ActiveVolumeControlInstance: VolumeControlInstance | null = null;
// Last non-zero volume, so a mute tap can restore it. Module-level because the
// fullscreen overlay (and with it the volume capsule) is rebuilt often.
let lastAudibleVolume = 0;
// Unmuting when nothing audible was ever seen (e.g. Spotify started muted).
const DEFAULT_UNMUTE_VOLUME = 0.5;
const ActiveSongProgressBarInstance_Map = new Map<string, any>();
let ActiveSetupSongProgressBarInstance: SongProgressBarInstance | null = null;

let ActiveHeartMaid: Maid | null = null;

// let ActiveArtworkHlsInstance: Hls | null = null;

/* export function DestroyArtworkHlsInstance() {
    ActiveArtworkHlsInstance?.destroy();
    ActiveArtworkHlsInstance = null;
} */

export const NowBarObj = {
  Open: false,
};

/* const ActiveMarquees = new Map();

/**
 * Accurately measures the width of text content
 * @param text The text to measure
 * @param font Optional font specification
 * @returns Width of the text in pixels
 *
function measureTextWidth(text: string, font?: string): number {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    if (!context) return 0;

    // Use computed font from the document or specified font
    if (!font) {
        font = window.getComputedStyle(document.body).font;
    }

    context.font = font;
    const metrics = context.measureText(text);
    return metrics.width;
}

function ApplyMarquee(baseWidth, elementWidth, name) {
    const style = document.createElement("style");
    style.innerHTML = `
        @keyframes marquee_${name} {
             0%, 10% {
                transform: translateX(0);
            }
            45%, 55% {
                transform: translateX(calc(-${baseWidth} - calc(${elementWidth} + calc(${baseWidth} / 1.5))));
            }
            90%, 100% {
                transform: translateX(0);
            }
        }
    `;
    style.id = `spicy-lyrics-marquee_${name}`;
    document.head.appendChild(style);
    ActiveMarquees.set(name, style);
    return {
        cleanup: () => {
            style.remove();
            ActiveMarquees.delete(name);
        },
        getElement: () => style,
        getName: () => name,
        getComputedName: () => `marquee_${name}`,
    };
} */

let NowBarFullscreenMaid: Maid | null = null;

function PositionTimelineElement(TimelineElem: HTMLElement) {
  const forceInsideMediaContent = IsCompactMode() || IsPIP || !$timelineOutsideMediaContent.get();
  if (forceInsideMediaContent) {
    // In CompactMode, PIP, or when setting is off: place inside .MediaContent
    const MediaContent = PageContainer?.querySelector<HTMLElement>(
      ".ContentBox .NowBar .Header .MediaBox .MediaContent"
    );
    if (MediaContent && TimelineElem.parentNode !== MediaContent) {
      MediaContent.appendChild(TimelineElem);
    }
  } else {
    // Setting is on and no forced-inside condition: place in .Header before .Metadata
    const Header = PageContainer?.querySelector<HTMLElement>(".ContentBox .NowBar .Header");
    const Metadata = Header?.querySelector<HTMLElement>(".Metadata");
    if (Header && Metadata && TimelineElem.parentNode !== Header) {
      Header.insertBefore(TimelineElem, Metadata);
    }
  }
}

function RepositionTimeline() {
  if (!ActiveSetupSongProgressBarInstance) return;
  const TimelineElem = ActiveSetupSongProgressBarInstance.GetElement();
  if (!TimelineElem) return;
  PositionTimelineElement(TimelineElem);
}

function OpenNowBar(skipSaving: boolean = false) {
  const NowBar = PageContainer?.querySelector(".ContentBox .NowBar");
  if (!NowBar) return;
  const spicyLyricsPage = PageContainer;
  UpdateNowBar(true);
  NowBar.classList.add("Active");

  if (spicyLyricsPage) {
    const wasOpen = spicyLyricsPage.classList.contains("NowBarStatus__Open");
    spicyLyricsPage.classList.remove("NowBarStatus__Closed");
    spicyLyricsPage.classList.add("NowBarStatus__Open");
    if (!wasOpen) Global.Event.evoke("nowbar:open", null);
  }

  if (!skipSaving) $isNowBarOpen.set(true);

  setTimeout(() => {
    // console.log("Resizing Lyrics Container");
    GetCurrentLyricsContainerInstance()?.Resize();
    // console.log("Forcing Scroll");
    QueueForceScroll();
  }, 10);

  if (Fullscreen.IsOpen) {
    const MediaBox = PageContainer?.querySelector(
      ".ContentBox .NowBar .Header .MediaBox .MediaContent"
    );

    if (!MediaBox) return;

    const existingPlaybackControls = MediaBox.querySelector(".PlaybackControls");
    if (existingPlaybackControls) {
      MediaBox.removeChild(existingPlaybackControls);
    }

    // Let's Apply more data into the fullscreen mode.
    {
      const AppendQueue: HTMLElement[] = [];
      if (NowBarFullscreenMaid && !NowBarFullscreenMaid?.IsDestroyed()) {
        NowBarFullscreenMaid.Destroy();
      }
      NowBarFullscreenMaid = new Maid();
      {
        /* const AlbumNameElement = document.createElement("div");
                AlbumNameElement.classList.add("AlbumData");
                AlbumNameElement.innerHTML = `<span>${SpotifyPlayer.GetAlbumName()}</span>`;
                AppendQueue.push(AlbumNameElement); */
        const HeartElement = document.createElement("div");
        HeartElement.classList.add("Heart");
        HeartElement.innerHTML = Icons.Heart;
        ActiveHeartMaid = NowBarFullscreenMaid.Give(new Maid());

        // Make SVG elements non-interactive to prevent them from capturing clicks
        const svgElement = HeartElement.querySelector("svg");
        if (svgElement) {
          svgElement.style.pointerEvents = "none";
          // Also set pointer-events: none for all child paths
          const paths = svgElement.querySelectorAll("path");
          paths.forEach((path) => {
            path.style.pointerEvents = "none";
          });
        }

        const onclick = () => {
          if (SpotifyPlayer.GetContentType() === "episode") return;

          const IsLiked = SpotifyPlayer.IsLiked();
          if (IsLiked) {
            HeartElement.classList.remove("Filled");
            HeartElement.classList.remove("press02");
            HeartElement.classList.add("reverse_press02");
            setTimeout(() => {
              HeartElement.classList.remove("reverse_press02");
            }, 160);
          } else {
            HeartElement.classList.add("Filled");
            HeartElement.classList.remove("reverse_press02");
            HeartElement.classList.add("press02");
            setTimeout(() => {
              HeartElement.classList.remove("press02");
            }, 100);
          }

          SpotifyPlayer.ToggleLike();
        };

        HeartElement.addEventListener("click", onclick);
        ActiveHeartMaid.Give(() => {
          HeartElement.removeEventListener("click", onclick);
        });

        let lastStatus: boolean | null = null;
        ActiveHeartMaid.Give(
          Scheduler.Interval(() => {
            const IsLiked = SpotifyPlayer.IsLiked();
            if (IsLiked === lastStatus) return;
            lastStatus = IsLiked;
            if (IsLiked) {
              HeartElement.classList.add("Filled");
            } else {
              HeartElement.classList.remove("Filled");
            }
          }, 50)
        );

        AppendQueue.push(HeartElement);
      }

      const SetupPlaybackControls = () => {
        const setShuffleVisual = (el: Element | null, type: string) => {
          el?.classList.toggle("Enabled", type !== "none");
          el?.classList.toggle("Smart", type === "smart");
        };

        const ControlsElement = document.createElement("div");
        ControlsElement.classList.add("PlaybackControls");
        ControlsElement.innerHTML = `
                    <div class="PlaybackControl ShuffleToggle">
                        ${Icons.Shuffle}
                    </div>
                    ${Icons.PrevTrack}
                    <div class="PlaybackControl PlayStateToggle ${
                      SpotifyPlayer.IsPlaying ? "Playing" : "Paused"
                    }">
                        ${SpotifyPlayer.IsPlaying ? Icons.Pause : Icons.Play}
                    </div>
                    ${Icons.NextTrack}
                    <div class="PlaybackControl LoopToggle">
                        ${SpotifyPlayer.LoopType === "track" ? Icons.LoopTrack : Icons.Loop}
                    </div>
                `;

        if (SpotifyPlayer.LoopType !== "none") {
          const loopToggle = ControlsElement.querySelector(".LoopToggle");
          if (loopToggle) {
            loopToggle.classList.add("Enabled");
          }
        }

        setShuffleVisual(ControlsElement.querySelector(".ShuffleToggle"), SpotifyPlayer.ShuffleType);

        const controlsMaid = new Maid();

        // Find all playback controls
        const playbackControls = ControlsElement.querySelectorAll(".PlaybackControl");

        // Add event listeners to each control with named functions
        playbackControls.forEach((control) => {
          const pressHandler = () => { control.classList.add("Pressed"); };
          const releaseHandler = () => { control.classList.remove("Pressed"); };

          control.addEventListener("mousedown", pressHandler);
          control.addEventListener("touchstart", pressHandler);
          control.addEventListener("mouseup", releaseHandler);
          control.addEventListener("mouseleave", releaseHandler);
          control.addEventListener("touchend", releaseHandler);

          controlsMaid.Give(() => {
            control.removeEventListener("mousedown", pressHandler);
            control.removeEventListener("touchstart", pressHandler);
            control.removeEventListener("mouseup", releaseHandler);
            control.removeEventListener("mouseleave", releaseHandler);
            control.removeEventListener("touchend", releaseHandler);
          });
        });

        const PlayPauseControl = ControlsElement.querySelector(".PlayStateToggle");
        const PrevTrackControl = ControlsElement.querySelector(".PrevTrack");
        const NextTrackControl = ControlsElement.querySelector(".NextTrack");
        const ShuffleControl = ControlsElement.querySelector(".ShuffleToggle");
        const LoopControl = ControlsElement.querySelector(".LoopToggle");

        // Create named handlers for click events
        const playPauseHandler = () => {
          SpotifyPlayer.TogglePlayState();
        };

        const prevTrackHandler = () => {
          SpotifyPlayer.Skip.Prev();
        };

        const nextTrackHandler = () => {
          SpotifyPlayer.Skip.Next();
        };

        // Smart shuffle has no player API, only Spotify's own button, which steps off -> shuffle ->
        // smart -> off. Clicking that button makes this one follow the same cycle; the player-state
        // poll then updates the icon. Looked up in the player controls only: elsewhere a label can
        // hold a playlist's or an artist's name ("Play Shuffle Mix").
        const shuffleHandler = () => {
          if (!ShuffleControl) return;

          const native = document.querySelector<HTMLButtonElement>(
            ":is([data-testid='player-controls'], .player-controls) button[aria-label*='huffle' i]"
          );
          if (native) {
            native.click();
            return;
          }

          if (SpotifyPlayer.ShuffleType === "none") {
            SpotifyPlayer.ShuffleType = "normal";
            setShuffleVisual(ShuffleControl, "normal");
            Spicetify.Player.setShuffle(true);
          } else {
            SpotifyPlayer.ShuffleType = "none";
            setShuffleVisual(ShuffleControl, "none");
            Spicetify.Player.setShuffle(false);
          }
        };

        const loopHandler = () => {
          if (!LoopControl) return;

          if (SpotifyPlayer.LoopType === "none") {
            LoopControl.classList.add("Enabled");
          } else {
            LoopControl.classList.remove("Enabled");
          }

          if (SpotifyPlayer.LoopType === "none") {
            SpotifyPlayer.LoopType = "context";
            Spicetify.Player.setRepeat(1);
          } else if (SpotifyPlayer.LoopType === "context") {
            SpotifyPlayer.LoopType = "track";
            Spicetify.Player.setRepeat(2);
          } else if (SpotifyPlayer.LoopType === "track") {
            SpotifyPlayer.LoopType = "none";
            Spicetify.Player.setRepeat(0);
          }
        };

        if (PlayPauseControl) {
          PlayPauseControl.addEventListener("click", playPauseHandler);
          const el = PlayPauseControl;
          controlsMaid.Give(() => el.removeEventListener("click", playPauseHandler));
        }
        if (PrevTrackControl) {
          PrevTrackControl.addEventListener("click", prevTrackHandler);
          const el = PrevTrackControl;
          controlsMaid.Give(() => el.removeEventListener("click", prevTrackHandler));
        }
        if (NextTrackControl) {
          NextTrackControl.addEventListener("click", nextTrackHandler);
          const el = NextTrackControl;
          controlsMaid.Give(() => el.removeEventListener("click", nextTrackHandler));
        }
        if (ShuffleControl) {
          ShuffleControl.addEventListener("click", shuffleHandler);
          const el = ShuffleControl;
          controlsMaid.Give(() => el.removeEventListener("click", shuffleHandler));
        }
        if (LoopControl) {
          LoopControl.addEventListener("click", loopHandler);
          const el = LoopControl;
          controlsMaid.Give(() => el.removeEventListener("click", loopHandler));
        }

        const cleanup = () => {
          controlsMaid.Destroy();
          if (ControlsElement.parentNode) {
            ControlsElement.parentNode.removeChild(ControlsElement);
          }
        };

        return {
          Apply: () => {
            AppendQueue.push(ControlsElement);
          },
          CleanUp: cleanup,
          GetElement: () => ControlsElement,
        };
      };

      const SetupSongProgressBar = () => {
        const songProgressBar = new SongProgressBar();
        ActiveSongProgressBarInstance_Map.set("SongProgressBar_ClassInstance", songProgressBar);

        // Update initial values
        songProgressBar.Update({
          duration: SpotifyPlayer.GetPosition() ?? 0,
          position: SpotifyPlayer.GetDuration() ?? 0,
        });

        const TimelineElem = document.createElement("div");
        ActiveSongProgressBarInstance_Map.set("TimeLineElement", TimelineElem);
        TimelineElem.classList.add("Timeline");
        TimelineElem.innerHTML = `
                    <span class="Time Position">${songProgressBar.GetFormattedPosition() ?? "0:00"}</span>
                    <div class="SliderBar" style="--SliderProgress: ${songProgressBar.GetProgressPercentage() ?? 0}">
                        <div class="Handle"></div>
                    </div>
                    <span class="Time Duration">${songProgressBar.GetFormattedDuration() ?? "0:00"}</span>
                `;

        const SliderBar = TimelineElem.querySelector<HTMLElement>(".SliderBar");
        if (!SliderBar) {
          nowBarLogger.error("Could not find SliderBar element");
          return null;
        }

        // Track dragging state
        let isDragging = false;
        let dragPositionMs: number | null = null; // Track the current drag position in ms

        const scrubPreview = CreateScrubPreview(TimelineElem, true);
        let isHovering = false;

        // Same math as the drag and click seeks, so the preview is exactly where a click lands.
        const previewAt = (clientX: number) => {
          const duration = SpotifyPlayer.GetDuration() ?? 0;
          const rect = SliderBar.getBoundingClientRect();
          if (duration <= 0 || rect.width === 0) {
            scrubPreview.Hide();
            return;
          }
          const x = Math.max(rect.left, Math.min(rect.right, clientX));
          const positionMs = Math.floor(((x - rect.left) / rect.width) * duration);
          scrubPreview.Show(FormatPlaybackTime(positionMs), x, false);
        };

        const handleHoverMove = (event: PointerEvent) => {
          if (event.pointerType !== "mouse") return;
          isHovering = true;
          if (!isDragging) previewAt(event.clientX);
        };

        const handleHoverLeave = () => {
          isHovering = false;
          if (!isDragging) scrubPreview.Hide();
        };

        const updateTimelineState = (e = null) => {
          const PositionElem = TimelineElem.querySelector<HTMLElement>(".Time.Position");
          const DurationElem = TimelineElem.querySelector<HTMLElement>(".Time.Duration");

          if (!PositionElem || !DurationElem || !SliderBar) {
            nowBarLogger.error("Missing required elements for timeline update");
            return;
          }

          // If dragging, use the drag position for the position display
          let positionToShow: number;
          if (isDragging && dragPositionMs !== null) {
            positionToShow = dragPositionMs;
          } else {
            positionToShow = e ?? SpotifyPlayer.GetPosition() ?? 0;
          }

          // Update the progress bar state
          songProgressBar.Update({
            duration: SpotifyPlayer.GetDuration() ?? 0,
            position: positionToShow,
          });

          const sliderPercentage = songProgressBar.GetProgressPercentage();
          const formattedPosition = songProgressBar.GetFormattedPosition();
          const formattedDuration = songProgressBar.GetFormattedDuration();

          // Only update the SliderBar's progress if not dragging
          if (!isDragging) {
            SliderBar.style.setProperty("--SliderProgress", sliderPercentage.toString());
          }
          setText(DurationElem, formattedDuration);
          setText(PositionElem, formattedPosition);
        };

        const sliderBarHandler = (event: MouseEvent) => {
          // Direct use of the SliderBar element for click calculation
          const positionMs = songProgressBar.CalculatePositionFromClick({
            sliderBar: SliderBar,
            event: event,
          });

          // Use the calculated position (in milliseconds)
          if (typeof SpotifyPlayer !== "undefined" && SpotifyPlayer.Seek) {
            SpotifyPlayer.Seek(positionMs);
          }
        };

        // Add drag functionality

        // The document the bar lives in when the drag starts. In Popup Lyrics the
        // page is moved into the Picture-in-Picture window's own document, so
        // listening on the main one missed the release and kept the drag alive
        // until the pointer next crossed the main window.
        let dragDoc: Document = document;

        const handleDragStart = (event: MouseEvent | TouchEvent) => {
          isDragging = true;
          dragDoc = SliderBar.ownerDocument ?? document;
          // .Dragging keeps the bar thickened and turns off the fill's eased glide
          // so it tracks the pointer 1:1.
          SliderBar.classList.add("Dragging");
          dragDoc.body.style.userSelect = "none"; // Prevent text selection during drag
          // Keep the overlay visible if the pointer leaves the artwork mid-drag
          SetControlsDragLock(true);

          // Add the event listeners for drag movement and end
          dragDoc.addEventListener("mousemove", handleDragMove);
          dragDoc.addEventListener("touchmove", handleDragMove);
          dragDoc.addEventListener("mouseup", handleDragEnd);
          dragDoc.addEventListener("touchend", handleDragEnd);

          // Emit event that dragging has started
          Global.Event.evoke("nowbar:timeline:dragging", { isDragging: true });

          // Handle the initial position update
          handleDragMove(event);
        };

        const handleDragMove = (event: MouseEvent | TouchEvent) => {
          if (!isDragging) return;

          // Get the mouse/touch position
          let clientX: number;
          if ("touches" in event) {
            clientX = event.touches[0].clientX;
          } else {
            clientX = event.clientX;
          }

          const rect = SliderBar.getBoundingClientRect();
          const percentage = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));

          // Update the slider visually during drag
          SliderBar.style.setProperty("--SliderProgress", percentage.toString());
          previewAt(clientX);

          // Calculate position in milliseconds
          const positionMs = Math.floor(percentage * (SpotifyPlayer.GetDuration() ?? 0));
          dragPositionMs = positionMs; // Store the drag position

          // Update the position text during drag
          songProgressBar.Update({
            duration: SpotifyPlayer.GetDuration() ?? 0,
            position: positionMs,
          });

          // Emit event with current drag position
          Global.Event.evoke("nowbar:timeline:dragging", {
            isDragging: true,
            percentage: percentage,
            positionMs: positionMs,
          });

          const PositionElem = TimelineElem.querySelector<HTMLElement>(".Time.Position");
          if (PositionElem) {
            // Show the formatted position for the drag position
            setText(PositionElem, songProgressBar.GetFormattedPosition());
          }
        };

        const handleDragEnd = (event: MouseEvent | TouchEvent) => {
          if (!isDragging) return;
          isDragging = false;
          SliderBar.classList.remove("Dragging");
          dragDoc.body.style.userSelect = ""; // Restore text selection
          if (!isHovering) scrubPreview.Hide();

          // Remove the event listeners
          dragDoc.removeEventListener("mousemove", handleDragMove);
          dragDoc.removeEventListener("touchmove", handleDragMove);
          dragDoc.removeEventListener("mouseup", handleDragEnd);
          dragDoc.removeEventListener("touchend", handleDragEnd);

          // Get the final position
          let clientX: number;
          if ("changedTouches" in event) {
            clientX = event.changedTouches[0].clientX;
          } else {
            clientX = (event as MouseEvent).clientX;
          }

          const rect = SliderBar.getBoundingClientRect();
          const percentage = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));

          // Calculate the position in milliseconds
          const positionMs = Math.floor(percentage * (SpotifyPlayer.GetDuration() ?? 0));
          dragPositionMs = null; // Clear drag position

          // Emit event that dragging has ended with final position
          Global.Event.evoke("nowbar:timeline:dragging", {
            isDragging: false,
            percentage: percentage,
            positionMs: positionMs,
            finalPosition: true,
          });

          // Seek to the new position
          if (typeof SpotifyPlayer !== "undefined" && SpotifyPlayer.Seek) {
            SpotifyPlayer.Seek(positionMs);
          }

          // After seeking, update the timeline state to reflect the new position
          updateTimelineState();

          SetControlsDragLock(false);
        };

        const timelineMaid = new Maid();

        // Add event listeners for drag
        SliderBar.addEventListener("mousedown", handleDragStart);
        SliderBar.addEventListener("touchstart", handleDragStart);

        // Keep the click handler for simple clicks
        SliderBar.addEventListener("click", sliderBarHandler);

        SliderBar.addEventListener("pointerenter", handleHoverMove);
        SliderBar.addEventListener("pointermove", handleHoverMove);
        SliderBar.addEventListener("pointerleave", handleHoverLeave);

        timelineMaid.Give(() => {
          SliderBar.removeEventListener("click", sliderBarHandler);
          SliderBar.removeEventListener("pointerenter", handleHoverMove);
          SliderBar.removeEventListener("pointermove", handleHoverMove);
          SliderBar.removeEventListener("pointerleave", handleHoverLeave);
          SliderBar.removeEventListener("mousedown", handleDragStart);
          SliderBar.removeEventListener("touchstart", handleDragStart);
          dragDoc.removeEventListener("mousemove", handleDragMove);
          dragDoc.removeEventListener("touchmove", handleDragMove);
          dragDoc.removeEventListener("mouseup", handleDragEnd);
          dragDoc.removeEventListener("touchend", handleDragEnd);
          if (isDragging) {
            isDragging = false;
            SliderBar.classList.remove("Dragging");
            dragDoc.body.style.userSelect = "";
            SetControlsDragLock(false);
          }
        });

        // Run initial update
        updateTimelineState();
        ActiveSongProgressBarInstance_Map.set("updateTimelineState_Function", updateTimelineState);

        const cleanup = () => {
          timelineMaid.Destroy();
          const progressBar = ActiveSongProgressBarInstance_Map.get("SongProgressBar_ClassInstance");
          if (progressBar) progressBar.Destroy();
          if (TimelineElem.parentNode) TimelineElem.parentNode.removeChild(TimelineElem);
          ActiveSongProgressBarInstance_Map.clear();
        };

        return {
          Apply: () => {
            if (IsCompactMode() || IsPIP || !$timelineOutsideMediaContent.get()) {
              // Timeline goes inside MediaContent — must use AppendQueue
              // because Whentil.When wipes MediaContent with innerHTML = ""
              AppendQueue.push(TimelineElem);
            } else {
              PositionTimelineElement(TimelineElem);
            }
          },
          GetElement: () => TimelineElem,
          CleanUp: cleanup,
        };
      };

      const SetupVolumeControl = () => {
        const VolumeElement = document.createElement("div");
        VolumeElement.classList.add("VolumeControl");
        // A vertical capsule in both progress-bar skins — same box, same drag axis.
        // Only the paint differs, so both the fill (new skin) and the handle
        // (legacy) are always present and CSS hides whichever doesn't apply.
        VolumeElement.innerHTML = `
                    <div class="VolumeFill"></div>
                    <div class="Handle"></div>
                    <div class="VolumeIcon">${Icons.Volume}</div>
                    <div class="VolumeMaxIcon">${Icons.VolumeFull}</div>
                `;

        // Same trick the Heart uses — the SVG would otherwise swallow the clicks
        // meant for the .VolumeIcon container.
        const svgElement = VolumeElement.querySelector("svg");
        if (svgElement) {
          svgElement.style.pointerEvents = "none";
          svgElement.querySelectorAll("path").forEach((path) => {
            path.style.pointerEvents = "none";
          });
        }

        const IconElement = VolumeElement.querySelector<HTMLElement>(".VolumeIcon");
        if (!IconElement) {
          nowBarLogger.error("Could not find VolumeControl elements");
          return null;
        }

        const volumeMaid = new Maid();

        let isDragging = false;
        let currentLevel = 0;

        const clamp = (value: number) => Math.max(0, Math.min(1, value));

        const scrubPreview = CreateScrubPreview(VolumeElement, false);
        let isHovering = false;

        // The glyph rests near the foot of the capsule (centered ~3cqh up a 32cqh
        // track); once the fill's top edge clears it the icon sits on solid white,
        // and .IconOnFill flips it from white to ink. Only the new skin acts on
        // this class — the legacy skin's traveled colour keeps the glyph white.
        const ICON_COVERED_LEVEL = 0.09;

        // `getVolume()` returns 0 while muted, so a single number drives both the
        // bar and the icon, with no `getMute()` call anywhere. Dragging to a genuine
        // 0 therefore shows the muted icon, which is intended.

        const render = (volume: number) => {
          const level = clamp(volume);
          currentLevel = level;
          if (level > 0) lastAudibleVolume = level;
          // One variable drives both skins: the new skin's fill scale and the
          // legacy skin's gradient stop plus handle offset all read --VolumeLevel.
          VolumeElement.style.setProperty("--VolumeLevel", level.toString());
          VolumeElement.classList.toggle("IconOnFill", level >= ICON_COVERED_LEVEL);
          VolumeElement.classList.toggle("Muted", level <= 0);
          VolumeElement.classList.toggle("Low", level > 0 && level < 0.5);
          VolumeElement.classList.toggle("High", level >= 0.5);
        };

        const commit = (volume: number) => {
          const level = clamp(volume);
          const wasMuted = currentLevel <= 0;
          render(level);
          try {
            // Raising the bar out of a mute: lift the mute flag first, in case
            // setVolume alone doesn't clear it.
            if (wasMuted && level > 0) {
              Spicetify.Player.setMute?.(false);
            }
            Spicetify.Player.setVolume(level);
          } catch (err) {
            nowBarLogger.error("Couldn't set the volume", err);
          }
        };

        const pointFromEvent = (event: MouseEvent | TouchEvent) => {
          if ("touches" in event && event.touches.length > 0) return event.touches[0];
          if ("changedTouches" in event && event.changedTouches.length > 0) {
            return event.changedTouches[0];
          }
          return event as MouseEvent;
        };
        const percentageFromEvent = (event: MouseEvent | TouchEvent) => {
          const point = pointFromEvent(event);
          const rect = VolumeElement.getBoundingClientRect();
          // The Canvas Stage dock lays the capsule flat; its shape says which axis to read.
          if (rect.width > rect.height) {
            return clamp((point.clientX - rect.left) / rect.width);
          }
          if (rect.height === 0) return currentLevel;
          return clamp(1 - (point.clientY - rect.top) / rect.height);
        };

        const previewLevel = (event: MouseEvent | TouchEvent, level: number) => {
          const point = pointFromEvent(event);
          const rect = VolumeElement.getBoundingClientRect();
          const vertical = rect.width <= rect.height;
          const along = vertical
            ? Math.max(rect.top, Math.min(rect.bottom, point.clientY))
            : Math.max(rect.left, Math.min(rect.right, point.clientX));
          scrubPreview.Show(`${Math.round(level * 100)}%`, along, vertical);
        };

        const handleHoverMove = (event: PointerEvent) => {
          if (event.pointerType !== "mouse") return;
          isHovering = true;
          if (isDragging) return;
          // A click on the glyph mutes rather than setting a level.
          if ((event.target as HTMLElement | null)?.closest?.(".VolumeIcon")) {
            scrubPreview.Hide();
          } else {
            previewLevel(event, percentageFromEvent(event));
          }
        };

        const handleHoverLeave = () => {
          isHovering = false;
          if (!isDragging) scrubPreview.Hide();
        };

        // Mute is done here rather than with Spicetify.Player.toggleMute(), which
        // did nothing on Spotify 1.3.0.277: remember the level, drop to 0, and bring
        // it back on the next tap.
        const toggleMute = () => {
          if (currentLevel > 0) {
            lastAudibleVolume = currentLevel;
            commit(0);
          } else {
            commit(lastAudibleVolume > 0 ? lastAudibleVolume : DEFAULT_UNMUTE_VOLUME);
          }
        };

        // The document the capsule lives in when the drag starts. In Popup Lyrics
        // the page is moved into the Picture-in-Picture window's own document;
        // listening on the main one missed the release, so the drag stayed alive
        // and the next hover over the main window set the volume from a pointer
        // position in a different window (usually 0%).
        let dragDoc: Document = document;
        // A press on the glyph is a mute tap until the pointer travels far enough
        // to count as a drag; then it adjusts the volume like the rest of the track.
        let pendingIconTap = false;
        let pressX = 0;
        let pressY = 0;
        const ICON_DRAG_THRESHOLD_PX = 4;
        // After a touch, browsers may replay it as mousedown/mouseup. Without
        // ignoring those, a tap on the glyph toggled mute and then back again.
        let lastTouchAt = -Infinity;
        const EMULATED_MOUSE_WINDOW_MS = 800;

        // Volume has no seek cost, so we commit live on every move instead of only
        // on release like the timeline does. A plain click is covered too — mousedown
        // starts the drag and immediately commits the position under the cursor.
        const handleDragStart = (event: MouseEvent | TouchEvent) => {
          if ("touches" in event) {
            lastTouchAt = performance.now();
          } else if (performance.now() - lastTouchAt < EMULATED_MOUSE_WINDOW_MS) {
            return;
          }
          pendingIconTap = !!(event.target as HTMLElement | null)?.closest?.(".VolumeIcon");
          const press = pointFromEvent(event);
          pressX = press.clientX;
          pressY = press.clientY;
          dragDoc = VolumeElement.ownerDocument ?? document;
          isDragging = true;
          // .Dragging keeps the capsule expanded and turns off the fill's eased
          // glide so it tracks the pointer 1:1.
          VolumeElement.classList.add("Dragging");
          dragDoc.body.style.userSelect = "none";
          // Keep the overlay from fading out when the pointer leaves the artwork
          // while the fill is still held.
          SetControlsDragLock(true);

          dragDoc.addEventListener("mousemove", handleDragMove);
          dragDoc.addEventListener("touchmove", handleDragMove);
          dragDoc.addEventListener("mouseup", handleDragEnd);
          dragDoc.addEventListener("touchend", handleDragEnd);
          dragDoc.addEventListener("touchcancel", handleDragCancel);

          if (!pendingIconTap) handleDragMove(event);
        };

        const handleDragMove = (event: MouseEvent | TouchEvent) => {
          if (!isDragging) return;
          if (pendingIconTap) {
            const point = pointFromEvent(event);
            const travel = Math.hypot(point.clientX - pressX, point.clientY - pressY);
            if (travel < ICON_DRAG_THRESHOLD_PX) return;
            pendingIconTap = false;
          }
          const level = percentageFromEvent(event);
          commit(level);
          previewLevel(event, level);
        };

        const stopDrag = () => {
          isDragging = false;
          VolumeElement.classList.remove("Dragging");
          dragDoc.body.style.userSelect = "";

          dragDoc.removeEventListener("mousemove", handleDragMove);
          dragDoc.removeEventListener("touchmove", handleDragMove);
          dragDoc.removeEventListener("mouseup", handleDragEnd);
          dragDoc.removeEventListener("touchend", handleDragEnd);
          dragDoc.removeEventListener("touchcancel", handleDragCancel);
          if (!isHovering) scrubPreview.Hide();
        };

        const handleDragEnd = (event: MouseEvent | TouchEvent) => {
          if (!isDragging) return;
          if ("changedTouches" in event) lastTouchAt = performance.now();
          stopDrag();

          if (pendingIconTap) {
            pendingIconTap = false;
            toggleMute();
          } else {
            commit(percentageFromEvent(event));
          }
          SetControlsDragLock(false);
        };

        // The browser took the touch over (a scroll, a system gesture): no touchend
        // follows, so drop the drag without a final commit or a mute toggle. Moves
        // already committed stay, as the volume tracks the pointer live.
        const handleDragCancel = () => {
          if (!isDragging) return;
          lastTouchAt = performance.now();
          pendingIconTap = false;
          stopDrag();
          SetControlsDragLock(false);
        };

        const wheelHandler = (event: WheelEvent) => {
          // Without this the lyrics underneath scroll along with the volume change.
          event.preventDefault();
          event.stopPropagation();
          const step = 0.05;
          commit(event.deltaY < 0 ? currentLevel + step : currentLevel - step);
        };

        VolumeElement.addEventListener("mousedown", handleDragStart);
        VolumeElement.addEventListener("touchstart", handleDragStart);
        VolumeElement.addEventListener("wheel", wheelHandler, { passive: false });
        VolumeElement.addEventListener("pointerenter", handleHoverMove);
        VolumeElement.addEventListener("pointermove", handleHoverMove);
        VolumeElement.addEventListener("pointerleave", handleHoverLeave);

        volumeMaid.Give(() => {
          VolumeElement.removeEventListener("pointerenter", handleHoverMove);
          VolumeElement.removeEventListener("pointermove", handleHoverMove);
          VolumeElement.removeEventListener("pointerleave", handleHoverLeave);
          VolumeElement.removeEventListener("mousedown", handleDragStart);
          VolumeElement.removeEventListener("touchstart", handleDragStart);
          VolumeElement.removeEventListener("wheel", wheelHandler);
          handleDragCancel();
        });

        // The `volume` event only fires on change, so seed the initial state here
        // and let events drive it from then on.
        render(Spicetify.Player.getVolume() ?? 0);

        const cleanup = () => {
          volumeMaid.Destroy();
          if (VolumeElement.parentNode) {
            VolumeElement.parentNode.removeChild(VolumeElement);
          }
        };

        return {
          Apply: () => {
            AppendQueue.push(VolumeElement);
          },
          CleanUp: cleanup,
          GetElement: () => VolumeElement,
          SetVolume: (volume: number) => render(volume),
          IsDragging: () => isDragging,
        };
      };

      ActivePlaybackControlsInstance = SetupPlaybackControls();
      if (ActivePlaybackControlsInstance) {
        ActivePlaybackControlsInstance.Apply();
      }

      if ($showVolumeSlider.get()) {
        ActiveVolumeControlInstance = SetupVolumeControl();
        if (ActiveVolumeControlInstance) {
          ActiveVolumeControlInstance.Apply();
        }
      }

      ActiveSetupSongProgressBarInstance = SetupSongProgressBar();
      if (ActiveSetupSongProgressBarInstance) {
        ActiveSetupSongProgressBarInstance.Apply();
      }

      // Cancelled with the maid: if the page closes first, the condition never
      // becomes true and Whentil would poll every ~4ms forever.
      const mediaContentTask = Whentil.When(
        () =>
          PageContainer?.querySelector(
            ".ContentBox .NowBar .Header .MediaBox .MediaContent .ViewControls"
          ),
        () => {
          const MediaBox = PageContainer?.querySelector(
            ".ContentBox .NowBar .Header .MediaBox .MediaContent"
          );
          if (!MediaBox) return;

          // Ensure there's no duplicate elements before appending
          const viewControls = MediaBox.querySelector(".ViewControls");

          // Create a temporary fragment to avoid multiple reflows
          const fragment = document.createDocumentFragment();
          AppendQueue.forEach((element) => {
            fragment.appendChild(element);
          });

          // Ensure proper order - first view controls, then our custom elements
          MediaBox.innerHTML = "";
          if (viewControls) MediaBox.appendChild(viewControls);
          MediaBox.appendChild(fragment);

          /* AppendQueue.forEach((element) => {
                        if (element.classList.contains("marqueeify")) {
                            const childMarquee = element.querySelector("span");
                            if (!childMarquee) return;

                            // Use text measurement instead of element width
                            const textWidth = measureTextWidth(childMarquee.textContent || "");

                            // Only apply marquee if text width is greater than 200px
                            if (textWidth > 200) {
                                const marquee = ApplyMarquee(
                                    element.getAttribute("marquee-base-width") ?? "100%",
                                    `${textWidth}px`,
                                    "albumName"
                                );
                                childMarquee.style.animation = `${marquee.getComputedName()} 25s linear infinite`;
                            } else {
                                // Center the text if it doesn't need marquee
                                childMarquee.style.textAlign = "center";
                                childMarquee.style.width = "100%";
                            }
                        }
                    }); */
        }
      );
      NowBarFullscreenMaid.Give({ Destroy: mediaContentTask.Cancel });
    }
  }

  /* const DragBox = Fullscreen.IsOpen
        ? document.querySelector(
              "#SpicyLyricsPage .ContentBox .NowBar .Header .MediaBox .MediaContent"
          )
        : document.querySelector(
              "#SpicyLyricsPage .ContentBox .NowBar .Header .MediaBox .MediaImageContainer"
          ); */

  /* {
        const dropZones = document.querySelectorAll(
            "#SpicyLyricsPage .ContentBox .DropZone"
        );

        DragBox.addEventListener("dragstart", (e) => {
            const missingLyrics = $currentLyricsData.get() === `NO_LYRICS:${SpotifyPlayer.GetSongId()}`;
            if (missingLyrics) return;

            // Don't prevent default - allow the drag to start
            document.querySelector("#SpicyLyricsPage").classList.add("SomethingDragging");
            if (NowBar.classList.contains("LeftSide")) {
                dropZones.forEach((zone) => {
                    if (zone.classList.contains("LeftSide")) {
                        zone.classList.add("Hidden");
                    } else {
                        zone.classList.remove("Hidden");
                    }
                });
            } else if (NowBar.classList.contains("RightSide")) {
                dropZones.forEach((zone) => {
                    if (zone.classList.contains("RightSide")) {
                        zone.classList.add("Hidden");
                    } else {
                        zone.classList.remove("Hidden");
                    }
                });
            }
            DragBox.classList.add("Dragging");
        });

        DragBox.addEventListener("dragend", () => {
            const missingLyrics = $currentLyricsData.get() === `NO_LYRICS:${SpotifyPlayer.GetSongId()}`;
            if (missingLyrics) return;
            document.querySelector("#SpicyLyricsPage").classList.remove("SomethingDragging");
            dropZones.forEach((zone) => zone.classList.remove("Hidden"));
            DragBox.classList.remove("Dragging");
        });

        dropZones.forEach((zone) => {
            zone.addEventListener("dragover", (e) => {
                e.preventDefault();
                const missingLyrics = $currentLyricsData.get() === `NO_LYRICS:${SpotifyPlayer.GetSongId()}`;
                if (missingLyrics) return;
                zone.classList.add("DraggingOver");
            });

            zone.addEventListener("dragleave", () => {
                const missingLyrics = $currentLyricsData.get() === `NO_LYRICS:${SpotifyPlayer.GetSongId()}`;
                if (missingLyrics) return;
                zone.classList.remove("DraggingOver");
            });

            zone.addEventListener("drop", (e) => {
                e.preventDefault();
                const missingLyrics = $currentLyricsData.get() === `NO_LYRICS:${SpotifyPlayer.GetSongId()}`;
                if (missingLyrics) return;
                zone.classList.remove("DraggingOver");

                const currentClass = NowBar.classList.contains("LeftSide")
                    ? "LeftSide"
                    : "RightSide";

                const newClass = zone.classList.contains("RightSide")
                    ? "RightSide"
                    : "LeftSide";

                NowBar.classList.remove(currentClass);
                NowBar.classList.add(newClass);

                document.querySelector("#SpicyLyricsPage").classList.remove("NowBarSide__Left");
                document.querySelector("#SpicyLyricsPage").classList.remove("NowBarSide__Right");
                document.querySelector("#SpicyLyricsPage").classList.add(`NowBarSide__${newClass.replace("Side", "")}`);

                const side = zone.classList.contains("RightSide") ? "right" : "left";

                storage.set("NowBarSide", side);
                ResetLastLine();
            });
        });
    } */
  NowBarObj.Open = true;
  PageView.AppendViewControls(true);
}

function CleanUpActiveComponents() {
  if (NowBarFullscreenMaid && !NowBarFullscreenMaid?.IsDestroyed()) {
    NowBarFullscreenMaid.Destroy();
  }

  // // console.log("Started CleanUpActiveComponents Process");
  if (ActivePlaybackControlsInstance) {
    ActivePlaybackControlsInstance?.CleanUp();
    ActivePlaybackControlsInstance = null;
    // // console.log("Cleaned up PlaybackControls instance");
  }

  if (ActiveSetupSongProgressBarInstance) {
    ActiveSetupSongProgressBarInstance?.CleanUp();
    ActiveSetupSongProgressBarInstance = null;
    // // console.log("Cleaned up SongProgressBar instance");
  }

  if (ActiveVolumeControlInstance) {
    ActiveVolumeControlInstance?.CleanUp();
    ActiveVolumeControlInstance = null;
  }

  if (ActiveSongProgressBarInstance_Map.size > 0) {
    ActiveSongProgressBarInstance_Map?.clear();
    // // console.log("Cleared SongProgressBar instance map");
  }

  // Also remove any leftover elements
  const MediaContent = PageContainer?.querySelector(
    ".ContentBox .NowBar .Header .MediaBox .MediaContent"
  );

  if (MediaContent) {
    const heart = MediaContent.querySelector(".Heart");
    if (heart) MediaContent.removeChild(heart);

    const playbackControls = MediaContent.querySelector(".PlaybackControls");
    if (playbackControls) MediaContent.removeChild(playbackControls);

    const timeline = MediaContent.querySelector(".Timeline");
    if (timeline) MediaContent.removeChild(timeline);

    const volumeControl = MediaContent.querySelector(".VolumeControl");
    if (volumeControl) MediaContent.removeChild(volumeControl);
  }

  // Also remove Timeline if it was placed in the Header
  const headerTimeline = PageContainer?.querySelector(
    ".ContentBox .NowBar .Header > .Timeline"
  );
  if (headerTimeline) headerTimeline.remove();

  // // console.log("Finished CleanUpActiveComponents Process");
}

function CloseNowBar() {
  NowBarObj.Open = false;
  const NowBar = PageContainer?.querySelector(".ContentBox .NowBar");
  if (!NowBar) return;
  NowBar.classList.remove("Active");
  $isNowBarOpen.set(false);
  CleanUpActiveComponents();

  const spicyLyricsPage = PageContainer;
  if (spicyLyricsPage) {
    const wasOpen = spicyLyricsPage.classList.contains("NowBarStatus__Open");
    spicyLyricsPage.classList.remove("NowBarStatus__Open");
    spicyLyricsPage.classList.add("NowBarStatus__Closed");
    if (wasOpen) Global.Event.evoke("nowbar:close", null);
  }

  setTimeout(() => {
    // console.log("Resizing Lyrics Container");
    GetCurrentLyricsContainerInstance()?.Resize();
    // console.log("Forcing Scroll");
    QueueForceScroll();
  }, 10);

  PageView.AppendViewControls(true);
}

function ToggleNowBar() {
  if ($isNowBarOpen.get()) {
    CloseNowBar();
  } else {
    OpenNowBar();
  }
}

function Session_OpenNowBar() {
  if ($isNowBarOpen.get()) {
    OpenNowBar();
  } else {
    CloseNowBar();
  }
}

/* function isSafeAVC(codecStr: string) {
  return /avc1\.(42[0-9A-F]{2}|4D[0-9A-F]{2})/i.test(codecStr);
}

async function getAVCStreamUrl(manifestUrl: string) {
  const res = await fetch(manifestUrl);
  const text = await res.text();

  const baseUrl = manifestUrl.substring(0, manifestUrl.lastIndexOf('/') + 1);

  const avcRegex = /#EXT-X-STREAM-INF:.*CODECS="([^"]+)".*\n(.*)/g;
  let match;
  const variants = [];

  while ((match = avcRegex.exec(text)) !== null) {
    const codecStr = match[1];
    const streamPath = match[2].trim();
    
    if (codecStr.includes('avc1.42') || codecStr.includes('avc1.4D') || codecStr.includes('avc1.640')) {
        if (isSafeAVC(codecStr)) {
            variants.push({
              codec: codecStr,
              url: streamPath.startsWith('http') ? streamPath : baseUrl + streamPath
            });
        }          
    }
  }

  if (variants.length === 0) {
    throw new Error("No compatible AVC (H.264) stream found.");
  }

  // Pick the first or best variant
  return variants[0].url;
} */

/* function UpdateNowBar(force = false) {
    const NowBar = document.querySelector("#SpicyLyricsPage .ContentBox .NowBar");
    if (!NowBar) return;

    //const ArtistsDiv = NowBar.querySelector(".Header .Metadata .Artists");
    const ArtistsSpan = NowBar.querySelector(".Header .Metadata .Artists span");
    const MediaImageContainer = NowBar.querySelector<HTMLDivElement>(".Header .MediaBox .MediaImageContainer");
    const SongNameSpan = NowBar.querySelector(".Header .Metadata .SongName span");
    //const MediaBox = NowBar.querySelector(".Header .MediaBox");
    //const SongName = NowBar.querySelector(".Header .Metadata .SongName");

    const IsNowBarOpen = storage.get("IsNowBarOpen");
    if (IsNowBarOpen === "false" && !force) return;

    const coverArt = SpotifyPlayer.GetCover("xlarge");
    if (MediaImageContainer && coverArt) {
        if (ActiveArtworkHlsInstance == null) {
            ActiveArtworkHlsInstance = new Hls({ debug: true });
        }
        //MediaImageContainer.classList.add("Skeletoned");
        const Image = MediaImageContainer.querySelector<HTMLImageElement>("img");
        const Video = MediaImageContainer.querySelector<HTMLVideoElement>("video");
        if (!Image || !Video) return;
        Image.classList.remove("Active");
        Video.classList.remove("Active");

        Image.src = coverArt;
        Image.classList.add("Active");
        
        GetEditorialArtwork(SpotifyPlayer.GetId() ?? "")
            .then(async (data) => {
                console.log(data)
                if (!data || !data.Content) return;
                const content = data.Content;
                if (!content.square || !content.square.video) return;

                const preVideoSrc = content.square.video;
                const videoSrc = await getAVCStreamUrl(preVideoSrc);
                console.log("Final Video source", videoSrc)
                /* if (src) {
                    Iframe.src = `${Defaults.lyrics.api.url}/hls-player/html?m3u8_url=${src}`
                    Image.classList.remove("Active");
                    Iframe.classList.add("Active");
                }
 *
                if (Hls.isSupported() && ActiveArtworkHlsInstance != null) {
                    if (Video.getAttribute("data-hls-attached") !== "true") {
                        ActiveArtworkHlsInstance.loadSource(videoSrc);
                        ActiveArtworkHlsInstance.attachMedia(Video);
                        Video.setAttribute("data-hls-attached", "true");
                    } else {
                        ActiveArtworkHlsInstance.stopLoad();
                        ActiveArtworkHlsInstance.loadSource(videoSrc);
                        ActiveArtworkHlsInstance.startLoad();
                    }
                    Image.classList.remove("Active");
                    Video.classList.add("Active");
                    Video.muted = true;
                    Video.play();
                    console.log(Video.getAttribute("data-hls-attached"), ActiveArtworkHlsInstance)
                }

            }).catch(err => {
                nowBarLogger.error("Error while getting EditorialArtwork", err);
            })
    }

    const songName = SpotifyPlayer.GetName();
    if (SongNameSpan) {
        SongNameSpan.textContent = songName ?? "";
    }

    const artists = SpotifyPlayer.GetArtists();
    if (artists && ArtistsSpan) {
        const processedArtists = artists.map(artist => artist.name)?.join(", ");
        ArtistsSpan.textContent = processedArtists ?? "";
    }
} */

/**
 * The fullscreen song/artist links. In PiP the page lives in the popup window
 * and `Fullscreen.IsOpen` is true too, but the main-window Close would drag the
 * page out of the popup — so there we only navigate the main window, and bring
 * it forward so the navigation is visible. A click during the exit animation is
 * dropped rather than navigating twice.
 */
async function navigateFromFullscreen(pathname: string) {
  if (IsFullscreenClosing()) return;
  if (!IsPIP && Fullscreen.IsOpen && !(await Fullscreen.Close())) return;
  Session.Navigate({ pathname });
  if (IsPIP) globalThis.focus();
}

/**
 * Right-clicking the song name or an artist opens Spotify's own menu for it. The player bar's
 * links carry those menus, so the right-click is replayed on the matching one at the cursor.
 * Skipped in PiP: the player bar is in the main window, so the menu would open there.
 */
function OpenNativeMetadataMenu(e: MouseEvent) {
  if (IsPIP) return;
  const target = e.target as HTMLElement | null;
  const info = document.querySelector(".main-nowPlayingWidget-trackInfo");
  let link: Element | null | undefined;
  if (target?.closest(".SongName")) {
    link = info?.querySelector(".main-trackInfo-name a");
  } else if (target?.closest(".Artists")) {
    const links = info?.querySelectorAll(".main-trackInfo-artists a");
    const index = Number(target.closest<HTMLElement>("[data-artist-index]")?.dataset.artistIndex ?? 0);
    link = links?.[index] ?? links?.[0];
  }
  if (!link) return;
  e.preventDefault();
  e.stopPropagation();
  link.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: e.clientX,
      clientY: e.clientY,
    })
  );
}

// Each UpdateNowBar takes a token for its delayed metadata swap; a later update
// (fast skipping) makes the earlier one's pending timers no-ops.
let metadataUpdateToken = 0;

function ReleaseYearQueryForPlaying(): ReleaseYearQuery | null {
  if (SpotifyPlayer.GetContentType() === "episode") return null;
  const uri = SpotifyPlayer.GetUri();
  if (!uri) return null;
  return {
    uri,
    title: SpotifyPlayer.GetName() ?? "",
    artist: SpotifyPlayer.GetArtists()?.[0]?.name ?? "",
    album: SpotifyPlayer.GetAlbumName() ?? "",
  };
}

/**
 * Puts the release year inside the artists' scrolling span, before or after the names, so it
 * moves with them when a long list scrolls. Until the year is known a hidden "0000" holds its
 * room, so the row doesn't shift when it arrives.
 */
function SyncReleaseYear() {
  const marquee = PageContainer?.querySelector<HTMLElement>(
    ".ContentBox .NowBar .Header .Metadata .Artists > span"
  );
  if (!marquee) return;
  marquee.querySelector(".ReleaseYear")?.remove();

  const position = $releaseYearPosition.get();
  const query = ReleaseYearQueryForPlaying();
  if (position === "off" || !query) return;

  const known = PeekReleaseYear(query.uri);
  if (known === null) return;

  const label = document.createElement("span");
  label.className = `ReleaseYear ${position === "left" ? "Before" : "After"}`;
  label.textContent = known ?? "0000";
  if (known === undefined) label.classList.add("Pending");
  if (position === "left") marquee.prepend(label);
  else marquee.append(label);
  if (known !== undefined) return;

  GetReleaseYear(query).then((year) => {
    if (!label.isConnected || SpotifyPlayer.GetUri() !== query.uri) return;
    if (!year) {
      label.remove();
      return;
    }
    label.textContent = year;
    label.classList.remove("Pending");
  });
}

function UpdateNowBar(force = false) {
  const NowBar = PageContainer?.querySelector(".ContentBox .NowBar");
  if (!NowBar) return;

  const waitForTransitionEnd = (
    el: HTMLElement,
    propertyName: string,
    timeoutMs: number,
  ) =>
    new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        el.removeEventListener("transitionend", onEnd);
        clearTimeout(t);
        resolve();
      };
      const onEnd = (e: TransitionEvent) => {
        if (e.target === el && e.propertyName === propertyName) finish();
      };
      const t = window.setTimeout(finish, timeoutMs);
      el.addEventListener("transitionend", onEnd);
    });

  //const ArtistsDiv = NowBar.querySelector(".Header .Metadata .Artists");
  const MetadataContainer = NowBar.querySelector(".Header .Metadata");
  const ArtistsSpan = MetadataContainer.querySelector(".Artists span");
  const MediaImageContainer = NowBar.querySelector<HTMLDivElement>(".Header .MediaBox .MediaImageContainer");
  const SongNameSpan = MetadataContainer.querySelector<HTMLElement>(".SongName span");
  //const MediaBox = NowBar.querySelector(".Header .MediaBox");
  //const SongName = NowBar.querySelector(".Header .Metadata .SongName");

  if (!$isNowBarOpen.get() && !force) return;

  // Started now so the year is often known by the time the metadata swaps in.
  const releaseYearQuery =
    $releaseYearPosition.get() !== "off" ? ReleaseYearQueryForPlaying() : null;
  if (releaseYearQuery) void GetReleaseYear(releaseYearQuery);

  const coverArt = SpotifyPlayer.GetCover("xlarge");

  // If we have no container or cover art, bail out early
  if (!MediaImageContainer || !coverArt) {
    return;
  }

  const previousCoverArt = MediaImageContainer.getAttribute("last-image");
  const previousCoverArtUrl = MediaImageContainer.getAttribute("last-image-url");
  const isLocalCover = coverArt.startsWith("spotify:local");
  // Only `spotify:image:` URIs live on scdn. Local URIs and already-absolute URLs
  // (e.g. the `SongPlaceholderFull.png` fallback) must be used verbatim — blindly
  // prefixing them produces `https://i.scdn.co/image/https://…` and a 404.
  const finalUrl = coverArt.startsWith("spotify:image:")
    ? `https://i.scdn.co/image/${coverArt.slice("spotify:image:".length)}`
    : coverArt;

  // Avoid re-running if the artwork hasn't changed
  if (previousCoverArt === coverArt) {
    // DOM can temporarily lose its background/classes between rapid updates/remounts.
    // If the cover is logically the same, restore the image without triggering animation.
    const fromImage = MediaImageContainer.querySelector<HTMLDivElement>(".fi_FromImage");
    const toImage = MediaImageContainer.querySelector<HTMLDivElement>(".ti_ToImage");
    const restoredUrl = previousCoverArtUrl ?? finalUrl;

    if (fromImage) {
      const hasBg = !!fromImage.style.backgroundImage && fromImage.style.backgroundImage !== "none";
      if (!fromImage.classList.contains("containsImage") || !hasBg) {
        fromImage.style.backgroundImage = `url("${restoredUrl}")`;
        fromImage.classList.add("containsImage");
      }
      fromImage.classList.remove("MB_anim_fimg");
    }

    if (toImage) {
      toImage.classList.remove("MB_anim_enter");
      toImage.classList.add("MB_hidden");
    }
  } else {
    // Capture a token for this specific update so we can ignore stale async work
    const updateToken = `${SpotifyPlayer.GetId() ?? ""}:${coverArt}`;
    MediaImageContainer.setAttribute("data-update-token", updateToken);

    // Local files don't have a remote scdn URL to fetch; use the cover URL directly.
    const displayUrlPromise = isLocalCover
      ? Promise.resolve(finalUrl)
      : BlobURLMaker(finalUrl)
          .then((blobUrl) => blobUrl ?? coverArt)
          .catch(() => coverArt);

    displayUrlPromise
      .then((displayUrl) => {
        // If the container was removed or a newer update ran while we were loading, skip
        if (!MediaImageContainer.isConnected) return;
        const latestToken = MediaImageContainer.getAttribute("data-update-token");
        if (latestToken !== updateToken) return;

        MediaImageContainer.setAttribute("last-image", coverArt ?? "");
        MediaImageContainer.setAttribute("last-image-url", displayUrl);

        const fromImage = MediaImageContainer.querySelector<HTMLDivElement>(".fi_FromImage");
        const toImage = MediaImageContainer.querySelector<HTMLDivElement>(".ti_ToImage");

        // If we don't even have a target image element, bail completely
        if (!toImage) return;

        toImage.style.backgroundImage = `url("${displayUrl}")`
        toImage.classList.remove("MB_hidden");
        toImage.classList.add("containsImage")

        const canAnimate = !!fromImage && fromImage.classList.contains("containsImage");

        // Only run the crossfade animation if fromImage already has an image
        if (canAnimate) {
          if (toImage.classList.contains("containsImage")) {
            toImage.classList.add("MB_anim_enter");
            fromImage?.classList.add("MB_anim_fimg");
          }

          setTimeout(async () => {
            // If another track update happened during the timeout, skip applying stale state
            const latestInnerToken = MediaImageContainer.getAttribute("data-update-token");
            if (latestInnerToken !== updateToken) return;
            fromImage!.style.backgroundImage = `url("${displayUrl}")`
            fromImage!.classList.add("containsImage");

            // Ensure the fromImage blur overlay fades out (opacity -> 0) before we hide toImage.
            // `MB_anim_fimg` toggles `fromImage::before { opacity }` with a CSS transition.
            fromImage!.classList.remove("MB_anim_fimg");
            await waitForTransitionEnd(fromImage!, "opacity", 950);

            const latestAfterFadeToken = MediaImageContainer.getAttribute("data-update-token");
            if (latestAfterFadeToken !== updateToken) return;
            toImage.classList.add("MB_hidden");
            toImage.classList.remove("MB_anim_enter");
          }, 1100)
        } else {
          // No fromImage image yet: just set fromImage (or fall back to toImage) without animation
          toImage.classList.remove("MB_anim_enter");
          toImage.classList.add("MB_hidden");

          if (fromImage) {
            fromImage.style.backgroundImage = `url("${displayUrl}")`;
            fromImage.classList.add("containsImage");
            fromImage.classList.remove("MB_anim_fimg");
          } else {
            toImage.classList.remove("MB_hidden");
            toImage.classList.add("containsImage");
          }
        }
      });
  }


  MetadataContainer.classList.add("tr_VisuallyHidden");
  const metadataToken = ++metadataUpdateToken;

  setTimeout(() => {
    if (metadataToken !== metadataUpdateToken) return;
    const songName = SpotifyPlayer.GetName();
    if (SongNameSpan) {
      SongNameSpan.textContent = songName ?? "";
      const albumUri = (Spicetify?.Player?.data?.item as any)?.metadata?.album_uri as string | undefined;
      const albumId = albumUri?.split(":")?.[2];
      if (albumId) {
        SongNameSpan.classList.add("Clickable");
        SongNameSpan.onclick = () => navigateFromFullscreen(`/album/${albumId}`);
      } else {
        SongNameSpan.classList.remove("Clickable");
        SongNameSpan.onclick = null;
      }
    }

    const contentType = SpotifyPlayer.GetContentType();
    const ArtistsDiv = MetadataContainer.querySelector<HTMLElement>(".Artists");

    if (contentType === "episode") {
      const showName = SpotifyPlayer.GetShowName();
      if (ArtistsDiv) {
        ArtistsDiv.innerHTML = "<span></span>";
        const span = ArtistsDiv.querySelector("span");
        if (span) span.textContent = showName ?? "";
      }
    }

    const artists = SpotifyPlayer.GetArtists();
    if (artists && ArtistsDiv && contentType !== "episode") {
      // One span per artist in every view, so a right-click knows which artist's menu to open.
      ArtistsDiv.innerHTML = "";
      const scrollWrapper = document.createElement("span");
      artists.forEach((artist, idx) => {
        const artistId = (artist.uri as string | undefined)?.split(":")?.[2];
        const span = document.createElement("span");
        span.textContent = artist.name;
        span.dataset.artistIndex = String(idx);
        if (artistId) {
          span.classList.add("Clickable");
          span.onclick = () => navigateFromFullscreen(`/artist/${artistId}`);
        }
        scrollWrapper.appendChild(span);
        if (idx < artists.length - 1) {
          scrollWrapper.appendChild(document.createTextNode(", "));
        }
      });
      ArtistsDiv.appendChild(scrollWrapper);
    }
    (MetadataContainer as HTMLElement).oncontextmenu = OpenNativeMetadataMenu;
    SyncReleaseYear();

    setTimeout(() => {
      if (metadataToken !== metadataUpdateToken) return;
      MetadataContainer.classList.remove("tr_VisuallyHidden");
    }, 80);
  }, 350);
}


// A layout can animate the swap: it gets the swap to run at the right moment and returns true,
// or returns false to let it happen straight away. Set by CanvasImmersive.ts.
type SideSwapTransition = (applySwap: () => void, to: "left" | "right") => boolean;
let sideSwapTransition: SideSwapTransition | null = null;

function SetSideSwapTransition(transition: SideSwapTransition | null) {
  sideSwapTransition = transition;
}

function NowBar_SwapSides() {
  const to = $nowBarSide.get() === "right" ? "left" : "right";
  if (sideSwapTransition?.(ApplySideSwap, to)) return;
  ApplySideSwap();
}

function ApplySideSwap() {
  // Listeners measure before and after, so what sits on the lyrics side (the queue, QueueView.ts)
  // can slide across with the lyrics instead of jumping.
  Global.Event.evoke("nowbar:side-swap:before", null);
  $nowBarSide.set($nowBarSide.get() === "right" ? "left" : "right");
  Session_NowBar_SetSide();
  Global.Event.evoke("nowbar:side-swap:after", null);
}

// The side the page shows: the stored one, except that compact mode and the centred
// no-lyrics layout always lay out on the left. The stored side is left alone, so it
// comes back once they end.
function ResolveNowBarSide(page: HTMLElement): "left" | "right" {
  if (page.classList.contains("CompactMode")) return "left";
  if (page.querySelector(".ContentBox")?.classList.contains("LyricsHidden")) return "left";
  return $nowBarSide.get() === "right" ? "right" : "left";
}

function Session_NowBar_SetSide() {
  const NowBar = PageContainer?.querySelector(".ContentBox .NowBar");
  if (!NowBar) return;

  const spicyLyricsPage = PageContainer;
  if (!spicyLyricsPage) return;

  const CurrentSide = $nowBarSide.get();
  if (CurrentSide !== "left" && CurrentSide !== "right") $nowBarSide.set("left");

  const right = ResolveNowBarSide(spicyLyricsPage) === "right";
  NowBar.classList.toggle("RightSide", right);
  NowBar.classList.toggle("LeftSide", !right);
  spicyLyricsPage.classList.toggle("NowBarSide__Right", right);
  spicyLyricsPage.classList.toggle("NowBarSide__Left", !right);
  setTimeout(() => {
    // console.log("Resizing Lyrics Container");
    GetCurrentLyricsContainerInstance()?.Resize();
    // console.log("Forcing Scroll");
    QueueForceScroll();
  }, 10);
}

// For callers that flip .LyricsHidden: re-lays the side out only if that changed it.
function SyncNowBarSide() {
  const page = PageContainer;
  if (!page) return;
  const right = ResolveNowBarSide(page) === "right";
  if (page.classList.contains(right ? "NowBarSide__Right" : "NowBarSide__Left")) return;
  Session_NowBar_SetSide();
}

function DeregisterNowBarBtn() {
  /* const nowBarButton = document.querySelector(
        "#SpicyLyricsPage .ContentBox .ViewControls #NowBarToggle"
    );
    nowBarButton?.remove(); */
  PageView.AppendViewControls(true);
}

Global.Event.listen("playback:playpause", (e: { data: { isPaused: boolean } }) => {
  // console.log("PlayPause", e);
  if (Fullscreen.IsOpen) {
    // console.log("Fullscreen Opened");
    if (ActivePlaybackControlsInstance) {
      // console.log("ActivePlaybackControlsInstance - Exists");
      const PlaybackControls = ActivePlaybackControlsInstance.GetElement();
      const PlayPauseButton = PlaybackControls.querySelector(".PlayStateToggle");
      if (!PlayPauseButton) return;

      if (e.data.isPaused) {
        // console.log("Paused");
        PlayPauseButton.classList.remove("Playing");
        PlayPauseButton.classList.add("Paused");
        const SVG = PlayPauseButton.querySelector("svg");
        if (SVG) ReplaceIcon(SVG, Icons.Play);
      } else {
        // console.log("Playing");
        PlayPauseButton.classList.remove("Paused");
        PlayPauseButton.classList.add("Playing");
        const SVG = PlayPauseButton.querySelector("svg");
        if (SVG) ReplaceIcon(SVG, Icons.Pause);
      }
    }
  }
});

// The icons are whole <svg> elements. Writing one into the current svg's innerHTML nested it, so
// the button's svg rules (size, the shuffle/repeat glow) applied twice.
function ReplaceIcon(svg: Element, markup: string) {
  const template = document.createElement("template");
  template.innerHTML = markup.trim();
  const icon = template.content.firstElementChild;
  if (icon) svg.replaceWith(icon);
}

Global.Event.listen("playback:loop", (e: string) => {
  if (Fullscreen.IsOpen) {
    if (ActivePlaybackControlsInstance) {
      const PlaybackControls = ActivePlaybackControlsInstance.GetElement();
      const LoopButton = PlaybackControls.querySelector(".LoopToggle");
      if (!LoopButton) return;

      const SVG = LoopButton.querySelector("svg");
      if (!SVG) return;

      ReplaceIcon(SVG, e === "track" ? Icons.LoopTrack : Icons.Loop);

      if (e !== "none") {
        LoopButton.classList.add("Enabled");
      } else {
        LoopButton.classList.remove("Enabled");
      }
    }
  }
});

Global.Event.listen("playback:shuffle", (e: string) => {
  if (Fullscreen.IsOpen) {
    if (ActivePlaybackControlsInstance) {
      const PlaybackControls = ActivePlaybackControlsInstance.GetElement();
      const ShuffleButton = PlaybackControls.querySelector(".ShuffleToggle");
      if (!ShuffleButton) return;

      ShuffleButton.classList.toggle("Enabled", e !== "none");
      ShuffleButton.classList.toggle("Smart", e === "smart");
    }
  }
});

Global.Event.listen("playback:position", (e: number) => {
  if (Fullscreen.IsOpen) {
    if (ActiveSetupSongProgressBarInstance) {
      const updateTimelineState = ActiveSongProgressBarInstance_Map.get(
        "updateTimelineState_Function"
      );
      updateTimelineState(e);
      // console.log("Timeline Updated!");
    }
  }
});

Global.Event.listen("playback:volume", (volume: number) => {
  if (!Fullscreen.IsOpen) return;
  if (!$showVolumeSlider.get()) return;
  if (!ActiveVolumeControlInstance) return;
  // Every setVolume we issue echoes straight back as a volume event — applying it
  // mid-drag would fight the handle under the cursor.
  if (ActiveVolumeControlInstance.IsDragging()) return;
  ActiveVolumeControlInstance.SetVolume(volume);
});

Global.Event.listen("fullscreen:exit", () => {
  CleanUpActiveComponents();
  CleanupMediaBox();
});

Global.Event.listen("page:destroy", () => {
  CleanupMediaBox();
  CleanUpActiveComponents();
});

Global.Event.listen("nowbar:timeline:dragging", () => {
  ResetLastLine();
  QueueForceScroll();
});

Global.Event.listen("compact-mode:enable", () => {
  RepositionTimeline();
});

Global.Event.listen("compact-mode:disable", () => {
  RepositionTimeline();
});

$timelineOutsideMediaContent.subscribe(() => {
  RepositionTimeline();
});

// The band is built inside OpenNowBar's fullscreen block, so toggling the setting
// has to rebuild the overlay components rather than just show/hide an element.
// `.listen` (not `.subscribe`) — this must not fire on module load.
$releaseYearPosition.listen(() => SyncReleaseYear());

$showVolumeSlider.listen(() => {
  if (!Fullscreen.IsOpen) return;
  CleanUpActiveComponents();
  OpenNowBar(true);
});

// Experiments flagged `rebuildsNowBar` change the overlay's markup, not just its
// CSS, so the components have to be rebuilt the same way the setting above does.
onExperimentChange((experiment) => {
  if (!experiment.rebuildsNowBar) return;
  if (!Fullscreen.IsOpen) return;
  CleanUpActiveComponents();
  OpenNowBar(true);
});

export {
  OpenNowBar,
  CloseNowBar,
  ToggleNowBar,
  UpdateNowBar,
  Session_OpenNowBar,
  NowBar_SwapSides,
  SetSideSwapTransition,
  Session_NowBar_SetSide,
  SyncNowBarSide,
  DeregisterNowBarBtn,
  CleanUpActiveComponents as CleanUpNowBarComponents,
};
