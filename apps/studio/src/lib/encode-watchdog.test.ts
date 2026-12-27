import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createEncodeWatchdog } from "./encode-watchdog";

describe("encode watchdog", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // A 2-minute, 354 MB phone clip on 800 KB/s: compressing saves ~340s of upload.
  const start = (options: { overlapped?: boolean } = {}) => {
    const onTooSlow = vi.fn();
    const watchdog = createEncodeWatchdog({
      fileSizeBytes: 354e6,
      durationSec: 120,
      purpose: "raw",
      uplinkBps: 6_400_000,
      onTooSlow,
      ...options,
    });
    return { watchdog, onTooSlow };
  };

  /** Feeds 6s of progress at the given multiple of realtime. */
  const encode = (
    watchdog: ReturnType<typeof createEncodeWatchdog>,
    speed: number,
    expectedOutputBytes = 0,
  ) => {
    for (let sec = 0; sec <= 6; sec++) {
      const fraction = 0.001 + (sec * speed) / 120;
      watchdog.progress(fraction, expectedOutputBytes * fraction);
      vi.advanceTimersByTime(1_000);
    }
  };

  it("keeps encoding below realtime while that still beats uploading the original", () => {
    const { watchdog, onTooSlow } = start();
    encode(watchdog, 0.5);
    expect(onTooSlow).not.toHaveBeenCalled();
  });

  it("stops once finishing takes longer than the upload time saved", () => {
    const { watchdog, onTooSlow } = start();
    encode(watchdog, 0.25);
    expect(onTooSlow).toHaveBeenCalledOnce();
  });

  it("raises the bar when the encoder's output is bigger than the target bitrate", () => {
    const { watchdog, onTooSlow } = start();
    encode(watchdog, 0.5, 200e6);
    expect(onTooSlow).toHaveBeenCalledOnce();
  });

  it("keeps a slower encode going while its output uploads at the same time", () => {
    const { watchdog, onTooSlow } = start({ overlapped: true });
    // 400s of encoding: too slow to do before uploading, quicker than the 442s original.
    encode(watchdog, 0.3);
    expect(onTooSlow).not.toHaveBeenCalled();
  });

  it("stops an overlapped encode that outlasts uploading the original", () => {
    const { watchdog, onTooSlow } = start({ overlapped: true });
    encode(watchdog, 0.15);
    expect(onTooSlow).toHaveBeenCalledOnce();
  });

  it("does not count time while the app is hidden", () => {
    const { watchdog, onTooSlow } = start();
    watchdog.progress(0.1, 0);
    watchdog.setHidden(true);
    vi.advanceTimersByTime(10 * 60_000);
    watchdog.setHidden(false);
    watchdog.progress(0.11, 0);
    vi.advanceTimersByTime(6_000);
    watchdog.progress(0.16, 0);
    expect(onTooSlow).not.toHaveBeenCalled();
  });

  it("stops an encoder that makes no progress", () => {
    const { onTooSlow } = start();
    vi.advanceTimersByTime(10_000);
    expect(onTooSlow).toHaveBeenCalledOnce();
  });

  it("aborts a software tier mid-encode when live uplink speeds up and shrinks the backlog", () => {
    const onTooSlow = vi.fn();
    // 60s clip (120 MB), 90 MB backlog ahead at 4.8 Mbps (~150s backlog, 70% deadline = 105s)
    const watchdog = createEncodeWatchdog({
      fileSizeBytes: 120e6,
      durationSec: 60,
      purpose: "raw",
      uplinkBps: 4_800_000,
      targetVideoBitrate: 3_400_000,
      backlogBytesAhead: 90e6,
      deadlineBudgetRatio: 0.7,
      maxEncodeDurationSec: 105,
      onTooSlow,
    });

    // Encoding at 1x realtime (~60s total, ~54s remaining) -> comfortably inside 105s deadline
    for (let sec = 0; sec <= 6; sec++) {
      const fraction = 0.001 + sec / 60;
      watchdog.progress(fraction, 26e6 * fraction);
      vi.advanceTimersByTime(1_000);
    }
    expect(onTooSlow).not.toHaveBeenCalled();

    // User walks into 50 Mbps Wi-Fi -> backlog drops to ~14s (deadline ~10s) < 54s remaining!
    watchdog.updateNetwork({ uplinkBps: 50_000_000, backlogBytesAhead: 85e6 });
    expect(onTooSlow).toHaveBeenCalledOnce();
  });

  it("aborts immediately on backgrounding when abortWhenHidden is enabled", () => {
    const onTooSlow = vi.fn();
    const watchdog = createEncodeWatchdog({
      fileSizeBytes: 120e6,
      durationSec: 60,
      purpose: "raw",
      uplinkBps: 4_800_000,
      abortWhenHidden: true,
      onTooSlow,
    });

    watchdog.progress(0.05, 1e6);
    expect(onTooSlow).not.toHaveBeenCalled();
    watchdog.setHidden(true);
    expect(onTooSlow).toHaveBeenCalledOnce();
  });

  it("aborts when projected software encode exceeds the thermal hard cap", () => {
    const onTooSlow = vi.fn();
    const watchdog = createEncodeWatchdog({
      fileSizeBytes: 120e6,
      durationSec: 60,
      purpose: "raw",
      uplinkBps: 2_000_000,
      targetVideoBitrate: 3_400_000,
      backlogBytesAhead: 200e6,
      deadlineBudgetRatio: 0.7,
      maxEncodeDurationSec: 90,
      onTooSlow,
    });

    // Encoding at 0.3x realtime -> ~200s total > 90 * 1.15 thermal cap
    for (let sec = 0; sec <= 6; sec++) {
      const fraction = 0.001 + (sec * 0.3) / 60;
      watchdog.progress(fraction, 26e6 * fraction);
      vi.advanceTimersByTime(1_000);
    }
    expect(onTooSlow).toHaveBeenCalledOnce();
  });
});
