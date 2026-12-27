/**
 * Break-even rules for on-device compression, shared by the encode worker and the
 * main thread (no DOM or Node APIs). Nothing here is persisted: every encode is
 * judged on its own live speed.
 */

import { VIDEO_PROFILES, type VideoUploadPurpose } from "#/lib/upload-policy";

/** Encode time measured after the first progress report before speed is judged. */
const SAMPLE_WINDOW_MS = 5_000;
/** Longest gap without any progress before the encoder is considered hung. */
const STALL_TIMEOUT_MS = 10_000;

/**
 * Upload seconds that compressing would save, `null` when the uplink is unknown.
 * The expected output is the target bitrate, or `projectedBytes` if a running
 * encode is producing more than that.
 */
export function estimateSavedUploadSec(
  fileSizeBytes: number,
  durationSec: number | null | undefined,
  purpose: VideoUploadPurpose,
  uplinkBps: number | null | undefined,
  projectedBytes = 0,
  targetVideoBitrateOverride?: number | null,
): number | null {
  if (!uplinkBps || uplinkBps <= 0) return null;
  const profile = VIDEO_PROFILES[purpose];
  const videoBitrate =
    targetVideoBitrateOverride && targetVideoBitrateOverride > 0
      ? targetVideoBitrateOverride
      : profile.targetVideoBitrate;
  const targetBytes =
    durationSec && durationSec > 0
      ? ((videoBitrate + profile.audioBitrate) / 8) * durationSec
      : 0;
  return ((fileSizeBytes - Math.max(targetBytes, projectedBytes)) * 8) / uplinkBps;
}

export interface EncodeWatchdog {
  /** Report progress from 0 to 1 and the output bytes written so far. */
  progress(fraction: number, writtenBytes: number): void;
  /** Time spent hidden is never counted against the encoder (or aborts if `abortWhenHidden`). */
  setHidden(hidden: boolean): void;
  /** Updates live uplink speed and remaining queue backlog ahead during an active encode. */
  updateNetwork(update: { uplinkBps?: number | null; backlogBytesAhead?: number }): void;
  stop(): void;
}

/**
 * Calls `onTooSlow` once when compressing no longer pays off, exceeds its live upload-backlog
 * deadline / thermal wall-clock cap, or when the encoder stops making progress.
 */
export function createEncodeWatchdog(options: {
  fileSizeBytes: number;
  durationSec: number | null;
  purpose: VideoUploadPurpose;
  uplinkBps: number | null | undefined;
  /** Optional target video bitrate override for tighter codecs (HEVC/VP9/AV1). */
  targetVideoBitrate?: number | null;
  /** Remaining upload bytes for clips ahead of this clip in the batch. */
  backlogBytesAhead?: number;
  /** Max fraction of remaining backlog time this encode may consume (e.g. 0.7 for software tiers). */
  deadlineBudgetRatio?: number | null;
  /** Hard active wall-clock cap in seconds (thermal/battery guardrail for software tiers). */
  maxEncodeDurationSec?: number | null;
  /** Immediately abort when the page becomes hidden (e.g. mobile software tier). */
  abortWhenHidden?: boolean;
  hidden?: boolean;
  overlapped?: boolean;
  onTooSlow: () => void;
}): EncodeWatchdog {
  let hidden = false;
  let stopped = false;
  let latest = 0;
  let latestWrittenBytes = 0;
  let lastProgressAtMs = 0;
  let liveUplinkBps = options.uplinkBps ?? null;
  let liveBacklogBytesAhead = Math.max(0, options.backlogBytesAhead ?? 0);
  let activeEncodeMs = 0;
  let activeSinceMs: number | null = Date.now();
  let baseline: { atMs: number; fraction: number } | null = null;
  let stallTimer: ReturnType<typeof setTimeout> | null = null;
  let capTimer: ReturnType<typeof setTimeout> | null = null;

  const clearTimers = () => {
    if (stallTimer !== null) clearTimeout(stallTimer);
    if (capTimer !== null) clearTimeout(capTimer);
    stallTimer = null;
    capTimer = null;
  };

  const stop = () => {
    stopped = true;
    clearTimers();
  };

  const abort = () => {
    if (stopped) return;
    stop();
    options.onTooSlow();
  };

  const getElapsedActiveMs = (now: number) =>
    activeEncodeMs + (activeSinceMs !== null ? Math.max(0, now - activeSinceMs) : 0);

  const armStallTimer = () => {
    if (stallTimer !== null) clearTimeout(stallTimer);
    stallTimer = setTimeout(abort, STALL_TIMEOUT_MS);
  };

  const armCapTimer = () => {
    if (capTimer !== null) clearTimeout(capTimer);
    capTimer = null;
    const maxSec = options.maxEncodeDurationSec;
    if (!maxSec || !Number.isFinite(maxSec) || maxSec <= 0 || hidden) return;
    const remainingCapMs = maxSec * 1000 - getElapsedActiveMs(Date.now());
    if (remainingCapMs <= 0) {
      abort();
      return;
    }
    capTimer = setTimeout(abort, remainingCapMs);
  };

  const evaluateDeadline = (now: number) => {
    if (stopped || hidden || !baseline) return;
    const elapsedMs = Math.max(0, lastProgressAtMs - baseline.atMs);
    if (elapsedMs < SAMPLE_WINDOW_MS) return;
    const progressDelta = latest - baseline.fraction;
    if (progressDelta <= 0) return;

    const remainingSec = (elapsedMs / 1000) * ((1 - latest) / progressDelta);

    // Hard thermal/battery cap for software tiers (abort early if clearly going to blow past cap).
    const maxSec = options.maxEncodeDurationSec;
    if (maxSec && Number.isFinite(maxSec) && maxSec > 0) {
      const projectedTotalSec = getElapsedActiveMs(now) / 1000 + remainingSec;
      if (projectedTotalSec > maxSec * 1.15) {
        abort();
        return;
      }
    }

    if (!liveUplinkBps || liveUplinkBps <= 0) return;

    const savedUploadSec = estimateSavedUploadSec(
      options.fileSizeBytes,
      options.durationSec,
      options.purpose,
      liveUplinkBps,
      latest > 0 ? latestWrittenBytes / latest : 0,
      options.targetVideoBitrate,
    );
    if (savedUploadSec === null) return;

    if (options.deadlineBudgetRatio && options.deadlineBudgetRatio > 0) {
      // Software tier: must save real upload time AND finish within the live upload backlog
      // window so it never delays the upload slot when the network speeds up or backlog drains.
      const backlogSec = (liveBacklogBytesAhead * 8) / liveUplinkBps;
      const deadlineSec = backlogSec * options.deadlineBudgetRatio;
      if (savedUploadSec <= 0 || remainingSec > deadlineSec || remainingSec > savedUploadSec) {
        abort();
        return;
      }
      return;
    }

    const tooSlow = options.overlapped
      ? savedUploadSec <= 0 || remainingSec > (options.fileSizeBytes * 8) / liveUplinkBps
      : remainingSec > savedUploadSec;
    if (tooSlow) abort();
  };

  const setHidden = (next: boolean) => {
    if (stopped || next === hidden) return;
    if (next && options.abortWhenHidden) {
      abort();
      return;
    }
    const now = Date.now();
    if (next && activeSinceMs !== null) {
      activeEncodeMs += Math.max(0, now - activeSinceMs);
      activeSinceMs = null;
    } else if (!next && activeSinceMs === null) {
      activeSinceMs = now;
    }
    hidden = next;
    baseline = null;
    if (hidden) {
      clearTimers();
    } else {
      armStallTimer();
      armCapTimer();
    }
  };

  armStallTimer();
  armCapTimer();
  setHidden(options.hidden ?? false);

  return {
    progress(fraction, writtenBytes) {
      if (stopped || hidden || fraction <= latest) return;
      latest = fraction;
      latestWrittenBytes = writtenBytes;
      armStallTimer();

      const now = Date.now();
      lastProgressAtMs = now;
      // The first report starts the clock, so encoder start-up is not counted.
      if (!baseline) {
        baseline = { atMs: now, fraction };
        return;
      }
      evaluateDeadline(now);
    },
    setHidden,
    updateNetwork(update) {
      if (stopped) return;
      if (update.uplinkBps !== undefined) {
        liveUplinkBps = update.uplinkBps;
      }
      if (update.backlogBytesAhead !== undefined) {
        liveBacklogBytesAhead = Math.max(0, update.backlogBytesAhead);
      }
      evaluateDeadline(Date.now());
    },
    stop,
  };
}
