import { lyricsOffsetMs } from "../songOffsets.ts";
import { SpotifyPlayer } from "./../../components/Global/SpotifyPlayer.ts";
import Logger from "../Logger.ts";

const progressLogger = new Logger("Sync Position");

interface SyncedPosition {
  StartedSyncAt: number;
  Position: number;
  /** The track the poll was for. A sample from the previous track is not used. */
  TrackUri?: string | null;
}

interface PredictedProgress {
  TrackId: string | null;
  Position: number;
  UpdatedAt: number;
}

let syncedPosition: SyncedPosition | null = null;
let predictedProgress: PredictedProgress | null = null;
// Last *distinct* sample from the local position source, when it first
// appeared, and the track it belongs to. See getLocalPosition for why the
// anchor is held rather than refreshed on every poll.
let lastLocalSample: {
  Position: number;
  SampledAt: number;
  TrackUri: string | null;
} | null = null;
// Whether getPositionState is actually refreshing on this client. Some builds
// only move it when the player emits a state change and otherwise return the
// same number for tens of seconds; on one measured client it went 72s without
// moving. See pickLocalSource.
// The previous poll's raw getPositionState reading. Tracked separately from the
// anchor because the anchor may hold a state-derived value, and "did the source
// move?" must stay a comparison between two readings of the same source.
let lastRawLocalSample: number | null = null;
let localSourceHealth: {
  LastChangeAt: number;
  RunChanges: number;
  UsingState: boolean;
} | null = null;
// Previous poll's reading of the player state, used only to spot a
// discontinuity (seek/track change) in the state itself. See getLocalPosition.
let lastStateReading: {
  Position: number;
  ReadAt: number;
  WasPlaying: boolean;
} | null = null;
// How far the player state sits from getPositionState (ms, state minus
// getPositionState), measured at the moments getPositionState produced a fresh
// value. The state is stamped when the player *command* is handled, not when
// audio comes out, so after every seek or resume it settles at a different
// constant offset from the audio (measured -130 to +250 ms) and holds it until
// the next one. getPositionState tracks the audio within ~10 ms, so this gap is
// the state's error. Valid for one state object only: Epoch is the identity of
// the state it was measured against, and a new one starts the list over.
let stateGap: { Epoch: string; Samples: number[] } | null = null;
const syncTimings = [0.05, 0.1, 0.15, 0.75];
let canSyncNonLocalTimestamp = SpotifyPlayer?.IsPlaying ? syncTimings.length : 0;
// Forward lead (ms) added to every position to compensate for audio-output
// latency. A perceptual dial, not a correctness value: raise it if the sweep
// lands behind the beat, lower it if it runs ahead.
const PROGRESS_POSITION_OFFSET = 100;
// Deltas within this window are treated as jitter and smoothed; larger deltas
// (seeks/track changes) snap immediately. Kept well below any deliberate seek (>=1s).
const JITTER_RESYNC_THRESHOLD = 500;
// Low-pass time constant (ms) for the jitter filter, applied as
// alpha = 1 - exp(-elapsed / TAU) so smoothing is frame-rate independent. The
// correction is a proportional pull (not a deadband), so a restoring force every
// frame keeps the predicted clock centred on the true position with zero
// steady-state offset. The clock advances on wall-clock time, so this only
// cancels divergence and never adds lag.
const JITTER_TIME_CONSTANT = 300;
// How far the player state may move *non-continuously* between two polls (ms)
// before it counts as a discontinuity that invalidates the held local anchor.
// Sits above a deliberate seek (>=1s) so ordinary state-update noise never
// discards a healthy anchor.
const LOCAL_ANCHOR_RESYNC_THRESHOLD = 1000;
// How long getPositionState may return the same value while playing (ms) before
// the source counts as stalled and the clock switches to the player state. A
// client that refreshes it normally produces a new value every poll (~16ms), so
// this only trips on a source that has genuinely stopped.
const LOCAL_SOURCE_STALL_TIMEOUT = 500;
// Fresh getPositionState values required, in one unbroken run, to hand the clock
// back to it. A run is broken by any gap longer than LOCAL_SOURCE_STALL_TIMEOUT,
// not by individual polls that see no change: some clients refresh the source
// only every few hundred ms, so a 60 Hz poll mostly sees the same value even
// while it is advancing perfectly well. A source slower than
// LOCAL_SOURCE_STALL_TIMEOUT can't be told from a stalled one and stays on the
// player state. Counting consecutive *polls* instead
// meant such a source could never win the clock back after one stall (a seek, a
// repeat or the decoder starting up), leaving the lyrics on the player state,
// which on local files runs up to ~1 s ahead of the audio after those events.
// The two sources sit tens to hundreds of ms apart, so every switch between
// them is a step the jitter filter then glides over — visible as wobble.
// Requiring a run is what stops a source that moves once every few seconds
// from causing that step each time it twitches.
const LOCAL_SOURCE_RECOVERY_STREAK = 3;
// Gap samples kept per state object, and how many are needed before the median
// is trusted. One sample is noisy (sd ~80 ms), the median of a handful is not.
const STATE_GAP_MAX_SAMPLES = 16;
const STATE_GAP_MIN_SAMPLES = 3;
// The largest gap (ms) taken for the state's own offset, which reached about 1.2 s
// on local files. Right after a seek or a repeat the state is at the new position
// while getPositionState can still report the old one for a few polls; that distance
// isn't an offset, and correcting by it would put the clock back where it was.
const STATE_GAP_MAX_MS = 1500;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function clampToTrack(position: number): number {
  const duration = SpotifyPlayer.GetDuration();
  let clamped = Math.max(0, position);
  if (duration > 0) {
    clamped = Math.min(clamped, duration);
  }
  return clamped;
}

/**
 * Smooths the raw, extrapolated player position into a stable lyric clock.
 *
 * Spotify's Linux builds report jittery positions, so we keep a predicted clock
 * that advances with real wall-clock time and only re-anchors to the measured
 * position: large deltas (seeks, track changes) snap immediately; small deltas
 * (jitter) are corrected gently and symmetrically, with no net bias or added delay.
 */
function normalizeProgress(position: number, isPlaying: boolean): number {
  const trackId = SpotifyPlayer.GetId() ?? null;
  const measured = clampToTrack(position);
  const now = Date.now();

  // Reset on first read, track change, or while paused — the predicted clock
  // only makes sense while actively playing.
  if (
    !predictedProgress ||
    predictedProgress.TrackId !== trackId ||
    !isPlaying
  ) {
    predictedProgress = { TrackId: trackId, Position: measured, UpdatedAt: now };
    return measured;
  }

  // Advance the prediction by the real time elapsed since the last frame.
  const elapsed = Math.max(0, now - predictedProgress.UpdatedAt);
  let predicted = predictedProgress.Position + elapsed;

  const error = measured - predicted;
  if (Math.abs(error) > JITTER_RESYNC_THRESHOLD) {
    // Real jump (seek/track change/large stall) — trust the measured value.
    predicted = measured;
  } else {
    // Jitter — nudge toward the measured value with a frame-rate-independent
    // low-pass (see JITTER_TIME_CONSTANT).
    //
    // NOTE: this correction assumes `measured` advances in real time. Against a
    // source that has stopped advancing, the pull settles at exactly -elapsed
    // per frame and parks the clock ~JITTER_TIME_CONSTANT ms past the stalled
    // value — a silent freeze. Keeping every branch of requestPositionSync
    // self-extrapolating is what upholds that assumption.
    const alpha = 1 - Math.exp(-elapsed / JITTER_TIME_CONSTANT);
    predicted += error * alpha;
  }

  predicted = clampToTrack(predicted);
  predictedProgress = { TrackId: trackId, Position: predicted, UpdatedAt: now };

  return predicted;
}

export const requestPositionSync = () => {
  try {
    const SpotifyPlatform = Spicetify.Platform;
    const startedAt = Date.now();
    const isLocallyPlaying = SpotifyPlatform.PlaybackAPI._isLocal;
    const requestedUri = SpotifyPlayer.GetUri() ?? null;

    const getLocalPosition = () => {
      return SpotifyPlatform.PlayerAPI._contextPlayer
        .getPositionState({})
        .then(({ position }: { position: number }) => {
          // getPositionState is async: the resolved position is current somewhere
          // between the request and now. Use the NTP-style round-trip midpoint as
          // the best jitter-free estimate of when the sample was taken (anchoring
          // to startedAt would over-extrapolate by the full, variable IPC latency).
          const sampledAt = startedAt + (Date.now() - startedAt) / 2;
          const sampled = Number(position);

          // Not every client refreshes getPositionState continuously — on some
          // builds it only moves when the player emits a state change, so the
          // same value comes back for hundreds of consecutive polls. Because
          // GetProgress derives the clock from (Position + (now - StartedSyncAt)),
          // re-anchoring StartedSyncAt on every poll pins deltaTime to ~0 and
          // makes the clock a pure mirror of the source: if the source stalls,
          // the lyrics stall with it. Holding the anchor from when the value
          // *first* appeared lets deltaTime extrapolate through the gap, exactly
          // as the non-local branch does with positionAsOfTimestamp/timestamp.
          // A healthy source returns a new value every poll and so re-anchors
          // every poll, leaving current behaviour untouched.
          //
          // While paused the position legitimately holds still, so keep
          // re-anchoring — otherwise a long pause would build up a large
          // deltaTime that jumps the clock forward the instant playback resumes.
          const isPlaying = Spicetify.Player.isPlaying();
          const trackUri = SpotifyPlayer.GetUri() ?? null;

          // A held anchor is only valid for the playback it was taken from. A
          // track change, seek or context switch that happens to report the
          // *same* millisecond as the held sample (on a stalling build both
          // sides commonly sit at 0) would otherwise keep the pre-transition
          // SampledAt and extrapolate the whole gap on top of the new position,
          // running the lyrics to the end of the track.
          //
          // Second signal: the player state jumping non-continuously. While
          // playing, positionAsOfTimestamp + (now - timestamp) advances at
          // wall-clock rate whether or not the state is being refreshed, so
          // comparing it against its own previous reading isolates real jumps.
          // This is deliberately a jump detector and not a running agreement
          // check between the two sources: a *persistent* offset between them
          // would make an agreement check re-anchor on every poll, pinning the
          // clock to a stalled sample — the exact freeze the hold prevents.
          // A jump fires once, because the next poll's expectation is rebuilt
          // from the post-jump reading.
          const state = SpotifyPlatform.PlayerAPI._state;
          const stateReading = state
            ? isPlaying
              ? state.positionAsOfTimestamp + (sampledAt - state.timestamp)
              : state.positionAsOfTimestamp
            : Number.NaN;

          let stateJumped = false;
          if (Number.isFinite(stateReading)) {
            if (lastStateReading?.WasPlaying && isPlaying) {
              const expected =
                lastStateReading.Position + (sampledAt - lastStateReading.ReadAt);
              stateJumped =
                Math.abs(stateReading - expected) >
                LOCAL_ANCHOR_RESYNC_THRESHOLD;
            }
            lastStateReading = {
              Position: stateReading,
              ReadAt: sampledAt,
              WasPlaying: isPlaying,
            };
          }

          const rawChangedSinceLastPoll = lastRawLocalSample !== sampled;
          lastRawLocalSample = sampled;

          // Measure the state's error against getPositionState, whenever the
          // latter has just produced a fresh value (so both describe the same
          // instant). It is collected even while getPositionState is driving the
          // clock, so a calibration is ready the moment the state has to take
          // over. A new state object (any seek, resume or track change) may sit
          // at a different offset, so it starts over.
          const epoch = state ? `${state.timestamp}:${state.positionAsOfTimestamp}` : null;
          if (epoch === null) {
            stateGap = null;
          } else {
            if (stateGap?.Epoch !== epoch) stateGap = { Epoch: epoch, Samples: [] };
            const gap = stateReading - sampled;
            // Also false for a NaN, from a reading that isn't there.
            if (isPlaying && rawChangedSinceLastPoll && Math.abs(gap) <= STATE_GAP_MAX_MS) {
              stateGap.Samples.push(gap);
              if (stateGap.Samples.length > STATE_GAP_MAX_SAMPLES) stateGap.Samples.shift();
            }
          }

          // Decide which source drives the clock this poll.
          //
          // getPositionState is the audio-side truth when it moves, so it stays
          // the default. But when it stops moving, holding its last value can
          // only extrapolate through the gap — it cannot correct a value that
          // was already stale when it arrived (a seek or track change landing
          // mid-stall), and that error then persists for the whole stall.
          //
          // The player state has no such failure mode: it is timestamped, so
          // extrapolating it stays correct however rarely it is read. That is why
          // it is the sole source in the non-local branch, and the fallback here.
          //
          // The switch is deliberately sticky. The two sources sit tens to
          // hundreds of ms apart, so each handover is a step discontinuity that
          // the jitter filter smooths into a visible glide. Requiring a run of
          // genuinely fresh samples, with no stall-length gap between them,
          // before handing the clock back keeps a source that twitches once
          // every few seconds from stepping the clock each time. A source that
          // refreshes faster than LOCAL_SOURCE_STALL_TIMEOUT completes the run
          // within a second of moving again (see LOCAL_SOURCE_RECOVERY_STREAK).
          if (isPlaying) {
            const changed = rawChangedSinceLastPoll;
            if (!localSourceHealth) {
              localSourceHealth = {
                LastChangeAt: sampledAt,
                RunChanges: changed ? 1 : 0,
                UsingState: false,
              };
            } else if (changed) {
              // A change after a stall-length gap starts a new run.
              localSourceHealth.RunChanges =
                sampledAt - localSourceHealth.LastChangeAt >
                LOCAL_SOURCE_STALL_TIMEOUT
                  ? 1
                  : localSourceHealth.RunChanges + 1;
              localSourceHealth.LastChangeAt = sampledAt;
            }

            const stalled =
              sampledAt - localSourceHealth.LastChangeAt >
              LOCAL_SOURCE_STALL_TIMEOUT;
            // A stall ends the run; without this a long run from before it
            // would hand the clock straight back on the next poll.
            if (stalled) localSourceHealth.RunChanges = 0;

            if (
              localSourceHealth.UsingState &&
              localSourceHealth.RunChanges >=
                LOCAL_SOURCE_RECOVERY_STREAK
            ) {
              localSourceHealth.UsingState = false;
            } else if (stalled) {
              localSourceHealth.UsingState = true;
            }
          } else if (localSourceHealth) {
            // Paused playback can legitimately hold getPositionState. Reset the
            // observation window so paused time does not count as a stall, while
            // preserving the active source choice across the pause.
            localSourceHealth.LastChangeAt = sampledAt;
            localSourceHealth.RunChanges = 0;
          }
          // A pause legitimately freezes getPositionState, so health is only
          // judged while playing — but the verdict carries across the pause.

          if (
            localSourceHealth?.UsingState &&
            isPlaying &&
            Number.isFinite(stateReading)
          ) {
            // The state is live and self-extrapolating, so re-anchor every poll:
            // there is no stall to hold through, and holding would only add lag.
            // Its absolute value is off by an amount that changes with every
            // seek and resume, so take that off using the gap measured against
            // getPositionState. Right after such an event no fresh
            // getPositionState value has arrived yet, and the raw state is the
            // best there is.
            const gap =
              stateGap && stateGap.Samples.length >= STATE_GAP_MIN_SAMPLES
                ? median(stateGap.Samples)
                : 0;
            const corrected = stateReading - gap;
            lastLocalSample = {
              Position: corrected,
              SampledAt: sampledAt,
              TrackUri: trackUri,
            };
            return {
              StartedSyncAt: sampledAt,
              Position: corrected,
            };
          }

          const anchorIsStale =
            lastLocalSample !== null &&
            isPlaying &&
            (lastLocalSample.TrackUri !== trackUri || stateJumped);

          if (
            !lastLocalSample ||
            lastLocalSample.Position !== sampled ||
            !isPlaying ||
            anchorIsStale
          ) {
            lastLocalSample = {
              Position: sampled,
              SampledAt: sampledAt,
              TrackUri: trackUri,
            };
          }

          return {
            StartedSyncAt: lastLocalSample.SampledAt,
            Position: lastLocalSample.Position,
          };
        });
    };

    const getNonLocalPosition = () => {
      return (
        canSyncNonLocalTimestamp > 0
          ? SpotifyPlatform.PlayerAPI._contextPlayer.resume({})
          : Promise.resolve()
      ).then(() => {
        canSyncNonLocalTimestamp = Math.max(0, canSyncNonLocalTimestamp - 1);
        const state = SpotifyPlatform.PlayerAPI._state;
        // positionAsOfTimestamp is only live while playing; the (now - timestamp)
        // term extrapolates it forward. While paused timestamp is frozen, so that
        // term would make the position creep forward — only extrapolate while
        // actually playing, otherwise report the static position as-is.
        const Position = Spicetify.Player.isPlaying()
          ? state.positionAsOfTimestamp + (Date.now() - state.timestamp)
          : state.positionAsOfTimestamp;
        return {
          StartedSyncAt: startedAt,
          Position,
        };
      });
    };

    const sync = isLocallyPlaying ? getLocalPosition() : getNonLocalPosition();

    sync
      .then((position: SyncedPosition) => {
        // The track changed while this poll was in flight; its position belongs
        // to the previous track.
        if ((SpotifyPlayer.GetUri() ?? null) !== requestedUri) return;
        // A NaN would stick in normalizeProgress until a pause or track change;
        // the last good sample keeps extrapolating instead.
        if (!Number.isFinite(position.Position)) return;
        syncedPosition = { ...position, TrackUri: requestedUri };
      })
      // Without this the loop is one rejection away from stopping forever: the
      // reschedule below lives in the success path, so a single failed poll
      // would leave syncedPosition frozen with no way to recover.
      .catch((error: unknown) => {
        progressLogger.error("Poll failed:", error);
      })
      .then(() => {
        const delay = isLocallyPlaying
          ? 1 / 60
          : canSyncNonLocalTimestamp === 0
            ? 1 / 60
            : syncTimings[syncTimings.length - canSyncNonLocalTimestamp];

        setTimeout(requestPositionSync, delay * 1000);
      });
  } catch (error) {
    progressLogger.error("Failed:", error);
    // A synchronous throw (a Platform API not ready or renamed) must not kill
    // the loop either — retry on a slow cadence instead of hammering.
    setTimeout(requestPositionSync, 1000);
  }
};

export default function GetProgress() {
  // Episodes can have uploaded lyrics, so they need the synced clock and the offsets too.
  const contentType = SpotifyPlayer.GetContentType();
  if (contentType !== "track" && contentType !== "episode") {
    return Spicetify.Player.getProgress();
  }

  if (!syncedPosition) {
    // Expected before the first position sync lands; falls back below. A warning, so
    // bug reports (which keep errors) aren't filled with it.
    progressLogger.warn("Unavailable");
    if (SpotifyPlayer?._DEPRECATED_?.GetTrackPosition) {
      // Also added this backup in case, if the "sycedPosition" is unavailable, but the "_DEPRECATED_" version is available
      console.warn("Synced Position: Skip, Using DEPRECATED Version");
      return SpotifyPlayer._DEPRECATED_.GetTrackPosition();
    }
    console.warn("Synced Position: Skip, Returning 0");
    return 0;
  }

  // Until the first poll for a new track lands, the last sample is the previous
  // track's position. Seeding the smoothed clock from it caused a one-poll spike
  // and a spurious "drastic change" force-scroll; use the player's own estimate.
  if (syncedPosition.TrackUri !== (SpotifyPlayer.GetUri() ?? null)) {
    const isPlaying = Spicetify.Player.isPlaying();
    return normalizeProgress(
      Spicetify.Player.getProgress() - lyricsOffsetMs(SpotifyPlayer.GetUri()),
      isPlaying
    );
  }

  const { StartedSyncAt, Position } = syncedPosition;
  const now = Date.now();
  const deltaTime = now - StartedSyncAt;

  // User-configured lyric sync offset (ms): the Playback Offset plus this song's
  // own. Subtracted from the clock so the sign reads the way the settings are
  // described: negative values run the clock ahead of the audio (lyrics appear
  // earlier), positive values hold it back (lyrics are delayed). Applied in both
  // play/pause branches so the active line doesn't jump when playback is paused.
  const playbackOffset = lyricsOffsetMs(syncedPosition.TrackUri);

  if (!Spicetify.Player.isPlaying()) {
    // Static when paused. The synced position already comes from getPositionState
    // (kept fresh by requestPositionSync), so return it directly.
    return normalizeProgress(Position - playbackOffset, false);
  }

  const FinalPosition = Position + deltaTime;
  return normalizeProgress(FinalPosition + PROGRESS_POSITION_OFFSET - playbackOffset, true);
}

// DEPRECATED
export function _DEPRECATED___GetProgress() {
  // Ensure Spicetify is loaded and state is available
  if (!(Spicetify?.Player as any)?.origin?._state) {
    progressLogger.warn("Spicetify Player state is not available.");
    return 0;
  }

  const state = (Spicetify.Player as any).origin._state;

  // Extract necessary properties from Spicetify Player state
  const positionAsOfTimestamp = state.positionAsOfTimestamp; // Last known position in ms
  const timestamp = state.timestamp; // Last known timestamp
  const isPaused = state.isPaused; // Playback state

  // Validate data integrity
  if (positionAsOfTimestamp == null || timestamp == null) {
    progressLogger.warn("Playback state is incomplete.");
    return null;
  }

  const now = Date.now();

  // Calculate and return the current track position
  if (isPaused) {
    return positionAsOfTimestamp; // Position remains static when paused
  } else {
    return positionAsOfTimestamp + (now - timestamp);
  }
}
