import {
  IconLoader2,
  IconMusic,
  IconScissors,
  IconSubtitles,
  IconWand,
} from "@tabler/icons-react";
import { useEffect, useId, useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@lilsbd/ui/components/button";
import { Label } from "@lilsbd/ui/components/label";
import { Switch } from "@lilsbd/ui/components/switch";
import { Textarea } from "@lilsbd/ui/components/textarea";
import type {
  ArtistCatalogItemRecord,
  CaptionStylePreset,
  SilenceCutMode,
  SocialPostRecord,
  TimedCaptionWord,
} from "@lilsbd/db/schema";
import { cn } from "@lilsbd/ui/lib/utils";
import { renderCreatorVideoServerFn } from "#/server/socials";
import { StudioSelect, StudioStamp } from "./studio-ui";

interface CreatorEditControlsProps {
  post: SocialPostRecord;
  catalog: ArtistCatalogItemRecord[];
  disabled?: boolean;
  onQueued: () => Promise<void>;
}

const SILENCE_MODES: Array<{ id: SilenceCutMode; label: string }> = [
  { id: "off", label: "Off" },
  { id: "natural", label: "Natural" },
  { id: "tight", label: "Tight" },
];

/**
 * Reconciles user-edited transcript plain text back onto existing word timestamps
 * so artists can fix spelling/typos without triggering a new AI transcription call.
 */
function reconcileEditedTranscript(
  original: TimedCaptionWord[],
  editedText: string,
): TimedCaptionWord[] | undefined {
  const newWords = editedText
    .trim()
    .split(/\s+/)
    .map((w) => w.trim())
    .filter(Boolean);
  if (newWords.length === 0 || original.length === 0) return undefined;

  if (newWords.length === original.length) {
    return original.map((w, idx) => ({
      word: newWords[idx]!,
      startSec: w.startSec,
      endSec: w.endSec,
    }));
  }

  const minStart = original[0]!.startSec;
  const maxEnd = Math.max(minStart + 0.5, original[original.length - 1]!.endSec);
  const step = (maxEnd - minStart) / newWords.length;
  return newWords.map((word, idx) => ({
    word,
    startSec: Number((minStart + idx * step).toFixed(3)),
    endSec: Number((minStart + (idx + 1) * step).toFixed(3)),
  }));
}

export function CreatorEditControls({
  post,
  catalog,
  disabled = false,
  onQueued,
}: CreatorEditControlsProps) {
  const idPrefix = useId();
  const saved = post.editRecipe?.creatorEdit;
  const existingTranscript = saved?.transcript ?? [];

  const tracksWithAudio = useMemo(
    () => catalog.filter((t) => Boolean(t.masterAudioPath || t.audioPreviewUrl)),
    [catalog],
  );

  const [silenceCutMode, setSilenceCutMode] = useState<SilenceCutMode>(
    saved?.silenceCutMode ?? "natural",
  );
  const [captionsEnabled, setCaptionsEnabled] = useState<boolean>(
    saved?.captionsEnabled ?? true,
  );
  const [captionStyle, setCaptionStyle] = useState<CaptionStylePreset>(
    saved?.captionStyle ?? "studio_clean",
  );
  const [backgroundTrackId, setBackgroundTrackId] = useState<string>(
    saved?.backgroundTrackId ?? "",
  );
  const [musicVolumeDb, setMusicVolumeDb] = useState<string>(
    String(saved?.musicVolumeDb ?? -18),
  );
  const [transcriptDraft, setTranscriptDraft] = useState<string>(() =>
    existingTranscript.map((w) => w.word).join(" "),
  );
  const [isRendering, setIsRendering] = useState(false);

  // Sync freshly transcribed captions into the editor when a background render completes
  const serverTranscriptText = useMemo(
    () => existingTranscript.map((w) => w.word).join(" "),
    [existingTranscript],
  );
  useEffect(() => {
    if (serverTranscriptText && !transcriptDraft.trim()) {
      setTranscriptDraft(serverTranscriptText);
    }
  }, [serverTranscriptText, transcriptDraft]);

  const handleRender = async () => {
    setIsRendering(true);
    try {
      const editedTranscript =
        captionsEnabled && existingTranscript.length > 0 && transcriptDraft.trim()
          ? reconcileEditedTranscript(existingTranscript, transcriptDraft)
          : undefined;

      await renderCreatorVideoServerFn({
        data: {
          postId: post.id,
          silenceCutMode,
          captionsEnabled,
          captionStyle,
          ...(editedTranscript ? { transcript: editedTranscript } : {}),
          backgroundTrackId: backgroundTrackId || null,
          musicVolumeDb: Number(musicVolumeDb) || -18,
        },
      });
      toast.success("Queued Creator Retention Edit", {
        description: "Cutting dead air, burning kinetic captions, and mixing audio in background.",
      });
      await onQueued();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not queue Creator Retention Edit");
    } finally {
      setIsRendering(false);
    }
  };

  return (
    <div className="space-y-3 border-t border-border pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <IconWand className="size-3.5 text-violet-300" />
          <span className="text-xs font-semibold text-foreground">
            Creator Retention Edit
          </span>
          <StudioStamp tone="info">No CapCut</StudioStamp>
        </div>
        <Button
          type="button"
          size="xs"
          disabled={disabled || isRendering || !post.videoUrl}
          onClick={() => void handleRender()}
        >
          {isRendering ? <IconLoader2 className="size-3.5 animate-spin" /> : null}
          <span>Render Retention Edit</span>
        </Button>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        {/* Silence Jump-Cutting */}
        <div className="space-y-1">
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
            <IconScissors className="size-3" />
            <span>Silence Jump-Cut</span>
          </span>
          <div
            role="group"
            aria-label="Silence jump-cut mode"
            className="grid grid-cols-3 rounded-[4px] border border-border bg-well p-0.5 text-[11px]"
          >
            {SILENCE_MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                aria-pressed={silenceCutMode === m.id}
                onClick={() => setSilenceCutMode(m.id)}
                className={cn(
                  "h-7 cursor-pointer rounded-[3px] font-medium transition-colors",
                  silenceCutMode === m.id
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        {/* Auto Word-Level Captions */}
        <div className="space-y-1">
          <div className="flex items-center justify-between">
            <Label
              htmlFor={`${idPrefix}-captions`}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground"
            >
              <IconSubtitles className="size-3" />
              <span>Word-Level Captions</span>
            </Label>
            <Switch
              id={`${idPrefix}-captions`}
              checked={captionsEnabled}
              onCheckedChange={setCaptionsEnabled}
            />
          </div>
          <StudioSelect
            id={`${idPrefix}-cap-style`}
            aria-label="Caption visual style"
            disabled={!captionsEnabled}
            value={captionStyle}
            onChange={(e) => setCaptionStyle(e.target.value as CaptionStylePreset)}
          >
            <option value="studio_clean">Studio Clean (Violet Active Word)</option>
            <option value="kinetic_pop">Kinetic Pop (Bold Uppercase)</option>
            <option value="minimal_mono">Minimal Mono (Amber Active Word)</option>
          </StudioSelect>
        </div>
      </div>

      {/* Auto-Ducked Background Catalog Track */}
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_140px]">
        <div className="space-y-1">
          <Label
            htmlFor={`${idPrefix}-bg-track`}
            className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground"
          >
            <IconMusic className="size-3" />
            <span>Background Track (Auto-Ducked Under Voice)</span>
          </Label>
          <StudioSelect
            id={`${idPrefix}-bg-track`}
            value={backgroundTrackId}
            onChange={(e) => setBackgroundTrackId(e.target.value)}
          >
            <option value="">None (Voice Only)</option>
            {tracksWithAudio.map((t) => (
              <option key={t.id} value={t.id}>
                {t.title} ({Math.round(t.audioAnalysis?.bpm || t.bpm || 128)} BPM)
              </option>
            ))}
          </StudioSelect>
        </div>

        <div className="space-y-1">
          <Label
            htmlFor={`${idPrefix}-bg-vol`}
            className="block text-[11px] font-medium text-muted-foreground"
          >
            Music Level
          </Label>
          <StudioSelect
            id={`${idPrefix}-bg-vol`}
            disabled={!backgroundTrackId}
            value={musicVolumeDb}
            onChange={(e) => setMusicVolumeDb(e.target.value)}
          >
            <option value="-22">Subtle (-22 dB)</option>
            <option value="-18">Balanced (-18 dB)</option>
            <option value="-14">Forward (-14 dB)</option>
          </StudioSelect>
        </div>
      </div>

      {/* Editable Transcript (when already transcribed — zero AI cost to fix typos & re-burn) */}
      {captionsEnabled && existingTranscript.length > 0 ? (
        <div className="space-y-1">
          <Label htmlFor={`${idPrefix}-transcript`} className="text-[11px] text-muted-foreground">
            Transcript ({existingTranscript.length} words — fix any typo and click Render to
            re-burn without re-transcribing)
          </Label>
          <Textarea
            id={`${idPrefix}-transcript`}
            rows={2}
            value={transcriptDraft}
            onChange={(e) => setTranscriptDraft(e.target.value)}
            className="bg-well text-xs"
          />
        </div>
      ) : null}
    </div>
  );
}
