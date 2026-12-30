// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { ArtistCatalogItemRecord, TrackAudioAnalysis } from "@lilsbd/db/schema";
import { createContentPackInputSchema } from "#/server/socials.schemas";
import { PreEditSyncStudio, type StagedSyncClip } from "./pre-edit-sync-studio";

const NOW = new Date("2026-12-08T12:00:00.000Z");

const TRACK: ArtistCatalogItemRecord = {
  id: "track-1",
  userId: "u-1",
  workspaceId: "ws-1",
  type: "track",
  slug: "induzaag",
  title: "INDUZAAG",
  albumOrChapter: "Single",
  releaseDate: NOW,
  artworkUrl: "/covers/INDUZAAG.png",
  audioPreviewUrl: "/songs/induzaag.mp3",
  masterAudioPath: "/songs/induzaag.mp3",
  audioAnalysis: null,
  bpm: 200,
  keySignature: "F Minor",
  genreTag: "Uptempo Hardcore",
  description: null,
  artists: ["LIL SBD"],
  collaboratorHandles: [],
  isFreeDownload: false,
  streamingLinks: {},
  hookTimestamps: [],
  createdAt: NOW,
  updatedAt: NOW,
};

const ANALYSIS: TrackAudioAnalysis = {
  version: 3,
  durationSec: 120,
  sampleRate: 11025,
  bpm: 200,
  beatConfidence: 0.95,
  firstBeatSec: 0,
  beatsSec: [],
  barsSec: [],
  drops: [
    {
      id: "d1",
      kind: "drop",
      label: "1st Drop",
      startSec: 2,
      endSec: 24,
      dropImpactSec: 4.0,
      peakEnergy: 1.0,
    },
  ],
  energyEnvelope: [0.3, 0.7, 1.0, 0.8],
  envelopeStepSec: 30,
  analyzedAt: NOW.toISOString(),
};

function makeClips(): StagedSyncClip[] {
  return [
    {
      storageKey: "raw/angle-1.mp4",
      fileName: "angle-1.mp4",
      sizeBytes: 1_500_000,
      durationSec: 20,
      width: 1080,
      height: 1920,
      fps: 30,
      detectedOffsetSec: 1.2,
      syncConfidence: 0.92,
      method: "acoustic_xcorr",
      audioRmsDb: -18,
      needsManualSync: false,
    },
    {
      storageKey: "raw/angle-2.mp4",
      fileName: "angle-2.mp4",
      sizeBytes: 1_600_000,
      durationSec: 20,
      width: 1080,
      height: 1920,
      fps: 30,
      detectedOffsetSec: 0.4,
      syncConfidence: 0.88,
      method: "acoustic_xcorr",
      audioRmsDb: -20,
      needsManualSync: false,
    },
    {
      storageKey: "raw/angle-3-preroll.mp4",
      fileName: "angle-3-preroll.mp4",
      sizeBytes: 1_800_000,
      durationSec: 22,
      width: 1080,
      height: 1920,
      fps: 30,
      detectedOffsetSec: -2.4,
      syncConfidence: 0.94,
      method: "acoustic_xcorr",
      audioRmsDb: -19,
      needsManualSync: false,
    },
  ];
}

function StatefulHarness({
  initialClips,
  onConfirmPayload,
}: {
  initialClips: StagedSyncClip[];
  onConfirmPayload: (clips: StagedSyncClip[]) => void;
}) {
  const [clips, setClips] = useState(initialClips);
  return (
    <PreEditSyncStudio
      track={TRACK}
      trackAnalysis={ANALYSIS}
      clips={clips}
      outputModeLabel="Content Pack"
      isSubmitting={false}
      onChangeClips={setClips}
      onConfirm={() => onConfirmPayload(clips)}
      onCancel={() => {}}
    />
  );
}

describe("PreEditSyncStudio — Negative Pre-Roll Offset Handling & Schema Compatibility", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("displays negative offsets accurately, allows nudging below 0, and confirms a payload accepted by createContentPackInputSchema", () => {
    const confirmed = vi.fn();
    render(<StatefulHarness initialClips={makeClips()} onConfirmPayload={confirmed} />);

    // Angle 3 pill must show the negative timestamp (-0:02.4), NOT clamped 0:00.0
    expect(screen.getByText(/Auto @ -0:02\.4 \(94%\)/)).toBeTruthy();

    // Switch to Angle 3
    fireEvent.click(screen.getByRole("button", { name: /^Angle 3/i }));
    expect(screen.getByText(/Start: -0:02\.4 \(-2\.40s\)/)).toBeTruthy();

    // Nudge further negative by -1s -> should reach -3.40s (never clamped to 0!)
    fireEvent.click(screen.getByRole("button", { name: "-1s" }));
    expect(screen.getByText(/Start: -0:03\.4 \(-3\.40s\)/)).toBeTruthy();

    // Numeric input accepts negative value and allows manual negative edits
    const offsetInput = screen.getByLabelText("Angle 3 sync offset seconds") as HTMLInputElement;
    expect(Number(offsetInput.value)).toBeCloseTo(-3.4, 2);
    expect(Number(offsetInput.min)).toBeLessThan(0);

    fireEvent.change(offsetInput, { target: { value: "-1.85" } });
    expect(screen.getByText(/Start: -0:01\.9 \(-1\.85s\)/)).toBeTruthy();

    // Confirm -> payload must satisfy production createContentPackInputSchema!
    fireEvent.click(screen.getByRole("button", { name: /Start Content Pack \(3 angles\)/i }));
    expect(confirmed).toHaveBeenCalledTimes(1);

    const submittedClips = confirmed.mock.calls[0]![0] as StagedSyncClip[];
    const parsed = createContentPackInputSchema.parse({
      catalogItemId: TRACK.id,
      rawClips: submittedClips.map((c) => ({
        storageKey: c.storageKey,
        fileName: c.fileName,
        sizeBytes: c.sizeBytes,
        durationSec: c.durationSec,
        width: c.width,
        height: c.height,
        fps: c.fps,
        detectedOffsetSec: c.detectedOffsetSec,
        syncConfidence: c.syncConfidence,
      })),
      packCount: "auto",
      preset: "punchy",
      platforms: ["instagram_reels", "tiktok", "youtube_shorts"],
    });

    expect(parsed.rawClips[2]?.detectedOffsetSec).toBe(-1.85);
  });

  it("allows 2-tap visual sync ('This frame = 1st Drop') to produce a negative offset when video frame is past dropImpactSec", () => {
    const confirmed = vi.fn();
    render(<StatefulHarness initialClips={makeClips()} onConfirmPayload={confirmed} />);

    // Scrub Angle 1 video frame to 6.5s, then snap to 1st Drop (4.0s) -> offset = 4.0 - 6.5 = -2.5s
    const scrubber = screen.getByLabelText("Scrub video frame");
    fireEvent.change(scrubber, { target: { value: "6.5" } });
    fireEvent.click(screen.getByRole("button", { name: /This frame = 1st Drop/i }));

    expect(screen.getByText(/Start: -0:02\.5 \(-2\.50s\)/)).toBeTruthy();
  });

  it("computes multi-angle overlap strictly inside master track bounds [0, trackDuration]", () => {
    // Two clips that overlap by 4s ONLY before 0:00, and only 2s inside [0, 120]
    const clips: StagedSyncClip[] = [
      {
        storageKey: "raw/a.mp4",
        fileName: "a.mp4",
        sizeBytes: 1000,
        durationSec: 6,
        detectedOffsetSec: -4, // covers master [0, 2]
        syncConfidence: 0.9,
        method: "acoustic_xcorr",
        audioRmsDb: -20,
        needsManualSync: false,
      },
      {
        storageKey: "raw/b.mp4",
        fileName: "b.mp4",
        sizeBytes: 1000,
        durationSec: 10,
        detectedOffsetSec: -4, // covers master [0, 6]
        syncConfidence: 0.9,
        method: "acoustic_xcorr",
        audioRmsDb: -20,
        needsManualSync: false,
      },
    ];

    render(<StatefulHarness initialClips={clips} onConfirmPayload={() => {}} />);

    // Actual master-track overlap is 2.0s (< 4s), so the overlap warning banner MUST show
    expect(screen.getByText(/2\.0s/)).toBeTruthy();
  });

  it("supports BPM-native beat nudges (-1 Beat / +½ Beat at 200 BPM = 300ms / 150ms)", () => {
    render(<StatefulHarness initialClips={makeClips()} onConfirmPayload={() => {}} />);

    // Angle 1 starts at 1.20s; at 200 BPM, 1 beat = 0.30s and ½ beat = 0.15s
    expect(screen.getByText(/Start: 0:01\.2 \(1\.20s\)/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "-1 Beat" }));
    expect(screen.getByText(/Start: 0:00\.9 \(0\.90s\)/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "+½ Beat" }));
    expect(screen.getByText(/Start: 0:01\.1 \(1\.05s\)/)).toBeTruthy();
  });
});
