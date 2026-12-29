import {
  IconChevronDown,
  IconChevronUp,
  IconDisc,
  IconLink,
  IconLoader2,
  IconUpload,
  IconX,
} from "@tabler/icons-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { resolvePublicAssetUrl } from "@lilsbd/catalog/urls";
import type {
  ArtistCatalogItemRecord,
  ArtistProfileRecord,
  CatalogItemType,
} from "@lilsbd/db/schema";
import { Badge } from "@lilsbd/ui/components/badge";
import { Button } from "@lilsbd/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@lilsbd/ui/components/dialog";
import { Switch } from "@lilsbd/ui/components/switch";
import { cn } from "@lilsbd/ui/lib/utils";
import { uploadMediaWithOptimization } from "#/lib/chunked-uploader";
import { importTrackLinksServerFn, upsertCatalogItemServerFn } from "#/server/socials";
import { StudioSelect, useRegisterStudioDirty } from "./studio-ui";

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
  const [importUrl, setImportUrl] = useState("");
  const [isImportingUrl, setIsImportingUrl] = useState(false);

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
    setImportUrl("");
  }, [open, editingItem, defaultExpandLinks, profile.stageName]);

  const handleImportFromUrl = async () => {
    const trimmed = importUrl.trim();
    if (!trimmed) {
      toast.error("Paste a Spotify, SoundCloud, YouTube, or Apple Music URL first.");
      return;
    }
    setIsImportingUrl(true);
    try {
      const meta = await importTrackLinksServerFn({ data: { url: trimmed } });
      if (meta.title) setItemTitle(meta.title);
      if (meta.artists.length > 0) setItemArtistsText(meta.artists.join(", "));
      if (meta.artworkUrl) setItemArtwork(meta.artworkUrl);
      if (meta.streamingLinks.spotify) setItemSpotify(meta.streamingLinks.spotify);
      if (meta.streamingLinks.soundcloud) setItemSoundcloud(meta.streamingLinks.soundcloud);
      if (meta.streamingLinks.youtube) setItemYoutube(meta.streamingLinks.youtube);
      if (meta.streamingLinks.youtubeMusic) setItemYoutubeMusic(meta.streamingLinks.youtubeMusic);
      if (meta.streamingLinks.appleMusic) setItemAppleMusic(meta.streamingLinks.appleMusic);
      setLinksExpanded(true);
      setIsDirty(true);
      setImportUrl("");
      toast.success(`Imported metadata from ${meta.platform} (${meta.title})`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not import track metadata.");
    } finally {
      setIsImportingUrl(false);
    }
  };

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
          <div className="rounded-[4px] border border-border bg-well p-3">
            <label
              htmlFor={`${idPrefix}-import-url`}
              className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground"
            >
              <IconLink className="size-3.5 text-violet-300" />
              <span>1-Paste Auto-Import (Spotify, SoundCloud, YouTube, or Apple Music URL)</span>
            </label>
            <div className="flex items-center gap-2">
              <input
                id={`${idPrefix}-import-url`}
                type="url"
                value={importUrl}
                onChange={(e) => setImportUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleImportFromUrl();
                  }
                }}
                placeholder="https://open.spotify.com/track/..."
                className="h-8 min-w-0 flex-1 rounded-[4px] border border-border bg-background/85 px-2.5 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
              />
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={isImportingUrl || !importUrl.trim()}
                onClick={() => void handleImportFromUrl()}
              >
                {isImportingUrl ? (
                  <IconLoader2 className="size-3.5 animate-spin" />
                ) : (
                  <IconLink className="size-3.5" />
                )}
                <span>Import</span>
              </Button>
            </div>
          </div>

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
