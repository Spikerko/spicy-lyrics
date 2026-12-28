// CSS Imports
import "./css/tokens.css";
import "./css/primitives.css";
import "./css/default.css";
import "./css/default.scss";
import "./css/Simplebar.css";
import "./css/ContentBox.css";
import "./css/DynamicBG/spicy-dynamic-bg.css";
import "./css/DynamicBG/WinterSnow.css";
import "./css/DynamicBG/WinterPage.css";
import "./css/Lyrics/main.css";
import "./css/Lyrics/Mixed.css";
import "./css/Lyrics/ScrollToActive.css";
import "./css/Lyrics/PinnedCredits.css";
import "./css/Lyrics/LoadStats.css";
import "./css/Loaders/LoaderContainer.css";
import "./css/Loaders/LyricsSkeleton.css";
import "./css/Loaders/ClientCheck.css";
import "./css/font-pack/font-pack.css";

import ApplyDynamicBackground, {
  getBackgroundStyle,
  KawarpMap,
  PAGE_BACKGROUND_KEY,
  PrefetchArtistImage,
} from "./components/DynamicBG/dynamicBackground.ts";
import { isExperimentEnabled } from "./utils/experiments.ts";
import "./components/DynamicBG/CanvasImmersive.ts";
import "./components/DynamicBG/AnimatedArtwork.ts";
import "./components/DynamicBG/NpvCanvasBackground.ts";
import "./components/DynamicBG/Seasonal/WinterSnow.ts";
import "./components/DynamicBG/Seasonal/WinterPage.ts";
import {
  $currentLyricsData,
  $showNpvDynamicBg,
  $removeSpotifyLyricsButton,
  $popupLyricsAllowed,
  $spicyLyricsVersion,
  $developerMode,
} from "./utils/stores.ts";
import Global from "./components/Global/Global.ts";
import Platform from "./components/Global/Platform.ts";
import Session from "./components/Global/Session.ts";
import { SpotifyPlayer } from "./components/Global/SpotifyPlayer.ts";
import PageView, { GetPageRoot, PageContainer } from "./components/Pages/PageView.ts";
import { loadCustomFont } from "./utils/CustomFont.ts";
import LoadFonts, { ApplyFontPixel } from "./components/Styling/Fonts.ts";
import { Icons } from "./components/Styling/Icons.ts";
import Fullscreen, { EnterSpicyLyricsFullscreen, ExitFullscreenElement } from "./components/Utils/Fullscreen.ts";
import "./components/Utils/NextUp.ts";
import { UpdateNowBar } from "./components/Utils/NowBar.ts";
import { IsPlaying } from "./utils/Addons.ts";
import { requestPositionSync } from "./utils/Gets/GetProgress.ts";
import { IntervalManager } from "./utils/IntervalManager.ts";
import fetchLyrics from "./utils/Lyrics/fetchLyrics.ts";
import ApplyLyrics from "./utils/Lyrics/Global/Applyer.ts";
import { ScrollingIntervalTime } from "./utils/Lyrics/lyrics.ts";
import { ScrollToActiveLine } from "./utils/Scrolling/ScrollToActiveLine.ts";
import { ScrollSimplebar } from "./utils/Scrolling/Simplebar/ScrollSimplebar.ts";
import { $fromVersion, $lastFetchedUri, $previousVersion } from "./utils/uiState.ts";
import { CheckForUpdates } from "./utils/version/CheckForUpdates.tsx";
import { needsMigration, showMigrationModal } from "./utils/migration/DataMigration.tsx";
import "./css/settings-panel.css";
import "./components/ReactComponents/LyricsManager/styles.css";
import "./css/polyfills/generic-modal-polyfill.css";
import "./css/NoticeDialog.css";
import "./css/polyfills/sonner-polyfill.css";
import "./css/NPVLyrics.css";
import "./css/PopupDock.css";
import "./css/PortraitFullscreen.css";
import "./css/PlayerBelowCover.css";
import "./css/GroupedViewControls.css";
import "./css/LyricsFileDrop.css";
import { showUpdatedDialog } from "./components/ReactComponents/UpdateDialog.tsx";
import { IsPIP, OpenPopupLyrics, ClosePopupLyrics } from "./components/Utils/PopupLyrics.ts";
import { GetNPVCardElement, GetNPVElement, GetNPVObserverRoot, initNPVLyrics } from "./components/Utils/NPVLyrics.ts";
import { InitLyricsFileDrop } from "./components/Utils/LyricsFileDrop.ts";
import { syncNPVCanvasMarks } from "./utils/npvCanvasMarks.ts";
import ReactDOM from "react-dom/client";
import { runThemeMatcher } from "./utils/themeMatcher.ts";
import { guardSpicetifyScrollingFix } from "./utils/scrollFixGuard.ts";
import "./utils/settings.ts";
import SLToaster from "./components/ReactComponents/SLToaster.tsx";
import { RunLegalGate } from "./components/ReactComponents/Legal/LegalGate.tsx";
import { ClientCheckNudge, IsClientCheckRecheck } from "./utils/ClientCheck/index.ts";
import "./css/Legal.css";
import { registerSettingsMenu } from "./utils/settings.ts";
import { exposeToWindow } from "./utils/expose.ts";
import Logger from "./utils/Logger.ts";
import Whentil from "./modules/Whentil.ts";
import App from "./utils/app.ts";
import { initSession } from "./utils/SessionManager/index.ts";
import { jitter } from "./utils/jitter.ts";
import { StartExperimentOverridesSync } from "./utils/experiments.ts";
import { getRemoteConfig, StartRemoteConfigSync } from "./utils/remoteConfig.ts";

async function main() {
  const appLogger = new Logger("App");
  const dynamicBgLogger = new Logger("Dynamic Background");
  const playbackLogger = new Logger("Playback");

  // First thing: it needs nothing from Spotify, and the sooner it lands the
  // fewer boot-time requests run on last session's values.
  StartRemoteConfigSync();

  if (App.isDev() || $developerMode.get()) {
    appLogger.debug("Boot sequence");
    exposeToWindow();
    appLogger.debug("Window helpers exposed");
  }

  await Platform.OnSpotifyReady;

  guardSpicetifyScrollingFix();

  if (needsMigration()) {
    showMigrationModal();
    return;
  }

  // Mounted before the legal gate, which may need to explain a decline.
  {
    const div = document.createElement("div");
    div.classList.add("sltoaster");
    ReactDOM.createRoot(div).render(<SLToaster />);
    document.body.appendChild(div);
  }

  // Nothing below may reach /bp/init or /query until the current Terms and
  // Privacy Policy are approved.
  if (!(await RunLegalGate())) return;

  Global.SetScope("fullscreen.open", false);

  Global.SetScope("fullscreen.onopen", (cb: any) => {
    const id = Global.Event.listen("fullscreen:open", () => {
      Global.SetScope("fullscreen.open", true);
      cb();
    });
    return () => Global.Event.unListen(id);
  });
  

  Global.SetScope("fullscreen.onclose", (cb: any) => {
    const id = Global.Event.listen("fullscreen:exit", () => {
      Global.SetScope("fullscreen.open", false);
      cb();
    });
    return () => Global.Event.unListen(id);
  });

  if ($previousVersion.get()) {
    $previousVersion.set("");
  }

  $spicyLyricsVersion.set(window._spicy_lyrics_metadata?.LoadedVersion ?? $spicyLyricsVersion.get());
  window._spicy_lyrics_metadata = {};

  void initSession();
  ClientCheckNudge();
  Global.Event.listen("clientcheck:passed", () => {
    const uri = SpotifyPlayer.GetUri();
    if (uri && IsClientCheckRecheck(uri)) fetchLyrics(uri).then(ApplyLyrics);
  });
  StartExperimentOverridesSync();

  LoadFonts();
  void loadCustomFont();
  ApplyFontPixel();

  const skeletonStyle = document.createElement("style");
  skeletonStyle.innerHTML = `
        /* This style is here to prevent the @keyframes removal in the CSS. I still don't know why that's happening. */
        /* This is a part of Spicy Lyrics */
        @keyframes skeleton {
            to {
                background-position-x: 0;
            }
        }

        @keyframes SL_SkeletonSweep {
          from {
            transform: translateX(-100%);
          }
          to {
            transform: translateX(100%);
          }
        }

        @keyframes SL_SkeletonDot {
          0%,
          100% {
            opacity: 0.25;
            transform: translateY(0);
          }
          40% {
            opacity: 1;
            transform: translateY(-0.18em);
          }
        }

        @keyframes MB_anim_enter {
          0% {
            transform: translate(100%, 0);
          }
          100% {
            transform: translate(0, 0);
          }
        }
  `;

  skeletonStyle.id = "spicyLyrics-additionalStyling";
  document.head.appendChild(skeletonStyle);

  // Enter fullscreen once the route change has mounted the page. Bounded, and
  // re-checked on arrival: navigating away first must not leave it armed for
  // whenever the page next opens, and a second click must not open it twice.
  let pendingFullscreenOpen: ReturnType<typeof Whentil.When> | null = null;
  const openFullscreenOncePageMounts = (cinemaView: boolean) => {
    pendingFullscreenOpen?.Cancel();
    pendingFullscreenOpen = Whentil.When(
      () => document.querySelector<HTMLElement>(":is(.Root__main-view, :where(#main-view)) #SpicyLyricsPage"),
      () => {
        pendingFullscreenOpen = null;
        if (Spicetify.Platform.History.location?.pathname !== "/SpicyLyrics") return;
        if (Fullscreen.IsOpen) return;
        Fullscreen.Open(cinemaView);
      },
      1,
      5000
    );
  };

  let ButtonList: any;
  if (SpotifyPlayer.Playbar?.Button) {
    ButtonList = [
      {
        Registered: false,
        Button: new SpotifyPlayer.Playbar.Button(
          "Spicy Lyrics",
          Icons.LyricsPage,
          (self) => {
            if (!self.active) {
              /* const isNewFullscreen = document.querySelector<HTMLElement>(".QdB2YtfEq0ks5O4QbtwX .WRGTOibB8qNEkgPNtMxq");
                if (isNewFullscreen) {
                  PageView.Open();
                  self.active = true;
                } else  */
              Session.Navigate({ pathname: "/SpicyLyrics" });
              if (Global.Saves.shift_key_pressed) {
                openFullscreenOncePageMounts(true);
              }
              //}
            } else {
              Session.GoBack();
              //}
            }
          },
          false,
          false
        ),
      },
      {
        Registered: false,
        Button: new SpotifyPlayer.Playbar.Button(
          "Enter Fullscreen",
          `<svg role="img" height="16" width="16" aria-hidden="true" viewBox="0 0 16 16" data-encore-id="icon" class="Svg-sc-ytk21e-0 Svg-img-16-icon"><path d="M6.064 10.229l-2.418 2.418L2 11v4h4l-1.647-1.646 2.418-2.418-.707-.707zM11 2l1.647 1.647-2.418 2.418.707.707 2.418-2.418L15 6V2h-4z"/></svg>`,
          async (self) => {
            if (!self.active) {
              Session.Navigate({ pathname: "/SpicyLyrics" });
              openFullscreenOncePageMounts(Global.Saves.shift_key_pressed ?? false);
            } else {
              Session.GoBack();
            }
          },
          false,
          false
        ),
      },
      {
        Registered: false,
        // Created whenever the browser supports it; whether it is shown follows
        // $popupLyricsAllowed (see syncPopupLyricsButton).
        Button: (
          ('documentPictureInPicture' in window)
            ? new SpotifyPlayer.Playbar.Button(
              "Spicy Popup Lyrics",
              Icons.PiPMode,
              () => {
                if (IsPIP) {
                  ClosePopupLyrics();
                } else {
                  OpenPopupLyrics();
                }
              },
              false,
              false,
              // Registering is left to syncPopupLyricsButton, which tracks it in
              // `Registered`; registering here showed it even with the setting off.
              false
            )
            : undefined
        )
      }
    ];
  }

  // Add shift key tracking
  Global.Saves.shift_key_pressed = false;

  window.addEventListener("keydown", (e) => {
    if (e.key === "Shift") {
      Global.Saves.shift_key_pressed = true;
    }
  });

  window.addEventListener("keyup", (e) => {
    if (e.key === "Shift") {
      Global.Saves.shift_key_pressed = false;
    }
  });

  window.addEventListener("blur", () => {
    Global.Saves.shift_key_pressed = false;
  });

  // Registers or removes the Popup Lyrics button to match the setting, so turning
  // it on or off applies right away instead of after a restart. The body class
  // hides Spotify's Miniplayer button while ours is in use (default.css).
  let pageContainerAvailable = false;
  const syncPopupLyricsButton = () => {
    const allowed = ('documentPictureInPicture' in window) && $popupLyricsAllowed.get();
    document.body.classList.toggle("SpicyLyrics_PopupLyricsEnabled", allowed);
    const popupLyricsEntry = ButtonList?.[2];
    if (!popupLyricsEntry?.Button || !pageContainerAvailable) return;
    if (allowed && !popupLyricsEntry.Registered) {
      popupLyricsEntry.Button.register();
      popupLyricsEntry.Registered = true;
    } else if (!allowed && popupLyricsEntry.Registered) {
      popupLyricsEntry.Button.deregister();
      popupLyricsEntry.Registered = false;
    }
  };

  Global.Event.listen("pagecontainer:available", () => {
    if (!ButtonList) return;
    pageContainerAvailable = true;
    for (const button of ButtonList) {
      if (button === ButtonList[2]) continue;
      if (!button.Registered) {
        if (button.Button) button.Button.register();
        button.Registered = true;
      }
    }
    syncPopupLyricsButton();
  });

  // Only the playbar buttons depend on Playbar.Button. A bare `return` here used
  // to abort the rest of main(): no routing, song-change handling or backgrounds.
  if (ButtonList) {
    const lyricsPageButton = ButtonList[0].Button;
    lyricsPageButton.element.id = "SpicyLyrics_PageButton";
    lyricsPageButton.element.style.setProperty("display", "inline-block", "important");

    const fullscreenButton = ButtonList[1].Button;
    fullscreenButton.element.style.order = "100001";
    fullscreenButton.element.id = "SpicyLyrics_FullscreenButton";
    fullscreenButton.element.style.setProperty("display", "inline-block", "important");

    const popupLyricsButton = ButtonList[2].Button;
    if (popupLyricsButton) {
      popupLyricsButton.element.style.order = "100000";
      popupLyricsButton.element.id = "SpicyLyrics_PopupLyricsButton";
      popupLyricsButton.element.style.setProperty("display", "inline-block", "important");
    }
    syncPopupLyricsButton();
    $popupLyricsAllowed.listen(syncPopupLyricsButton);

    // Spotify's Miniplayer button is hidden by a rule (see syncPopupLyricsButton),
    // not here: this only runs when our playbar observer fires, which missed some
    // of Spotify's re-renders and left both buttons showing.
    const hideUnwantedButtons = (container: Element) => {
      for (const element of container.children) {
        const testId = element.attributes.getNamedItem("data-testid")?.value;

        const isFullscreen = testId === "fullscreen-mode-button";
        const isGenericControl =
          testId !== "lyrics-button" &&
          element.classList.contains("control-button") &&
          !element.classList.contains("volume-bar__icon-button") &&
          !element.classList.contains("main-devicePicker-controlButton");

        if (
          (isFullscreen || isGenericControl) &&
          element.id !== "SpicyLyrics_PageButton" &&
          element.id !== "SpicyLyrics_FullscreenButton" &&
          element.id !== "SpicyLyrics_PopupLyricsButton"
        ) {
          (element as HTMLElement).style.display = "none";
        }
      }
    };

    Global.Event.listen("playbar:controls", hideUnwantedButtons);
    const controlsContainer = SpotifyPlayer.Playbar.GetControls();
    if (controlsContainer) hideUnwantedButtons(controlsContainer);
  }

  let button: any;
  if (ButtonList) {
    button = ButtonList[0];
  }

  // The page button is offered for tracks and the DJ (whose voiceovers aren't
  // tracks). Applied on every song change, not just at startup, so switching to
  // an episode hides it again.
  const syncLyricsButtonRegistration = () => {
    if (!button) return;
    const isTrack = SpotifyPlayer.GetContentType() === "track" || SpotifyPlayer.IsDJ();
    if (isTrack && !button.Registered) {
      button.Button.register();
      button.Registered = true;
    } else if (!isTrack && button.Registered) {
      button.Button.deregister();
      button.Registered = false;
    }
  };

  const Hometinue = async () => {
    Whentil.When(
      () => Spicetify.Platform.PlaybackAPI,
      () => {
        requestPositionSync();
      }
    );

    // A fresh install has no previous version, and there is nothing to announce.
    // Only a real step up is announced, and each version once: when two installs of
    // different versions take turns loading, the version flips on every launch, and
    // this used to greet the user with "Updated" each time. The announced version has
    // a key of its own because an older copy rewrites the whole UI-state blob from
    // the snapshot it loaded, which would drop it.
    const LAST_ANNOUNCED_KEY = "SL:lastAnnouncedVersion";
    const fromVersion = $fromVersion.get();
    const toVersion = $spicyLyricsVersion.get();
    if (
      fromVersion &&
      toVersion &&
      toVersion !== Spicetify.LocalStorage.get(LAST_ANNOUNCED_KEY) &&
      Session.SpicyLyrics.IsBehind(
        Session.SpicyLyrics.ParseVersion(fromVersion),
        Session.SpicyLyrics.ParseVersion(toVersion)
      )
    ) {
      Spicetify.LocalStorage.set(LAST_ANNOUNCED_KEY, toVersion);
      showUpdatedDialog(fromVersion, toVersion);
    }

    $fromVersion.set($spicyLyricsVersion.get());

    // Lets set out Dynamic Background (spicy-dynamic-bg) to the now playing bar
    let lastImgUrl: string | null;
    let lastNowPlayingBarElement: HTMLElement | null = null;
    let nowPlayingBarObserver: MutationObserver | null = null;
    let nowPlayingBarObservedRoot: Element | null = null;
    let nowPlayingBarMutationTimeout: ReturnType<typeof setTimeout> | null = null;

    const getNowPlayingBarElement = GetNPVElement;

    // Fullscreen and Cinema View cover the sidebar; Popup Lyrics opens "fullscreen" in its
    // own window and leaves it showing. fullscreen:exit fires after IsOpen clears and
    // re-runs everything gated on this.
    const sidebarCoveredByPage = () => Fullscreen.IsOpen && !IsPIP;

    const scheduleNowPlayingBarDynamicBackgroundApply = () => {
      if (nowPlayingBarMutationTimeout) {
        clearTimeout(nowPlayingBarMutationTimeout);
      }
      nowPlayingBarMutationTimeout = setTimeout(() => {
        nowPlayingBarMutationTimeout = null;
        startNowPlayingBarObserver();
        syncNPVFlags();
        void applyDynamicBackgroundToNowPlayingBar(SpotifyPlayer.GetCover("large"));
      }, 50);
    };

    // The refreshed NPV only exposes its scroll position to a scroll-driven
    // animation; default.css eases its header in over time instead, as the legacy
    // layout does, so it needs a scrolled flag, and a Canvas flag because the
    // legacy header differs without one. Attributes, not classes: the observer
    // below reapplies the background on class changes.
    const markNPVScrolled = (event: Event) => {
      const viewport = event.target;
      if (!(viewport instanceof HTMLElement) || !viewport.hasAttribute("data-overlayscrollbars-viewport")) return;
      // Only the panel's own scroller, not one nested inside it.
      const root = viewport.closest("[data-overlayscrollbars]")?.parentElement;
      if (root?.hasAttribute("data-npv-root")) root.toggleAttribute("data-sl-npv-scrolled", viewport.scrollTop > 0);
    };

    // On every observed panel change, so a Canvas that mounts late or goes with a
    // song change is picked up, as is a panel already scrolled when this loads.
    // It also marks the track's title row (title, artists and its buttons) and the
    // "Next in queue" block, which default.css lays out as the legacy layout does.
    // Neither has a stable hook of its own: the title row is the first block in the
    // info column holding both links, and the queue follows the sections list
    // after it (it's left out when the queue is empty).
    const syncNPVFlags = () => {
      // Nothing to see under the page; reading scrollTop here forced a layout mid song change.
      if (sidebarCoveredByPage()) return;
      const root = nowPlayingBarObservedRoot?.querySelector("[data-npv-root]");
      if (!root) return;
      const viewport = root.querySelector(":scope > [data-overlayscrollbars] [data-overlayscrollbars-viewport]");
      root.toggleAttribute("data-sl-npv-scrolled", (viewport?.scrollTop ?? 0) > 0);
      root.toggleAttribute("data-sl-npv-canvas", Boolean(root.querySelector("[data-canvas-surface]")));
      const trackInfo = viewport?.querySelector(
        ':scope > :first-child > :nth-child(2) > :has(a[href^="/album/"]):has(a[href^="/artist/"])'
      );
      // Without a native lyrics preview the lyrics card sits right under the title,
      // so it doesn't count as one of the blocks.
      const nextBlock = (block: Element | null | undefined) => {
        let next = block?.nextElementSibling;
        while (next?.id === "SpicyLyricsNPVCard") next = next.nextElementSibling;
        return next ?? null;
      };
      const queue = nextBlock(nextBlock(trackInfo));
      for (const [attribute, target] of [
        ["data-sl-npv-track-info", trackInfo],
        ["data-sl-npv-queue", queue],
      ] as const) {
        for (const marked of root.querySelectorAll(`[${attribute}]`)) {
          if (marked !== target) marked.removeAttribute(attribute);
        }
        target?.setAttribute(attribute, "");
      }
    };

    const startNowPlayingBarObserver = () => {
      const sidebar = GetNPVObserverRoot();
      if (!sidebar) return;
      if (nowPlayingBarObserver && sidebar === nowPlayingBarObservedRoot) return;
      nowPlayingBarObserver?.disconnect();
      nowPlayingBarObservedRoot?.removeEventListener("scroll", markNPVScrolled, true);
      nowPlayingBarObservedRoot = sidebar;
      // Scroll doesn't bubble; capturing on the sidebar survives Spotify swapping the panel.
      sidebar.addEventListener("scroll", markNPVScrolled, { capture: true, passive: true });

      nowPlayingBarObserver = new MutationObserver((mutations) => {
        // Resolved once per callback, not once per record.
        const card = GetNPVCardElement();
        const shouldReapply = mutations.some((mutation) => {
          // Cheap type/attribute test first — the ancestor walk below only runs
          // for records that would otherwise schedule a re-apply.
          if (mutation.type === "attributes") {
            const name = mutation.attributeName;
            if (name !== "src" && name !== "class" && name !== "inert" &&
              name !== "aria-hidden" && name !== "hidden" && name !== "aria-label" &&
              name !== "data-testid") return false;
          } else if (mutation.type !== "childList") {
            return false;
          }
          // Ignore mutations inside the NPV lyrics card — the lyrics pipeline
          // mutates it constantly, which would reset the debounce below forever
          // and starve the npvbg apply. The card's own insertion/removal still
          // passes (that mutation targets the card's parent).
          const target = mutation.target;
          const targetElement =
            target instanceof Element ? target : target.parentElement;
          return !(card && targetElement && card.contains(targetElement));
        });

        if (!shouldReapply) return;
        // Before the debounce below: the flags and Canvas marks move the layout, so they
        // land before the panel's change is painted rather than a frame or more after it.
        syncNPVCanvasMarks(sidebar);
        syncNPVFlags();
        scheduleNowPlayingBarDynamicBackgroundApply();
      });

      // `style` is deliberately absent from the filter: the lyrics animator
      // rewrites inline styles on every mounted word and letter each frame, and
      // the card lives inside this observed subtree. Including it made Blink
      // allocate a MutationRecord per write — hundreds per frame — that this
      // callback then had to walk and discard. Cover swaps already arrive via
      // the `playback:songchange` handler, and DOM-driven re-renders via
      // `childList` / `src` / `class`.
      nowPlayingBarObserver.observe(sidebar, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["src", "class", "inert", "aria-hidden", "hidden", "aria-label", "data-testid"],
      });
      // A panel already on screen may not mutate again for a while.
      syncNPVCanvasMarks(sidebar);
    };

    // CSS gates on this body class rather than body:has(aside.spicy-dynamic-bg-in-this),
    // which made every DOM change a candidate for a full-document restyle.
    // Derived from the live aside so a React-swapped aside can't leave it stale.
    const syncNPVDynamicBackgroundClass = () => {
      document.body.classList.toggle(
        "SpicyLyrics_NPVDynamicBackground",
        Boolean(document.querySelector("aside.spicy-dynamic-bg-in-this"))
      );
    };

    const CleanupNowBarDynamicBgLets = () => {
      const nowPlayingBar = getNowPlayingBarElement() ?? lastNowPlayingBarElement;

      const kawarpInstance = KawarpMap.get("npvbg");
      if (kawarpInstance) {
        kawarpInstance.dispose();
        KawarpMap.delete("npvbg");
      }
      nowPlayingBar?.querySelector<HTMLElement>(".spicy-dynamic-bg")?.remove();
      // Guarded: even a no-op classList write queues a `class` record, which the
      // NPV observer turns into another apply — and another cleanup — every 50 ms.
      if (nowPlayingBar?.classList.contains("spicy-dynamic-bg-in-this")) {
        nowPlayingBar.classList.remove("spicy-dynamic-bg-in-this");
      }
      syncNPVDynamicBackgroundClass();
      lastNowPlayingBarElement = null;
      lastImgUrl = null;
    };

    // Some Spotify views (e.g. cinema) swap the right sidebar layout.
    // When that happens, NPV dynamic background needs to be cleaned up,
    // but page backgrounds (e.g. lpagebg) must remain intact.
    let cinemaViewObserver: MutationObserver | null = null;
    let cinemaViewActive = false;
    // Spotify 1.3.x ships the cinema root under a hash Spicetify doesn't map;
    // its unhashed .over-cinema-scroll child is present in both builds.
    const CINEMA_VIEW_SELECTOR = ".Root__cinema-view, .over-cinema-scroll";

    const getTopContainerElement = () => {
      const rightSidebar = document.querySelector<HTMLElement>(".Root__right-sidebar");
      // `.Root__top-container` is expected to be the parent of `.Root__right-sidebar`.
      const parent = rightSidebar?.parentElement;
      if (parent?.classList.contains("Root__top-container")) return parent;
      // 1.3.5 no longer maps it (.LiEjwLua6RNBCvlysAT2 there); it is #main-view's parent on every build.
      return document.querySelector<HTMLElement>(".Root__top-container, .LiEjwLua6RNBCvlysAT2") ??
        document.getElementById("main-view")?.parentElement ?? null;
    };

    const checkCinemaViewAndMaybeCleanup = (topContainer: HTMLElement) => {
      const cinemaViewExists = Boolean(topContainer.querySelector(CINEMA_VIEW_SELECTOR));

      if (cinemaViewExists && !cinemaViewActive) {
        cinemaViewActive = true;
        CleanupNowBarDynamicBgLets();
        return;
      }

      if (!cinemaViewExists && cinemaViewActive) {
        cinemaViewActive = false;
        // Restore NPV dynamic background after leaving cinema view.
        scheduleNowPlayingBarDynamicBackgroundApply();
      }
    };

    const startCinemaViewObserver = () => {
      if (cinemaViewObserver) return;

      const topContainer = getTopContainerElement();
      if (!topContainer) return;

      // Initial check (covers late observer start scenarios).
      checkCinemaViewAndMaybeCleanup(topContainer);

      cinemaViewObserver = new MutationObserver(() => {
        if (!topContainer.isConnected) {
          cinemaViewObserver?.disconnect();
          cinemaViewObserver = null;
          cinemaViewActive = false;
          return;
        }

        checkCinemaViewAndMaybeCleanup(topContainer);

        // On 1.3.x the NPV observer root is found through the panel, which
        // can mount after startup; pick it up here and apply once it exists.
        // A replaced sidebar leaves the old observer watching a detached node.
        if (!nowPlayingBarObserver || !nowPlayingBarObservedRoot?.isConnected) {
          startNowPlayingBarObserver();
          if (nowPlayingBarObserver) scheduleNowPlayingBarDynamicBackgroundApply();
        }
      });

      cinemaViewObserver.observe(topContainer, {
        subtree: true,
        childList: true,
      });
    };

    Whentil.When(
      () => Boolean(getTopContainerElement()),
      () => {
        startCinemaViewObserver();
      }
    );

    async function applyDynamicBackgroundToNowPlayingBar(coverUrl: string | undefined) {
      // Up front so the early returns below can't leave it stale after an aside swap.
      syncNPVDynamicBackgroundClass();
      if (!$showNpvDynamicBg.get()) return;
      // DJ voiceovers report "unknown" too, but their cover is painted (see rasterizeDJCover).
      if (SpotifyPlayer.GetContentType() === "unknown" && !SpotifyPlayer.IsDJ()) return;
      if (!coverUrl) return;
      const nowPlayingBar = getNowPlayingBarElement();
      const topContainer = getTopContainerElement();
      const cinemaViewExists = Boolean(topContainer?.querySelector(CINEMA_VIEW_SELECTOR));
      // Same rule as the NPV lyrics card: an inert ancestor chain
      // (.Root__right-sidebar <-> aside) means the NPV is not interactive,
      // so its dynamic background should be de-rendered too.
      const npvIsInert = Boolean(nowPlayingBar?.closest('[inert], [hidden], [aria-hidden="true"]'));

      try {
        if (!nowPlayingBar || cinemaViewExists || npvIsInert || sidebarCoveredByPage()) {
          lastImgUrl = null;
          CleanupNowBarDynamicBgLets();
          return;
        }
        lastNowPlayingBarElement = nowPlayingBar;
        // Spotify re-renders the aside when the NPV layout changes, dropping the
        // class and the canvas; the cover is the same, but it needs painting again.
        if (
          coverUrl === lastImgUrl &&
          nowPlayingBar.classList.contains("spicy-dynamic-bg-in-this") &&
          nowPlayingBar.querySelector(":scope > .spicy-dynamic-bg")
        ) return;

        // Guarded for the same reason as in CleanupNowBarDynamicBgLets: when no layer
        // can be painted, an unconditional add would re-trigger this apply forever.
        if (!nowPlayingBar.classList.contains("spicy-dynamic-bg-in-this")) {
          nowPlayingBar.classList.add("spicy-dynamic-bg-in-this");
        }
        syncNPVDynamicBackgroundClass();

        await ApplyDynamicBackground(nowPlayingBar, "npvbg");

        lastImgUrl = coverUrl;
      } catch (error) {
        dynamicBgLogger.error("Failed applying dynamic background to now playing bar", error);
      }
    }

    $showNpvDynamicBg.listen((v) => {
      if (!v) {
        CleanupNowBarDynamicBgLets();
      } else {
        scheduleNowPlayingBarDynamicBackgroundApply();
      }
    });

    $removeSpotifyLyricsButton.subscribe((v) => {
      document.body.classList.toggle("SpicyLyrics_RemoveSpotifyLyricsButton", v);
    });

    startNowPlayingBarObserver();
    scheduleNowPlayingBarDynamicBackgroundApply();

    Global.Event.listen("fullscreen:open", () => {
      CleanupNowBarDynamicBgLets()
    });

    Global.Event.listen("fullscreen:exit", () => {
      scheduleNowPlayingBarDynamicBackgroundApply()
    });

    let songChangeSeen = false;
    // The cover the last background apply was asked for (see the cover poll below).
    let lastBackgroundCover = "";
    async function onSongChange(event: any) {
      songChangeSeen = true;
      lastBackgroundCover = SpotifyPlayer.GetCover("large") ?? "";
      playbackLogger.debug("Song change pipeline");
      const contentType = SpotifyPlayer.GetContentType();
      playbackLogger.debug("Detected content type", contentType);

      if (contentType === "episode") {
        PageContainer?.classList.add("episode-content-type");
      } else {
        PageContainer?.classList.remove("episode-content-type");
      }

      syncLyricsButtonRegistration();

      if (PageContainer?.querySelector(".ContentBox .NowBar")) {
        if (Fullscreen.IsOpen) {
          UpdateNowBar(true);
        } else {
          UpdateNowBar();
        }
      }

      const songUri = event?.data?.item?.uri;
      if (songUri) {
        fetchLyrics(songUri).then(ApplyLyrics);
      }

      void PrefetchArtistImage();

      try {
        void scheduleNowPlayingBarDynamicBackgroundApply();
      } catch (err) {
        dynamicBgLogger.error("Failed applying dynamic background to now playing bar", err);
      }

      const contentBox = PageContainer?.querySelector<HTMLElement>(".ContentBox");
      if (!contentBox) return;
      // The original Cover Colors look repaints a second after the change (dynamicBackground.ts).
      if (getBackgroundStyle() === "color" && !isExperimentEnabled("refinedBackground")) return;
      try {
        void ApplyDynamicBackground(contentBox, PAGE_BACKGROUND_KEY);
      } catch (err) {
        dynamicBgLogger.error("Failed applying dynamic background to page", err);
      }
    }
    Global.Event.listen("playback:songchange", onSongChange);

    // At a song change the player can still report a cover that isn't the new track's,
    // and nothing fires when the right one arrives, so the background stayed on the
    // wrong art. Repaint whenever the reported cover differs from the one last applied;
    // an apply for the cover already shown returns at once.
    {
      lastBackgroundCover = SpotifyPlayer.GetCover("large") ?? "";
      new IntervalManager(0.5, () => {
        const cover = SpotifyPlayer.GetCover("large") ?? "";
        if (cover === lastBackgroundCover) return;
        lastBackgroundCover = cover;
        void scheduleNowPlayingBarDynamicBackgroundApply();
        const contentBox = PageContainer?.querySelector<HTMLElement>(".ContentBox");
        if (!contentBox) return;
        if (getBackgroundStyle() === "color" && !isExperimentEnabled("refinedBackground")) return;
        void ApplyDynamicBackground(contentBox, PAGE_BACKGROUND_KEY);
      }).Start();
    }

    // Spotify can restore the track before the songchange relay is attached and never send one for
    // it, which leaves a page opened at boot on the placeholder cover with no lyrics.
    if (!Spicetify.Player.data?.item?.uri) {
      Whentil.When(
        () => songChangeSeen || Spicetify.Player.data?.item?.uri,
        () => {
          if (songChangeSeen) return;
          playbackLogger.debug("Song change pipeline (boot catch-up)");
          Global.Event.evoke("playback:songchange", { data: Spicetify.Player.data });
        },
        1,
        30_000
      );
    }

    await PrefetchArtistImage();

    window.addEventListener("online", () => {
      $lastFetchedUri.set(null);

      fetchLyrics(Spicetify.Player.data?.item?.uri).then(ApplyLyrics);
    });

    new IntervalManager(
      ScrollingIntervalTime,
      () => {
        if (ScrollSimplebar) {
          ScrollToActiveLine(ScrollSimplebar);
        }
      },
      // Paused, only a seek or a queued scroll moves the list, and both keep the loop awake.
      () => !!ScrollSimplebar && SpotifyPlayer.IsPlaying
    ).Start();

    interface Location {
      pathname: string;
      [key: string]: any;
    }

    let lastLocation: Location | null = null;

    async function loadPage(location: Location) {
      appLogger.debug("Handling route change", location.pathname);
      // Recorded before any await: a later navigation must see this one as its
      // previous location, not whatever was current when this call started.
      const previous = lastLocation;
      lastLocation = location;
      if (location.pathname === "/SpicyLyrics") {
        PageView.Open();
        if (button) button.Button.active = true;
      } else if (previous?.pathname === "/SpicyLyrics") {
        if (button) button.Button.active = false;
        await PageView.Destroy();
      }
    }

    Global.Event.listen("platform:history", loadPage);

    if (Spicetify.Platform.History.location.pathname === "/SpicyLyrics") {
      Global.Event.listen("pagecontainer:available", () => {
        loadPage(Spicetify.Platform.History.location);
        if (!button) return;
        button.Button.active = true;
      });
    }

    if (button) {
      button.Button.tippy.setContent("Spicy Lyrics");
    }

    /*
    // This probably won't be added

    let wasPageViewTippyShown = false;
    button.Button.tippy.setProps({
      ...Spicetify.TippyProps,
      content: `Spicy Lyrics`,
      allowHTML: true,
      onShow(instance: any) {
        // Spotify's Code
        instance.popper.firstChild.classList.add("main-contextMenu-tippyEnter");
      },
      onMount(instance: any) {
          // Spotify's Code
          requestAnimationFrame(() => {
            instance.popper.firstChild.classList.remove("main-contextMenu-tippyEnter");
            instance.popper.firstChild.classList.add("main-contextMenu-tippyEnterActive");
          });

          const TippyElement = instance.popper;

          //TippyElement.style.removeProperty("pointer-events");

          const TippyElementContent = TippyElement.querySelector(".main-contextMenu-tippy");
          

          if (!PageView.IsTippyCapable) {
            TippyElementContent.style.width = "";
            TippyElementContent.style.height = "";
            TippyElementContent.style.maxWidth = "";
            TippyElementContent.style.maxHeight = "";

            TippyElement.style.setProperty("--section-border-radius", "");
            TippyElement.style.borderRadius = "";
            TippyElementContent.style.borderRadius = "";

            TippyElementContent.innerHTML = ""
            instance.setContent("Spicy Lyrics");

            return;
          };

          TippyElementContent.innerHTML = "";
          TippyElementContent.style.width = "470px";
          TippyElementContent.style.height = "540px";
          TippyElementContent.style.maxWidth = "none";
          TippyElementContent.style.maxHeight = "none";

          TippyElement.style.setProperty("--section-border-radius", "8px");
          TippyElement.style.borderRadius = "var(--section-border-radius, 8px)";
          TippyElementContent.style.borderRadius = "var(--section-border-radius, 8px)";

          if (!wasPageViewTippyShown) {
            PageView.Destroy();
            instance.unmount();
            wasPageViewTippyShown = true;
            setTimeout(() => instance.show(), 75);
            return;
          }

          PageView.Open(TippyElementContent, true);
      },
      onHide(instance: any) {
          if (PageView.IsTippyCapable) {
            PageView.Destroy();
          };
          // Spotify's Code
          requestAnimationFrame(() => {
              instance.popper.firstChild.classList.remove("main-contextMenu-tippyEnterActive");
              instance.unmount();
          });
      },
    }); */

    // Repeat and shuffle have no event. On a timer rather than on every frame, so that watching
    // two buttons doesn't keep the window producing frames while the music is paused.
    const BUTTON_POLL_S = 0.1;
    {
      type LoopType = "context" | "track" | "none";
      let lastLoopType: LoopType | null = null;
      // These interval managers are intentionally not stored in variables that are used elsewhere
      // They are self-running background processes that continue to run throughout the app lifecycle
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      new IntervalManager(BUTTON_POLL_S, () => {
        const LoopState = Spicetify.Player.getRepeat();
        const LoopType: LoopType = LoopState === 1 ? "context" : LoopState === 2 ? "track" : "none";
        SpotifyPlayer.LoopType = LoopType;
        if (lastLoopType !== LoopType) {
          Global.Event.evoke("playback:loop", LoopType);
        }
        lastLoopType = LoopType;
      }).Start();
    }

    {
      type ShuffleType = "smart" | "normal" | "none";
      let lastShuffleType: ShuffleType | null = null;
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      new IntervalManager(BUTTON_POLL_S, () => {
        const ShuffleType: ShuffleType = (Spicetify.Player as any).origin._state.smartShuffle
          ? "smart"
          : (Spicetify.Player as any).origin._state.shuffle
            ? "normal"
            : "none";
        SpotifyPlayer.ShuffleType = ShuffleType;
        if (lastShuffleType !== ShuffleType) {
          Global.Event.evoke("playback:shuffle", ShuffleType);
        }
        lastShuffleType = ShuffleType;
      }).Start();
    }

    {
      // Volume changes from anywhere (Spotify's own slider, media keys, another
      // device, our own setVolume) arrive on this native emitter, so there's nothing
      // to poll. `_events` is an undocumented internal — if Spotify ever drops it the
      // guard degrades us to "the volume slider doesn't auto-update" rather than
      // throwing during startup.
      Whentil.When(
        () => Spicetify.Platform?.PlaybackAPI,
        () => {
          try {
            Spicetify.Platform.PlaybackAPI?._events?.addListener?.(
              "volume",
              (e: { data?: { volume?: number } }) => {
                const volume = e?.data?.volume;
                if (typeof volume !== "number") return;
                Global.Event.evoke("playback:volume", volume);
              }
            );
          } catch (err) {
            playbackLogger.error("Couldn't listen for volume changes", err);
          }
        }
      );
    }

    {
      let lastPosition = 0;
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      new IntervalManager(0.5, () => {
        const pos = SpotifyPlayer.GetPosition();
        if (pos !== lastPosition) {
          Global.Event.evoke("playback:position", pos);
        }
        lastPosition = pos;
      }).Start();
    }

    /* {
      let lastPosition = 0;
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      new IntervalManager(Infinity, () => {
        const pos = SpotifyPlayer.GetPosition();
        if (pos !== lastPosition) {
          Global.Event.evoke("playback:position_smooth", pos);
        }
        lastPosition = pos;
      }).Start();
    } */

    {
      let lastTimeout: any;
      Global.Event.listen("lyrics:apply", () => {
        if (lastTimeout !== undefined) {
          clearTimeout(lastTimeout);
          lastTimeout = undefined;
        }
        lastTimeout = setTimeout(() => {
          // Safety net: whatever is on screen belongs to `$currentLyricsData`.
          // If that payload (or "no lyrics" sentinel) is for a different track
          // than the one playing, the pipeline was raced — re-fetch so the
          // playing track gets its own lyrics instead of the previous track's.
          const currentSongLyrics = $currentLyricsData.get();
          const refetchUri = SpotifyPlayer.GetUri();
          if (!currentSongLyrics || !refetchUri) return;

          let appliedUri: string | null = null;
          if (currentSongLyrics.startsWith("NO_LYRICS:")) {
            appliedUri = currentSongLyrics.slice("NO_LYRICS:".length);
          } else {
            try {
              appliedUri = JSON.parse(currentSongLyrics)?.uri ?? null;
            } catch {
              appliedUri = null;
            }
          }

          if (appliedUri !== refetchUri) {
            fetchLyrics(refetchUri).then(ApplyLyrics);
          }
        }, getRemoteConfig().lyricsFetch.safetyNetRefetchDelayMs);
      });
    }

    SpotifyPlayer.IsPlaying = IsPlaying();

    // Events
    {
      Spicetify.Player.addEventListener("onplaypause", (e) => {
        SpotifyPlayer.IsPlaying = !e?.data?.isPaused;
        Global.Event.evoke("playback:playpause", e);
      });
      Spicetify.Player.addEventListener("onprogress", (e) =>
        Global.Event.evoke("playback:progress", e)
      );
      Spicetify.Player.addEventListener("songchange", (e) =>
        Global.Event.evoke("playback:songchange", e)
      );

      Whentil.When(GetPageRoot, () => {
        Global.Event.evoke("pagecontainer:available", GetPageRoot());
      });

      Spicetify.Platform.History.listen((e: Location) => {
        Global.Event.evoke("platform:history", e);
      });
      Spicetify.Platform.History.listen(Session.RecordNavigation);
      Session.RecordNavigation(Spicetify.Platform.History.location);

      Global.Event.listen("session:navigation", (data: Location) => {
        if (data.pathname === "/SpicyLyrics/Update") {
          $fromVersion.set($spicyLyricsVersion.get());
          window._spicy_lyrics_metadata = {};
          Session.GoBack();
          window.location.reload();
        }
      });

      // Cadence comes from the remote config's `updates` group, read per tick.
      // The `finally` matters: CheckForUpdates reaches the network, and a single
      // throw used to skip the reschedule entirely, which silently stopped update
      // checks for the rest of the session.
      const CheckForUpdates_Intervaled = async () => {
        try {
          await CheckForUpdates();
        } catch (error) {
          console.warn("Update check failed", error);
        } finally {
          const { checkIntervalMs, checkJitterRatio } = getRemoteConfig().updates;
          setTimeout(CheckForUpdates_Intervaled, jitter(checkIntervalMs, checkJitterRatio));
        }
      };
      setTimeout(
        async () => await CheckForUpdates_Intervaled(),
        getRemoteConfig().updates.firstCheckDelayMs
      );
    }
  };

  Whentil.When(
    () => SpotifyPlayer.GetContentType(),
    () => syncLyricsButtonRegistration()
  );

  initNPVLyrics();

  InitLyricsFileDrop();

  Hometinue();

  runThemeMatcher();

  setTimeout(() => {
    Spicetify.Keyboard.registerImportantShortcut(Spicetify.Keyboard.KEYS.ESCAPE, async () => {
      if (IsPIP) return;
      if (Fullscreen.CinemaViewOpen && (await Fullscreen.Close())) {
        Session.GoBackFrom("/SpicyLyrics");
      }
    });

    Spicetify.Keyboard.registerImportantShortcut(Spicetify.Keyboard.KEYS.F11, async () => {
      if (IsPIP) return;
      if (Fullscreen.IsOpen) {
        if (!Fullscreen.CinemaViewOpen) {
          Fullscreen.CinemaViewOpen = true;
          await ExitFullscreenElement();
          PageView.AppendViewControls(true);
        } else {
          Fullscreen.CinemaViewOpen = false;
          await EnterSpicyLyricsFullscreen();
          PageView.AppendViewControls(true);
        }
      }
    });
  }, 3000);

  document.addEventListener("fullscreenchange", async () => {
    if (!document.fullscreenElement && Fullscreen.IsOpen && !Fullscreen.CinemaViewOpen) {
      Fullscreen.CinemaViewOpen = true;
      await ExitFullscreenElement();
      PageView.AppendViewControls(true);
    }
  });

  

  registerSettingsMenu(`<svg version="1.0" xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="currentcolor" viewBox="0 0 24 24" preserveAspectRatio="xMidYMid meet"><path d="M18.9962 5.00357C18.5208 4.52802 17.9233 4.19298 17.2696 4.03541C16.6159 3.87784 15.9313 3.90387 15.2915 4.11061C14.6516 4.31735 14.0813 4.69678 13.6433 5.20705C13.2054 5.71733 12.9169 6.33862 12.8097 7.00242L16.9973 11.1897C17.6611 11.0825 18.2824 10.794 18.7927 10.3561C19.303 9.91824 19.6825 9.34793 19.8893 8.7081C20.096 8.06827 20.122 7.38377 19.9645 6.73009C19.8069 6.07641 19.4718 5.47894 18.9962 5.00357ZM15.2227 12.153L11.845 8.77431C10.4947 10.3119 9.14443 11.8495 7.79421 13.3871L4.34436 17.3139C4.06732 17.6308 3.92106 18.0412 3.93518 18.4618C3.94929 18.8825 4.12273 19.2821 4.42039 19.5798C4.71804 19.8774 5.11767 20.0508 5.53838 20.0649C5.9591 20.0791 6.36945 19.9328 6.68639 19.6558L10.6328 16.1894L15.224 12.1543L15.2227 12.153ZM10.8636 6.96374C10.9806 5.9186 11.3904 4.92775 12.0457 4.10518C12.701 3.28261 13.5752 2.66176 14.5678 2.31407C15.5604 1.96638 16.631 1.90598 17.6564 2.13981C18.6818 2.37365 19.6203 2.89222 20.364 3.63586C21.1077 4.3795 21.6263 5.31798 21.8602 6.34331C22.094 7.36865 22.0336 8.43917 21.6859 9.43169C21.3382 10.4242 20.7173 11.2984 19.8947 11.9537C19.0721 12.6089 18.0811 13.0187 17.0359 13.1357L11.9108 17.6402L7.96445 21.1079C7.27835 21.7096 6.38902 22.0279 5.47687 21.9981C4.56473 21.9683 3.69808 21.5926 3.05275 20.9473C2.40742 20.302 2.03174 19.4354 2.00192 18.5234C1.97211 17.6113 2.29039 16.722 2.8922 16.0359L6.34334 12.1092L10.8636 6.96374Z"/><path d="M8.35932 0.380176C8.40765 0.249583 8.59235 0.249583 8.64068 0.380176L9.15129 1.76009C9.16648 1.80114 9.19886 1.83352 9.23991 1.84871L10.6198 2.35932C10.7504 2.40765 10.7504 2.59235 10.6198 2.64068L9.23991 3.15129C9.19886 3.16648 9.16648 3.19886 9.15129 3.23991L8.64068 4.61982C8.59235 4.75042 8.40765 4.75042 8.35932 4.61982L7.84871 3.23991C7.83352 3.19886 7.80114 3.16648 7.76009 3.15129L6.38018 2.64068C6.24958 2.59235 6.24958 2.40765 6.38018 2.35932L7.76009 1.84871C7.80114 1.83352 7.83352 1.80114 7.84871 1.76009L8.35932 0.380176Z"/><path d="M19.8593 14.3802C19.9076 14.2496 20.0924 14.2496 20.1407 14.3802L21.0564 16.855C21.0716 16.896 21.104 16.9284 21.145 16.9436L23.6198 17.8593C23.7504 17.9076 23.7504 18.0924 23.6198 18.1407L21.145 19.0564C21.104 19.0716 21.0716 19.104 21.0564 19.145L20.1407 21.6198C20.0924 21.7504 19.9076 21.7504 19.8593 21.6198L18.9436 19.145C18.9284 19.104 18.896 19.0716 18.855 19.0564L16.3802 18.1407C16.2496 18.0924 16.2496 17.9076 16.3802 17.8593L18.855 16.9436C18.896 16.9284 18.9284 16.896 18.9436 16.855L19.8593 14.3802Z"/><path d="M13.3593 18.3802C13.4076 18.2496 13.5924 18.2496 13.6407 18.3802L14.1513 19.7601C14.1665 19.8011 14.1989 19.8335 14.2399 19.8487L15.6198 20.3593C15.7504 20.4076 15.7504 20.5924 15.6198 20.6407L14.2399 21.1513C14.1989 21.1665 14.1665 21.1989 14.1513 21.2399L13.6407 22.6198C13.5924 22.7504 13.4076 22.7504 13.3593 22.6198L12.8487 21.2399C12.8335 21.1989 12.8011 21.1665 12.7601 21.1513L11.3802 20.6407C11.2496 20.5924 11.2496 20.4076 11.3802 20.3593L12.7601 19.8487C12.8011 19.8335 12.8335 19.8011 12.8487 19.7601L13.3593 18.3802Z"/><path d="M3.85932 3.38018C3.90765 3.24958 4.09235 3.24958 4.14068 3.38018L5.05643 5.85495C5.07162 5.89601 5.10399 5.92838 5.14505 5.94357L7.61982 6.85932C7.75042 6.90765 7.75042 7.09235 7.61982 7.14068L5.14505 8.05643C5.10399 8.07162 5.07162 8.10399 5.05643 8.14505L4.14068 10.6198C4.09235 10.7504 3.90765 10.7504 3.85932 10.6198L2.94357 8.14505C2.92838 8.10399 2.89601 8.07162 2.85495 8.05643L0.380176 7.14068C0.249583 7.09235 0.249583 6.90765 0.380176 6.85932L2.85495 5.94357C2.89601 5.92838 2.92838 5.89601 2.94357 5.85495L3.85932 3.38018Z"/></svg>`);
}

main();
