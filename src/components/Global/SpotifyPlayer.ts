// deno-lint-ignore-file no-explicit-any
import { createTooltip } from "../../utils/tooltip.ts";
import Global from "./Global.ts";
import GetProgress, {
  _DEPRECATED___GetProgress,
} from "../../utils/Gets/GetProgress.ts";

// eslint-disable-next-line @typescript-eslint/no-unused-vars
//type ArtworkSize = "s" | "l" | "xl" | "d";

// eslint-disable-next-line @typescript-eslint/no-unused-vars
//const TrackData_Map = new Map();

/* const old_SpotifyPlayer = {
    IsPlaying: false,
    GetTrackPosition: GetProgress,
    GetTrackDuration: (): number => {
        if (Spicetify.Player.data.item.duration?.milliseconds) {
            return Spicetify.Player.data.item.duration.milliseconds;
        }
        return 0;
    },
    Track: {
        GetTrackInfo: async () => {
            const spotifyHexString = SpicyHasher.spotifyHex(SpotifyPlayer.GetSongId());
            if (TrackData_Map.has(spotifyHexString)) return TrackData_Map.get(spotifyHexString);
            const URL = `https://spclient.wg.spotify.com/metadata/4/track/${spotifyHexString}?market=from_token`;
            const [data, status] = await (URL, true, true, false);
            if (status !== 200) return null;
            const parsedData = ((data.startsWith(`{"`) || data.startsWith("{"))
                                    ? JSON.parse(data)
                                    : data);
            TrackData_Map.set(spotifyHexString, parsedData);
            return parsedData;
        },
        SortImages: (images: any[]) => {
            // Define size thresholds
            const sizeMap = {
                s: "SMALL",
                l: "DEFAULT",
                xl: "LARGE"
            };

            // Sort the images into categories based on their size
            const sortedImages = images.reduce((acc, image) => {
                const { size } = image;

                if (size === sizeMap.s) {
                    acc.s.push(image);
                } else if (size === sizeMap.l) {
                    acc.l.push(image);
                } else if (size === sizeMap.xl) {
                    acc.xl.push(image);
                }

                return acc;
            }, { s: [], l: [], xl: [] });


            return sortedImages;
        }
    },
    Seek: (position: number) => {
        Spicetify.Player.origin.seekTo(position);
    },
    Artwork: {
        Get: async (size: ArtworkSize): Promise<string> => {
            const psize = (size === "d" ? null : (size?.toLowerCase() ?? null));
            const Data = await SpotifyPlayer.Track.GetTrackInfo();
            const Images = SpotifyPlayer.Track.SortImages(Data.album.cover_group.image);
            switch (psize) {
                case "s":
                    return `spotify:image:${Images.s[0].file_id}`;
                case "l":
                    return `spotify:image:${Images.l[0].file_id}`;
                case "xl":
                    return `spotify:image:${Images.xl[0].file_id}`;
                default:
                    return `spotify:image:${Images.l[0].file_id}`;
            }
        }
    },
    GetSongName: async (): Promise<string> => {
        const Data = await SpotifyPlayer.Track.GetTrackInfo();
        return Data.name;
    },
    GetAlbumName: (): string => {
        return Spicetify.Player.data.item.metadata.album_title;
    },
    GetSongId: (): string => {
        return Spicetify.Player.data.item.uri?.split(":")[2] ?? null;
    },
    GetArtists: async (): Promise<string[]> => {
        const data = await SpotifyPlayer.Track.GetTrackInfo();
        return data?.artist?.map(a => a.name) ?? [];
    },
    JoinArtists: (artists: string[]): string => {
        return artists?.join(", ") ?? null;
    },
    IsPodcast: false,
    _DEPRECATED_: {
        GetTrackPosition: _DEPRECATED___GetProgress
    },
    Pause: Spicetify.Player.pause,
    Play: Spicetify.Player.play,
    TogglePlayState: Spicetify.Player.togglePlay,
    Skip: {
        Next: Spicetify.Player.next,
        Prev: Spicetify.Player.back
    },
    LoopType: "none",
    ShuffleType: "none",
} */

const GetContentType = (): string => {
  if (Spicetify?.Player?.data?.item?.type) {
    return Spicetify.Player.data.item.type;
  }
  return "unknown";
};

/** What GetCover/GetCoverFrom return when the item has no cover of that size. */
export const COVER_PLACEHOLDER_URL = "https://images.spikerko.org/SongPlaceholderFull.png";

/*
 * A seek followed at once by a pause can leave Spotify's audio engine behind the position the player
 * reports: on resume the sound starts from slightly earlier, while the reported position (and so the
 * progress bar and the lyrics, which follow it) carries on from the seek target. Nothing corrects it
 * until the next seek. So when a pause lands just after one of our seeks, the seek is sent again once
 * the pause has settled. While paused it makes no sound, and the engine resumes from the right place.
 */
const SEEK_PAUSE_WINDOW_MS = 1500;
const RESEEK_DELAY_MS = 250;
let lastSeek: { position: number; from: number; at: number; uri: string | undefined } | null = null;
let reseekTimer: ReturnType<typeof setTimeout> | undefined;
// True only while one of our own seeks is being sent.
let sendingOwnSeek = false;
let seekWatchInstalled = false;

/*
 * A seek from anywhere else (Spotify's own controls, its keyboard shortcuts, another extension)
 * replaces ours, and the repair must not send ours again over it. They all go through the player's
 * seek methods, and the player sends no event for a seek, so those methods are wrapped once to
 * see them.
 */
function WatchOtherSeeks(player: any) {
  if (seekWatchInstalled || !player) return;
  seekWatchInstalled = true;
  for (const name of ["seekTo", "seekBy", "seekForward", "seekBackward"]) {
    const original = player[name];
    if (typeof original !== "function") continue;
    player[name] = function (this: unknown, ...args: unknown[]) {
      if (!sendingOwnSeek) {
        lastSeek = null;
        clearTimeout(reseekTimer);
      }
      return original.apply(this, args);
    };
  }
}

function SendOwnSeek(position: number) {
  const player = (Spicetify?.Player as any)?.origin;
  WatchOtherSeeks(player);
  sendingOwnSeek = true;
  try {
    player?.seekTo(position);
  } finally {
    sendingOwnSeek = false;
  }
}

Global.Event.listen("playback:playpause", (e: { data?: { isPaused?: boolean } }) => {
  clearTimeout(reseekTimer);
  const seek = lastSeek;
  if (!e?.data?.isPaused || !seek) return;
  const pausedAfter = Date.now() - seek.at;
  if (pausedAfter > SEEK_PAUSE_WINDOW_MS) return;
  reseekTimer = setTimeout(() => {
    const player = Spicetify?.Player as any;
    // Played again, another seek since, or a different song: nothing to repair.
    if (player?.isPlaying?.() || lastSeek !== seek || player?.data?.item?.uri !== seek.uri) return;
    // Where the pause left it, if that's after the seek target by no more than the time between
    // them. If the player has gone back to where it was before the seek, which is the case being
    // fixed, the target is what was meant. Any other seek since would have cleared lastSeek
    // (WatchOtherSeeks); anywhere else, it stays where it is.
    const reported = Number(player?.getProgress?.());
    if (!Number.isFinite(reported)) return;
    const near = (start: number) => reported >= start - 50 && reported <= start + pausedAfter + 300;
    if (near(seek.position)) SendOwnSeek(reported);
    else if (Number.isFinite(seek.from) && near(seek.from)) SendOwnSeek(seek.position);
  }, RESEEK_DELAY_MS);
});

export type CoverSizes = "standard" | "small" | "large" | "xlarge";
export type Artist = {
  type: "artist";
  name: string;
  uri: string;
};

export const SpotifyPlayer = {
  IsPlaying: false,
  _DEPRECATED_: {
    GetTrackPosition: _DEPRECATED___GetProgress,
  },
  GetPosition: GetProgress,
  GetContentType: GetContentType,
  GetMediaType: (): string => {
    return Spicetify?.Player?.data?.item?.mediaType;
  },
  GetDuration: (): number => {
    if (Spicetify?.Player?.data?.item?.duration?.milliseconds) {
      return Spicetify.Player.data.item.duration.milliseconds;
    }
    return 0;
  },
  Seek: (position: number): void => {
    const from = Number((Spicetify?.Player as any)?.getProgress?.());
    SendOwnSeek(position);
    // After the send: the wrapper clears lastSeek for any seek it doesn't know is ours.
    lastSeek = { position, from, at: Date.now(), uri: Spicetify?.Player?.data?.item?.uri };
  },
  GetCover: (size: CoverSizes): string | undefined => {
    const item = Spicetify?.Player?.data?.item;
    if (!item) return COVER_PLACEHOLDER_URL;
    // @ts-ignore aaa
    const covers = item.images ?? item.show?.images;
    if (covers?.length > 0) {
      const cover = covers.find((cover: any) => cover.label === size);
      // The DJ reports its 300px art for every size; the same art exists at 1280px.
      return (
        cover?.url?.replace("/Your-DJ-Cover-Art-300.png", "/Your-DJ-Cover-Art-1280.png") ??
        COVER_PLACEHOLDER_URL
      );
    }
    return COVER_PLACEHOLDER_URL;
  },
  GetCoverFrom: (
    size: CoverSizes,
    source: Array<{ url: string; label: string }> | Spicetify.ImagesEntity[]
  ): string | undefined => {
    if (source) {
      if (source.length > 0) {
        const cover = source?.find((cover) => cover.label === size);
        return (
          cover?.url ?? COVER_PLACEHOLDER_URL
        );
      }
    }
    return COVER_PLACEHOLDER_URL;
  },
  GetName: (): string | undefined => {
    return Spicetify?.Player?.data?.item?.name;
  },
  GetShowName: (): string | undefined => {
    // @ts-ignore aaa
    return Spicetify?.Player?.data?.item?.show?.name;
  },
  GetAlbumName: (): string | undefined => {
    return Spicetify?.Player?.data?.item?.metadata?.album_title;
  },
  GetId: (): string | undefined => {
    return Spicetify?.Player?.data?.item?.uri?.split(":")[2];
  },
  GetArtists: (): Artist[] | undefined => {
    return Spicetify?.Player?.data?.item?.artists as Artist[];
  },
  GetUri: (): string | undefined => {
    return (
      // @ts-ignore aaa
      Spicetify?.Player?.data?.item?.uri ?? Spicetify?.Player?.data?.track?.uri
    );
  },
  Pause: Spicetify?.Player?.pause,
  Play: Spicetify?.Player?.play,
  TogglePlayState: Spicetify?.Player?.togglePlay,
  Skip: {
    Next: Spicetify?.Player?.next,
    Prev: Spicetify?.Player?.back,
  },
  LoopType: "none",
  ShuffleType: "none",
  IsDJ: (): boolean => {
    const data = Spicetify?.Player?.data;
    if (!data) return false;
    return (
      data.item?.provider?.startsWith("narration") ||
      (data.restrictions?.disallowSeekingReasons?.length >
        0 &&
        data.restrictions?.disallowSeekingReasons[0]?.includes(
          "narration"
        )) ||
      data.item?.type === "unknown"
    );
  },
  IsLiked: () => Spicetify?.Player?.getHeart(),
  ToggleLike: async () => {
    const uris = [SpotifyPlayer.GetUri()];
    if (SpotifyPlayer.IsLiked()) {
      await Spicetify.Platform.LibraryAPI.remove({ uris });
    } else {
      await Spicetify.Platform.LibraryAPI.add({ uris });
    }
  },
  Playbar: (() => {
    let rightContainer: HTMLElement | null;
    const buttonsStash = new Set<HTMLElement>();
    const NATIVE_LYRICS_BUTTON_CLASSES = new Set(["main-nowPlayingBar-lyricsButton", "vVsHwFW9rx4CZOne"]);
    // Active-state hashes per build (1.2.98, then 1.3.5), never copied from a native sibling.
    const ACTIVE_STATE_CLASSES = new Set(["ZfsMQKTLl695iPvUo3GK", "Tjk9xHexUrsjejB5PBbF", "OJsKOflU3SmUHnQ5_QKE"]);

    type ButtonOnClick = (btn: Button) => void;

    class Button {
      public element: HTMLButtonElement;
      public iconElement: HTMLSpanElement;
      private _label: string;
      private _icon: string;
      private _onClick: ButtonOnClick;
      private _disabled: boolean;
      private _active: boolean;
      public tippy: any;

      constructor(
        label: string,
        icon: string,
        onClick: ButtonOnClick = () => {},
        disabled: boolean = false,
        active: boolean = false,
        registerOnCreate: boolean = true
      ) {
        this.element = document.createElement("button");
        this.element.classList.add("main-genericButton-button", "SpicyLyrics_PlaybarButton");
        this.iconElement = document.createElement("span");
        this.iconElement.classList.add("Wrapper-sm-only", "Wrapper-small-only");
        this.element.appendChild(this.iconElement);
        this.icon = icon;
        this.onClick = onClick;
        this.disabled = disabled;
        this.active = active;
        addClassname(this.element);
        this.tippy = createTooltip(this.element, {
          content: label,
          ...(Spicetify as any).TippyProps,
        });
        this.label = label;
        if (registerOnCreate) this.register();
      }
      get label(): string {
        return this._label;
      }
      set label(text: string) {
        this._label = text;
        if (!this.tippy) this.element.setAttribute("title", text);
        else this.tippy.setContent(text);
      }
      get icon(): string {
        return this._icon;
      }
      set icon(input: string) {
        let newInput = input;
        if (
          newInput &&
          (Spicetify as any).SVGIcons &&
          (Spicetify as any).SVGIcons[newInput]
        ) {
          newInput = `<svg height="16" width="16" viewBox="0 0 16 16" fill="currentColor" stroke="currentColor">${
            (Spicetify as any).SVGIcons[newInput]
          }</svg>`;
        }
        this._icon = newInput;
        this.iconElement.innerHTML = newInput;
      }
      get onClick(): ButtonOnClick {
        return this._onClick;
      }
      set onClick(func: ButtonOnClick) {
        this._onClick = func;
        this.element.onclick = () => this._onClick(this);
      }
      get disabled(): boolean {
        return this._disabled;
      }
      set disabled(bool: boolean) {
        this._disabled = bool;
        this.element.disabled = bool;
        this.element.classList.toggle("disabled", bool);
      }
      set active(bool: boolean) {
        this._active = bool;
        this.element.classList.toggle("main-genericButton-buttonActive", bool);
        this.element.classList.toggle("ZfsMQKTLl695iPvUo3GK", bool);
        // 1.3.5 hashes of buttonActive / buttonActiveDot (Spicetify no longer maps them).
        this.element.classList.toggle("Tjk9xHexUrsjejB5PBbF", bool);
        this.element.classList.toggle("OJsKOflU3SmUHnQ5_QKE", bool);
        this.element.classList.toggle(
          "main-genericButton-buttonActiveDot",
          bool
        );
      }
      get active(): boolean {
        return this._active;
      }
      register() {
        buttonsStash.add(this.element);
        mountButtons();
      }
      deregister() {
        buttonsStash.delete(this.element);
        this.element.remove();
      }
    }

    const controlsSelector = '[data-testid="now-playing-bar"], .Root__now-playing-bar, .main-nowPlayingBar-right, .main-nowPlayingBar-extraControls, button[data-testid="lyrics-button"], button[data-testid="pip-toggle-button"], button[data-testid="fullscreen-mode-button"]';

    function GetControls(): HTMLElement | null {
      const playbar = document.querySelector('[data-testid="now-playing-bar"], .Root__now-playing-bar');
      const nativeButton = playbar?.querySelector<HTMLElement>(
        'button[data-testid="lyrics-button"], button[data-testid="pip-toggle-button"], button[data-testid="fullscreen-mode-button"]'
      );
      return nativeButton?.parentElement ?? document.querySelector<HTMLElement>(
        '.main-nowPlayingBar-right > div, .main-nowPlayingBar-extraControls'
      );
    }

    function mountButtons() {
      rightContainer = GetControls();
      if (!rightContainer) return;
      for (const button of buttonsStash) {
        addClassname(button);
      }
      if ([...buttonsStash].some(button => button.parentElement !== rightContainer)) {
        rightContainer.prepend(...buttonsStash);
      }
      Global.Event.evoke("playbar:controls", rightContainer);
    }

    const playbarObserver = new MutationObserver(records => {
      if (records.some(record => record.target === rightContainer ||
        [...record.addedNodes, ...record.removedNodes].some(node => node instanceof Element &&
          (node === rightContainer || (rightContainer !== null && node.contains(rightContainer)) ||
            node.matches(controlsSelector) || node.querySelector(controlsSelector))))) mountButtons();
    });
    playbarObserver.observe(document.documentElement, { childList: true, subtree: true });
    mountButtons();

    function addClassname(element: HTMLElement) {
      // Tried in order (a selector list would return the first in DOM order, the
      // lyrics button): buttons that never turn active come first, so we don't
      // copy an active-state class such as 1.2.98's hashed active dot.
      const controls = GetControls();
      let sibling: HTMLElement | null = null;
      for (const selector of [
        'button[data-testid="fullscreen-mode-button"]',
        'button[data-testid="pip-toggle-button"]',
        'button[data-testid="lyrics-button"]',
        ".main-genericButton-button:not(.SpicyLyrics_PlaybarButton)",
      ]) {
        sibling = controls?.querySelector<HTMLElement>(selector) ?? null;
        if (sibling) break;
      }
      if (!sibling) return;
      for (const className of Array.from(sibling.classList)) {
        if (className.startsWith("main-genericButton") || ACTIVE_STATE_CLASSES.has(className)) continue;
        if (NATIVE_LYRICS_BUTTON_CLASSES.has(className)) continue;
        element.classList.add(className);
      }
    }

    const widgetStash = new Set<HTMLElement>();
    let nowPlayingWidget: HTMLElement | null;

    type WidgetOnClick = (widget: Widget) => void;

    class Widget {
      public element: HTMLButtonElement;
      private _label: string;
      private _icon: string;
      private _onClick: WidgetOnClick;
      private _disabled: boolean;
      private _active: boolean;
      public tippy: any;

      constructor(
        label: string,
        icon: string,
        onClick: WidgetOnClick = () => {},
        disabled: boolean = false,
        active: boolean = false,
        registerOnCreate: boolean = true
      ) {
        this.element = document.createElement("button");
        this.element.className =
          "main-addButton-button control-button control-button-heart";
        this.icon = icon;
        this.onClick = onClick;
        this.disabled = disabled;
        this.active = active;
        this.tippy = createTooltip(this.element, {
          content: label,
          ...(Spicetify as any).TippyProps,
        });
        this.label = label;
        if (registerOnCreate) this.register();
      }
      get label(): string {
        return this._label;
      }
      set label(text: string) {
        this._label = text;
        if (!this.tippy) this.element.setAttribute("title", text);
        else this.tippy.setContent(text);
      }
      get icon(): string {
        return this._icon;
      }
      set icon(input: string) {
        let newInput = input;
        if (
          newInput &&
          (Spicetify as any).SVGIcons &&
          (Spicetify as any).SVGIcons[newInput]
        ) {
          newInput = `<svg height="16" width="16" viewBox="0 0 16 16" fill="currentColor">${
            (Spicetify as any).SVGIcons[newInput]
          }</svg>`;
        }
        this._icon = newInput;
        this.element.innerHTML = newInput;
      }
      get onClick(): WidgetOnClick {
        return this._onClick;
      }
      set onClick(func: WidgetOnClick) {
        this._onClick = func;
        this.element.onclick = () => this._onClick(this);
      }
      get disabled(): boolean {
        return this._disabled;
      }
      set disabled(bool: boolean) {
        this._disabled = bool;
        this.element.disabled = bool;
        this.element.classList.toggle("main-addButton-disabled", bool);
        (this.element as any).ariaDisabled = bool;
      }
      set active(bool: boolean) {
        this._active = bool;
        this.element.classList.toggle("main-addButton-active", bool);
        (this.element as any).ariaChecked = bool;
      }
      get active(): boolean {
        return this._active;
      }
      register() {
        widgetStash.add(this.element);
        nowPlayingWidget?.append(this.element);
      }
      deregister() {
        widgetStash.delete(this.element);
        this.element.remove();
      }
    }

    function waitForWidgetMounted() {
      nowPlayingWidget =
        document.querySelector<HTMLElement>(".main-nowPlayingWidget-nowPlaying") ??
        // 1.3.5: .main-nowPlayingWidget-nowPlaying is no longer mapped.
        document.querySelector<HTMLElement>(".nH2R2U626Rdlv05YEt09");
      if (!nowPlayingWidget) {
        setTimeout(waitForWidgetMounted, 300);
        return;
      }
      nowPlayingWidget.append(...Array.from(widgetStash));
    }

    (function attachObserver() {
      const leftPlayer =
        document.querySelector<HTMLElement>(".main-nowPlayingBar-left") ??
        // 1.3.5: .main-nowPlayingBar-left is no longer mapped.
        document.querySelector<HTMLElement>(".Xaz3TDhhjakUcSaES5TR") ??
        document.querySelector<HTMLElement>(".qqAX5M23YurntqVJ_8Dt") ??
        document.querySelector<HTMLElement>(".main-nowPlayingWidget-actionButtonWrapper") ??
        document.querySelector<HTMLElement>(
          ".main-nowPlayingWidget-nowPlaying > div:last-of-type"
        );
      if (!leftPlayer) {
        setTimeout(attachObserver, 300);
        return;
      }
      waitForWidgetMounted();
      const observer = new MutationObserver((mutations) => {
        for (const mutation of mutations) {
          if (mutation.removedNodes.length > 0) {
            nowPlayingWidget = null;
            waitForWidgetMounted();
          }
        }
      });
      observer.observe(leftPlayer, { childList: true });
    })();

    return { Button, Widget, GetControls };
  })(),
};
