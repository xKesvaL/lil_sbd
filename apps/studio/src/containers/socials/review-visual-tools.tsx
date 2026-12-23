import {
  IconCamera,
  IconCheck,
  IconLoader2,
  IconMinus,
  IconPhoto,
  IconPlus,
  IconRefresh,
} from "@tabler/icons-react";
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@lilsbd/ui/components/button";
import { Input } from "@lilsbd/ui/components/input";
import type { CoverFrameCandidate, TrackAudioAnalysis } from "@lilsbd/db/schema";
import { cn } from "@lilsbd/ui/lib/utils";
import {
  extractPostCoverCandidatesServerFn,
  setPostCoverFrameServerFn,
} from "#/server/socials";

export type SafeZoneMode = "off" | "instagram_reels" | "tiktok" | "youtube_shorts";
export type SafeZonePlatform = SafeZoneMode;

function formatSec(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, "0")}`;
}

/**
 * Semi-transparent 9:16 platform safe-zone overlay rendered directly over the Review video player
 * so you can verify hook text and framing before approving.
 */
export function SafeZoneOverlay({
  mode,
  captionPreview,
  handlePreview,
}: {
  mode: SafeZoneMode;
  captionPreview?: string;
  handlePreview?: string;
}) {
  if (mode === "off") return null;

  const isIg = mode === "instagram_reels";
  const isTikTok = mode === "tiktok";
  const label = isIg ? "IG Reels" : isTikTok ? "TikTok" : "YT Shorts";
  const cleanHandle = handlePreview?.trim()
    ? handlePreview.trim().startsWith("@")
      ? handlePreview.trim()
      : `@${handlePreview.trim()}`
    : null;

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-10 overflow-hidden select-none"
    >
      {/* Top chrome bar safe-zone */}
      <div className="absolute inset-x-0 top-0 h-[12%] border-b border-dashed border-amber-400/55 bg-black/35">
        <span className="absolute top-1.5 left-2 rounded bg-black/75 px-1.5 py-0.5 text-[0.6rem] font-semibold uppercase tracking-wider text-amber-200">
          {label} Top UI
        </span>
      </div>

      {/* Right-hand engagement rail (Like / Comment / Share) */}
      <div
        className={cn(
          "absolute right-0 bottom-[18%] w-[16%] border-l border-t border-dashed border-rose-400/55 bg-rose-950/25",
          isTikTok ? "h-[46%]" : "h-[40%]",
        )}
      >
        <div className="flex h-full flex-col items-center justify-around py-3 opacity-65">
          <span className="size-4 rounded-full border border-white/60" />
          <span className="size-4 rounded-full border border-white/60" />
          <span className="size-4 rounded-full border border-white/60" />
        </div>
      </div>

      {/* Bottom caption / audio marquee safe-zone with live drafted copy preview */}
      <div
        className={cn(
          "absolute inset-x-0 bottom-0 flex flex-col justify-between border-t border-dashed border-rose-400/65 bg-gradient-to-t from-black/75 via-black/40 to-black/20 p-2",
          isTikTok ? "h-[24%]" : isIg ? "h-[22%]" : "h-[20%]",
        )}
      >
        <span className="w-fit rounded bg-black/75 px-1.5 py-0.5 text-[0.6rem] font-semibold uppercase tracking-wider text-rose-200">
          Captions &amp; Audio Bar
        </span>
        {cleanHandle || captionPreview?.trim() ? (
          <div className="max-w-[82%] space-y-0.5 pb-1 text-left">
            {cleanHandle ? (
              <p className="truncate text-[0.68rem] font-bold text-white drop-shadow">
                {cleanHandle}
              </p>
            ) : null}
            {captionPreview?.trim() ? (
              <p className="line-clamp-2 text-[0.64rem] leading-snug text-white/90 drop-shadow">
                {captionPreview.trim()}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* IG 1:1 Profile Grid Crop Lines */}
      {isIg ? (
        <div className="absolute inset-x-0 top-[21.875%] bottom-[21.875%] border-y border-violet-300/65">
          <span className="absolute top-1 right-2 rounded bg-violet-950/85 px-1.5 py-0.5 text-[0.58rem] font-semibold uppercase tracking-wider text-violet-200">
            1:1 Grid Crop
          </span>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Interactive track energy waveform scrubber for Quick Tweak:
 * click or drag to position the clip window, click drop markers to snap buildup lead-in,
 * and fine-nudge sync offset in ±50ms / ±100ms steps.
 */
export function WaveformTrimScrubber({
  analysis,
  startSec,
  durationSec,
  offsetSec,
  initialOffsetSec,
  onChangeStartSec,
  onChangeDurationSec,
  onChangeOffsetSec,
  onSnapDrop,
}: {
  analysis: TrackAudioAnalysis;
  startSec: number;
  durationSec: number;
  offsetSec: number | null;
  initialOffsetSec?: number | null;
  onChangeStartSec: (next: number) => void;
  onChangeDurationSec: (next: number) => void;
  onChangeOffsetSec: (next: number) => void;
  onSnapDrop: (dropStartSec: number) => void;
}) {
  const barTrackRef = useRef<HTMLDivElement | null>(null);
  const [dragMode, setDragMode] = useState<"move" | "resize_left" | "resize_right" | null>(null);
  const dragOriginRef = useRef<{ x: number; startSec: number; durationSec: number } | null>(null);

  const totalDur = Math.max(10, analysis.durationSec || 180);
  const clampedStart = Math.max(0, Math.min(totalDur - 4, Number.isFinite(startSec) ? startSec : 0));
  const clampedDur = Math.max(4, Math.min(45, Number.isFinite(durationSec) ? durationSec : 16));
  const clampedEnd = Math.min(totalDur, clampedStart + clampedDur);

  // Downsample energyEnvelope into 72 crisp bars
  const bars = useMemo(() => {
    const env = analysis.energyEnvelope?.length ? analysis.energyEnvelope : [0.35, 0.7, 0.9, 0.6];
    const targetCount = 72;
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
    return result.map((v) => Math.max(0.12, Math.min(1, v / maxVal)));
  }, [analysis.energyEnvelope]);

  const leftPct = (clampedStart / totalDur) * 100;
  const widthPct = Math.max(2, ((clampedEnd - clampedStart) / totalDur) * 100);

  const secFromClientX = (clientX: number): number => {
    const rect = barTrackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return clampedStart;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return ratio * totalDur;
  };

  const handlePointerDownTrack = (e: React.PointerEvent<HTMLDivElement>) => {
    const clickedSec = secFromClientX(e.clientX);
    const nextStart = Number(
      Math.max(0, Math.min(totalDur - clampedDur, clickedSec - clampedDur / 2)).toFixed(1),
    );
    onChangeStartSec(nextStart);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore in jsdom
    }
    setDragMode("move");
    dragOriginRef.current = { x: e.clientX, startSec: nextStart, durationSec: clampedDur };
  };

  const handleTrackKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const step = e.shiftKey ? 2 : 0.5;
      const delta = e.key === "ArrowLeft" ? -step : step;
      const nextStart = Math.max(0, Math.min(totalDur - clampedDur, clampedStart + delta));
      onChangeStartSec(Number(nextStart.toFixed(1)));
    }
  };

  const startDrag = (mode: "move" | "resize_left" | "resize_right", e: React.PointerEvent) => {
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDragMode(mode);
    dragOriginRef.current = { x: e.clientX, startSec: clampedStart, durationSec: clampedDur };
  };

  const handleDragMove = (e: React.PointerEvent) => {
    if (!dragMode || !dragOriginRef.current || !barTrackRef.current) return;
    const rect = barTrackRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const deltaSec = ((e.clientX - dragOriginRef.current.x) / rect.width) * totalDur;

    if (dragMode === "move") {
      const nextStart = Math.max(
        0,
        Math.min(totalDur - dragOriginRef.current.durationSec, dragOriginRef.current.startSec + deltaSec),
      );
      onChangeStartSec(Number(nextStart.toFixed(1)));
    } else if (dragMode === "resize_right") {
      const nextDur = Math.max(
        4,
        Math.min(45, totalDur - dragOriginRef.current.startSec, dragOriginRef.current.durationSec + deltaSec),
      );
      onChangeDurationSec(Math.round(nextDur));
    } else if (dragMode === "resize_left") {
      const origEnd = dragOriginRef.current.startSec + dragOriginRef.current.durationSec;
      const nextStart = Math.max(
        0,
        Math.min(origEnd - 4, Math.max(origEnd - 45, dragOriginRef.current.startSec + deltaSec)),
      );
      onChangeStartSec(Number(nextStart.toFixed(1)));
      onChangeDurationSec(Math.max(4, Math.min(45, Math.round(origEnd - nextStart))));
    }
  };

  const endDrag = () => {
    setDragMode(null);
    dragOriginRef.current = null;
  };

  const nudgeOffset = (deltaSec: number) => {
    const base = offsetSec !== null && Number.isFinite(offsetSec) ? offsetSec : clampedStart;
    onChangeOffsetSec(Number(Math.max(-3600, Math.min(3600, base + deltaSec)).toFixed(2)));
  };

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[0.68rem]">
        <span className="font-semibold text-foreground">
          Window:{" "}
          <span className="font-mono text-violet-300">
            {formatSec(clampedStart)} – {formatSec(clampedEnd)}
          </span>{" "}
          ({Math.round(clampedEnd - clampedStart)}s)
        </span>
        <span className="font-mono text-muted-foreground">Track: {formatSec(totalDur)}</span>
      </div>

      {/* Interactive Energy Waveform */}
      <div
        ref={barTrackRef}
        role="group"
        tabIndex={0}
        aria-label={`Waveform trim window ${formatSec(clampedStart)} to ${formatSec(clampedEnd)}. Use left and right arrow keys to nudge start time.`}
        onKeyDown={handleTrackKeyDown}
        onPointerDown={handlePointerDownTrack}
        onPointerMove={handleDragMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        className="relative h-16 w-full cursor-crosshair overflow-hidden border border-border/75 bg-card/75 px-0.5 select-none touch-none focus-visible:ring-2 focus-visible:ring-violet-400/70 focus-visible:outline-none"
        title="Click or drag to reposition the clip window (Arrow keys ±0.5s, Shift+Arrow ±2s)"
      >
        <div className="flex h-full w-full items-end gap-[2px] py-1">
          {bars.map((amp, idx) => {
            const barSec = ((idx + 0.5) / bars.length) * totalDur;
            const inside = barSec >= clampedStart && barSec <= clampedEnd;
            return (
              <div
                key={idx}
                aria-hidden="true"
                className={cn(
                  "flex-1 transition-colors",
                  inside ? "bg-violet-400" : "bg-muted-foreground/30",
                )}
                style={{ height: `${Math.round(amp * 100)}%` }}
              />
            );
          })}
        </div>

        {/* Drop & Kick-Switch Markers */}
        {(analysis.drops ?? []).map((drop, idx) => {
          const pct = Math.max(0, Math.min(100, (drop.dropImpactSec / totalDur) * 100));
          const isMainDrop = (drop.kind ?? "drop") === "drop";
          return (
            <button
              key={drop.id || idx}
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onSnapDrop(Math.max(0, Number((drop.dropImpactSec - 3.5).toFixed(1))));
              }}
              aria-label={`Snap to ${drop.label} (${formatSec(drop.dropImpactSec)})`}
              title={`Snap to ${drop.label} (${formatSec(drop.dropImpactSec)})`}
              style={{ left: `${pct}%` }}
              className="group absolute inset-y-0 z-20 -ml-2.5 flex w-5 cursor-pointer flex-col items-center focus-visible:ring-2 focus-visible:ring-violet-400/70 focus-visible:outline-none"
            >
              <span
                aria-hidden="true"
                className={cn(
                  "mt-0.5 size-2 shrink-0 rotate-45 border border-black/60",
                  isMainDrop ? "bg-amber-400" : "bg-fuchsia-400",
                )}
              />
              <span
                aria-hidden="true"
                className={cn(
                  "flex-1 w-0.5 transition-colors",
                  isMainDrop
                    ? "bg-amber-400/90 group-hover:bg-amber-300"
                    : "bg-fuchsia-400/80 group-hover:bg-fuchsia-300",
                )}
              />
            </button>
          );
        })}

        {/* Draggable Selection Window */}
        <div
          onPointerDown={(e) => startDrag("move", e)}
          style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
          className="absolute inset-y-0 z-10 cursor-grab border-x-2 border-violet-300 bg-primary/25 active:cursor-grabbing"
        >
          <div
            onPointerDown={(e) => startDrag("resize_left", e)}
            title="Drag left edge to trim start"
            className="absolute inset-y-0 -left-3 flex w-6 cursor-ew-resize items-center justify-center"
          >
            <span
              aria-hidden="true"
              className="h-6 w-1.5 border border-black/50 bg-violet-200 shadow-sm"
            />
          </div>
          <div
            onPointerDown={(e) => startDrag("resize_right", e)}
            title="Drag right edge to trim length"
            className="absolute inset-y-0 -right-3 flex w-6 cursor-ew-resize items-center justify-center"
          >
            <span
              aria-hidden="true"
              className="h-6 w-1.5 border border-black/50 bg-violet-200 shadow-sm"
            />
          </div>
        </div>
      </div>

      {/* Sync Offset Fine-Nudge Stepper */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-muted-foreground">Sync Nudge:</span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8 px-2 font-mono text-xs"
            onClick={() => nudgeOffset(-0.1)}
          >
            -100ms
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8 px-2 font-mono text-xs"
            onClick={() => nudgeOffset(-0.05)}
          >
            <IconMinus className="size-3" />
            50ms
          </Button>
          <span className="border border-border/65 bg-card/60 px-2.5 py-1 font-mono text-foreground">
            {offsetSec !== null && Number.isFinite(offsetSec) ? `${offsetSec.toFixed(2)}s` : "Auto"}
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8 px-2 font-mono text-xs"
            onClick={() => nudgeOffset(0.05)}
          >
            <IconPlus className="size-3" />
            50ms
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8 px-2 font-mono text-xs"
            onClick={() => nudgeOffset(0.1)}
          >
            +100ms
          </Button>
          {offsetSec !== null &&
          initialOffsetSec !== undefined &&
          initialOffsetSec !== null &&
          Math.abs(offsetSec - initialOffsetSec) > 0.005 ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-8 px-2 text-xs text-muted-foreground hover:text-foreground"
              onClick={() => onChangeOffsetSec(Number(initialOffsetSec.toFixed(2)))}
            >
              Reset
            </Button>
          ) : null}
        </div>

        <span className="text-xs text-muted-foreground">
          Gold = Drop · Pink = Kick Switch
        </span>
      </div>
    </div>
  );
}

/**
 * Cover Frame Picker & IG Reel Cover Upload panel:
 * pick from 5 auto-extracted sharp frames or capture the live playback frame,
 * with an optional IG 1:1 grid-safe cover title overlay.
 */
export function CoverFramePicker({
  postId,
  currentThumbnailUrl,
  currentCoverOffsetSec,
  initialCoverTitleText,
  candidates,
  getVideoCurrentTime,
  onRefresh,
}: {
  postId: string;
  currentThumbnailUrl?: string | null;
  currentCoverOffsetSec?: number;
  initialCoverTitleText?: string;
  candidates: CoverFrameCandidate[];
  getVideoCurrentTime: () => number | null;
  onRefresh: () => Promise<void>;
}) {
  const [coverTitle, setCoverTitle] = useState(initialCoverTitleText ?? "");
  const [isExtracting, setIsExtracting] = useState(false);
  const [savingOffset, setSavingOffset] = useState<number | null>(null);

  const handleExtractCandidates = async () => {
    setIsExtracting(true);
    try {
      await extractPostCoverCandidatesServerFn({ data: { postId } });
      await onRefresh();
      toast.success("Extracted 5 sharp cover frame candidates");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not extract cover frames");
    } finally {
      setIsExtracting(false);
    }
  };

  const applyCoverAtOffset = async (offsetSec: number) => {
    setSavingOffset(offsetSec);
    try {
      await setPostCoverFrameServerFn({
        data: {
          postId,
          offsetSec,
          titleText: coverTitle.trim() || undefined,
        },
      });
      await onRefresh();
      toast.success(
        coverTitle.trim()
          ? `Set IG/Shorts cover @ ${offsetSec.toFixed(1)}s with title`
          : `Set IG/Shorts cover @ ${offsetSec.toFixed(1)}s`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update cover frame");
    } finally {
      setSavingOffset(null);
    }
  };

  const handleCaptureCurrentFrame = () => {
    const t = getVideoCurrentTime();
    if (t === null || !Number.isFinite(t)) {
      toast.error("Play or scrub the video first to capture a specific frame.");
      return;
    }
    void applyCoverAtOffset(Number(t.toFixed(2)));
  };

  return (
    <div className="space-y-2.5 border-b border-border/55 pb-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="inline-flex items-center gap-1.5 text-[0.7rem] font-bold uppercase tracking-wider text-violet-300">
          <IconPhoto className="size-3.5" />
          <span>Cover Frame (Sent to Instagram Reels)</span>
        </p>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={savingOffset !== null}
            onClick={handleCaptureCurrentFrame}
            title="Capture the exact frame currently paused/playing in the video preview"
          >
            {savingOffset !== null ? (
              <IconLoader2 className="size-3 animate-spin" />
            ) : (
              <IconCamera className="size-3 text-violet-300" />
            )}
            <span>Use Current Frame</span>
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={isExtracting}
            onClick={() => void handleExtractCandidates()}
          >
            <IconRefresh className={cn("size-3", isExtracting && "animate-spin")} />
            <span>{candidates.length > 0 ? "Refresh 5" : "Extract 5 Frames"}</span>
          </Button>
        </div>
      </div>

      {/* Optional 1:1 Grid-Safe Cover Title */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <Input
            type="text"
            aria-label="Optional cover title text"
            value={coverTitle}
            onChange={(e) => setCoverTitle(e.target.value)}
            placeholder="Optional clean cover title (centered in IG 1:1 grid crop)..."
            className="h-8 min-w-44 flex-1 text-xs"
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={savingOffset !== null}
            onClick={() => void applyCoverAtOffset(currentCoverOffsetSec ?? 0)}
          >
            {savingOffset !== null ? <IconLoader2 className="size-3.5 animate-spin" /> : null}
            <span>
              {currentCoverOffsetSec !== undefined
                ? "Apply Title"
                : "Apply Title (0.0s)"}
            </span>
          </Button>
        </div>
        {currentCoverOffsetSec === undefined ? (
          <p className="text-xs text-muted-foreground">
            Pick a frame below, click Use Current Frame, or apply directly to 0.0s.
          </p>
        ) : null}

        {coverTitle.trim() && (currentThumbnailUrl || candidates[0]?.url) ? (
          <div className="flex items-center gap-3 border border-border/65 bg-card/45 p-2">
            <div className="relative aspect-9/16 w-16 shrink-0 overflow-hidden border border-border/80 bg-black">
              <img
                src={
                  candidates.find(
                    (c) =>
                      currentCoverOffsetSec !== undefined &&
                      Math.abs(currentCoverOffsetSec - c.offsetSec) < 0.15,
                  )?.url ||
                  currentThumbnailUrl ||
                  candidates[0]?.url
                }
                alt="1:1 Grid cover preview"
                className="size-full object-cover"
              />
              <div className="pointer-events-none absolute inset-x-0 top-[21.875%] bottom-[21.875%] flex items-center justify-center border-y border-violet-300/80 bg-black/35 px-1 text-center">
                <span className="line-clamp-3 text-[0.55rem] font-extrabold tracking-tight text-white uppercase drop-shadow-[0_1px_4px_rgba(0,0,0,0.95)]">
                  {coverTitle.trim()}
                </span>
              </div>
            </div>
            <div className="min-w-0 space-y-0.5 text-xs">
              <p className="font-semibold text-foreground">IG 1:1 Profile Grid Preview</p>
              <p className="text-muted-foreground">
                Title sits centered inside the violet 1:1 crop guide so it stays legible on your
                Instagram grid.
              </p>
            </div>
          </div>
        ) : null}
      </div>

      {candidates.length > 0 ? (
        <div className="grid grid-cols-5 gap-2">
          {candidates.map((cand, idx) => {
            const isSelected =
              currentCoverOffsetSec !== undefined &&
              Math.abs(currentCoverOffsetSec - cand.offsetSec) < 0.15;
            const isBusy = savingOffset === cand.offsetSec;
            return (
              <button
                key={`${cand.offsetSec}-${idx}`}
                type="button"
                disabled={savingOffset !== null}
                onClick={() => void applyCoverAtOffset(cand.offsetSec)}
                className={cn(
                  "group relative aspect-9/16 cursor-pointer overflow-hidden border bg-black transition-all disabled:opacity-60",
                  isSelected
                    ? "border-violet-400 ring-2 ring-violet-400/50"
                    : "border-border/70 hover:border-violet-400/70",
                )}
                title={`Select frame at ${cand.offsetSec.toFixed(1)}s`}
              >
                <img
                  src={cand.url}
                  alt={`Cover frame ${idx + 1}`}
                  className="h-full w-full object-cover"
                />
                <span className="absolute right-1 bottom-1 bg-black/80 px-1 py-0.5 font-mono text-[0.58rem] text-white">
                  {cand.offsetSec.toFixed(1)}s
                </span>
                {isSelected ? (
                  <span className="absolute top-1 left-1 flex size-4 items-center justify-center bg-primary text-primary-foreground">
                    <IconCheck className="size-3" />
                  </span>
                ) : null}
                {isBusy ? (
                  <span className="absolute inset-0 flex items-center justify-center bg-black/60">
                    <IconLoader2 className="size-4 animate-spin text-violet-300" />
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      ) : (
        <div className="flex items-center justify-between gap-2 border border-dashed border-border/65 bg-card/35 px-3 py-2 text-[0.7rem] text-muted-foreground">
          <span>
            {currentThumbnailUrl
              ? "Click Extract 5 Frames to choose a different sharp cover frame, or scrub the video and click Use Current Frame."
              : "No cover frame candidates extracted yet."}
          </span>
        </div>
      )}
    </div>
  );
}
