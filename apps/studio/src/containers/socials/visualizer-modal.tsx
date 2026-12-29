import {
  IconDisc,
  IconLoader2,
  IconMusic,
  IconSparkles,
  IconWaveSine,
} from "@tabler/icons-react";
import { useEffect, useId, useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@lilsbd/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@lilsbd/ui/components/dialog";
import { Input } from "@lilsbd/ui/components/input";
import { Label } from "@lilsbd/ui/components/label";
import type {
  ArtistCatalogItemRecord,
  EditPreset,
  VisualizerTemplate,
} from "@lilsbd/db/schema";
import { cn } from "@lilsbd/ui/lib/utils";
import { createVisualizerPostServerFn } from "#/server/socials";
import { formatDurationSec } from "./social-constants";
import { StudioSelect, StudioStamp } from "./studio-ui";

interface VisualizerModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  catalog: ArtistCatalogItemRecord[];
  initialTrackId?: string | null;
  initialStartSec?: number | null;
  initialHookText?: string | null;
  existingPostId?: string | null;
  defaultPreset?: EditPreset;
  onCreated: () => Promise<void>;
}

const TEMPLATE_OPTIONS: Array<{
  id: VisualizerTemplate;
  label: string;
  desc: string;
}> = [
  {
    id: "pulse_cover",
    label: "Pulse Cover",
    desc: "Blurred cover backdrop, crisp artwork frame, drop flash & live violet spectrum.",
  },
  {
    id: "vinyl_spin",
    label: "Vinyl Spin",
    desc: "Rotating circular cover disc synced to BPM with waveform & progress bar.",
  },
  {
    id: "kinetic_drop_card",
    label: "Pressing Sheet Card",
    desc: "Editorial matte darkroom layout, hairline rules, bold title & wide waveform.",
  },
];

const formatSec = (sec: number) => formatDurationSec(sec);

export function VisualizerModal({
  open,
  onOpenChange,
  catalog,
  initialTrackId,
  initialStartSec,
  initialHookText,
  existingPostId,
  defaultPreset = "punchy",
  onCreated,
}: VisualizerModalProps) {
  const idPrefix = useId();
  const tracksWithAudio = useMemo(
    () => catalog.filter((t) => Boolean(t.masterAudioPath || t.audioPreviewUrl)),
    [catalog],
  );

  const [trackId, setTrackId] = useState<string>(
    initialTrackId || tracksWithAudio[0]?.id || "",
  );
  const [template, setTemplate] = useState<VisualizerTemplate>("pulse_cover");
  const [startSecStr, setStartSecStr] = useState<string>(
    initialStartSec !== null && initialStartSec !== undefined ? String(initialStartSec) : "",
  );
  const [durationSecStr, setDurationSecStr] = useState<string>("18");
  const [hookText, setHookText] = useState<string>(initialHookText ?? "");
  const [badgeText, setBadgeText] = useState<string>("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTrackId((prev) => {
      if (initialTrackId && tracksWithAudio.some((t) => t.id === initialTrackId)) {
        return initialTrackId;
      }
      if (prev && tracksWithAudio.some((t) => t.id === prev)) {
        return prev;
      }
      return tracksWithAudio[0]?.id ?? "";
    });
    setStartSecStr(
      initialStartSec !== null && initialStartSec !== undefined ? String(initialStartSec) : "",
    );
    setHookText(initialHookText ?? "");
  }, [open, initialTrackId, initialStartSec, initialHookText, tracksWithAudio]);

  const selectedTrack = tracksWithAudio.find((t) => t.id === trackId) ?? tracksWithAudio[0] ?? null;
  const drops = selectedTrack?.audioAnalysis?.drops ?? [];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTrack) {
      toast.error("Upload a track with master audio first.");
      return;
    }

    const parsedStart = startSecStr.trim() ? Number.parseFloat(startSecStr) : undefined;
    const parsedDur = durationSecStr.trim() ? Number.parseFloat(durationSecStr) : undefined;

    setIsSubmitting(true);
    try {
      await createVisualizerPostServerFn({
        data: {
          catalogItemId: selectedTrack.id,
          ...(existingPostId ? { existingPostId } : {}),
          template,
          preset: defaultPreset,
          ...(hookText.trim() ? { hookOverlayText: hookText.trim() } : {}),
          ...(badgeText.trim() ? { badgeText: badgeText.trim() } : {}),
          ...(parsedStart !== undefined && Number.isFinite(parsedStart) && parsedStart >= 0
            ? { overrideMasterStartSec: parsedStart }
            : {}),
          ...(parsedDur !== undefined && Number.isFinite(parsedDur)
            ? { overrideDurationSec: Math.max(4, Math.min(35, parsedDur)) }
            : {}),
        },
      });
      toast.success(`Rendering 9:16 ${template.replace(/_/g, " ")} Audio Reel`, {
        description: "Your zero-footage vertical video will appear in Review Inbox shortly.",
      });
      await onCreated();
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not queue Audio Visualizer");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl border-border bg-card text-foreground">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <IconWaveSine className="size-4.5 text-violet-300" />
            <span>Generate Zero-Footage Audio Reel (9:16)</span>
          </DialogTitle>
          <DialogDescription className="text-xs">
            Turn any catalog track + cover art into a beat-reactive vertical video for Reels,
            TikTok, and YouTube Shorts — no filming required.
          </DialogDescription>
        </DialogHeader>

        {tracksWithAudio.length === 0 ? (
          <div className="rounded-[4px] border border-dashed border-border bg-well p-6 text-center text-xs text-muted-foreground">
            <IconMusic className="mx-auto mb-2 size-5 text-violet-300" />
            <p className="font-medium text-foreground">No tracks with master audio yet</p>
            <p className="mt-1">
              Upload a WAV or MP3 track in Music &amp; Releases → Track Catalog to generate
              audio-reactive Reels.
            </p>
          </div>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-track`} className="text-xs">
                Track
              </Label>
              <StudioSelect
                id={`${idPrefix}-track`}
                value={selectedTrack?.id ?? ""}
                onChange={(e) => {
                  setTrackId(e.target.value);
                  setStartSecStr("");
                }}
              >
                {tracksWithAudio.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title} ({Math.round(t.audioAnalysis?.bpm || t.bpm || 128)} BPM)
                  </option>
                ))}
              </StudioSelect>
            </div>

            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-foreground">Visual Style</span>
              <div className="grid gap-2 sm:grid-cols-3">
                {TEMPLATE_OPTIONS.map((opt) => {
                  const active = template === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setTemplate(opt.id)}
                      className={cn(
                        "cursor-pointer rounded-[4px] border p-2.5 text-left transition-colors",
                        active
                          ? "border-primary bg-primary/15 text-foreground"
                          : "border-border bg-well text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-xs font-semibold text-foreground">{opt.label}</span>
                        {opt.id === "vinyl_spin" ? (
                          <IconDisc className="size-3.5 text-violet-300" />
                        ) : (
                          <IconSparkles className="size-3.5 text-violet-300" />
                        )}
                      </div>
                      <p className="mt-1 text-[11px] leading-snug text-muted-foreground">
                        {opt.desc}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>

            {drops.length > 0 ? (
              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-muted-foreground">
                  Quick Drop Cue (Audio Brain)
                </span>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => setStartSecStr("")}
                    className={cn(
                      "cursor-pointer rounded-[3px] border px-2 py-1 font-mono text-[11px] transition-colors",
                      !startSecStr
                        ? "border-primary bg-primary/20 text-foreground"
                        : "border-border bg-well text-muted-foreground hover:text-foreground",
                    )}
                  >
                    Auto Best Drop
                  </button>
                  {drops.slice(0, 5).map((d, idx) => {
                    const lead = Math.max(0, Number((d.dropImpactSec - 3).toFixed(1)));
                    const active = startSecStr === String(lead);
                    return (
                      <button
                        key={d.id ?? idx}
                        type="button"
                        onClick={() => setStartSecStr(String(lead))}
                        className={cn(
                          "cursor-pointer rounded-[3px] border px-2 py-1 font-mono text-[11px] tabular-nums transition-colors",
                          active
                            ? "border-primary bg-primary/20 text-foreground"
                            : "border-border bg-well text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {d.label} · {formatSec(lead)}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor={`${idPrefix}-start`} className="text-xs">
                  Start Time (sec, optional)
                </Label>
                <Input
                  id={`${idPrefix}-start`}
                  type="number"
                  min={0}
                  step="0.5"
                  placeholder="Auto (buildup -> drop)"
                  value={startSecStr}
                  onChange={(e) => setStartSecStr(e.target.value)}
                  className="bg-well font-mono text-xs tabular-nums"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${idPrefix}-dur`} className="text-xs">
                  Clip Duration (4–35s)
                </Label>
                <Input
                  id={`${idPrefix}-dur`}
                  type="number"
                  min={4}
                  max={35}
                  step="1"
                  value={durationSecStr}
                  onChange={(e) => setDurationSecStr(e.target.value)}
                  className="bg-well font-mono text-xs tabular-nums"
                />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor={`${idPrefix}-hook`} className="text-xs">
                  Top Hook Overlay (optional)
                </Label>
                <Input
                  id={`${idPrefix}-hook`}
                  maxLength={90}
                  placeholder="e.g. Wait for the second drop"
                  value={hookText}
                  onChange={(e) => setHookText(e.target.value)}
                  className="bg-well text-xs"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${idPrefix}-badge`} className="text-xs">
                  Badge Pill (if no hook)
                </Label>
                <Input
                  id={`${idPrefix}-badge`}
                  maxLength={32}
                  placeholder="Auto from release phase"
                  value={badgeText}
                  onChange={(e) => setBadgeText(e.target.value)}
                  className="bg-well font-mono text-xs uppercase"
                />
              </div>
            </div>

            <DialogFooter className="border-t border-border pt-3">
              <div className="mr-auto hidden items-center gap-1.5 sm:flex">
                <StudioStamp tone="neutral">1080×1920</StudioStamp>
                <StudioStamp tone="neutral">30 FPS</StudioStamp>
              </div>
              <Button
                type="button"
                variant="outline"
                disabled={isSubmitting}
                onClick={() => onOpenChange(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={isSubmitting}>
                {isSubmitting ? <IconLoader2 className="size-3.5 animate-spin" /> : null}
                <span>Render Audio Reel</span>
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
