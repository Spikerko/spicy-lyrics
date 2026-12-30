import { isDev } from "../../components/Global/Defaults.ts";
import { $currentLyricsData, $currentLyricsType, $currentlyFetching } from "../stores.ts";
import Platform from "../../components/Global/Platform.ts";
import { SpotifyPlayer } from "../../components/Global/SpotifyPlayer.ts";
import PageView, { PageContainer } from "../../components/Pages/PageView.ts";
import { Query, QueryHttpError, QueryNetworkError, type QueryStats } from "../API/Query.ts";
import { IsTripStatus, ServiceUnavailableError } from "../API/CircuitBreaker.ts";
import { JapaneseRomajiIsCurrent, ProcessLyrics } from "./ProcessLyrics.ts";
import { IsEmptyLyrics } from "./EmptyLines.ts";
import Logger from "../Logger.ts";
import { LocalLyricsManager } from "./manager/index.ts";
import { ParseTTML } from "./manager/parseTTML.ts";
import { LyricsQueueRetry } from "./LyricsQueueRetry.ts";
import { SetShownNotice, SyncNoLyricsLayout } from "./LyricsNotice.ts";
import { GetExpireStore } from "../../modules/Store.ts";
import { SLObjPack } from "../objpack.ts";
import { HideLyricsSkeleton, IsLyricsSkeletonEnabled, ShowLyricsSkeleton } from "./LyricsSkeleton.ts";
import { onExperimentChange } from "../experiments.ts";
import { getRemoteConfig } from "../remoteConfig.ts";
import { EnsureWinterTrack, GetWinterTrackQuery, TakeWinterTrack } from "../../components/DynamicBG/Seasonal/WinterTracks.ts";
import { ClearPinnedCredits } from "./Applyer/Credits/PinnedCredits.ts";
import { ClientCheckFetchDone, ClientCheckHeldMs, ClientCheckNudge, ClientCheckRemount, IsClientCheckEnabled, IsClientCheckRecheck, NoteClientCheckCleared, NoteClientCheckDenied, WaitForClientCheck } from "../ClientCheck/index.ts";

const lyricsLogger = new Logger("Lyrics Pipeline");
const lyricsCacheLogger = new Logger("Lyrics Cache");

// A getter, because the expiry is computed on every write: a pushed TTL applies
// to entries cached from then on, while existing ones keep the one they got.
export const LyricsStore = GetExpireStore<any>("SpicyLyrics_LyricsStore_g1", 7, {
  Unit: "Days",
  get Duration() {
    return getRemoteConfig().cache.lyricsTtlDays;
  },
}, isDev as true);

const lyricsPacker = new SLObjPack();

function setRomanizationClass(hasTransliterations: boolean | undefined): void {
  if (hasTransliterations) {
    PageContainer?.classList.add("Lyrics_RomanizationAvailable");
  } else {
    PageContainer?.classList.remove("Lyrics_RomanizationAvailable");
  }
}

/**
 * Shared "lyrics are ready" presentation: toggle the romanization class, hide the
 * loader, publish the type, reveal the containers and view controls, and clear the
 * fetching flag. Used by every successful return path.
 */
function presentLyrics(lyricsData: any): void {
  // Lyrics are in hand — end any 503 retry loop that was running for this track.
  LyricsQueueRetry.NotifyResolved(lyricsData?.uri);
  setRomanizationClass(lyricsData?.HasTransliterations);
  HideLoaderContainer();
  $currentLyricsType.set(lyricsData.Type);
  SetShownNotice(null);
  SyncNoLyricsLayout();
  PageView.AppendViewControls(true);
  $currentlyFetching.set(false);
}

/**
 * A lyrics fetch result: the descriptor (a lyrics payload, or a keyword naming
 * the notice to show), the HTTP-ish status, and the uri the fetch was made for.
 * The uri lets ApplyLyrics recognise — and drop — a result that only lands
 * after the user has already skipped to another track.
 */
export type FetchLyricsResult = [object | string, number, string?] | null;

/**
 * The uri of the fetch currently in flight, or `null`.
 *
 * A second request for the SAME uri is de-duplicated — the one already running
 * will paint. A request for a DIFFERENT uri supersedes it: the older fetch is
 * left to finish, but its result carries its own uri, so ApplyLyrics drops it
 * rather than painting the previous track's lyrics (or its "no lyrics" notice)
 * over the new one.
 */
let inFlightUri: string | null = null;

/**
 * Where a fetch ended up when it didn't produce lyrics, and the underlying
 * error if there was one. The result tuple only carries a keyword, which is
 * enough to pick the notice but not to debug it, so the notice's copyable
 * report reads the rest from here.
 */
export type LyricsFetchFailure = {
  uri: string;
  /** Which stage answered: "saved state", "lyrics cache" or "API". */
  source: string;
  detail?: string;
};

let lastFailure: LyricsFetchFailure | null = null;

function noteFailure(uri: string, source: string, detail?: unknown): void {
  let text: string | undefined;
  if (detail instanceof Error) text = `${detail.name}: ${detail.message}`;
  else if (detail !== undefined) text = String(detail);
  lastFailure = { uri, source, detail: text };
}

/** The last failure recorded for `uri`, or `null` if its last fetch didn't fail. */
export function GetLastLyricsFailure(uri: string | undefined): LyricsFetchFailure | null {
  return uri && lastFailure?.uri === uri ? lastFailure : null;
}

/**
 * Which stage last served lyrics, for the bug report (a cached copy is the usual suspect),
 * and how long it took, for Load Stats. Times are performance.now().
 */
const lyricsBytes = (result: { data: any; format: string }) =>
  new TextEncoder().encode(result.format === "text" ? String(result.data) : JSON.stringify(result.data)).length;

export type LyricsAnswer = {
  uri: string;
  from: "already loaded" | "Local DB" | "cache" | "API";
  startedAt?: number;
  /** When the lyrics were ready to render. */
  readyAt?: number;
  query?: QueryStats;
  /** The lyrics answer alone, unpacked, in UTF-8 bytes. */
  bytes?: number;
  /** The quick check before the request: its whole wait, and the part spent waiting on the user. */
  check?: { ms: number; heldMs: number };
};
let lastAnswer: LyricsAnswer | null = null;

/** Where `uri`'s lyrics came from, or `null` if it hasn't been served lyrics. */
export function GetLyricsAnsweredFrom(uri: string | undefined): string | null {
  return uri && lastAnswer?.uri === uri ? lastAnswer.from : null;
}

/** The whole answer for `uri`, timings included, or `null`. */
export function GetLyricsAnswer(uri: string | undefined): LyricsAnswer | null {
  return uri && lastAnswer?.uri === uri ? lastAnswer : null;
}

/**
 * Whether `uri` is showing a "Just once" TTML upload. It exists only in
 * `$currentLyricsData`, so clearing that to refetch would replace it with the
 * song's normal lyrics.
 */
export function HoldsTemporaryUpload(uri: string | undefined): boolean {
  const saved = $currentLyricsData.get();
  // The text check spares parsing the song's whole lyrics on every fetch.
  if (!uri || !saved.startsWith("{") || !saved.includes('"temporaryUpload":true')) return false;
  try {
    const data = JSON.parse(saved);
    return data?.temporaryUpload === true && data.uri === uri;
  } catch {
    return false;
  }
}

/**
 * The uri of the most recent fetch request. Unlike `inFlightUri` this is never
 * cleared, so a fetch that finishes *after* the one that superseded it still
 * sees that it lost the race.
 */
let latestRequestedUri: string | null = null;

/** True when a newer fetch for a different track was started, or the player has moved on. */
function isSkippedPast(uri: string): boolean {
  if (latestRequestedUri !== null && latestRequestedUri !== uri) return true;
  const currentUri = SpotifyPlayer.GetUri();
  return currentUri != null && currentUri !== uri;
}

/**
 * True when the fetch for `uri` has been overtaken and its result must not be
 * shown: the track was skipped past, or a "Just once" upload for it landed while
 * the fetch was running. Presenting it would paint the previous track's lyrics —
 * or its "no lyrics" notice — over the track now playing, or the song's normal
 * lyrics over the upload, and stamp `$currentLyricsData` with the wrong payload.
 */
function isStaleFetch(uri: string): boolean {
  return isSkippedPast(uri) || HoldsTemporaryUpload(uri);
}

/**
 * Hide the loader on behalf of the fetch for `uri` — unless the track was skipped
 * past, in which case the loader belongs to the newer fetch.
 */
function hideLoaderFor(uri: string): void {
  if (!isSkippedPast(uri)) HideLoaderContainer();
}

/**
 * Shows a "Just once" upload already held in `$currentLyricsData` without a fetch,
 * for when one for the same track is still running and would turn a second away.
 * The running one sees the upload (isStaleFetch) and drops its own answer.
 */
export function PresentTemporaryUpload(uri: string, lyrics: object): FetchLyricsResult {
  lastAnswer = { uri, from: "already loaded" };
  if (PageContainer) presentLyrics(lyrics);
  return [lyrics, 200, uri];
}

/**
 * Skipping through uncached tracks would otherwise fire an API request for
 * every one of them. When an uncached fetch follows the previous one within
 * `rapidSwitchWindowMs`, it waits `rapidSwitchBackoffMs` (loader up) and only
 * goes to the network if the user is still on the track. Both come from the
 * remote config's `lyricsFetch` group.
 */

/** When the last fetch reached the network stage, backed off or not. */
let lastNetworkStageAt = 0;

/** Ends the pending backoff early and tells its fetch to give up. */
let cancelPendingBackoff: (() => void) | null = null;

/** Resolves `true` to go ahead with the request, `false` if superseded. */
function backOffIfSwitchingFast(): Promise<boolean> {
  const { rapidSwitchWindowMs, rapidSwitchBackoffMs } = getRemoteConfig().lyricsFetch;
  const now = performance.now();
  const switchingFast = now - lastNetworkStageAt < rapidSwitchWindowMs;
  lastNetworkStageAt = now;
  if (!switchingFast) return Promise.resolve(true);

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      cancelPendingBackoff = null;
      resolve(true);
    }, rapidSwitchBackoffMs);
    cancelPendingBackoff = () => {
      clearTimeout(timer);
      cancelPendingBackoff = null;
      resolve(false);
    };
  });
}

export default async function fetchLyrics(uri: string): Promise<FetchLyricsResult> {
  try {
    return await fetchLyricsFor(uri);
  } finally {
    ClientCheckNudge();
  }
}

async function fetchLyricsFor(uri: string): Promise<FetchLyricsResult> {
  if (inFlightUri === uri) {
    lyricsLogger.debug("Fetch already in flight for this track, skipping", uri);
    ClientCheckRemount();
    return null;
  }

  // A different track was requested, so whatever is waiting out a backoff has
  // been skipped past — drop it now instead of letting its timer run out.
  cancelPendingBackoff?.();

  inFlightUri = uri;
  latestRequestedUri = uri;
  $currentlyFetching.set(true);

  try {
    const result = await runFetchLyrics(uri);
    // Lyrics from the API carried the winter question already; anything else asks it alone.
    // No result means nothing was looked up (no lyrics page open, or skipped past), so nothing asks.
    if (result && latestRequestedUri === uri) void EnsureWinterTrack(uri);
    // An upload landed meanwhile and is on screen already; its own result is the one to keep.
    if (result && !(result[0] as any)?.temporaryUpload && HoldsTemporaryUpload(uri)) return null;
    // Stamp the result with the uri it was requested for, so a late arrival can
    // be told apart from a result for the track that's playing now.
    return result ? [result[0], result[1], uri] : null;
  } finally {
    // Only release the lock if we still hold it — a newer fetch may have taken
    // over while this one was awaiting, and the flag is then that fetch's.
    if (inFlightUri === uri) {
      inFlightUri = null;
      $currentlyFetching.set(false);
    }
    ClientCheckFetchDone(uri);
  }
}

async function runFetchLyrics(uri: string): Promise<[object | string, number] | null> {
  lyricsLogger.debug("Fetch requested", uri);
  let startedAt = performance.now();
  if (lastFailure?.uri === uri) lastFailure = null;
  //if (!PageContainer) return;
  const LyricsContent =
    PageContainer?.querySelector(".LyricsContainer .LyricsContent") ?? undefined;
  if (!LyricsContent) return;
  if (LyricsContent?.classList.contains("offline")) {
    LyricsContent.classList.remove("offline");
  }

  //if (!Fullscreen.IsOpen) PageView.AppendViewControls(true);

  if (SpotifyPlayer.IsDJ()) {
    $currentlyFetching.set(false);
    return ["dj", 400];
  }

  // Ads (music ads, podcast pre-rolls) can be audio or video, so this goes before the media checks.
  if (SpotifyPlayer.GetContentType() === "ad") {
    $currentlyFetching.set(false);
    return ["ad", 400];
  }

  const mediaType = SpotifyPlayer.GetMediaType();

  if (
    mediaType &&
    mediaType !== "audio"
  ) {
    $currentlyFetching.set(false);
    if (mediaType === "video") {
      return ["video-track", 400];
    } else if (mediaType === "mixed") {
      return ["mixed-track", 400];
    }
    return ["unknown-track", 400];
  }

  // Files imported to Spotify's library play as episodes, so an episode is only turned
  // away once it turns out to have no uploaded lyrics (below the Local DB read).
  const contentType = SpotifyPlayer.GetContentType();
  if (contentType !== "track" && contentType !== "episode") {
    $currentlyFetching.set(false);
    return ["unknown-track", 400];
  }

  const trackId = uri.split(":")[2];

  if (IsLyricsSkeletonEnabled()) ShowLyricsSkeleton();

  if (LyricsContent) {
    LyricsContent.classList.add("HiddenTransitioned");
  }


  // Check if there's already data in localStorage
  const savedLyricsData = $currentLyricsData.get();

  // Dev builds and client rechecks always refetch, except for an upload that nothing could refetch.
  if (savedLyricsData && (HoldsTemporaryUpload(uri) || (!isDev && !IsClientCheckRecheck(uri)))) {
    try {
      if (savedLyricsData.startsWith("NO_LYRICS:")) {
        // Sentinel format is `NO_LYRICS:<uri>`. The uri itself contains colons,
        // so strip the prefix rather than splitting on ":".
        const savedUri = savedLyricsData.slice("NO_LYRICS:".length);
        if (savedUri === uri) {
          $currentlyFetching.set(false);
          noteFailure(uri, "saved state");
          return ["lyrics-not-found", 404];
        }
      } else {
        let lyricsData = JSON.parse(savedLyricsData);
        // Return the stored lyrics if the URI matches the current track URI
        if (lyricsData?.uri === uri) {
          // A "Just once" upload made with the other Japanese spelling is romanized again
          // from its own TTML, since its processed syllables keep the old romaji.
          if (
            lyricsData.temporaryUpload === true &&
            typeof lyricsData.uploadedTTML === "string" &&
            !JapaneseRomajiIsCurrent(lyricsData)
          ) {
            const reparsed = ParseTTML(lyricsData.uploadedTTML);
            if (reparsed) {
              const refreshed = { ...reparsed, uri, temporaryUpload: true, uploadedTTML: lyricsData.uploadedTTML };
              await ProcessLyrics(refreshed);
              if (isSkippedPast(uri)) return [refreshed, 200];
              // Something saved meanwhile (another upload) is newer, so answer with that. Its own
              // fetch was turned away while this one held the in-flight lock.
              if ($currentLyricsData.get() !== savedLyricsData) return runFetchLyrics(uri);
              lyricsData = refreshed;
              $currentLyricsData.set(JSON.stringify(lyricsData));
            }
          }
          // Shown again: keep where they first came from, when that's known.
          if (lastAnswer?.uri !== uri) lastAnswer = { uri, from: "already loaded" };
          presentLyrics(lyricsData);
          return [lyricsData, 200];
        }
      }
    } catch (error) {
      lyricsCacheLogger.error("Error parsing saved lyrics data", error);
      // Unusable, and an upload left here would hold off the lyrics fetched below.
      $currentLyricsData.set("");
      $currentlyFetching.set(false);
      hideLoaderFor(uri);
    }
  }

  // Each source is timed from its own read, not from the checks before it.
  startedAt = performance.now();
  const localLyric = await LocalLyricsManager.get(uri);
  if (localLyric) {
    const lyricsData = { ...localLyric, uri };
    // Stored as raw TTML, so it is romanized on every load, like a "Just once" upload.
    await ProcessLyrics(lyricsData);
    if (isStaleFetch(uri)) return [lyricsData, 200];
    lastAnswer = { uri, from: "Local DB", startedAt, readyAt: performance.now() };
    $currentLyricsData.set(JSON.stringify(lyricsData));
    presentLyrics(lyricsData);
    return [lyricsData, 200];
  }

  // Local files have no real track id (uri.split(":")[2] is the URL-encoded
  // artist name), so they can't be looked up in LyricsStore or fetched from the
  // API. Bail out here — after LocalLyricsManager.get() (which serves any
  // user-uploaded TTML) but before the meaningless remote cache read.
  if (uri.startsWith("spotify:local:")) {
    $currentlyFetching.set(false);
    return ["local-track", 400];
  }

  // Same for episodes: only uploaded lyrics can exist for them.
  if (contentType === "episode") {
    $currentlyFetching.set(false);
    return ["episode-track", 400];
  }

  if (LyricsStore) {
    try {
      startedAt = performance.now();
      const lyricsFromCacheRes = await LyricsStore.GetItem(trackId);
      // Romaji in the other Japanese spelling is fetched and romanized again.
      if (lyricsFromCacheRes && JapaneseRomajiIsCurrent(lyricsFromCacheRes)) {
        if (lyricsFromCacheRes?.Value === "NO_LYRICS") {
          $currentlyFetching.set(false);
          noteFailure(uri, "lyrics cache");
          return ["lyrics-not-found", 404];
        }
        // Tag the cached payload with the current uri so the saved-data and
        // re-fetch checks (which match on uri) recognise it — older cache
        // entries predate the uri field.
        const lyricsFromCache = { ...(lyricsFromCacheRes ?? {}), uri };
        if (isStaleFetch(uri)) return [{ ...lyricsFromCache, fromCache: true }, 200];
        lastAnswer = { uri, from: "cache", startedAt, readyAt: performance.now() };
        $currentLyricsData.set(JSON.stringify(lyricsFromCache));
        presentLyrics(lyricsFromCache);
        return [{ ...lyricsFromCache, fromCache: true }, 200];
      }
    } catch (error) {
      lyricsCacheLogger.error("Error parsing cache entry", error);
      // Evict it, or every retry reads the same broken entry until its TTL runs out.
      await LyricsStore.RemoveItem(trackId);
      $currentlyFetching.set(false);
      noteFailure(uri, "lyrics cache", error);
      return ["unknown-error", 0];
    }
  }


  if (!navigator.onLine) {
    $currentlyFetching.set(false);
    return ["offline", 400];
  }

  // Skipped past during the cache lookups or the backoff: the newer fetch owns
  // the loader, and a null result is dropped by every caller. Checked before
  // ShowLoaderContainer too, which would otherwise cancel the newer fetch's
  // pending loader reveal.
  if (isStaleFetch(uri)) return null;

  ShowLoaderContainer(uri);

  if (!(await backOffIfSwitchingFast()) || isStaleFetch(uri)) {
    lyricsLogger.debug("Skipped past during backoff, not fetching", uri);
    return null;
  }

  // Fetch new lyrics if no match in localStorage
  /* const lyricsApi = storage.get("customLyricsApi") ?? Defaults.LyricsContent.api.url;
    const lyricsAccessToken = storage.get("lyricsApiAccessToken") ?? Defaults.LyricsContent.api.accessToken; */

  const checkFrom = performance.now();
  const checkHeaders = await WaitForClientCheck(uri);
  if (isStaleFetch(uri)) return null;
  // The backoff is a wait on purpose, not loading time. The check is timed on its own.
  startedAt = performance.now();
  const check = { ms: startedAt - checkFrom, heldMs: ClientCheckHeldMs(checkFrom, startedAt) };
  let queryStats: QueryStats | undefined;

  try {
    let status = 0;

    const runLyricsQuery = async (token: string) => {
      lyricsLogger.debug("API lyrics query", { trackId });
      // Rides along at index 1; lyrics stay at 0.
      const winterTrackQuery = await GetWinterTrackQuery(trackId);
      const queries = await Query(
        [
          {
            operation: "lyrics",
            variables: {
              id: trackId,
              auth: "SpicyLyrics-WebAuth",
            },
          },
          ...(winterTrackQuery ? [winterTrackQuery] : []),
        ],
        {
          "SpicyLyrics-WebAuth": `Bearer ${token}`,
          ...checkHeaders,
        },
        // Someone is waiting on this, so it may pass even while the breaker is
        // open (subject to the breaker's own cooldown) and doubles as the health
        // check that closes it. This is the only caller allowed to set it.
        { probe: true }
      );
      // Taken before the lyrics answer is looked at, so a 404 or a queued answer still keeps it.
      if (winterTrackQuery) TakeWinterTrack(trackId, queries.get("1"));
      queryStats = queries.stats;
      return queries.get("0");
    };

    const Token = await Platform.GetSpotifyAccessToken();
    let lyricsQuery = await runLyricsQuery(Token);

    // The envelope 401: the token we sent was already dead, whatever the client
    // told us about its expiry. Retire it and try once more with a fresh one —
    // once only, so a genuinely unauthorized client can't loop.
    if (lyricsQuery?.httpStatus === 401) {
      lyricsLogger.warn("Lyrics query unauthorized, refreshing the token and retrying once");
      Platform.InvalidateSpotifyAccessToken(Token);

      let retryToken: string | undefined;
      try {
        retryToken = await Platform.GetSpotifyAccessToken();
      } catch (error) {
        // No new token to be had. Keep the 401 we already have rather than
        // reporting this as a fault of our own.
        lyricsLogger.warn("Could not refresh the token for the retry", error);
      }

      if (retryToken && retryToken !== Token) {
        try {
          lyricsQuery = await runLyricsQuery(retryToken);
        } catch (error) {
          // The retry goes through the circuit breaker like any other request.
          // If it is held back, keep the 401 instead of overwriting it with the
          // breaker's own, less accurate, reason.
          if (error instanceof ServiceUnavailableError) {
            lyricsLogger.warn("Unauthorized retry suppressed by the breaker", error.message);
          } else {
            throw error;
          }
        }
      } else if (retryToken) {
        // Nothing new to send: the client is still on the token that was just
        // refused, so a retry would only spend a breaker probe to be told the
        // same thing.
        lyricsLogger.warn("Token unchanged after refresh, not retrying");
      }
    }

    if (!lyricsQuery) {
      lyricsLogger.error("Lyrics query not found");
      hideLoaderFor(uri);
      $currentlyFetching.set(false);
      noteFailure(uri, "API", "response had no lyrics query");
      return ["lyrics-not-found", 404];
    }

    status = lyricsQuery.httpStatus;

    const checkDenied = IsClientCheckEnabled() && lyricsQuery.clientValidationState === 0;
    if (checkDenied) NoteClientCheckDenied(uri, checkHeaders);
    else NoteClientCheckCleared(uri);

    if (status === 503 && isStaleFetch(uri)) {
      // The user already moved on. Entering the queued state now would put the
      // queue loader up over the new track, with nothing left to take it down.
      return ["lyrics-queued", 503];
    }

    if (status === 503) {
      // The server accepted the request but hasn't processed it yet — it's
      // queued. Surface the queue loader immediately and hand off to the retry
      // loop, which keeps polling with backoff (and survives page close / view
      // swaps). We deliberately leave the loader up and return a sentinel so no
      // error notice is rendered.
      $currentlyFetching.set(false);
      LyricsQueueRetry.HandleQueued(uri);
      return ["lyrics-queued", 503];
    }

    if (status !== 200) {
      noteFailure(uri, "API", `query status ${status}`);
      if (status === 404) {
        hideLoaderFor(uri);
        $currentlyFetching.set(false);
        return ["lyrics-not-found", 404];
      }
      if (status === 429) {
        // The server's own per-query rate limit. (A *transport* 429 never gets
        // here — that trips the circuit breaker and throws.)
        hideLoaderFor(uri);
        $currentlyFetching.set(false);
        return ["rate-limited", 429];
      }
      hideLoaderFor(uri);
      $currentlyFetching.set(false);
      return ["status-not-200", status];
    }

    const lyrics = lyricsPacker.unpack(lyricsQuery.data) as any;

    if (lyrics === null || lyrics === undefined || lyrics === "") {
      hideLoaderFor(uri);
      $currentlyFetching.set(false);
      noteFailure(uri, "API", "empty lyrics payload");
      return ["lyrics-not-found", 404];
    }

    const romanizedInFull = await ProcessLyrics(lyrics);

    // Pruning blank lines can empty out a payload the API still counted as a
    // hit. Nothing would render, so treat it as a miss rather than caching and
    // publishing an empty lyrics card.
    if (IsEmptyLyrics(lyrics)) {
      lyricsLogger.warn("Lyrics payload had no renderable lines after pruning");
      hideLoaderFor(uri);
      $currentlyFetching.set(false);
      noteFailure(uri, "API", "no renderable lines after pruning");
      return ["lyrics-not-found", 404];
    }

    // Stamp the uri so every match downstream (saved-data, re-fetch, cache)
    // keys off the stable uri instead of the API-supplied id.
    lyrics.uri = uri;

    // The request already completed, so cache it either way — even if the user
    // has skipped on, the next play of this track gets a cache hit. Lyrics whose
    // romanization was cut short (the Japanese dictionary still loading, say)
    // aren't cached, so the next play romanizes them in full.
    if (LyricsStore && romanizedInFull && !checkDenied) {
      try {
        await LyricsStore.SetItem(trackId, lyrics);
      } catch (error) {
        lyricsCacheLogger.error("Error saving lyrics to cache", error);
      }
    }

    if (isStaleFetch(uri)) return [{ ...lyrics, fromCache: false }, 200];

    lastAnswer = { uri, from: "API", startedAt, readyAt: performance.now(), query: queryStats, check, get bytes() { return lyricsBytes(lyricsQuery); } };
    $currentLyricsData.set(JSON.stringify(lyrics));
    presentLyrics(lyrics);
    return [{ ...lyrics, fromCache: false }, 200];
  } catch (error) {
    $currentlyFetching.set(false);
    hideLoaderFor(uri);
    noteFailure(uri, "API", error);

    // The request was never made: the circuit breaker is holding traffic back
    // because the API is refusing us. That is a temporary pause, not a fault,
    // and it deserves different copy from a genuine error.
    if (error instanceof ServiceUnavailableError) {
      lyricsLogger.warn("Lyrics request suppressed", error.message);
      return ["service-unavailable", 0];
    }

    // Refused at the transport layer. A 429 here is the edge rate-limiting us
    // rather than the server's own per-query limit, but it means the same thing
    // to the user, so it gets the same wording.
    if (error instanceof QueryHttpError) {
      lyricsLogger.warn("Lyrics request refused", error.status);
      if (error.status === 429) return ["rate-limited", 429];
      if (IsTripStatus(error.status)) return ["service-unavailable", error.status];
      return ["status-not-200", error.status];
    }

    // No readable response. The status is hidden from us (see QueryNetworkError),
    // so we can't name the reason — but it is a service problem, not a fault in
    // the extension, and saying "unknown error" here is misleading.
    if (error instanceof QueryNetworkError) {
      lyricsLogger.warn("Lyrics request never returned a readable response", error.cause);
      return ["service-unavailable", 0];
    }

    // Anything left is a genuine fault in our own pipeline (unpacking, parsing,
    // presenting) and should stay loud.
    lyricsLogger.error("Error fetching lyrics", error);
    return ["unknown-error", 0];
  }
}

let ContainerShowLoaderTimeout: ReturnType<typeof setTimeout> | null = null;

/** Default copy shown in the loader while a lyrics request is queued (HTTP 503). */
export const LYRICS_QUEUE_MESSAGE =
  "Your request is in the queue. Hang tight, your lyrics are on the way!";

/**
 * Show the loader container after a delay
 */
function ShowLoaderContainer(uri: string): void {
  // The skeleton went up when the fetch started; it replaces the spinner.
  if (IsLyricsSkeletonEnabled()) return;
  const loaderContainer = PageContainer?.querySelector<HTMLElement>(
    ".LyricsContainer .loaderContainer"
  );
  if (!loaderContainer) return;
  // One pending reveal at a time. Overwriting the handle used to orphan the
  // previous track's timer, which then fired after this track's hide.
  if (ContainerShowLoaderTimeout) clearTimeout(ContainerShowLoaderTimeout);
  ContainerShowLoaderTimeout = setTimeout(() => {
    ContainerShowLoaderTimeout = null;
    if (isStaleFetch(uri) || inFlightUri !== uri) return;
    loaderContainer.classList.add("active");
  }, getRemoteConfig().lyricsFetch.loaderRevealDelayMs);
}

/**
 * Immediately reveal the loader with a "request queued" message. Used for the
 * HTTP 503 server-queue state, where we want instant feedback (no reveal delay)
 * plus a note explaining the wait. Idempotent and safe to call when the page is
 * closed (no-ops if there's no loader in the current DOM).
 */
export function ShowQueueLoader(message: string = LYRICS_QUEUE_MESSAGE): void {
  if (IsLyricsSkeletonEnabled()) {
    ShowLyricsSkeleton(message);
    return;
  }
  const loaderContainer = PageContainer?.querySelector<HTMLElement>(
    ".LyricsContainer .loaderContainer"
  );
  if (!loaderContainer) return;

  // We're showing now, so cancel the delayed plain-loader reveal.
  if (ContainerShowLoaderTimeout) {
    clearTimeout(ContainerShowLoaderTimeout);
    ContainerShowLoaderTimeout = null;
  }

  loaderContainer.classList.add("active", "queued");

  let messageEl = loaderContainer.querySelector<HTMLElement>(".loaderMessage");
  if (!messageEl) {
    messageEl = document.createElement("div");
    messageEl.className = "loaderMessage";
    loaderContainer.appendChild(messageEl);
  }
  messageEl.textContent = message;
}

/**
 * Hide the loader container and clear any pending timeout
 */
export function HideLoaderContainer(): void {
  if (ContainerShowLoaderTimeout) {
    clearTimeout(ContainerShowLoaderTimeout);
    ContainerShowLoaderTimeout = null;
  }
  const loaderContainer = PageContainer?.querySelector<HTMLElement>(
    ".LyricsContainer .loaderContainer"
  );
  if (loaderContainer) {
    loaderContainer.classList.remove("active", "queued");
    loaderContainer.querySelector(".loaderMessage")?.remove();
  }
}

// The CSS hides whichever loader the experiment isn't using, so flipping it
// mid-fetch would hide the one that went up and leave nothing in its place.
// Hand the loading state, and any queue message, across to the other one.
onExperimentChange((experiment) => {
  if (experiment.id !== "lyricsSkeleton") return;
  const loaderContainer = PageContainer?.querySelector<HTMLElement>(
    ".LyricsContainer .loaderContainer"
  );
  const skeleton = PageContainer?.querySelector<HTMLElement>(".LyricsContainer .LyricsSkeleton");
  const queuedMessage = loaderContainer?.classList.contains("queued")
    ? loaderContainer.querySelector(".loaderMessage")?.textContent
    : skeleton?.classList.contains("active") && skeleton.classList.contains("LongLabel")
      ? skeleton.querySelector(".SkeletonLabel")?.textContent
      : null;
  if (!$currentlyFetching.get() && !queuedMessage) return;

  if (IsLyricsSkeletonEnabled()) {
    HideLoaderContainer();
    ShowLyricsSkeleton(queuedMessage ?? undefined);
  } else {
    HideLyricsSkeleton();
    if (queuedMessage) ShowQueueLoader(queuedMessage);
    else loaderContainer?.classList.add("active");
  }
});

/**
 * Clear the lyrics container content
 */
export function ClearLyricsPageContainer(): void {
  const lyricsContent = PageContainer?.querySelector<HTMLElement>(
    ".LyricsContainer .LyricsContent"
  );
  if (lyricsContent) {
    lyricsContent.innerHTML = "";
  }
  ClearPinnedCredits();
}
