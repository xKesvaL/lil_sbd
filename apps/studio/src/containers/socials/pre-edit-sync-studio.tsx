import {
  IconAlertTriangle,
  IconCheck,
  IconCopy,
  IconPlayerPause,
  IconPlayerPlay,
  IconRocket,
  IconVolume,
  IconVolumeOff,
  IconWaveSine,
  IconX,
} from "@tabler/icons-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "@lilsbd/ui/components/badge";
import { Button } from "@lilsbd/ui/components/button";
import { resolvePublicAssetUrl } from "@lilsbd/catalog/urls";
import type { ArtistCatalogItemRecord, TrackAudioAnalysis } from "@lilsbd/db/schema";
import { cn } from "@lilsbd/ui/lib/utils";
import { useRegisterStudioDirty } from "./studio-ui";

export interface StagedSyncClip {
  storageKey: string;
  fileName: string;
  sizeBytes: number;
  durationSec: number | null;
  width?: number | null;
  height?: number | null;
  fps?: number | null;
  detectedOffsetSec: number;
  syncConfidence: number;
  method: "acoustic_xcorr" | "drop_snap_fallback" | "manual";
  audioRmsDb: number;
  needsManualSync: boolean;
  /** Transient local ObjectURL for 0ms instant preview (falls back to server media URL on error). */
  localPreviewUrl?: string | null;
}

function formatSecPrecise(sec: number): string {
  const safe = Number.isFinite(sec) ? sec : 0;
  const sign = safe < -0.049 ? "-" : "";
  const abs = Math.abs(safe);
  const m = Math.floor(abs / 60);
  const rem = abs - m * 60;
  return `${sign}${m}:${rem < 10 ? "0" : ""}${rem.toFixed(1)}`;
}

function resolveClientMediaUrl(storageKey: string): string {
  if (storageKey.startsWith("/api/socials/media/") || storageKey.startsWith("http")) {
    return storageKey;
  }
  return `/api/socials/media/${storageKey.replace(/^\/+/, "")}`;
}

function resolveTrackAudioUrl(track: ArtistCatalogItemRecord): string | null {
  const candidate = track.masterAudioPath || track.audioPreviewUrl;
  if (!candidate) return null;
  const trimmed = candidate.trim();
  if (
    trimmed.startsWith("/songs/") ||
    trimmed.startsWith("/api/") ||
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://")
  ) {
    return resolvePublicAssetUrl(trimmed);
  }
  if (trimmed.startsWith("songs/")) return resolvePublicAssetUrl(`/${trimmed}`);
  if (trimmed.startsWith("masters/") || trimmed.startsWith("socials/")) {
    return `/api/socials/media/${trimmed}`;
  }
  return trimmed;
}

export function PreEditSyncStudio({
  track,
  trackAnalysis,
  clips,
  outputModeLabel,
  isSubmitting,
  onChangeClips,
  onConfirm,
  onCancel,
}: {
  track: ArtistCatalogItemRecord;
  trackAnalysis: TrackAudioAnalysis;
  clips: StagedSyncClip[];
  outputModeLabel: string;
  isSubmitting: boolean;
  onChangeClips: (next: StagedSyncClip[]) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  // Default focus to the first clip that needs manual sync, or angle 0
  const [activeIdx, setActiveIdx] = useState<number>(() => {
    const firstNeeds = clips.findIndex((c) => c.needsManualSync);
    return firstNeeds >= 0 ? firstNeeds : 0;
  });
  const [isPlaying, setIsPlaying] = useState(false);
  const [muteClipAudio, setMuteClipAudio] = useState(true);
  const [videoTimeSec, setVideoTimeSec] = useState(0);
  const [measuredDurationSec, setMeasuredDurationSec] = useState<number | null>(null);
  const [fallbackToRemoteByKey, setFallbackToRemoteByKey] = useState<Record<string, boolean>>({});

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const safeIdx = Math.min(activeIdx, Math.max(0, clips.length - 1));
  const activeClip = clips[safeIdx];
  const trackAudioUrl = useMemo(() => resolveTrackAudioUrl(track), [track]);
  const totalTrackDur = Math.max(10, trackAnalysis.durationSec || 180);
  const effectiveBpm = Math.max(60, Math.min(350, Math.round(trackAnalysis.bpm || track.bpm || 128)));
  const beatSec = 60 / effectiveBpm;
  const halfBeatSec = beatSec / 2;

  useRegisterStudioDirty(
    "pre-edit-sync-session",
    clips.length > 0 && !isSubmitting,
    `Pre-edit sync for "${track.title}"`,
  );

  const structuralDrops = useMemo(
    () => trackAnalysis.drops.filter((d) => (d.kind ?? "drop") === "drop"),
    [trackAnalysis.drops],
  );
  const snapTargets = structuralDrops.length > 0 ? structuralDrops : trackAnalysis.drops;

  // Downsample energyEnvelope into 64 crisp bars for the overlap timeline
  const bars = useMemo(() => {
    const env = trackAnalysis.energyEnvelope?.length
      ? trackAnalysis.energyEnvelope
      : [0.35, 0.7, 0.9, 0.6];
    const targetCount = 64;
    const result: number[] = [];
    for (let i = 0; i < targetCount; i++) {
      const startIdx = Math.floor((i / targetCount) * env.length);
      const endIdx = Math.max(startIdx + 1, Math.floor(((i + 1) / targetCount) * env.length));
      let sum = 0;
      let count = 0;
      for (let j = startIdx; j < endIdx && j < env.length; j++) {
        sum += env[j] ?? 0;
        count++;
      }
      result.push(count > 0 ? sum / count : 0.2);
    }
    const maxVal = Math.max(0.05, ...result);
    return result.map((v) => Math.max(0.14, Math.min(1, v / maxVal)));
  }, [trackAnalysis.energyEnvelope]);

  // Compute whether multi-angle clips overlap on the master timeline ([0, totalTrackDur])
  const multiOverlapInfo = useMemo(() => {
    if (clips.length < 2) return null;
    const spans = clips.map((c) => {
      const dur = c.durationSec && c.durationSec > 0 ? c.durationSec : 18;
      const start = Math.max(0, c.detectedOffsetSec);
      const end = Math.min(totalTrackDur, c.detectedOffsetSec + dur);
      return { start, end: Math.max(start, end) };
    });
    const maxStart = Math.max(...spans.map((s) => s.start));
    const minEnd = Math.min(...spans.map((s) => s.end));
    const overlapSec = Math.max(0, minEnd - maxStart);
    return { overlapSec, hasGoodOverlap: overlapSec >= 4 };
  }, [clips, totalTrackDur]);

  // Stop playback when switching between angles
  useEffect(() => {
    const v = videoRef.current;
    const a = audioRef.current;
    if (v) {
      v.pause();
      v.currentTime = 0;
    }
    if (a) {
      a.pause();
    }
    setIsPlaying(false);
    setVideoTimeSec(0);
    setMeasuredDurationSec(null);
  }, [safeIdx]);

  // Keep master audio tightly locked to videoTime + activeClip.detectedOffsetSec
  // (during pre-roll where vidTime + offsetSec < 0, keep master audio paused at 0:00 until track starts)
  const syncAudioToVideo = (vidTime: number, offsetSec: number, shouldPlayAudio = false) => {
    const a = audioRef.current;
    if (!a) return;
    const rawMasterTime = vidTime + offsetSec;
    if (rawMasterTime < 0) {
      if (!a.paused) a.pause();
      if (Math.abs(a.currentTime) > 0.06) {
        try {
          a.currentTime = 0;
        } catch {
          // Ignore seek errors before metadata loads
        }
      }
      return;
    }
    const targetAudioTime = Math.max(0, Math.min(totalTrackDur - 0.1, rawMasterTime));
    if (Math.abs(a.currentTime - targetAudioTime) > 0.06) {
      try {
        a.currentTime = targetAudioTime;
      } catch {
        // Ignore seek errors before metadata loads
      }
    }
    if (shouldPlayAudio && a.paused) {
      void a.play().catch(() => {});
    }
  };

  useEffect(() => {
    if (!activeClip) return;
    syncAudioToVideo(videoTimeSec, activeClip.detectedOffsetSec, isPlaying);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeClip?.detectedOffsetSec]);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.muted = muteClipAudio;
    }
  }, [muteClipAudio, safeIdx]);

  const activeDuration =
    measuredDurationSec ??
    (activeClip && activeClip.durationSec && activeClip.durationSec > 0
      ? activeClip.durationSec
      : 18);
  const minOffsetSec = -Math.max(0, Number((activeDuration - 0.5).toFixed(2)));

  const updateActiveClipOffset = (nextOffset: number) => {
    if (!activeClip) return;
    const clamped = Number(
      Math.max(minOffsetSec, Math.min(totalTrackDur - 1, nextOffset)).toFixed(3),
    );
    const next = clips.map((c, idx) =>
      idx === safeIdx
        ? {
            ...c,
            detectedOffsetSec: clamped,
            syncConfidence: 1,
            method: "manual" as const,
            needsManualSync: false,
          }
        : c,
    );
    onChangeClips(next);
    const v = videoRef.current;
    syncAudioToVideo(v ? v.currentTime : videoTimeSec, clamped, isPlaying);
  };

  const togglePlayTogether = useCallback(async () => {
    const v = videoRef.current;
    const a = audioRef.current;
    if (!v || !activeClip) return;
    if (isPlaying) {
      v.pause();
      a?.pause();
      setIsPlaying(false);
      return;
    }
    const rawMasterTime = v.currentTime + activeClip.detectedOffsetSec;
    syncAudioToVideo(v.currentTime, activeClip.detectedOffsetSec);
    try {
      await Promise.all([
        v.play(),
        a && rawMasterTime >= 0 ? a.play() : Promise.resolve(),
      ]);
      setIsPlaying(true);
    } catch {
      v.pause();
      a?.pause();
      setIsPlaying(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeClip, isPlaying]);

  // Keyboard transport: Space toggles dual playback, "," / "." step ±1 frame (1/30s)
  useEffect(() => {
    if (!activeClip) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) {
        return;
      }
      if (e.code === "Space") {
        if (target?.closest("button, a, [role='button']")) return;
        e.preventDefault();
        void togglePlayTogether();
      } else if (e.key === "," || e.key === ".") {
        const v = videoRef.current;
        if (!v) return;
        e.preventDefault();
        v.pause();
        audioRef.current?.pause();
        setIsPlaying(false);
        const delta = e.key === "." ? 1 / 30 : -1 / 30;
        const nextT = Math.max(0, Math.min(activeDuration, v.currentTime + delta));
        v.currentTime = nextT;
        setVideoTimeSec(nextT);
        syncAudioToVideo(nextT, activeClip.detectedOffsetSec, false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeClip, activeDuration, togglePlayTogether]);

  if (!activeClip) return null;

  const currentMasterTime = activeClip.detectedOffsetSec + videoTimeSec;
  const unresolvedCount = clips.filter((c) => c.needsManualSync).length;

  return (
    <div className="space-y-4 border border-amber-400/45 bg-card/85 p-4 shadow-lg">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border/60 pb-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <IconWaveSine className="size-4 text-violet-300" />
            <h3 className="text-sm font-bold text-foreground">
              Pre-Edit Clip Sync — {track.title}
            </h3>
            {unresolvedCount > 0 ? (
              <Badge
                variant="outline"
                className="border-amber-400/50 bg-amber-500/15 text-[0.68rem] text-amber-200"
              >
                <IconAlertTriangle className="mr-1 size-3" />
                {unresolvedCount} angle{unresolvedCount > 1 ? "s" : ""} need sync
              </Badge>
            ) : (
              <Badge
                variant="outline"
                className="border-emerald-400/45 bg-emerald-500/15 text-[0.68rem] text-emerald-200"
              >
                <IconCheck className="mr-1 size-3" />
                All {clips.length} angle{clips.length > 1 ? "s" : ""} locked
              </Badge>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            {unresolvedCount > 0
              ? "At least one angle had low/quiet music audio so acoustic auto-sync couldn't lock. Align it to the master track below before starting the edit so every angle cuts together."
              : "Verify each angle's sync against the master track before queuing the edit."}
          </p>
        </div>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          disabled={isSubmitting}
          onClick={onCancel}
          aria-label="Cancel pre-edit sync"
        >
          <IconX className="size-4" />
        </Button>
      </div>

      {/* Angle selector pills */}
      <div className="flex flex-wrap items-center gap-2">
        {clips.map((c, idx) => {
          const isSelected = idx === safeIdx;
          const pct = Math.round(c.syncConfidence * 100);
          const statusText = c.needsManualSync
            ? `Low audio (${Math.round(c.audioRmsDb)} dB)`
            : c.method === "manual"
              ? `Manual @ ${formatSecPrecise(c.detectedOffsetSec)}`
              : `Auto @ ${formatSecPrecise(c.detectedOffsetSec)} (${pct}%)`;
          return (
            <button
              key={c.storageKey}
              type="button"
              onClick={() => setActiveIdx(idx)}
              className={cn(
                "inline-flex min-h-9 cursor-pointer items-center gap-2 border px-3 py-1.5 text-xs transition-colors",
                isSelected
                  ? "border-violet-400 bg-primary/25 text-foreground"
                  : c.needsManualSync
                    ? "border-amber-400/50 bg-amber-500/10 text-amber-100 hover:bg-amber-500/20"
                    : "border-border/75 bg-background/60 text-muted-foreground hover:text-foreground",
              )}
            >
              <span className="font-bold">Angle {idx + 1}</span>
              <span className="max-w-[110px] truncate opacity-80">{c.fileName}</span>
              <span
                className={cn(
                  "px-1.5 py-0.5 font-mono text-[0.65rem]",
                  c.needsManualSync
                    ? "bg-amber-500/25 text-amber-200"
                    : "bg-emerald-500/20 text-emerald-200",
                )}
              >
                {statusText}
              </span>
            </button>
          );
        })}
      </div>

      {/* Overlap warning if 2+ angles do not overlap */}
      {multiOverlapInfo && !multiOverlapInfo.hasGoodOverlap ? (
        <div className="flex items-center gap-2 border border-amber-400/45 bg-amber-500/10 px-3 py-2 text-xs text-amber-100">
          <IconAlertTriangle className="size-4 shrink-0 text-amber-300" />
          <span>
            Your angles currently overlap by only{" "}
            <strong>{multiOverlapInfo.overlapSec.toFixed(1)}s</strong> on the track. Align them to
            the same section so the mashup cuts smoothly between every angle.
          </span>
        </div>
      ) : null}

      {/* Main Dual-Playback Sync Workspace */}
      <div className="grid gap-4 lg:grid-cols-[220px_1fr]">
        {/* Left: Video Player */}
        <div className="space-y-2">
          <div className="relative aspect-[9/16] w-full overflow-hidden border border-border/80 bg-black">
            <video
              key={`${activeClip.storageKey}:${fallbackToRemoteByKey[activeClip.storageKey] ? "remote" : "local"}`}
              ref={videoRef}
              src={
                activeClip.localPreviewUrl && !fallbackToRemoteByKey[activeClip.storageKey]
                  ? activeClip.localPreviewUrl
                  : resolveClientMediaUrl(activeClip.storageKey)
              }
              playsInline
              muted={muteClipAudio}
              preload="auto"
              onError={() => {
                if (activeClip.localPreviewUrl && !fallbackToRemoteByKey[activeClip.storageKey]) {
                  setFallbackToRemoteByKey((prev) => ({ ...prev, [activeClip.storageKey]: true }));
                }
              }}
              onLoadedMetadata={(e) => {
                const dur = e.currentTarget.duration;
                if (Number.isFinite(dur) && dur > 0) {
                  setMeasuredDurationSec(dur);
                }
              }}
              onTimeUpdate={(e) => {
                const t = e.currentTarget.currentTime;
                setVideoTimeSec(t);
                if (isPlaying) {
                  syncAudioToVideo(t, activeClip.detectedOffsetSec, true);
                }
              }}
              onEnded={() => {
                audioRef.current?.pause();
                setIsPlaying(false);
              }}
              className="size-full object-cover"
            />
            <div className="pointer-events-none absolute right-2 bottom-2 left-2 flex items-center justify-between bg-black/75 px-2 py-1 font-mono text-[0.66rem] text-white">
              <span>Vid {formatSecPrecise(videoTimeSec)}</span>
              <span className="text-violet-300">Track {formatSecPrecise(currentMasterTime)}</span>
            </div>
          </div>

          {trackAudioUrl ? (
            <audio ref={audioRef} src={trackAudioUrl} preload="auto" />
          ) : null}

          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="xs"
              className="flex-1"
              onClick={() => void togglePlayTogether()}
            >
              {isPlaying ? (
                <IconPlayerPause className="size-3.5" />
              ) : (
                <IconPlayerPlay className="size-3.5" />
              )}
              <span>{isPlaying ? "Pause Sync" : "Play Together"}</span>
            </Button>
            <Button
              type="button"
              size="icon-sm"
              variant="outline"
              onClick={() => setMuteClipAudio((prev) => !prev)}
              title={
                muteClipAudio
                  ? "Phone clip audio muted (hearing clean master only)"
                  : "Phone clip audio unmuted (hearing phone + master)"
              }
              aria-label={muteClipAudio ? "Unmute phone clip audio" : "Mute phone clip audio"}
            >
              {muteClipAudio ? (
                <IconVolumeOff className="size-3.5 text-muted-foreground" />
              ) : (
                <IconVolume className="size-3.5 text-violet-300" />
              )}
            </Button>
          </div>

          {/* Scrub video position */}
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[0.66rem] text-muted-foreground">
              <span>Scrub Video Frame</span>
              <span className="font-mono">
                {formatSecPrecise(videoTimeSec)} / {formatSecPrecise(activeDuration)}
              </span>
            </div>
            <input
              type="range"
              aria-label="Scrub video frame"
              min={0}
              max={Math.max(0.5, activeDuration)}
              step={0.05}
              value={Math.min(activeDuration, videoTimeSec)}
              onChange={(e) => {
                const nextT = Number(e.target.value);
                setVideoTimeSec(nextT);
                if (videoRef.current) videoRef.current.currentTime = nextT;
                syncAudioToVideo(nextT, activeClip.detectedOffsetSec);
              }}
              className="w-full accent-violet-400"
            />
          </div>
        </div>

        {/* Right: Sync Alignment Controls */}
        <div className="space-y-4">
          {/* 1. 2-Tap Visual Sync: Align Current Video Frame to a Drop */}
          <div className="space-y-2 border border-border/65 bg-background/55 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-semibold text-foreground">
                1. Fast Visual Sync — pause video on a drop hit, then click the Drop:
              </p>
              <span className="font-mono text-[0.68rem] text-violet-300">
                Video frame @ {formatSecPrecise(videoTimeSec)}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {snapTargets.map((d, dIdx) => (
                <Button
                  key={d.id || `snap-${dIdx}`}
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => updateActiveClipOffset(d.dropImpactSec - videoTimeSec)}
                  title={`Sets Angle ${safeIdx + 1} so video frame ${formatSecPrecise(videoTimeSec)} lands exactly on ${d.label} (${formatSecPrecise(d.dropImpactSec)})`}
                >
                  This frame = {d.label} ({formatSecPrecise(d.dropImpactSec)})
                </Button>
              ))}
              {clips.length > 1
                ? clips.map((other, oIdx) => {
                    if (oIdx === safeIdx || other.needsManualSync) return null;
                    return (
                      <Button
                        key={`copy-${other.storageKey}`}
                        type="button"
                        size="xs"
                        variant="secondary"
                        onClick={() => updateActiveClipOffset(other.detectedOffsetSec)}
                      >
                        <IconCopy className="size-3" />
                        <span>
                          Match Angle {oIdx + 1} ({formatSecPrecise(other.detectedOffsetSec)})
                        </span>
                      </Button>
                    );
                  })
                : null}
            </div>
          </div>

          {/* 2. Interactive Track Timeline showing ALL angles' coverage */}
          <div className="space-y-2 border border-border/65 bg-background/55 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-foreground">
                2. Track Timeline — click waveform to move Angle {safeIdx + 1} start
              </span>
              <span className="font-mono text-violet-300">
                Start: {formatSecPrecise(activeClip.detectedOffsetSec)} (
                {activeClip.detectedOffsetSec.toFixed(2)}s)
              </span>
            </div>

            <div
              role="button"
              tabIndex={0}
              aria-label="Click track waveform to position clip start time"
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                if (rect.width <= 0) return;
                const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                updateActiveClipOffset(ratio * totalTrackDur);
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft") {
                  e.preventDefault();
                  updateActiveClipOffset(activeClip.detectedOffsetSec - (e.shiftKey ? 1 : 0.1));
                } else if (e.key === "ArrowRight") {
                  e.preventDefault();
                  updateActiveClipOffset(activeClip.detectedOffsetSec + (e.shiftKey ? 1 : 0.1));
                }
              }}
              className="relative h-14 w-full cursor-crosshair overflow-hidden border border-border/75 bg-card/75 px-0.5 select-none"
            >
              <div className="flex h-full w-full items-end gap-[2px] py-1">
                {bars.map((amp, idx) => {
                  const barSec = ((idx + 0.5) / bars.length) * totalTrackDur;
                  const insideActive =
                    barSec >= activeClip.detectedOffsetSec &&
                    barSec <= activeClip.detectedOffsetSec + activeDuration;
                  return (
                    <div
                      key={idx}
                      aria-hidden="true"
                      style={{ height: `${Math.round(amp * 100)}%` }}
                      className={cn(
                        "flex-1",
                        insideActive ? "bg-violet-400" : "bg-muted-foreground/30",
                      )}
                    />
                  );
                })}
              </div>

              {/* Drop pins */}
              {structuralDrops.map((d, dIdx) => (
                <div
                  key={d.id || `pin-${dIdx}`}
                  aria-hidden="true"
                  style={{ left: `${(d.dropImpactSec / totalTrackDur) * 100}%` }}
                  className="pointer-events-none absolute inset-y-0 w-0.5 bg-fuchsia-400/80"
                />
              ))}

              {/* Coverage bars for every angle so overlap is instantly visible */}
              {clips.map((c, idx) => {
                const dur = c.durationSec && c.durationSec > 0 ? c.durationSec : 18;
                const visibleStart = Math.max(0, c.detectedOffsetSec);
                const visibleEnd = Math.min(totalTrackDur, c.detectedOffsetSec + dur);
                const visibleDur = Math.max(0, visibleEnd - visibleStart);
                const leftPct = Math.max(0, Math.min(100, (visibleStart / totalTrackDur) * 100));
                const widthPct = Math.max(
                  2,
                  Math.min(100 - leftPct, (visibleDur / totalTrackDur) * 100),
                );
                return (
                  <div
                    key={`span-${c.storageKey}`}
                    aria-hidden="true"
                    style={{
                      left: `${leftPct}%`,
                      width: `${widthPct}%`,
                      bottom: `${idx * 5 + 2}px`,
                    }}
                    className={cn(
                      "pointer-events-none absolute h-1",
                      idx === safeIdx
                        ? "bg-white"
                        : c.needsManualSync
                          ? "bg-amber-400/80"
                          : "bg-emerald-400/80",
                    )}
                  />
                );
              })}
            </div>
          </div>

          {/* 3. Fine Nudge Controls (BPM Beat-Grid + Milliseconds) */}
          <div className="space-y-2.5 border border-border/65 bg-background/55 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-semibold text-foreground">
                3. Fine-Nudge Sync Offset (while playing together until kicks line up)
              </p>
              <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                {effectiveBpm} BPM · 1 beat = {Math.round(beatSec * 1000)}ms · Space Play · ,/. Frame
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-mono text-[11px] text-violet-300">Beat Grid:</span>
              {(
                [
                  { label: "-1 Beat", delta: -beatSec },
                  { label: "-½ Beat", delta: -halfBeatSec },
                  { label: "+½ Beat", delta: halfBeatSec },
                  { label: "+1 Beat", delta: beatSec },
                ] as const
              ).map((step) => (
                <Button
                  key={step.label}
                  type="button"
                  size="xs"
                  variant="outline"
                  title={`${step.delta > 0 ? "+" : ""}${Math.round(step.delta * 1000)}ms at ${effectiveBpm} BPM`}
                  onClick={() => updateActiveClipOffset(activeClip.detectedOffsetSec + step.delta)}
                  className="border-primary/40 text-violet-200 hover:bg-primary/18"
                >
                  {step.label}
                </Button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {[-1, -0.25, -0.05, -0.02, 0.02, 0.05, 0.25, 1].map((delta) => (
                <Button
                  key={delta}
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => updateActiveClipOffset(activeClip.detectedOffsetSec + delta)}
                >
                  {delta > 0 ? `+${delta >= 1 ? `${delta}s` : `${Math.round(delta * 1000)}ms`}` : delta <= -1 ? `${delta}s` : `${Math.round(delta * 1000)}ms`}
                </Button>
              ))}
              <input
                type="number"
                aria-label={`Angle ${safeIdx + 1} sync offset seconds`}
                step={0.05}
                min={Math.floor(minOffsetSec)}
                max={totalTrackDur}
                value={Number(activeClip.detectedOffsetSec.toFixed(2))}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v)) updateActiveClipOffset(v);
                }}
                className="h-7 w-20 border border-border/80 bg-background px-2 font-mono text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
              />
              <span className="text-[0.68rem] text-muted-foreground">sec</span>
            </div>
          </div>
        </div>
      </div>

      {/* Footer Submit Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/60 pt-3">
        <span className="text-xs text-muted-foreground">
          {clips.length > 1
            ? `${clips.length} angles ready • ${outputModeLabel}`
            : `1 clip ready • ${outputModeLabel}`}
        </span>
        <div className="flex items-center gap-2">
          <Button type="button" size="sm" variant="ghost" disabled={isSubmitting} onClick={onCancel}>
            Cancel
          </Button>
          <Button type="button" size="sm" disabled={isSubmitting} onClick={onConfirm}>
            <IconRocket className="size-4" />
            <span>
              {isSubmitting
                ? "Queuing Edit..."
                : unresolvedCount > 0
                  ? `Start Edit Anyway (${clips.length} angle${clips.length > 1 ? "s" : ""})`
                  : `Start ${outputModeLabel} (${clips.length} angle${clips.length > 1 ? "s" : ""})`}
            </span>
          </Button>
        </div>
      </div>
    </div>
  );
}
