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
): number | null {
  if (!uplinkBps || uplinkBps <= 0) return null;
  const profile = VIDEO_PROFILES[purpose];
  const targetBytes =
    durationSec && durationSec > 0
      ? ((profile.targetVideoBitrate + profile.audioBitrate) / 8) * durationSec
      : 0;
  return ((fileSizeBytes - Math.max(targetBytes, projectedBytes)) * 8) / uplinkBps;
}

export interface EncodeWatchdog {
  /** Report progress from 0 to 1 and the output bytes written so far. */
  progress(fraction: number, writtenBytes: number): void;
  /** Time spent hidden is never counted against the encoder. */
  setHidden(hidden: boolean): void;
  stop(): void;
}

/**
 * Calls `onTooSlow` once when compressing no longer pays off, or when the encoder
 * stops making progress. Encoding first and uploading after, it pays off while the
 * remaining work is shorter than the upload time it saves. `overlapped` with the
 * upload, the encoder only has to finish before the original could have.
 */
export function createEncodeWatchdog(options: {
  fileSizeBytes: number;
  durationSec: number | null;
  purpose: VideoUploadPurpose;
  uplinkBps: number | null | undefined;
  hidden?: boolean;
  overlapped?: boolean;
  onTooSlow: () => void;
}): EncodeWatchdog {
  let hidden = false;
  let stopped = false;
  let latest = 0;
  let baseline: { atMs: number; fraction: number } | null = null;
  let stallTimer: ReturnType<typeof setTimeout> | null = null;

  const clearStallTimer = () => {
    if (stallTimer !== null) clearTimeout(stallTimer);
    stallTimer = null;
  };

  const stop = () => {
    stopped = true;
    clearStallTimer();
  };

  const abort = () => {
    stop();
    options.onTooSlow();
  };

  const armStallTimer = () => {
    clearStallTimer();
    stallTimer = setTimeout(abort, STALL_TIMEOUT_MS);
  };

  const setHidden = (next: boolean) => {
    if (stopped || next === hidden) return;
    hidden = next;
    baseline = null;
    if (hidden) clearStallTimer();
    else armStallTimer();
  };

  armStallTimer();
  setHidden(options.hidden ?? false);

  return {
    progress(fraction, writtenBytes) {
      if (stopped || hidden || fraction <= latest) return;
      latest = fraction;
      armStallTimer();

      const now = Date.now();
      // The first report starts the clock, so encoder start-up is not counted.
      if (!baseline) {
        baseline = { atMs: now, fraction };
        return;
      }
      const elapsedMs = now - baseline.atMs;
      if (elapsedMs < SAMPLE_WINDOW_MS) return;
      const savedUploadSec = estimateSavedUploadSec(
        options.fileSizeBytes,
        options.durationSec,
        options.purpose,
        options.uplinkBps,
        writtenBytes / fraction,
      );
      // Time already spent is gone either way; only the remaining work is compared.
      const remainingSec =
        (elapsedMs / 1000) * ((1 - fraction) / (fraction - baseline.fraction));
      if (savedUploadSec === null) return;
      const tooSlow = options.overlapped
        ? savedUploadSec <= 0 ||
          remainingSec > (options.fileSizeBytes * 8) / options.uplinkBps!
        : remainingSec > savedUploadSec;
      if (tooSlow) abort();
    },
    setHidden,
    stop,
  };
}
