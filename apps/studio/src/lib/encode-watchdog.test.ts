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
});
