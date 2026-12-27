import {
  IconChevronDown,
  IconChevronUp,
  IconDisc,
  IconEdit,
  IconLoader2,
  IconLock,
  IconLockOpen,
  IconPhotoSpark,
  IconPin,
  IconPlayerPause,
  IconPlayerPlay,
  IconPlayerSkipBack,
  IconPlayerSkipForward,
  IconPlayerStop,
  IconPlus,
  IconRefresh,
  IconRewindBackward5,
  IconRewindForward5,
  IconRocket,
  IconSearch,
  IconTrash,
  IconUpload,
  IconVolume,
  IconVolumeOff,
  IconWaveSine,
  IconX,
} from "@tabler/icons-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@lilsbd/ui/components/badge";
import { Button } from "@lilsbd/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@lilsbd/ui/components/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@lilsbd/ui/components/dialog";
import { Switch } from "@lilsbd/ui/components/switch";
import { resolvePublicAssetUrl } from "@lilsbd/catalog/urls";
import type {
  ArtistCatalogItemRecord,
  ArtistProfileRecord,
  BackgroundJobRecord,
  CatalogItemType,
  TrackAudioAnalysis,
  TrackDropSection,
  TrackSectionKind,
} from "@lilsbd/db/schema";
import { cn } from "@lilsbd/ui/lib/utils";
import { uploadMediaWithOptimization } from "#/lib/chunked-uploader";
import {
  analyzeAllCatalogTracksServerFn,
  analyzeCatalogTrackServerFn,
  deleteCatalogItemServerFn,
  syncLilSbdCatalogServerFn,
  updateTrackAudioMetadataServerFn,
  upsertCatalogItemServerFn,
} from "#/server/socials";
import { ConfirmActionDialog, StudioSelect, useRegisterStudioDirty } from "./studio-ui";
import { captureStudioError, trackStudioEvent } from "#/lib/posthog";

export type TrackCatalogFilter = "all" | "needs_v3" | "missing_audio" | "bpm_locked";
type ManualMarkerKind = Exclude<TrackSectionKind, "pre_drop">;

const MARKER_KIND_META: Record<
  TrackSectionKind,
  { label: string; shortLabel: string; dotClass: string; pillIdle: string; pillActive: string }
> = {
  drop: {
    label: "Drop",
    shortLabel: "Drop",
    dotClass: "bg-violet-400",
    pillIdle: "border-violet-400/40 bg-primary/15 text-violet-100 hover:bg-primary/28",
    pillActive: "border-violet-400 bg-primary/50 text-white",
  },
  kick_switch: {
    label: "Kick Switch",
    shortLabel: "Kick Switch",
    dotClass: "bg-amber-400",
    pillIdle: "border-amber-400/45 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25",
    pillActive: "border-amber-400 bg-amber-500/35 text-white",
  },
  kickroll: {
    label: "Kickroll",
    shortLabel: "Kickroll",
    dotClass: "bg-cyan-400",
    pillIdle: "border-cyan-400/45 bg-cyan-500/15 text-cyan-200 hover:bg-cyan-500/25",
    pillActive: "border-cyan-400 bg-cyan-500/35 text-white",
  },
  highlight: {
    label: "Highlight",
    shortLabel: "Highlight",
    dotClass: "bg-fuchsia-400",
    pillIdle: "border-fuchsia-500/45 bg-fuchsia-500/12 text-fuchsia-200 hover:bg-fuchsia-500/25",
    pillActive: "border-fuchsia-400 bg-fuchsia-500/35 text-white",
  },
  pre_drop: {
    label: "Pre-drop / Verse",
    shortLabel: "Pre-drop",
    dotClass: "bg-slate-400/75",
    pillIdle: "border-border/70 bg-muted/30 text-muted-foreground hover:bg-muted/55 hover:text-foreground",
    pillActive: "border-slate-300/70 bg-slate-500/30 text-white",
  },
};

const WAVEFORM_BARS = 72;

export function formatSec(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, "0")}`;
}

function parseTimestampSec(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.includes(":")) {
    const parts = trimmed.split(":").map((p) => Number(p.trim()));
    if (parts.length === 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
      return Math.max(0, parts[0]! * 60 + parts[1]!);
    }
    return null;
  }
  const n = Number(trimmed);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function resolveAuditionAudioUrl(item: ArtistCatalogItemRecord): string | null {
  if (item.audioPreviewUrl?.trim()) return resolvePublicAssetUrl(item.audioPreviewUrl.trim());
  const master = item.masterAudioPath?.trim();
  if (!master) return null;
  if (master.startsWith("/") || master.startsWith("http://") || master.startsWith("https://")) {
    return resolvePublicAssetUrl(master);
  }
  return `/api/socials/media/${master}`;
}

export function isTrackFreeBootleg(track: ArtistCatalogItemRecord): boolean {
  if (track.isFreeDownload) return true;
  const links = track.streamingLinks ?? {};
  return !links.spotify && !links.appleMusic && Boolean(links.soundcloud || links.youtube);
}

export function validateOptionalHttpsUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return "Must start with https://";
    }
    return null;
  } catch {
    return "Enter a valid URL starting with https://";
  }
}

export function parseCollaboratorHandles(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[,\s]+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => (s.startsWith("@") ? s : `@${s}`)),
    ),
  );
}

function downsampleEnvelope(envelope: number[], targetBars = WAVEFORM_BARS): number[] {
  if (envelope.length === 0) return Array.from({ length: targetBars }, () => 0.15);
  if (envelope.length <= targetBars) return envelope;
  const out: number[] = [];
  const step = envelope.length / targetBars;
  for (let i = 0; i < targetBars; i++) {
    const start = Math.floor(i * step);
    const end = Math.max(start + 1, Math.floor((i + 1) * step));
    let peak = 0;
    for (let j = start; j < end && j < envelope.length; j++) {
      if (envelope[j]! > peak) peak = envelope[j]!;
    }
    out.push(peak);
  }
  return out;
}

interface TrackWaveformScrubberProps {
  item: ArtistCatalogItemRecord;
  analysis: TrackAudioAnalysis;
  isAuditioningThis: boolean;
  playheadSec: number;
  onSeek: (sec: number) => void;
}

function TrackWaveformScrubber({
  item,
  analysis,
  isAuditioningThis,
  playheadSec,
  onSeek,
}: TrackWaveformScrubberProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const [hoverPos, setHoverPos] = useState<{ pct: number; sec: number } | null>(null);
  const bars = useMemo(
    () => downsampleEnvelope(analysis.energyEnvelope, WAVEFORM_BARS),
    [analysis.energyEnvelope],
  );
  const duration = Math.max(1, analysis.durationSec);
  const currentSec = isAuditioningThis ? Math.min(duration, Math.max(0, playheadSec)) : 0;
  const playheadPct = Math.max(0, Math.min(100, (currentSec / duration) * 100));

  const clientXToPos = (clientX: number) => {
    const el = trackRef.current;
    if (!el) return { pct: 0, sec: 0 };
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    return {
      pct: ratio * 100,
      sec: Number((ratio * duration).toFixed(2)),
    };
  };

  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={0}
      aria-label={`Audition waveform for ${item.title}`}
      aria-valuemin={0}
      aria-valuemax={Math.round(duration)}
      aria-valuenow={Math.round(currentSec)}
      aria-valuetext={`${formatSec(currentSec)} of ${formatSec(duration)}`}
      onPointerDown={(e) => {
        draggingRef.current = true;
        e.currentTarget.setPointerCapture?.(e.pointerId);
        const pos = clientXToPos(e.clientX);
        setHoverPos(pos);
        onSeek(pos.sec);
      }}
      onPointerMove={(e) => {
        const pos = clientXToPos(e.clientX);
        setHoverPos(pos);
        if (!draggingRef.current) return;
        onSeek(pos.sec);
      }}
      onPointerLeave={() => {
        if (!draggingRef.current) setHoverPos(null);
      }}
      onPointerUp={() => {
        draggingRef.current = false;
      }}
      onPointerCancel={() => {
        draggingRef.current = false;
        setHoverPos(null);
      }}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 5 : 1;
        if (e.key === "ArrowRight") {
          e.preventDefault();
          onSeek(Math.min(duration, currentSec + step));
        } else if (e.key === "ArrowLeft") {
          e.preventDefault();
          onSeek(Math.max(0, currentSec - step));
        } else if (e.key === "Home") {
          e.preventDefault();
          onSeek(0);
        } else if (e.key === "End") {
          e.preventDefault();
          onSeek(Math.max(0, duration - 1));
        }
      }}
      className="group relative flex h-16 w-full cursor-pointer touch-none items-center gap-[1.5px] overflow-hidden rounded-lg border border-border/70 bg-background/75 px-2 py-2 select-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
    >
      {/* Subtle DAW center axis */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-white/8"
      />

      {/* Mirrored DAW waveform bars with played/unplayed purple split */}
      {bars.map((amp, idx) => {
        const barPct = ((idx + 0.5) / Math.max(1, bars.length)) * 100;
        const barTime = (idx / Math.max(1, bars.length)) * duration;
        const stepSec = duration / Math.max(1, bars.length);
        const isPlayed = isAuditioningThis && barPct <= playheadPct;
        const matchedMarker = analysis.drops.find(
          (d) => Math.abs(barTime - d.dropImpactSec) <= Math.max(1.0, stepSec),
        );
        const inDrop = analysis.drops.some(
          (d) =>
            (d.kind ?? "drop") === "drop" &&
            barTime >= d.dropImpactSec &&
            barTime <= d.endSec,
        );
        const inPreDrop = (analysis.preDrops ?? []).some(
          (p) => barTime >= p.dropImpactSec && barTime <= p.endSec,
        );
        const barColor = isPlayed
          ? "bg-primary shadow-[0_0_6px_rgba(167,139,250,0.45)]"
          : matchedMarker
            ? MARKER_KIND_META[matchedMarker.kind ?? "drop"].dotClass
            : inDrop
              ? "bg-violet-400/70"
              : inPreDrop
                ? "bg-slate-400/40"
                : "bg-muted-foreground/30";
        const heightPct = Math.max(14, Math.min(96, Math.round(amp * 94)));
        return (
          <span
            key={idx}
            aria-hidden="true"
            style={{ height: `${heightPct}%` }}
            className={cn("pointer-events-none flex-1 rounded-full transition-colors", barColor)}
          />
        );
      })}

      {/* Pre-drop / Verse subtle ticks */}
      {(analysis.preDrops ?? []).map((p, i) => {
        const pct = Math.max(0, Math.min(100, (p.dropImpactSec / duration) * 100));
        return (
          <span
            key={p.id || `pre-${i}`}
            aria-hidden="true"
            style={{ left: `${pct}%` }}
            className="pointer-events-none absolute top-0 h-2 w-0.5 -translate-x-1/2 bg-slate-400/60"
          />
        );
      })}

      {/* Labeled Drop & Section Flag Pins */}
      {analysis.drops.map((d, i) => {
        const pct = Math.max(2, Math.min(98, (d.dropImpactSec / duration) * 100));
        const kind = d.kind ?? "drop";
        return (
          <span
            key={d.id || `${kind}-${i}`}
            aria-hidden="true"
            style={{ left: `${pct}%` }}
            className="pointer-events-none absolute inset-y-0 flex -translate-x-1/2 flex-col items-center"
          >
            <span
              className={cn(
                "h-2 w-2 rounded-b-xs shadow-sm",
                MARKER_KIND_META[kind].dotClass,
              )}
            />
            <span className="w-px flex-1 bg-white/12" />
          </span>
        );
      })}

      {/* Hover cursor + floating timestamp tooltip */}
      {hoverPos ? (
        <>
          <span
            aria-hidden="true"
            style={{ left: `${hoverPos.pct}%` }}
            className="pointer-events-none absolute inset-y-0 w-px bg-violet-300/60"
          />
          <span
            aria-hidden="true"
            style={{
              left: `${Math.max(8, Math.min(92, hoverPos.pct))}%`,
            }}
            className="pointer-events-none absolute top-1 -translate-x-1/2 rounded bg-popover/95 px-1.5 py-0.5 font-mono text-[0.65rem] font-medium text-foreground shadow-md ring-1 ring-border/80"
          >
            {formatSec(hoverPos.sec)}
          </span>
        </>
      ) : null}

      {/* Live playhead indicator */}
      {isAuditioningThis ? (
        <span
          aria-hidden="true"
          style={{ left: `${playheadPct}%` }}
          className="pointer-events-none absolute inset-y-0 w-0.5 bg-white shadow-[0_0_10px_rgba(255,255,255,0.9)]"
        />
      ) : null}
    </div>
  );
}

// ============================================================================
// Unified Add / Edit Track & Release Modal (REC-01, REC-51)
// ============================================================================

export interface UnifiedTrackEditorModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingItem: ArtistCatalogItemRecord | null;
  profile: ArtistProfileRecord;
  defaultExpandLinks?: boolean;
  onSaved: () => Promise<void>;
}

export function UnifiedTrackEditorModal({
  open,
  onOpenChange,
  editingItem,
  profile,
  defaultExpandLinks = false,
  onSaved,
}: UnifiedTrackEditorModalProps) {
  const idPrefix = useId();
  const masterInputRef = useRef<HTMLInputElement | null>(null);

  const [itemType, setItemType] = useState<CatalogItemType>("track");
  const [itemTitle, setItemTitle] = useState("");
  const [itemAlbum, setItemAlbum] = useState("");
  const [itemReleaseDate, setItemReleaseDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [itemBpm, setItemBpm] = useState("200");
  const [itemArtwork, setItemArtwork] = useState("");
  const [itemMasterAudioPath, setItemMasterAudioPath] = useState("");
  const [itemAudioPreviewUrl, setItemAudioPreviewUrl] = useState("");
  const [itemArtistsText, setItemArtistsText] = useState("");
  const [itemHandlesText, setItemHandlesText] = useState("");
  const [itemIsFreeDownload, setItemIsFreeDownload] = useState(false);

  // Streaming & Smart Links (collapsible)
  const [linksExpanded, setLinksExpanded] = useState(defaultExpandLinks);
  const [itemPreSaveUrl, setItemPreSaveUrl] = useState("");
  const [itemSpotify, setItemSpotify] = useState("");
  const [itemSoundcloud, setItemSoundcloud] = useState("");
  const [itemYoutubeMusic, setItemYoutubeMusic] = useState("");
  const [itemAppleMusic, setItemAppleMusic] = useState("");
  const [itemYoutube, setItemYoutube] = useState("");
  const [urlErrors, setUrlErrors] = useState<Record<string, string>>({});

  const [isDraggingAudio, setIsDraggingAudio] = useState(false);
  const [isUploadingMaster, setIsUploadingMaster] = useState(false);
  const [masterUploadPct, setMasterUploadPct] = useState<number | null>(null);
  const [isSavingTrack, setIsSavingTrack] = useState(false);
  const [isDirty, setIsDirty] = useState(false);

  useEffect(() => {
    if (!open) {
      setIsDirty(false);
      setUrlErrors({});
      return;
    }
    if (editingItem) {
      setItemType(editingItem.type as CatalogItemType);
      setItemTitle(editingItem.title);
      setItemAlbum(editingItem.albumOrChapter ?? "");
      setItemReleaseDate(new Date(editingItem.releaseDate).toISOString().slice(0, 10));
      setItemBpm(String(editingItem.bpm ?? 200));
      setItemArtwork(editingItem.artworkUrl ?? "");
      setItemMasterAudioPath(editingItem.masterAudioPath ?? "");
      setItemAudioPreviewUrl(editingItem.audioPreviewUrl ?? "");
      setItemArtistsText(
        (editingItem.artists?.length ? editingItem.artists : [profile.stageName || "LIL SBD"]).join(
          ", ",
        ),
      );
      setItemHandlesText((editingItem.collaboratorHandles ?? []).join(", "));
      setItemIsFreeDownload(isTrackFreeBootleg(editingItem));
      setItemPreSaveUrl(editingItem.streamingLinks?.preSaveUrl ?? "");
      setItemSpotify(editingItem.streamingLinks?.spotify ?? "");
      setItemSoundcloud(editingItem.streamingLinks?.soundcloud ?? "");
      setItemYoutubeMusic(editingItem.streamingLinks?.youtubeMusic ?? "");
      setItemAppleMusic(editingItem.streamingLinks?.appleMusic ?? "");
      setItemYoutube(editingItem.streamingLinks?.youtube ?? "");
      setLinksExpanded(defaultExpandLinks);
    } else {
      setItemType("track");
      setItemTitle("");
      setItemAlbum("");
      setItemReleaseDate(new Date().toISOString().slice(0, 10));
      setItemBpm("200");
      setItemArtwork("");
      setItemMasterAudioPath("");
      setItemAudioPreviewUrl("");
      setItemArtistsText(profile.stageName || "LIL SBD");
      setItemHandlesText("");
      setItemIsFreeDownload(false);
      setItemPreSaveUrl("");
      setItemSpotify("");
      setItemSoundcloud("");
      setItemYoutubeMusic("");
      setItemAppleMusic("");
      setItemYoutube("");
      setLinksExpanded(defaultExpandLinks);
    }
    setIsDirty(false);
    setUrlErrors({});
  }, [open, editingItem, defaultExpandLinks, profile.stageName]);

  useRegisterStudioDirty("track-editor-modal", open && isDirty, "Track Editor");

  const parsedHandles = useMemo(() => parseCollaboratorHandles(itemHandlesText), [itemHandlesText]);

  const handleMasterAudioUpload = async (file: File) => {
    setIsUploadingMaster(true);
    setMasterUploadPct(0);
    try {
      const json = await uploadMediaWithOptimization<{
        masterAudioPath: string;
        audioPreviewUrl?: string;
      }>({
        file,
        purpose: "master",
        onProgress: (ev) => {
          setMasterUploadPct(ev.stagePct);
        },
      });
      if (!json?.masterAudioPath) {
        throw new Error("Audio upload failed");
      }
      setItemMasterAudioPath(json.masterAudioPath);
      if (json.audioPreviewUrl) setItemAudioPreviewUrl(json.audioPreviewUrl);
      if (!itemTitle.trim()) {
        setItemTitle(file.name.replace(/\.[^/.]+$/, "").toUpperCase());
      }
      setIsDirty(true);
      toast.success(`Uploaded master "${file.name}"`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not upload master audio");
    } finally {
      setIsUploadingMaster(false);
      setMasterUploadPct(null);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!itemTitle.trim()) {
      toast.error("Enter a track title.");
      return;
    }

    const nextUrlErrors: Record<string, string> = {};
    const urlChecks: Array<[string, string]> = [
      ["preSaveUrl", itemPreSaveUrl],
      ["spotify", itemSpotify],
      ["soundcloud", itemSoundcloud],
      ["youtubeMusic", itemYoutubeMusic],
      ["appleMusic", itemAppleMusic],
      ["youtube", itemYoutube],
    ];
    for (const [key, val] of urlChecks) {
      const err = validateOptionalHttpsUrl(val);
      if (err) nextUrlErrors[key] = err;
    }
    if (Object.keys(nextUrlErrors).length > 0) {
      setUrlErrors(nextUrlErrors);
      setLinksExpanded(true);
      toast.error("Fix invalid streaming URLs before saving.");
      return;
    }

    setUrlErrors({});
    setIsSavingTrack(true);
    try {
      const artists = itemArtistsText
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const didChangeAudio =
        Boolean(itemMasterAudioPath.trim()) &&
        itemMasterAudioPath.trim() !== (editingItem?.masterAudioPath ?? "");
      await upsertCatalogItemServerFn({
        data: {
          id: editingItem?.id,
          type: itemType,
          title: itemTitle.trim(),
          albumOrChapter: itemAlbum.trim() || undefined,
          releaseDate: itemReleaseDate,
          bpm: Math.max(60, Math.min(350, Number(itemBpm) || 200)),
          keySignature: editingItem?.keySignature ?? "F Minor",
          genreTag: editingItem?.genreTag ?? profile.genre,
          artworkUrl: itemArtwork.trim() || undefined,
          audioPreviewUrl: itemAudioPreviewUrl.trim() || undefined,
          masterAudioPath: itemMasterAudioPath.trim() || undefined,
          artists: artists.length > 0 ? artists : [profile.stageName || "LIL SBD"],
          collaboratorHandles: parsedHandles,
          isFreeDownload: itemIsFreeDownload,
          streamingLinks: {
            preSaveUrl: itemPreSaveUrl.trim() || undefined,
            spotify: itemSpotify.trim() || undefined,
            soundcloud: itemSoundcloud.trim() || undefined,
            youtubeMusic: itemYoutubeMusic.trim() || undefined,
            appleMusic: itemAppleMusic.trim() || undefined,
            youtube: itemYoutube.trim() || undefined,
          },
        },
      });
      await onSaved();
      setIsDirty(false);
      toast.success(
        editingItem
          ? `Updated "${itemTitle.trim()}"${didChangeAudio ? " — audio analysis queued" : ""}`
          : `Added "${itemTitle.trim()}"${didChangeAudio ? " — audio analysis queued" : ""}`,
      );
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save track");
    } finally {
      setIsSavingTrack(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="border border-border/80 bg-popover/98 sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="text-base font-bold">
            {editingItem ? `Edit "${editingItem.title}"` : "Add Track / Unreleased Demo"}
          </DialogTitle>
          <DialogDescription className="text-xs">
            Manage master audio, BPM, collaborators, and{" "}
            <code className="text-violet-300">/listen/&lt;slug&gt;</code> Smart Links in one place.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5 sm:col-span-2">
              <label
                htmlFor={`${idPrefix}-track-title`}
                className="block text-xs font-medium text-muted-foreground"
              >
                Title *
              </label>
              <input
                id={`${idPrefix}-track-title`}
                type="text"
                required
                value={itemTitle}
                onChange={(e) => {
                  setItemTitle(e.target.value);
                  setIsDirty(true);
                }}
                placeholder="UNRELEASED ID #1"
                className="h-9 w-full border border-border/80 bg-background/85 px-3 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor={`${idPrefix}-track-type`}
                className="block text-xs font-medium text-muted-foreground"
              >
                Release Type
              </label>
              <StudioSelect
                id={`${idPrefix}-track-type`}
                value={itemType}
                onChange={(e) => {
                  setItemType(e.target.value as CatalogItemType);
                  setIsDirty(true);
                }}
              >
                <option value="track">Single / Demo</option>
                <option value="ep">EP / Album Track</option>
              </StudioSelect>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor={`${idPrefix}-track-album`}
                className="block text-xs font-medium text-muted-foreground"
              >
                EP / Project Name (optional)
              </label>
              <input
                id={`${idPrefix}-track-album`}
                type="text"
                value={itemAlbum}
                onChange={(e) => {
                  setItemAlbum(e.target.value);
                  setIsDirty(true);
                }}
                placeholder="Single"
                className="h-9 w-full border border-border/80 bg-background/85 px-3 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor={`${idPrefix}-track-bpm`}
                className="block text-xs font-medium text-muted-foreground"
              >
                BPM
              </label>
              <input
                id={`${idPrefix}-track-bpm`}
                type="number"
                min={60}
                max={350}
                value={itemBpm}
                onChange={(e) => {
                  setItemBpm(e.target.value);
                  setIsDirty(true);
                }}
                className="h-9 w-full border border-border/80 bg-background/85 px-3 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor={`${idPrefix}-track-date`}
                className="block text-xs font-medium text-muted-foreground"
              >
                Release Date
              </label>
              <input
                id={`${idPrefix}-track-date`}
                type="date"
                value={itemReleaseDate}
                onChange={(e) => {
                  setItemReleaseDate(e.target.value);
                  setIsDirty(true);
                }}
                className="h-9 w-full border border-border/80 bg-background/85 px-3 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
              />
            </div>

            {/* Artwork URL + preview */}
            <div className="space-y-1.5 sm:col-span-2">
              <label
                htmlFor={`${idPrefix}-track-artwork`}
                className="block text-xs font-medium text-muted-foreground"
              >
                Artwork URL (optional)
              </label>
              <div className="flex items-center gap-2.5">
                {itemArtwork.trim() ? (
                  <img
                    src={resolvePublicAssetUrl(itemArtwork.trim())}
                    alt="Track artwork preview"
                    className="size-11 shrink-0 rounded-md border border-border/80 object-cover"
                  />
                ) : (
                  <div className="flex size-11 shrink-0 items-center justify-center rounded-md border border-border/75 bg-card/70 text-muted-foreground">
                    <IconDisc className="size-5" />
                  </div>
                )}
                <input
                  id={`${idPrefix}-track-artwork`}
                  type="text"
                  value={itemArtwork}
                  onChange={(e) => {
                    setItemArtwork(e.target.value);
                    setIsDirty(true);
                  }}
                  placeholder="/covers/my-track.jpg or https://..."
                  className="h-9 min-w-0 flex-1 border border-border/80 bg-background/85 px-3 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                />
              </div>
            </div>

            {/* Master Audio Upload with Drag & Drop + Clear */}
            <div className="space-y-1.5 sm:col-span-2">
              <span className="block text-xs font-medium text-muted-foreground">
                Master Audio (.WAV / .MP3 / .FLAC)
              </span>
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDraggingAudio(true);
                }}
                onDragLeave={() => setIsDraggingAudio(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDraggingAudio(false);
                  const file = e.dataTransfer.files?.[0];
                  if (file) void handleMasterAudioUpload(file);
                }}
                className={cn(
                  "flex flex-wrap items-center gap-2 border p-2.5 transition-colors",
                  isDraggingAudio
                    ? "border-violet-400 bg-primary/15"
                    : "border-border/70 bg-background/60",
                )}
              >
                <input
                  ref={masterInputRef}
                  type="file"
                  accept="audio/wav,audio/mpeg,audio/flac,audio/mp4,audio/ogg,.wav,.mp3,.flac,.m4a,.ogg"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (f) void handleMasterAudioUpload(f);
                  }}
                />
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={isUploadingMaster}
                  onClick={() => masterInputRef.current?.click()}
                >
                  {isUploadingMaster ? (
                    <IconLoader2 className="size-3.5 animate-spin" />
                  ) : (
                    <IconUpload className="size-3.5" />
                  )}
                  <span>
                    {isUploadingMaster
                      ? masterUploadPct !== null
                        ? `Uploading (${masterUploadPct}%)...`
                        : "Uploading..."
                      : itemMasterAudioPath
                        ? "Replace Audio"
                        : "Upload Master Audio"}
                  </span>
                </Button>
                {itemMasterAudioPath ? (
                  <>
                    <span className="min-w-0 flex-1 truncate font-mono text-xs text-emerald-300">
                      {itemMasterAudioPath}
                    </span>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      className="text-muted-foreground hover:text-destructive"
                      onClick={() => {
                        setItemMasterAudioPath("");
                        setItemAudioPreviewUrl("");
                        setIsDirty(true);
                      }}
                    >
                      <IconX className="size-3.5" />
                      <span>Clear audio</span>
                    </Button>
                  </>
                ) : (
                  <span className="text-xs text-muted-foreground">
                    Drop a WAV/MP3 here or click upload (auto-triggers Audio Brain analysis)
                  </span>
                )}
              </div>
            </div>

            {/* Artists & Collaborator Handles */}
            <div className="space-y-1.5">
              <label
                htmlFor={`${idPrefix}-track-artists`}
                className="block text-xs font-medium text-muted-foreground"
              >
                Artists (comma-separated)
              </label>
              <input
                id={`${idPrefix}-track-artists`}
                type="text"
                value={itemArtistsText}
                onChange={(e) => {
                  setItemArtistsText(e.target.value);
                  setIsDirty(true);
                }}
                placeholder="LIL SBD, Nitram"
                className="h-9 w-full border border-border/80 bg-background/85 px-3 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor={`${idPrefix}-track-handles`}
                className="block text-xs font-medium text-muted-foreground"
              >
                Collaborator @handles
              </label>
              <input
                id={`${idPrefix}-track-handles`}
                type="text"
                value={itemHandlesText}
                onChange={(e) => {
                  setItemHandlesText(e.target.value);
                  setIsDirty(true);
                }}
                placeholder="@nitramkrach, @infliction"
                className="h-9 w-full border border-border/80 bg-background/85 px-3 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
              />
              {parsedHandles.length > 0 ? (
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {parsedHandles.map((h) => (
                    <Badge
                      key={h}
                      variant="outline"
                      className="border-violet-400/40 bg-primary/15 font-mono text-[0.68rem] text-violet-200"
                    >
                      {h}
                    </Badge>
                  ))}
                </div>
              ) : null}
            </div>

            <div className="flex items-center justify-between border border-border/70 bg-background/60 px-3 py-2 sm:col-span-2">
              <label htmlFor={`${idPrefix}-track-free`} className="cursor-pointer pr-3">
                <p className="text-xs font-semibold text-foreground">Free Bootleg / DJ Tool</p>
                <p className="text-xs text-muted-foreground">
                  Uses /download CTA instead of Spotify in captions and Smart Links.
                </p>
              </label>
              <Switch
                id={`${idPrefix}-track-free`}
                checked={itemIsFreeDownload}
                onCheckedChange={(checked) => {
                  setItemIsFreeDownload(checked);
                  setIsDirty(true);
                }}
              />
            </div>
          </div>

          {/* Collapsible Streaming & Smart Links */}
          <div className="border border-border/70 bg-background/45">
            <button
              type="button"
              aria-expanded={linksExpanded}
              onClick={() => setLinksExpanded((v) => !v)}
              className="flex w-full cursor-pointer items-center justify-between px-3 py-2.5 text-left text-xs font-semibold text-foreground hover:bg-background/60"
            >
              <span>Streaming &amp; Smart Links (Pre-Save, Spotify, SoundCloud, Apple, YT)</span>
              {linksExpanded ? (
                <IconChevronUp className="size-4 text-muted-foreground" />
              ) : (
                <IconChevronDown className="size-4 text-muted-foreground" />
              )}
            </button>

            {linksExpanded ? (
              <div className="grid gap-3 border-t border-border/60 p-3 sm:grid-cols-2">
                {(
                  [
                    [
                      "preSaveUrl",
                      "Pre-Save URL (before release day)",
                      itemPreSaveUrl,
                      setItemPreSaveUrl,
                      "https://...",
                      true,
                    ],
                    [
                      "spotify",
                      "Spotify",
                      itemSpotify,
                      setItemSpotify,
                      "https://open.spotify.com/...",
                      false,
                    ],
                    [
                      "soundcloud",
                      "SoundCloud",
                      itemSoundcloud,
                      setItemSoundcloud,
                      "https://soundcloud.com/...",
                      false,
                    ],
                    [
                      "youtubeMusic",
                      "YouTube Music",
                      itemYoutubeMusic,
                      setItemYoutubeMusic,
                      "https://music.youtube.com/...",
                      false,
                    ],
                    [
                      "appleMusic",
                      "Apple Music",
                      itemAppleMusic,
                      setItemAppleMusic,
                      "https://music.apple.com/...",
                      false,
                    ],
                    [
                      "youtube",
                      "YouTube Video",
                      itemYoutube,
                      setItemYoutube,
                      "https://www.youtube.com/watch?v=...",
                      true,
                    ],
                  ] as const
                ).map(([fieldKey, label, value, setter, placeholder, fullSpan]) => {
                  const errMsg = urlErrors[fieldKey];
                  return (
                    <div key={fieldKey} className={cn("space-y-1", fullSpan && "sm:col-span-2")}>
                      <label
                        htmlFor={`${idPrefix}-link-${fieldKey}`}
                        className="block text-xs font-medium text-muted-foreground"
                      >
                        {label}
                      </label>
                      <input
                        id={`${idPrefix}-link-${fieldKey}`}
                        type="url"
                        value={value}
                        aria-invalid={Boolean(errMsg)}
                        onChange={(e) => {
                          setter(e.target.value);
                          setIsDirty(true);
                          if (urlErrors[fieldKey]) {
                            setUrlErrors((prev) => {
                              const next = { ...prev };
                              delete next[fieldKey];
                              return next;
                            });
                          }
                        }}
                        placeholder={placeholder}
                        className={cn(
                          "h-9 w-full border bg-background/85 px-2.5 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none",
                          errMsg ? "border-rose-500" : "border-border/80",
                        )}
                      />
                      {errMsg ? <p className="text-xs text-rose-300">{errMsg}</p> : null}
                    </div>
                  );
                })}
              </div>
            ) : null}
          </div>

          <DialogFooter>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={isSavingTrack || isUploadingMaster}>
              {isSavingTrack ? <IconLoader2 className="size-3.5 animate-spin" /> : null}
              <span>{editingItem ? "Update Track" : "Save Track"}</span>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ============================================================================
// Track & Demo Catalog Section (Audio Brain v2)
// ============================================================================

interface TrackCatalogSectionProps {
  profile: ArtistProfileRecord;
  catalog: ArtistCatalogItemRecord[];
  recentJobs?: BackgroundJobRecord[];
  onRefresh: () => Promise<void>;
  onCreateRolloutForTrack?: (track: ArtistCatalogItemRecord) => void;
  onOpenStoryForTrack?: (track: ArtistCatalogItemRecord) => void;
}

export function TrackCatalogSection({
  profile,
  catalog,
  recentJobs = [],
  onRefresh,
  onCreateRolloutForTrack,
  onOpenStoryForTrack,
}: TrackCatalogSectionProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [activeFilter, setActiveFilter] = useState<TrackCatalogFilter>("all");

  const [isSyncing, setIsSyncing] = useState(false);
  const [trackDialogOpen, setTrackDialogOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<ArtistCatalogItemRecord | null>(null);
  const [trackToDelete, setTrackToDelete] = useState<ArtistCatalogItemRecord | null>(null);
  const [isDeletingTrack, setIsDeletingTrack] = useState(false);
  const [analyzingTrackId, setAnalyzingTrackId] = useState<string | null>(null);
  const [isAnalyzingAll, setIsAnalyzingAll] = useState(false);
  const [needsGridRealignIds, setNeedsGridRealignIds] = useState<Record<string, boolean>>({});

  // Audio Brain v2 audition & manual marker state
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [auditioning, setAuditioning] = useState<{
    trackId: string;
    trackTitle: string;
    markerKey: string;
    label: string;
    targetSec: number;
    durationSec: number;
    isPaused: boolean;
  } | null>(null);
  const [auditionCurrentSec, setAuditionCurrentSec] = useState(0);
  const [auditionMuted, setAuditionMuted] = useState(false);

  const [addingMarkerTrackId, setAddingMarkerTrackId] = useState<string | null>(null);
  const [newMarkerKind, setNewMarkerKind] = useState<ManualMarkerKind>("highlight");
  const [newMarkerTimeInput, setNewMarkerTimeInput] = useState("");
  const [newMarkerLabelInput, setNewMarkerLabelInput] = useState("");

  const [editingBpmTrackId, setEditingBpmTrackId] = useState<string | null>(null);
  const [editingBpmValue, setEditingBpmValue] = useState<string>("200");
  const [savingMetaTrackId, setSavingMetaTrackId] = useState<string | null>(null);

  const activeAnalyzeJobs = recentJobs.filter(
    (j) => j.jobType === "analyze_track" && (j.status === "queued" || j.status === "running"),
  );
  const queuedTrackIds = useMemo(
    () => new Set(activeAnalyzeJobs.map((j) => j.catalogItemId).filter(Boolean) as string[]),
    [activeAnalyzeJobs],
  );

  useEffect(() => {
    if (activeAnalyzeJobs.length === 0) return;
    const timer = setInterval(() => {
      void onRefresh();
    }, 2_500);
    return () => clearInterval(timer);
  }, [activeAnalyzeJobs.length, onRefresh]);

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.src = "";
      }
    };
  }, []);

  const stopAudition = () => {
    if (audioRef.current) {
      audioRef.current.pause();
    }
    setAuditioning(null);
    setAuditionCurrentSec(0);
  };

  const seekAuditionRelative = (deltaSec: number) => {
    const audio = audioRef.current;
    if (!audio || !auditioning) return;
    const maxSec = auditioning.durationSec > 0 ? auditioning.durationSec : audio.duration || 300;
    const next = Math.max(0, Math.min(maxSec, audio.currentTime + deltaSec));
    audio.currentTime = next;
    setAuditionCurrentSec(next);
  };

  const toggleAuditionMute = () => {
    const nextMuted = !auditionMuted;
    setAuditionMuted(nextMuted);
    if (audioRef.current) {
      audioRef.current.muted = nextMuted;
    }
  };

  const jumpAuditionDrop = (dir: -1 | 1) => {
    if (!auditioning) return;
    const track = catalog.find((t) => t.id === auditioning.trackId);
    const drops = track?.audioAnalysis?.drops ?? [];
    if (drops.length === 0) return;
    const sorted = [...drops].sort((a, b) => a.dropImpactSec - b.dropImpactSec);
    let target: TrackDropSection | undefined;
    if (dir === 1) {
      target = sorted.find((d) => d.dropImpactSec > auditionCurrentSec + 2.5) ?? sorted[0];
    } else {
      target =
        [...sorted].reverse().find((d) => d.dropImpactSec < auditionCurrentSec - 2.5) ??
        sorted[sorted.length - 1];
    }
    if (target && track) {
      handleAuditionTimestamp(track, target.dropImpactSec, "waveform", target.label, 2);
    }
  };

  const toggleAuditionPlayPause = () => {
    const audio = audioRef.current;
    if (!audio || !auditioning) return;
    if (audio.paused) {
      void audio
        .play()
        .then(() => {
          setAuditioning((prev) => (prev ? { ...prev, isPaused: false } : null));
        })
        .catch(() => {
          toast.error("Could not resume playback.");
        });
    } else {
      audio.pause();
      setAuditioning((prev) => (prev ? { ...prev, isPaused: true } : null));
    }
  };

  const handleAuditionTimestamp = (
    item: ArtistCatalogItemRecord,
    targetSec: number,
    markerKey: string,
    label: string,
    leadInSec = 2,
  ) => {
    if (
      markerKey !== "waveform" &&
      auditioning?.trackId === item.id &&
      auditioning.markerKey === markerKey
    ) {
      stopAudition();
      return;
    }

    const url = resolveAuditionAudioUrl(item);
    if (!url) {
      toast.error("No playable audio URL found for this track.");
      return;
    }

    if (!audioRef.current) {
      const el = new Audio();
      el.addEventListener("ended", () => {
        setAuditioning(null);
        setAuditionCurrentSec(0);
      });
      el.addEventListener("timeupdate", () => {
        setAuditionCurrentSec(el.currentTime);
      });
      audioRef.current = el;
    }

    const audio = audioRef.current;
    const seekTo = Math.max(0, Number((targetSec - leadInSec).toFixed(2)));
    const nextAbsoluteUrl =
      typeof window !== "undefined" ? new URL(url, window.location.origin).href : url;

    const startPlayback = () => {
      try {
        audio.currentTime = seekTo;
        setAuditionCurrentSec(seekTo);
      } catch {
        // Seek after metadata loads
      }
      void audio.play().catch((err) => {
        toast.error(err instanceof Error ? err.message : "Could not play audio preview");
        setAuditioning(null);
      });
    };

    if (audio.src !== nextAbsoluteUrl) {
      audio.pause();
      audio.src = nextAbsoluteUrl;
      const onMeta = () => {
        audio.removeEventListener("loadedmetadata", onMeta);
        startPlayback();
      };
      audio.addEventListener("loadedmetadata", onMeta);
      audio.load();
    } else {
      startPlayback();
    }

    setAuditioning({
      trackId: item.id,
      trackTitle: item.title,
      markerKey,
      label,
      targetSec,
      durationSec: item.audioAnalysis?.durationSec ?? 0,
      isPaused: false,
    });
  };

  const handleAnalyzeTrack = async (catalogItemId: string, title: string) => {
    setAnalyzingTrackId(catalogItemId);
    try {
      const res = await analyzeCatalogTrackServerFn({
        data: { catalogItemId, runImmediately: true },
      });
      setNeedsGridRealignIds((prev) => {
        if (!prev[catalogItemId]) return prev;
        const next = { ...prev };
        delete next[catalogItemId];
        return next;
      });
      await onRefresh();
      if (res.analysis) {
        const bpmText = res.analysis.bpmRange
          ? `${res.analysis.bpmRange[0]}–${res.analysis.bpmRange[1]} BPM`
          : `${res.analysis.bpm} BPM`;
        const dropsCount = res.analysis.drops.filter((d) => (d.kind ?? "drop") === "drop").length;
        const otherCount = res.analysis.drops.length - dropsCount;
        const preDropsCount = res.analysis.preDrops?.length ?? 0;
        toast.success(
          `Analyzed "${title}": ${bpmText} • ${dropsCount} drop(s), ${otherCount} highlight(s)${preDropsCount > 0 ? `, ${preDropsCount} pre-drop(s) filtered` : ""}`,
        );
      } else {
        toast.success(`Queued audio analysis for "${title}"`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Audio analysis failed");
    } finally {
      setAnalyzingTrackId(null);
    }
  };

  const handleSaveBpmLock = async (
    item: ArtistCatalogItemRecord,
    overrideBpm?: number,
    realignGrid = false,
  ) => {
    const currentlyLocked = Boolean(item.audioAnalysis?.bpmLocked);
    const nextLocked = overrideBpm !== undefined ? true : !currentlyLocked;
    const nextBpm = Math.max(
      60,
      Math.min(350, Math.round(overrideBpm ?? item.audioAnalysis?.bpm ?? item.bpm ?? 200)),
    );
    setSavingMetaTrackId(item.id);
    try {
      await updateTrackAudioMetadataServerFn({
        data: {
          catalogItemId: item.id,
          bpm: nextBpm,
          bpmLocked: nextLocked,
        },
      });
      setEditingBpmTrackId(null);
      if (realignGrid && (item.masterAudioPath || item.audioPreviewUrl)) {
        await handleAnalyzeTrack(item.id, item.title);
        return;
      }
      if (nextLocked && item.audioAnalysis) {
        setNeedsGridRealignIds((prev) => ({ ...prev, [item.id]: true }));
      }
      await onRefresh();
      toast.success(
        nextLocked
          ? `Locked "${item.title}" to ${nextBpm} BPM`
          : `Unlocked auto-BPM detection for "${item.title}"`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update BPM lock");
    } finally {
      setSavingMetaTrackId(null);
    }
  };

  const handleRemoveMarker = async (
    item: ArtistCatalogItemRecord,
    marker: TrackDropSection,
    markerIdx: number,
    displayLabel: string,
  ) => {
    setSavingMetaTrackId(item.id);
    try {
      await updateTrackAudioMetadataServerFn({
        data: {
          catalogItemId: item.id,
          ...(marker.id ? { removeMarkerId: marker.id } : { removeMarkerIndex: markerIdx }),
        },
      });
      await onRefresh();
      toast.success(`Removed ${displayLabel} marker`, {
        duration: 5000,
        action: {
          label: "Undo",
          onClick: () => {
            void updateTrackAudioMetadataServerFn({
              data: {
                catalogItemId: item.id,
                addMarker: {
                  kind: (marker.kind && marker.kind !== "pre_drop" ? marker.kind : "drop") as ManualMarkerKind,
                  dropImpactSec: marker.dropImpactSec,
                  label: marker.label,
                },
              },
            })
              .then(() => onRefresh())
              .then(() => toast.success(`Restored ${displayLabel} marker`))
              .catch(() => toast.error("Could not restore marker"));
          },
        },
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not remove marker");
    } finally {
      setSavingMetaTrackId(null);
    }
  };

  const handleAddManualMarker = async (item: ArtistCatalogItemRecord) => {
    const sec = parseTimestampSec(newMarkerTimeInput);
    if (sec === null) {
      toast.error("Enter a valid time like 1:15 or 75");
      return;
    }
    setSavingMetaTrackId(item.id);
    try {
      await updateTrackAudioMetadataServerFn({
        data: {
          catalogItemId: item.id,
          addMarker: {
            kind: newMarkerKind,
            dropImpactSec: sec,
            label: newMarkerLabelInput.trim() || undefined,
          },
        },
      });
      await onRefresh();
      setNewMarkerTimeInput("");
      setNewMarkerLabelInput("");
      setAddingMarkerTrackId(null);
      toast.success(`Added ${MARKER_KIND_META[newMarkerKind].label} at ${formatSec(sec)}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not add marker");
    } finally {
      setSavingMetaTrackId(null);
    }
  };

  const handlePromotePreDrop = async (
    item: ArtistCatalogItemRecord,
    preDrop: TrackDropSection,
    preDropIdx: number,
  ) => {
    setSavingMetaTrackId(item.id);
    try {
      await updateTrackAudioMetadataServerFn({
        data: {
          catalogItemId: item.id,
          ...(preDrop.id ? { promotePreDropId: preDrop.id } : { promotePreDropIndex: preDropIdx }),
        },
      });
      await onRefresh();
      toast.success(`Promoted ${formatSec(preDrop.dropImpactSec)} to Drop`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not promote pre-drop");
    } finally {
      setSavingMetaTrackId(null);
    }
  };

  const handleRemovePreDrop = async (
    item: ArtistCatalogItemRecord,
    preDrop: TrackDropSection,
    preDropIdx: number,
  ) => {
    setSavingMetaTrackId(item.id);
    try {
      await updateTrackAudioMetadataServerFn({
        data: {
          catalogItemId: item.id,
          ...(preDrop.id ? { removePreDropId: preDrop.id } : { removePreDropIndex: preDropIdx }),
        },
      });
      await onRefresh();
      toast.success(`Dismissed ${preDrop.label || "Pre-drop"}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not dismiss pre-drop");
    } finally {
      setSavingMetaTrackId(null);
    }
  };

  const handleAnalyzeAllTracks = async (forceReanalyze = false) => {
    setIsAnalyzingAll(true);
    try {
      const res = await analyzeAllCatalogTracksServerFn({
        data: { forceReanalyze },
      });
      trackStudioEvent("studio_track_analyzed", { queued_count: res.queuedCount });
      await onRefresh();
      toast.success(
        res.queuedCount > 0
          ? `Queued Audio Brain v3 analysis for ${res.queuedCount} track(s)`
          : "All tracks with audio are already up to date.",
      );
    } catch (err) {
      captureStudioError(err, { source: "catalog", action: "analyze_all" });
      toast.error("Failed to queue track analysis");
    } finally {
      setIsAnalyzingAll(false);
    }
  };

  const handleSyncCatalog = async () => {
    setIsSyncing(true);
    try {
      const res = await syncLilSbdCatalogServerFn();
      trackStudioEvent("studio_catalog_synced", { synced_count: res.syncedCount });
      await onRefresh();
      toast.success(
        res.syncedCount > 0
          ? `Imported ${res.syncedCount} release(s) from lilsbd.com.`
          : "All site tracks are already in your catalog.",
      );
    } catch (err) {
      captureStudioError(err, { source: "catalog", action: "sync_site_releases" });
      toast.error("Failed to import site catalog");
    } finally {
      setIsSyncing(false);
    }
  };

  const confirmDeleteTrack = async () => {
    if (!trackToDelete) return;
    setIsDeletingTrack(true);
    try {
      await deleteCatalogItemServerFn({ data: { id: trackToDelete.id } });
      await onRefresh();
      toast.success(`Removed "${trackToDelete.title}" from catalog`);
      setTrackToDelete(null);
    } catch {
      toast.error("Could not remove track");
    } finally {
      setIsDeletingTrack(false);
    }
  };

  const counts = useMemo(() => {
    let needsV3 = 0;
    let missingAudio = 0;
    let bpmLocked = 0;
    for (const item of catalog) {
      const hasAudio = Boolean(item.masterAudioPath || item.audioPreviewUrl);
      if (!hasAudio) missingAudio += 1;
      else if (!item.audioAnalysis || (item.audioAnalysis.version ?? 1) < 3) needsV3 += 1;
      if (item.audioAnalysis?.bpmLocked) bpmLocked += 1;
    }
    return { all: catalog.length, needsV3, missingAudio, bpmLocked };
  }, [catalog]);

  const filteredCatalog = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return catalog.filter((item) => {
      const hasAudio = Boolean(item.masterAudioPath || item.audioPreviewUrl);
      if (activeFilter === "needs_v3") {
        if (!hasAudio || (item.audioAnalysis && (item.audioAnalysis.version ?? 1) >= 3)) {
          return false;
        }
      } else if (activeFilter === "missing_audio") {
        if (hasAudio) return false;
      } else if (activeFilter === "bpm_locked") {
        if (!item.audioAnalysis?.bpmLocked) return false;
      }
      if (!q) return true;
      const haystack = [
        item.title,
        item.albumOrChapter ?? "",
        String(item.audioAnalysis?.bpm ?? item.bpm ?? ""),
        ...(item.artists ?? []),
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [catalog, searchQuery, activeFilter]);

  return (
    <Card className="border border-border/75 bg-card/50">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2 text-base sm:text-lg">
              <IconDisc className="size-5 text-violet-300" />
              <span>Tracks &amp; Audio Brain ({catalog.length})</span>
            </CardTitle>
            <CardDescription className="text-xs">
              Released tracks and unreleased WAV/MP3 demos with cached BPM, beat grids, and
              auditionable drop / kick-switch markers.
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="xs"
              variant={counts.needsV3 > 0 ? "default" : "outline"}
              disabled={isAnalyzingAll || catalog.length === 0 || activeAnalyzeJobs.length > 0}
              onClick={() => void handleAnalyzeAllTracks(counts.needsV3 === 0)}
              title={
                counts.needsV3 > 0
                  ? "Upgrade tracks to Audio Brain v3 (LUFS drop vs. pre-drop/verse separation)"
                  : "Re-analyze every track in catalog with Audio Brain v3"
              }
            >
              {activeAnalyzeJobs.length > 0 ? (
                <IconLoader2 className="size-3.5 animate-spin" />
              ) : (
                <IconWaveSine className={cn("size-3.5", isAnalyzingAll && "animate-pulse")} />
              )}
              <span>
                {activeAnalyzeJobs.length > 0
                  ? `Analyzing (${activeAnalyzeJobs.length} left)...`
                  : isAnalyzingAll
                    ? "Queuing..."
                    : counts.needsV3 > 0
                      ? `Analyze Pending (${counts.needsV3})`
                      : "Re-Analyze All"}
              </span>
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={isSyncing}
              onClick={handleSyncCatalog}
            >
              <IconRefresh className={cn("size-3.5", isSyncing && "animate-spin")} />
              <span>{isSyncing ? "Syncing..." : "Sync Site Releases"}</span>
            </Button>
            <Button
              size="xs"
              onClick={() => {
                setEditingItem(null);
                setTrackDialogOpen(true);
              }}
            >
              <IconPlus className="size-3.5" />
              <span>Add Track / Demo</span>
            </Button>
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {/* Search & Filter Toolbar (REC-51) */}
        {catalog.length > 0 ? (
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative w-full sm:max-w-xs">
              <IconSearch className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                type="search"
                aria-label="Filter tracks"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search title, album, BPM..."
                className="h-9 w-full border border-border/80 bg-background/85 pr-3 pl-8 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ["all", "All", counts.all],
                  ["needs_v3", "Needs v3 Analysis", counts.needsV3],
                  ["missing_audio", "Missing Audio", counts.missingAudio],
                  ["bpm_locked", "BPM Locked", counts.bpmLocked],
                ] as const
              ).map(([filterKey, label, count]) => {
                const active = activeFilter === filterKey;
                return (
                  <button
                    key={filterKey}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setActiveFilter(filterKey)}
                    className={cn(
                      "inline-flex min-h-8 cursor-pointer items-center gap-1.5 border px-2.5 text-xs font-semibold transition-colors",
                      active
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border/75 bg-background/60 text-muted-foreground hover:border-border hover:text-foreground",
                    )}
                  >
                    <span>{label}</span>
                    <span className="font-mono text-[0.68rem] opacity-80">{count}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}

        {/* Sticky Audition Bar with Full DAW Transport Controls */}
        {auditioning ? (
          <div className="sticky top-16 z-20 space-y-2 rounded-xl border border-primary/45 bg-popover/95 px-4 py-3 text-xs shadow-xl backdrop-blur-xl">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex min-w-0 items-center gap-2">
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Rewind 5 seconds"
                  title="Rewind 5s"
                  onClick={() => seekAuditionRelative(-5)}
                >
                  <IconRewindBackward5 className="size-4" />
                </Button>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="default"
                  aria-label={auditioning.isPaused ? "Resume preview" : "Pause preview"}
                  onClick={toggleAuditionPlayPause}
                >
                  {auditioning.isPaused ? (
                    <IconPlayerPlay className="size-3.5" />
                  ) : (
                    <IconPlayerPause className="size-3.5" />
                  )}
                </Button>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Forward 5 seconds"
                  title="Forward 5s"
                  onClick={() => seekAuditionRelative(5)}
                >
                  <IconRewindForward5 className="size-4" />
                </Button>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Previous drop"
                  title="Previous drop marker"
                  onClick={() => jumpAuditionDrop(-1)}
                >
                  <IconPlayerSkipBack className="size-3.5" />
                </Button>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Next drop"
                  title="Next drop marker"
                  onClick={() => jumpAuditionDrop(1)}
                >
                  <IconPlayerSkipForward className="size-3.5" />
                </Button>
                <div className="min-w-0 pl-1">
                  <p className="truncate font-semibold text-foreground">{auditioning.trackTitle}</p>
                  <p className="truncate font-mono text-[0.7rem] text-muted-foreground">
                    {formatSec(auditionCurrentSec)}
                    {auditioning.durationSec > 0 ? ` / ${formatSec(auditioning.durationSec)}` : ""}{" "}
                    · {auditioning.label}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={auditionMuted ? "Unmute preview" : "Mute preview"}
                  onClick={toggleAuditionMute}
                >
                  {auditionMuted ? (
                    <IconVolumeOff className="size-3.5 text-muted-foreground" />
                  ) : (
                    <IconVolume className="size-3.5" />
                  )}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    setAddingMarkerTrackId(auditioning.trackId);
                    setNewMarkerTimeInput(formatSec(auditionCurrentSec));
                  }}
                >
                  <IconPin className="size-3.5 text-violet-300" />
                  <span>Mark Here ({formatSec(auditionCurrentSec)})</span>
                </Button>
                <Button type="button" size="xs" variant="ghost" onClick={stopAudition}>
                  <IconPlayerStop className="size-3.5" />
                  <span>Stop</span>
                </Button>
              </div>
            </div>
            {auditioning.durationSec > 0 ? (
              <div
                role="slider"
                tabIndex={0}
                aria-label="Audition progress scrubber"
                aria-valuemin={0}
                aria-valuemax={Math.round(auditioning.durationSec)}
                aria-valuenow={Math.round(auditionCurrentSec)}
                onClick={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const ratio = Math.max(
                    0,
                    Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)),
                  );
                  const next = Number((ratio * auditioning.durationSec).toFixed(2));
                  if (audioRef.current) audioRef.current.currentTime = next;
                  setAuditionCurrentSec(next);
                }}
                className="relative h-1.5 w-full cursor-pointer overflow-hidden rounded-full bg-muted"
              >
                <div
                  className="h-full rounded-full bg-primary transition-[width]"
                  style={{
                    width: `${Math.min(100, (auditionCurrentSec / Math.max(1, auditioning.durationSec)) * 100)}%`,
                  }}
                />
              </div>
            ) : null}
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>
              Click or drag any waveform to scrub, or tap a marker pill to audition 2s before the
              hit.
            </span>
            <div className="flex flex-wrap items-center gap-3 text-xs">
              {(["drop", "kick_switch", "kickroll", "highlight"] as const).map((kind) => (
                <span key={kind} className="inline-flex items-center gap-1.5">
                  <span className={cn("inline-block size-2", MARKER_KIND_META[kind].dotClass)} />
                  {MARKER_KIND_META[kind].label}
                </span>
              ))}
            </div>
          </div>
        )}

        {catalog.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 border border-dashed border-border/70 bg-background/40 py-10 text-center">
            <p className="text-sm font-semibold text-foreground">No tracks in catalog yet</p>
            <p className="max-w-md text-xs text-muted-foreground">
              Import your released tracks from lilsbd.com or upload an unreleased WAV/MP3 demo to
              unlock acoustic Auto-Edit.
            </p>
            <div className="flex items-center gap-2">
              <Button size="xs" variant="outline" onClick={handleSyncCatalog}>
                Sync Site Releases
              </Button>
              <Button
                size="xs"
                onClick={() => {
                  setEditingItem(null);
                  setTrackDialogOpen(true);
                }}
              >
                Add Track / Demo
              </Button>
            </div>
          </div>
        ) : filteredCatalog.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 border border-dashed border-border/70 bg-background/40 py-8 text-center">
            <p className="text-sm font-semibold text-foreground">No matching tracks</p>
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                setSearchQuery("");
                setActiveFilter("all");
              }}
            >
              Reset Filters
            </Button>
          </div>
        ) : (
          <div className="grid gap-3 xl:grid-cols-2">
            {filteredCatalog.map((item) => {
              const analysis = item.audioAnalysis;
              const isAnalyzing = analyzingTrackId === item.id;
              const isQueued = queuedTrackIds.has(item.id);
              const isSavingMeta = savingMetaTrackId === item.id;
              const hasAudio = Boolean(item.masterAudioPath || item.audioPreviewUrl);
              const isMultiBpm = Boolean(analysis?.bpmRange);
              const needsRealign = Boolean(needsGridRealignIds[item.id]);
              const bpmDisplay = analysis?.bpmRange
                ? `${analysis.bpmRange[0]}–${analysis.bpmRange[1]} BPM`
                : `${analysis ? analysis.bpm : (item.bpm ?? 200)} BPM`;

              return (
                <div
                  key={item.id}
                  className={cn(
                    "flex flex-col justify-between gap-3 rounded-xl border bg-background/65 p-4 transition-colors",
                    auditioning?.trackId === item.id
                      ? "border-primary/65 bg-primary/8"
                      : "border-border/70",
                  )}
                >
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="flex min-w-0 items-center gap-3">
                      <button
                        type="button"
                        disabled={!hasAudio}
                        aria-label={
                          auditioning?.trackId === item.id && !auditioning.isPaused
                            ? `Pause ${item.title}`
                            : `Play ${item.title}`
                        }
                        onClick={() => {
                          if (!hasAudio) return;
                          if (auditioning?.trackId === item.id) {
                            toggleAuditionPlayPause();
                          } else {
                            const firstDrop = analysis?.drops[0];
                            handleAuditionTimestamp(
                              item,
                              firstDrop ? firstDrop.dropImpactSec : 0,
                              "cover-play",
                              firstDrop ? firstDrop.label : "Track preview",
                              firstDrop ? 2 : 0,
                            );
                          }
                        }}
                        className={cn(
                          "group/art relative size-12 shrink-0 overflow-hidden rounded-lg border border-white/10 bg-card/80 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                          hasAudio ? "cursor-pointer" : "cursor-default",
                        )}
                      >
                        {item.artworkUrl ? (
                          <img
                            src={resolvePublicAssetUrl(item.artworkUrl)}
                            alt={item.title}
                            className="size-full object-cover"
                          />
                        ) : (
                          <span className="flex size-full items-center justify-center text-muted-foreground">
                            <IconDisc className="size-5" />
                          </span>
                        )}
                        {hasAudio ? (
                          <span
                            className={cn(
                              "absolute inset-0 flex items-center justify-center bg-black/50 text-white transition-opacity",
                              auditioning?.trackId === item.id
                                ? "opacity-100"
                                : "opacity-0 group-hover/art:opacity-100",
                            )}
                          >
                            {auditioning?.trackId === item.id && !auditioning.isPaused ? (
                              <IconPlayerPause className="size-4" />
                            ) : (
                              <IconPlayerPlay className="size-4" />
                            )}
                          </span>
                        ) : null}
                      </button>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className="truncate text-sm font-bold text-foreground">{item.title}</p>
                          {analysis && (analysis.version ?? 1) < 3 ? (
                            <Badge
                              variant="outline"
                              className="border-amber-500/40 bg-amber-500/10 text-[0.65rem] text-amber-300"
                            >
                              v{analysis.version ?? 1}
                            </Badge>
                          ) : null}
                          {isQueued ? (
                            <Badge
                              variant="outline"
                              className="border-violet-400/45 bg-primary/15 text-[0.65rem] text-violet-200"
                            >
                              <IconLoader2 className="mr-1 size-2.5 animate-spin" />
                              Queued for analysis…
                            </Badge>
                          ) : null}
                          {needsRealign ? (
                            <Badge
                              variant="outline"
                              className="border-amber-400/50 bg-amber-500/15 text-[0.65rem] text-amber-200"
                            >
                              Grid needs re-align
                            </Badge>
                          ) : null}
                        </div>

                        {editingBpmTrackId === item.id ? (
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                            <input
                              type="number"
                              aria-label="Manual BPM"
                              min={60}
                              max={350}
                              value={editingBpmValue}
                              onChange={(e) => setEditingBpmValue(e.target.value)}
                              className="h-7 w-18 border border-violet-400/70 bg-background px-2 text-xs text-foreground focus-visible:outline-none"
                            />
                            {hasAudio && analysis ? (
                              <>
                                <Button
                                  type="button"
                                  size="xs"
                                  disabled={isSavingMeta || isAnalyzing}
                                  onClick={() =>
                                    void handleSaveBpmLock(
                                      item,
                                      Number(editingBpmValue) || 200,
                                      true,
                                    )
                                  }
                                >
                                  Lock &amp; Re-Align Grid
                                </Button>
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="outline"
                                  disabled={isSavingMeta}
                                  onClick={() =>
                                    void handleSaveBpmLock(
                                      item,
                                      Number(editingBpmValue) || 200,
                                      false,
                                    )
                                  }
                                >
                                  Lock Only
                                </Button>
                              </>
                            ) : (
                              <Button
                                type="button"
                                size="xs"
                                disabled={isSavingMeta}
                                onClick={() =>
                                  void handleSaveBpmLock(
                                    item,
                                    Number(editingBpmValue) || 200,
                                    false,
                                  )
                                }
                              >
                                Save BPM
                              </Button>
                            )}
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              onClick={() => setEditingBpmTrackId(null)}
                            >
                              Cancel
                            </Button>
                          </div>
                        ) : (
                          <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingBpmTrackId(item.id);
                                setEditingBpmValue(
                                  String(Math.round(analysis?.bpm ?? item.bpm ?? 200)),
                                );
                              }}
                              title="Click to edit & lock BPM manually"
                              className={cn(
                                "inline-flex cursor-pointer items-center gap-1 font-semibold transition-colors hover:text-foreground",
                                analysis?.bpmLocked
                                  ? "text-amber-300"
                                  : isMultiBpm
                                    ? "text-fuchsia-300"
                                    : "text-foreground/90",
                              )}
                            >
                              {analysis?.bpmLocked ? <IconLock className="size-3" /> : null}
                              <span>{bpmDisplay}</span>
                            </button>
                            <span>• {item.albumOrChapter || "Single"}</span>
                            {analysis ? <span>• {formatSec(analysis.durationSec)}</span> : null}
                          </p>
                        )}
                      </div>
                    </div>

                    {/* Action buttons with touch-safe sizing and divider before delete (REC-56) */}
                    <div className="flex shrink-0 items-center gap-1.5">
                      {analysis ? (
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          disabled={isSavingMeta}
                          onClick={() => void handleSaveBpmLock(item)}
                          aria-label={analysis.bpmLocked ? "Unlock BPM" : "Lock detected BPM"}
                          title={
                            analysis.bpmLocked
                              ? "BPM is locked (click to unlock auto-detection)"
                              : "Lock detected BPM"
                          }
                        >
                          {analysis.bpmLocked ? (
                            <IconLock className="size-4 text-amber-300" />
                          ) : (
                            <IconLockOpen className="size-4 text-muted-foreground" />
                          )}
                        </Button>
                      ) : null}
                      {hasAudio ? (
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          disabled={isAnalyzing || isQueued}
                          onClick={() => void handleAnalyzeTrack(item.id, item.title)}
                          aria-label={`Analyze ${item.title}`}
                          title="Re-analyze BPM, beat grid, drops & kick switches"
                        >
                          {isAnalyzing || isQueued ? (
                            <IconLoader2 className="size-4 animate-spin text-violet-300" />
                          ) : (
                            <IconWaveSine
                              className={cn(
                                "size-4",
                                analysis && (analysis.version ?? 1) >= 3
                                  ? "text-emerald-400"
                                  : analysis
                                    ? "text-amber-400"
                                    : "text-muted-foreground",
                              )}
                            />
                          )}
                        </Button>
                      ) : null}
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        onClick={() => {
                          setEditingItem(item);
                          setTrackDialogOpen(true);
                        }}
                        aria-label={`Edit ${item.title}`}
                        title="Edit track, master audio & links"
                      >
                        <IconEdit className="size-4" />
                      </Button>
                      <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-border/70" />
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        onClick={() => setTrackToDelete(item)}
                        aria-label={`Delete ${item.title}`}
                        title="Delete track"
                      >
                        <IconTrash className="size-4 text-destructive" />
                      </Button>
                    </div>
                  </div>

                  {analysis ? (
                    <div className="space-y-2.5 border-t border-border/45 pt-2.5">
                      {/* Accessible 72-bar Waveform Scrubber (REC-50) */}
                      <TrackWaveformScrubber
                        item={item}
                        analysis={analysis}
                        isAuditioningThis={auditioning?.trackId === item.id}
                        playheadSec={auditionCurrentSec}
                        onSeek={(sec) =>
                          handleAuditionTimestamp(item, sec, "waveform", "Waveform", 0)
                        }
                      />

                      {/* Auditionable Markers */}
                      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                        <span className="border border-emerald-500/35 bg-emerald-500/10 px-2 py-1 text-xs font-medium text-emerald-300">
                          {analysis.barsSec.length} bars
                        </span>
                        {analysis.drops.map((d, i) => {
                          const kind = d.kind ?? "drop";
                          const kindMeta = MARKER_KIND_META[kind] ?? MARKER_KIND_META.drop;
                          const markerKey = d.id || `${kind}-${i}-${d.dropImpactSec}`;
                          const isPlayingThis =
                            auditioning?.trackId === item.id &&
                            auditioning.markerKey === markerKey;
                          const shortPrefix = d.label?.trim() || kindMeta.shortLabel;

                          return (
                            <span
                              key={markerKey}
                              className={cn(
                                "inline-flex items-center border transition-colors",
                                isPlayingThis ? kindMeta.pillActive : kindMeta.pillIdle,
                              )}
                            >
                              <button
                                type="button"
                                onClick={() =>
                                  handleAuditionTimestamp(
                                    item,
                                    d.dropImpactSec,
                                    markerKey,
                                    shortPrefix,
                                  )
                                }
                                title={`Audition ${shortPrefix} (${formatSec(d.dropImpactSec)}, plays 2s early)`}
                                className="inline-flex min-h-8 cursor-pointer items-center gap-1.5 px-2.5 py-1 text-xs"
                              >
                                {isPlayingThis ? (
                                  <IconPlayerStop className="size-3 shrink-0" />
                                ) : (
                                  <IconPlayerPlay className="size-3 shrink-0 opacity-80" />
                                )}
                                <span>
                                  {shortPrefix}
                                  {isMultiBpm && d.bpm ? ` · ${d.bpm}` : ""}:{" "}
                                  {formatSec(d.dropImpactSec)}
                                </span>
                                {d.isManual ? (
                                  <span
                                    title="Manual marker"
                                    className="border border-current/35 px-1 text-[0.6rem] uppercase"
                                  >
                                    Custom
                                  </span>
                                ) : null}
                              </button>
                              <button
                                type="button"
                                disabled={isSavingMeta}
                                onClick={() => void handleRemoveMarker(item, d, i, shortPrefix)}
                                aria-label={`Remove ${shortPrefix} marker`}
                                title="Remove marker"
                                className="inline-flex min-h-8 min-w-7 cursor-pointer items-center justify-center border-l border-current/20 px-2 opacity-65 transition-colors hover:bg-rose-500/25 hover:text-rose-200 hover:opacity-100"
                              >
                                ×
                              </button>
                            </span>
                          );
                        })}

                        <button
                          type="button"
                          onClick={() => {
                            const opening = addingMarkerTrackId !== item.id;
                            setAddingMarkerTrackId(opening ? item.id : null);
                            setNewMarkerTimeInput(
                              opening && auditioning?.trackId === item.id
                                ? formatSec(auditionCurrentSec)
                                : "",
                            );
                            setNewMarkerLabelInput("");
                          }}
                          title="Add manual Drop, Kick Switch, Kickroll, or Highlight marker"
                          className="inline-flex min-h-8 cursor-pointer items-center gap-1 border border-dashed border-border/75 px-2.5 text-xs text-muted-foreground transition-colors hover:border-violet-400/60 hover:text-foreground"
                        >
                          <IconPlus className="size-3.5" />
                          <span>Marker</span>
                        </button>
                      </div>

                      {analysis.preDrops && analysis.preDrops.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                          <span className="text-[0.7rem] font-medium text-muted-foreground/85">
                            Pre-drop / Verse (ignored by auto-edit):
                          </span>
                          {analysis.preDrops.map((p, pIdx) => {
                            const preKey = p.id || `predrop-${pIdx}-${p.dropImpactSec}`;
                            const isPlayingThis =
                              auditioning?.trackId === item.id &&
                              auditioning.markerKey === preKey;
                            const labelText = p.label?.trim() || `Pre-drop ${pIdx + 1}`;
                            const lufsHint =
                              p.lufs !== undefined ? ` • ${p.lufs.toFixed(1)} LUFS` : "";
                            return (
                              <span
                                key={preKey}
                                className={cn(
                                  "inline-flex items-center border transition-colors",
                                  isPlayingThis
                                    ? MARKER_KIND_META.pre_drop.pillActive
                                    : MARKER_KIND_META.pre_drop.pillIdle,
                                )}
                              >
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleAuditionTimestamp(
                                      item,
                                      p.dropImpactSec,
                                      preKey,
                                      labelText,
                                    )
                                  }
                                  title={`Audition ${labelText} (${formatSec(p.dropImpactSec)}–${formatSec(p.endSec)}${lufsHint})`}
                                  className="inline-flex min-h-7 cursor-pointer items-center gap-1.5 px-2 py-0.5 text-[0.72rem]"
                                >
                                  {isPlayingThis ? (
                                    <IconPlayerStop className="size-3 shrink-0" />
                                  ) : (
                                    <IconPlayerPlay className="size-3 shrink-0 opacity-75" />
                                  )}
                                  <span>
                                    {labelText}: {formatSec(p.dropImpactSec)}
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  disabled={isSavingMeta}
                                  onClick={() => void handlePromotePreDrop(item, p, pIdx)}
                                  aria-label={`Promote ${labelText} to Drop`}
                                  title="Promote to Drop (included in auto-edit)"
                                  className="inline-flex min-h-7 cursor-pointer items-center gap-0.5 border-l border-current/20 px-2 text-[0.68rem] font-semibold text-violet-300/90 transition-colors hover:bg-primary/25 hover:text-violet-100"
                                >
                                  <IconChevronUp className="size-3" />
                                  <span>Drop</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={isSavingMeta}
                                  onClick={() => void handleRemovePreDrop(item, p, pIdx)}
                                  aria-label={`Dismiss ${labelText}`}
                                  title="Dismiss pre-drop"
                                  className="inline-flex min-h-7 min-w-6 cursor-pointer items-center justify-center border-l border-current/20 px-1.5 opacity-60 transition-colors hover:bg-rose-500/25 hover:text-rose-200 hover:opacity-100"
                                >
                                  ×
                                </button>
                              </span>
                            );
                          })}
                        </div>
                      ) : null}

                      {addingMarkerTrackId === item.id ? (
                        <div className="flex flex-wrap items-center gap-2 border border-violet-400/35 bg-card/65 p-2.5 text-xs">
                          <StudioSelect
                            aria-label="Marker type"
                            value={newMarkerKind}
                            onChange={(e) => setNewMarkerKind(e.target.value as ManualMarkerKind)}
                            wrapperClassName="w-34"
                            className="h-8 text-xs"
                          >
                            <option value="drop">Drop</option>
                            <option value="kick_switch">Kick Switch</option>
                            <option value="kickroll">Kickroll</option>
                            <option value="highlight">Highlight</option>
                          </StudioSelect>
                          <input
                            type="text"
                            aria-label="Marker timestamp"
                            value={newMarkerTimeInput}
                            onChange={(e) => setNewMarkerTimeInput(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                void handleAddManualMarker(item);
                              }
                            }}
                            placeholder="m:ss (e.g. 1:15)"
                            className="h-8 w-28 border border-border/75 bg-background px-2 font-mono text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                          />
                          <input
                            type="text"
                            aria-label="Custom marker label (optional)"
                            value={newMarkerLabelInput}
                            onChange={(e) => setNewMarkerLabelInput(e.target.value)}
                            maxLength={48}
                            placeholder="Label (optional)"
                            className="h-8 min-w-28 flex-1 border border-border/75 bg-background px-2 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                          />
                          <Button
                            type="button"
                            size="xs"
                            disabled={isSavingMeta}
                            onClick={() => void handleAddManualMarker(item)}
                          >
                            Add
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            onClick={() => setAddingMarkerTrackId(null)}
                          >
                            Cancel
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  ) : hasAudio ? (
                    <div className="flex items-center justify-between border-t border-border/45 pt-2.5 text-xs text-muted-foreground">
                      <span>{isQueued ? "Queued for analysis…" : "Not analyzed yet"}</span>
                      <button
                        type="button"
                        disabled={isAnalyzing || isQueued}
                        onClick={() => void handleAnalyzeTrack(item.id, item.title)}
                        className="cursor-pointer font-semibold text-violet-300 hover:text-violet-200 hover:underline disabled:opacity-50"
                      >
                        {isAnalyzing || isQueued ? "Analyzing..." : "Analyze beats & drops →"}
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between border-t border-border/45 pt-2.5 text-xs text-muted-foreground">
                      <span>No master audio attached</span>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingItem(item);
                          setTrackDialogOpen(true);
                        }}
                        className="cursor-pointer font-semibold text-violet-300 hover:text-violet-200 hover:underline"
                      >
                        Upload WAV / MP3 →
                      </button>
                    </div>
                  )}

                  {/* Quick cross-links when inside Music & Releases */}
                  {onCreateRolloutForTrack || onOpenStoryForTrack ? (
                    <div className="flex flex-wrap items-center gap-1.5 border-t border-border/45 pt-2">
                      {onCreateRolloutForTrack ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          onClick={() => onCreateRolloutForTrack(item)}
                        >
                          <IconRocket className="size-3.5 text-violet-300" />
                          <span>Plan Rollout</span>
                        </Button>
                      ) : null}
                      {onOpenStoryForTrack ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          onClick={() => onOpenStoryForTrack(item)}
                        >
                          <IconPhotoSpark className="size-3.5 text-violet-300" />
                          <span>Story Card</span>
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </CardContent>

      {/* Unified Add / Edit Track & Release Modal */}
      <UnifiedTrackEditorModal
        open={trackDialogOpen}
        onOpenChange={setTrackDialogOpen}
        editingItem={editingItem}
        profile={profile}
        onSaved={onRefresh}
      />

      {/* Confirm Delete Track */}
      <ConfirmActionDialog
        open={Boolean(trackToDelete)}
        onOpenChange={(open) => !open && setTrackToDelete(null)}
        title="Remove track from catalog?"
        description={`"${trackToDelete?.title || "This track"}" and its cached beat grid / drop markers will be removed from your studio catalog.`}
        confirmLabel="Remove Track"
        variant="destructive"
        isPending={isDeletingTrack}
        onConfirm={confirmDeleteTrack}
      />
    </Card>
  );
}
