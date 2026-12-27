import { describe, expect, it } from "vite-plus/test";
import {
  buildCompressionCandidatePlans,
  computeUploadBacklogSec,
  DEEP_SW_BACKLOG_BUDGET_RATIO,
  DEEP_SW_HARD_CAP_SEC,
  shouldReencodeAlreadyCompactClip,
} from "./adaptive-compression";
import { VIDEO_PROFILES } from "./upload-policy";

describe("adaptive compression policy", () => {
  // ~600 KB/s (4.8 Mbps) — slow mobile cellular uplink
  const slowUplinkBps = 4_800_000;

  it("keeps Clip #1 on fast HW H.264 regardless of backlog", () => {
    const plans = buildCompressionCandidatePlans({
      purpose: "raw",
      batchIndex: 0,
      backlogBytesAhead: 200 * 1024 * 1024,
      uplinkBps: slowUplinkBps,
      durationSec: 60,
      fileSizeBytes: 120 * 1024 * 1024,
      isMobile: true,
    });

    expect(plans).toHaveLength(1);
    expect(plans[0]!.tier).toBe("fast_hw");
    expect(plans[0]!.codec).toBe("avc");
  });

  it("stays on fast HW when upload backlog ahead is below 20s", () => {
    // 5 MB at 4.8 Mbps = ~8.7s backlog
    const plans = buildCompressionCandidatePlans({
      purpose: "raw",
      batchIndex: 1,
      backlogBytesAhead: 5 * 1024 * 1024,
      uplinkBps: slowUplinkBps,
      durationSec: 45,
      fileSizeBytes: 80 * 1024 * 1024,
      isMobile: true,
    });

    expect(plans).toHaveLength(1);
    expect(plans[0]!.tier).toBe("fast_hw");
  });

  it("selects hardware-first efficient codecs (no software encode) for 20-59s backlog", () => {
    // 20 MB at 4.8 Mbps = ~34.9s backlog
    const plans = buildCompressionCandidatePlans({
      purpose: "raw",
      batchIndex: 1,
      backlogBytesAhead: 20 * 1024 * 1024,
      uplinkBps: slowUplinkBps,
      durationSec: 45,
      fileSizeBytes: 80 * 1024 * 1024,
      isMobile: true,
    });

    expect(plans.map((p) => `${p.tier}:${p.codec}:${p.hardwareAcceleration}`)).toEqual([
      "efficient_hw:vp9:prefer-hardware",
      "efficient_hw:hevc:prefer-hardware",
      "efficient_hw:avc:prefer-hardware",
      "fast_hw:avc:prefer-hardware",
    ]);
    // Quality parity: HEVC & AVC quantizer match RAW_PROFILE.crf (21)
    expect(plans[1]!.quantizer).toBe(VIDEO_PROFILES.raw.crf);
    expect(plans[2]!.quantizer).toBe(VIDEO_PROFILES.raw.crf);
  });

  it("enables watchdog-capped software VP9/AV1 fallback on large backlogs (>= 60s) for raw/vault", () => {
    // 90 MB at 4.8 Mbps = ~157s backlog
    const plans = buildCompressionCandidatePlans({
      purpose: "raw",
      batchIndex: 1,
      backlogBytesAhead: 90 * 1024 * 1024,
      uplinkBps: slowUplinkBps,
      durationSec: 60,
      fileSizeBytes: 120 * 1024 * 1024,
      isMobile: true,
      deviceMemoryGb: 8,
    });

    expect(plans.map((p) => `${p.tier}:${p.codec}`)).toEqual([
      "efficient_hw:vp9",
      "efficient_hw:hevc",
      "deep_sw:vp9",
      "deep_sw:av1",
      "efficient_hw:avc",
      "fast_hw:avc",
    ]);

    const swVp9 = plans.find((p) => p.tier === "deep_sw" && p.codec === "vp9")!;
    expect(swVp9.deadlineBudgetRatio).toBe(DEEP_SW_BACKLOG_BUDGET_RATIO);
    expect(swVp9.maxEncodeDurationSec).toBe(DEEP_SW_HARD_CAP_SEC);
    expect(swVp9.abortWhenHidden).toBe(true);
    expect(swVp9.qualitativeQuality).toBeGreaterThanOrEqual(0.75);
  });

  it("enforces mobile guardrails (skips deep_sw on clips > 90s, low-RAM phones, or hidden tabs)", () => {
    const longMobileClip = buildCompressionCandidatePlans({
      purpose: "vault",
      batchIndex: 2,
      backlogBytesAhead: 120 * 1024 * 1024,
      uplinkBps: slowUplinkBps,
      durationSec: 120,
      fileSizeBytes: 200 * 1024 * 1024,
      isMobile: true,
      deviceMemoryGb: 8,
    });
    expect(longMobileClip.some((p) => p.tier === "deep_sw")).toBe(false);
    expect(longMobileClip.some((p) => p.codec === "hevc")).toBe(true);

    const lowRamPhone = buildCompressionCandidatePlans({
      purpose: "raw",
      batchIndex: 1,
      backlogBytesAhead: 120 * 1024 * 1024,
      uplinkBps: slowUplinkBps,
      durationSec: 45,
      fileSizeBytes: 80 * 1024 * 1024,
      isMobile: true,
      deviceMemoryGb: 2,
    });
    expect(lowRamPhone.some((p) => p.tier === "deep_sw")).toBe(false);

    const hiddenTab = buildCompressionCandidatePlans({
      purpose: "raw",
      batchIndex: 1,
      backlogBytesAhead: 120 * 1024 * 1024,
      uplinkBps: slowUplinkBps,
      durationSec: 45,
      fileSizeBytes: 80 * 1024 * 1024,
      isMobile: false,
      isHidden: true,
    });
    expect(hiddenTab.some((p) => p.tier === "deep_sw")).toBe(false);
  });

  it("keeps direct (ready-to-publish) clips strictly on HW HEVC / H.264 with CRF-19 parity", () => {
    const plans = buildCompressionCandidatePlans({
      purpose: "direct",
      batchIndex: 1,
      backlogBytesAhead: 150 * 1024 * 1024,
      uplinkBps: slowUplinkBps,
      durationSec: 45,
      fileSizeBytes: 120 * 1024 * 1024,
      isMobile: false,
    });

    expect(plans.map((p) => `${p.tier}:${p.codec}`)).toEqual([
      "efficient_hw:hevc",
      "efficient_hw:avc",
      "fast_hw:avc",
    ]);
    expect(plans[0]!.quantizer).toBe(VIDEO_PROFILES.direct.crf);
    expect(plans[1]!.quantizer).toBe(VIDEO_PROFILES.direct.crf);
  });

  it("evaluates already-compact clips conservatively (>= 3.5 Mbps source, >= 20% & >= 8s savings)", () => {
    const plans = buildCompressionCandidatePlans({
      purpose: "raw",
      batchIndex: 1,
      backlogBytesAhead: 90 * 1024 * 1024,
      uplinkBps: slowUplinkBps,
      durationSec: 60,
      fileSizeBytes: 52.5 * 1024 * 1024,
      isMobile: true,
    });
    const hevcPlan = plans.find((p) => p.codec === "hevc")!;

    // 7 Mbps 60s H.264 clip (52.5 MB, under 8 Mbps profile ceiling) on 4.8 Mbps uplink -> worth re-encoding to HEVC
    expect(
      shouldReencodeAlreadyCompactClip({
        plan: hevcPlan,
        fileSizeBytes: 52.5 * 1024 * 1024,
        durationSec: 60,
        purpose: "raw",
        uplinkBps: slowUplinkBps,
      }),
    ).toBe(true);

    // 3 Mbps 60s clip (22.5 MB) -> below 3.5 Mbps floor, never re-encode
    expect(
      shouldReencodeAlreadyCompactClip({
        plan: hevcPlan,
        fileSizeBytes: 22.5 * 1024 * 1024,
        durationSec: 60,
        purpose: "raw",
        uplinkBps: slowUplinkBps,
      }),
    ).toBe(false);

    // Same 7 Mbps clip on fast 50 Mbps Wi-Fi -> saves < 8s upload time, never re-encode
    expect(
      shouldReencodeAlreadyCompactClip({
        plan: hevcPlan,
        fileSizeBytes: 52.5 * 1024 * 1024,
        durationSec: 60,
        purpose: "raw",
        uplinkBps: 50_000_000,
      }),
    ).toBe(false);
  });

  it("computes upload backlog seconds safely", () => {
    expect(computeUploadBacklogSec(600_000 * 60, 4_800_000)).toBe(60);
    expect(computeUploadBacklogSec(0, 4_800_000)).toBe(0);
    expect(computeUploadBacklogSec(10_000_000, null)).toBe(0);
  });
});
