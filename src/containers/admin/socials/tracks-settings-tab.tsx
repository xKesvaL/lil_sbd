import {
  IconAlertTriangle,
  IconBrandDiscord,
  IconCalendarClock,
  IconCheck,
  IconCopy,
  IconDatabase,
  IconDisc,
  IconEdit,
  IconKey,
  IconLoader2,
  IconLock,
  IconLockOpen,
  IconPlayerPlay,
  IconPlayerStop,
  IconPlugConnected,
  IconPlus,
  IconRefresh,
  IconServer,
  IconTrash,
  IconUpload,
  IconWaveSine,
} from "@tabler/icons-react";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "#/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "#/components/ui/dialog";
import { Switch } from "#/components/ui/switch";
import type {
  ArtistCatalogItemRecord,
  ArtistProfileRecord,
  BackgroundJobRecord,
  CatalogItemType,
  ColorGradePreset,
  EditPreset,
  HashtagPresetRecord,
  PublishablePlatform,
  TrackSectionKind,
} from "#/db/schema";
import { cn } from "#/lib/utils";
import {
  analyzeAllCatalogTracksServerFn,
  analyzeCatalogTrackServerFn,
  createHashtagPresetServerFn,
  deleteCatalogItemServerFn,
  deleteHashtagPresetServerFn,
  disconnectSocialAccountServerFn,
  runMediaCleanupNowServerFn,
  runReadinessProbesServerFn,
  sendWeeklyDigestNowServerFn,
  syncLilSbdCatalogServerFn,
  testDiscordWebhookServerFn,
  testSocialConnectionServerFn,
  updateArtistProfileServerFn,
  updateTrackAudioMetadataServerFn,
  upsertCatalogItemServerFn,
  upsertSocialConnectionServerFn,
} from "#/server/socials";
import type {
  ReadinessProbeId,
  ReadinessProbeResult,
  StudioReminder,
} from "#/server/readiness-probes.server";
import {
  COLOR_GRADE_LIST,
  COLOR_GRADE_META,
  COMMON_TIMEZONES,
  PLATFORM_META,
  PUBLISHABLE_PLATFORMS,
  type SafeSocialConnection,
  type SettingsSection,
  type StorageStatsSummary,
  WEEKDAY_OPTIONS,
} from "./social-constants";
import { ConfirmActionDialog, StudioSelect } from "./studio-ui";

interface SystemDiagnostics {
  ffmpegAvailable: boolean;
  publicHttpsReady: boolean;
  publicBaseUrl: string;
  storageMode: "s3_r2" | "local_nvme";
  geminiConfigured: boolean;
  geminiModel: string;
  cronSecretConfigured?: boolean;
  discordWebhookConfigured?: boolean;
}

interface TracksSettingsTabProps {
  profile: ArtistProfileRecord;
  catalog: ArtistCatalogItemRecord[];
  hashtagPresets: HashtagPresetRecord[];
  connections: SafeSocialConnection[];
  oauthEnvConfigured: Record<PublishablePlatform, boolean>;
  storageStats?: StorageStatsSummary;
  diagnostics?: SystemDiagnostics;
  setupReminders?: StudioReminder[];
  recentJobs?: BackgroundJobRecord[];
  activeSection?: SettingsSection;
  onChangeSection?: (section: SettingsSection) => void;
  onNavigateTab?: (tab: "create" | "queue" | "vault" | "releases") => void;
  onRefresh: () => Promise<void>;
}

const PLATFORM_SETUP_GUIDES: Record<
  PublishablePlatform,
  {
    idLabel: string;
    idPlaceholder: string;
    tokenLabel: string;
    helperText: string;
    oauthEnvHint: string;
  }
> = {
  instagram_reels: {
    idLabel: "IG Business ID (or 'auto' to auto-detect)",
    idPlaceholder: "auto",
    tokenLabel: "Meta Access Token",
    helperText:
      "Works in Meta App Development Mode without App Review. Paste a token with instagram_basic, instagram_content_publish, pages_show_list and leave ID as 'auto'.",
    oauthEnvHint: "META_APP_ID & META_APP_SECRET",
  },
  tiktok: {
    idLabel: "TikTok Open ID (or 'auto' to auto-detect)",
    idPlaceholder: "auto",
    tokenLabel: "TikTok OAuth Access Token",
    helperText:
      "Default mode is Inbox Draft Push (video.upload scope), which delivers the rendered .mp4 straight to your TikTok app notifications.",
    oauthEnvHint: "TIKTOK_CLIENT_KEY & TIKTOK_CLIENT_SECRET",
  },
  youtube_shorts: {
    idLabel: "YouTube Channel ID (or 'auto')",
    idPlaceholder: "auto",
    tokenLabel: "Google OAuth Access Token",
    helperText:
      "Uploads vertical videos with #Shorts via YouTube Data API v3. Use 1-click OAuth to store a refresh token that renews automatically.",
    oauthEnvHint: "GOOGLE_CLIENT_ID & GOOGLE_CLIENT_SECRET",
  },
};

function formatSec(sec: number): string {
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
  if (item.audioPreviewUrl?.trim()) return item.audioPreviewUrl.trim();
  const master = item.masterAudioPath?.trim();
  if (!master) return null;
  if (master.startsWith("/") || master.startsWith("http://") || master.startsWith("https://")) {
    return master;
  }
  return `/api/socials/media/${master}`;
}

function formatMb(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function TracksSettingsTab({
  profile,
  catalog,
  hashtagPresets,
  connections,
  oauthEnvConfigured,
  storageStats,
  diagnostics,
  setupReminders = [],
  recentJobs = [],
  activeSection = "catalog",
  onChangeSection,
  onNavigateTab,
  onRefresh,
}: TracksSettingsTabProps) {
  const idPrefix = useId();
  const [localSection, setLocalSection] = useState<SettingsSection>(activeSection);
  const currentSection = onChangeSection ? activeSection : localSection;
  const setSection = (next: SettingsSection) => {
    if (onChangeSection) onChangeSection(next);
    else setLocalSection(next);
  };

  // Autopilot Cadence & Audio/Edit Settings state (string-backed numbers prevent backspace snap-back)
  const initialCadenceDays = profile.cadenceDays?.length ? profile.cadenceDays : [1, 3, 5, 0];
  const [stageName, setStageName] = useState(profile.stageName);
  const [defaultBioLink, setDefaultBioLink] = useState(profile.defaultBioLink);
  const [timezone, setTimezone] = useState(profile.timezone || "Europe/Paris");
  const [cadenceDays, setCadenceDays] = useState<number[]>(initialCadenceDays);
  const [cadenceTime, setCadenceTime] = useState(profile.cadenceTime || "18:00");
  const [avoidConsecutiveTrack, setAvoidConsecutiveTrack] = useState(
    profile.avoidConsecutiveTrack ?? true,
  );
  const [fullAutopilot, setFullAutopilot] = useState(profile.fullAutopilot ?? false);
  const [defaultEditPreset, setDefaultEditPreset] = useState<EditPreset>(
    profile.defaultEditPreset || "punchy",
  );
  const [defaultColorGrade, setDefaultColorGrade] = useState<ColorGradePreset>(
    profile.defaultColorGrade || "clean_natural",
  );
  const [burnHookOverlay, setBurnHookOverlay] = useState(profile.burnHookOverlay ?? false);
  const [autoFirstComment, setAutoFirstComment] = useState(profile.autoFirstComment ?? true);
  const [audioHeadroomDb, setAudioHeadroomDb] = useState(String(profile.audioHeadroomDb ?? -1.5));
  const [rawRetentionDays, setRawRetentionDays] = useState(String(profile.rawRetentionDays ?? 7));
  const [renderedRetentionDays, setRenderedRetentionDays] = useState(
    String(profile.renderedRetentionDays ?? 90),
  );
  const [storageCapGb, setStorageCapGb] = useState(String(profile.storageCapGb ?? 8));
  const [geminiModel, setGeminiModel] = useState(profile.geminiModel ?? "");
  const [discordWebhookUrl, setDiscordWebhookUrl] = useState(profile.discordWebhookUrl ?? "");
  const [isTestingDiscord, setIsTestingDiscord] = useState(false);
  const [isSendingDigest, setIsSendingDigest] = useState(false);
  const [isSavingSettings, setIsSavingSettings] = useState(false);
  const [probeResults, setProbeResults] = useState<Partial<Record<ReadinessProbeId, ReadinessProbeResult>>>({});
  const [isProbingAll, setIsProbingAll] = useState(false);
  const [probingSingleId, setProbingSingleId] = useState<ReadinessProbeId | null>(null);

  const handleRunReadinessProbes = async (probeIds?: ReadinessProbeId[]) => {
    const isSingle = Boolean(probeIds && probeIds.length === 1);
    if (isSingle) {
      setProbingSingleId(probeIds![0]!);
    } else {
      setIsProbingAll(true);
    }
    try {
      const res = await runReadinessProbesServerFn({
        data: probeIds ? { probeIds } : undefined,
      });
      setProbeResults((prev) => {
        const next = { ...prev };
        for (const r of res.results) {
          next[r.id] = r;
        }
        return next;
      });
      const failedCount = res.results.filter((r) => r.status === "failed").length;
      if (failedCount > 0) {
        toast.error(
          `${failedCount} live check${failedCount === 1 ? "" : "s"} failed — see details below.`,
        );
      } else {
        toast.success(
          isSingle
            ? `${res.results[0]?.label ?? "Check"} verified.`
            : `All ${res.results.length} live system checks completed.`,
        );
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Live health check failed");
    } finally {
      setIsProbingAll(false);
      setProbingSingleId(null);
    }
  };

  const isSettingsDirty =
    stageName !== profile.stageName ||
    defaultBioLink !== profile.defaultBioLink ||
    timezone !== (profile.timezone || "Europe/Paris") ||
    JSON.stringify([...cadenceDays].sort()) !== JSON.stringify([...initialCadenceDays].sort()) ||
    cadenceTime !== (profile.cadenceTime || "18:00") ||
    avoidConsecutiveTrack !== (profile.avoidConsecutiveTrack ?? true) ||
    fullAutopilot !== (profile.fullAutopilot ?? false) ||
    defaultEditPreset !== (profile.defaultEditPreset || "punchy") ||
    defaultColorGrade !== (profile.defaultColorGrade || "clean_natural") ||
    burnHookOverlay !== (profile.burnHookOverlay ?? false) ||
    autoFirstComment !== (profile.autoFirstComment ?? true) ||
    audioHeadroomDb !== String(profile.audioHeadroomDb ?? -1.5) ||
    rawRetentionDays !== String(profile.rawRetentionDays ?? 7) ||
    renderedRetentionDays !== String(profile.renderedRetentionDays ?? 90) ||
    storageCapGb !== String(profile.storageCapGb ?? 8) ||
    geminiModel !== (profile.geminiModel ?? "") ||
    discordWebhookUrl !== (profile.discordWebhookUrl ?? "");

  // Connected Social Accounts state
  const [configuringPlatform, setConfiguringPlatform] = useState<PublishablePlatform | null>(
    null,
  );
  const [testingPlatform, setTestingPlatform] = useState<PublishablePlatform | null>(null);
  const [isSavingConnection, setIsSavingConnection] = useState(false);
  const [disconnectingPlatform, setDisconnectingPlatform] = useState<PublishablePlatform | null>(
    null,
  );
  const [isDisconnecting, setIsDisconnecting] = useState(false);
  const [connAccountName, setConnAccountName] = useState("");
  const [connExternalId, setConnExternalId] = useState("");
  const [connAccessToken, setConnAccessToken] = useState("");
  const [connRefreshToken, setConnRefreshToken] = useState("");
  const [connTiktokMode, setConnTiktokMode] = useState<"inbox" | "direct">("inbox");
  const [connYoutubePrivacy, setConnYoutubePrivacy] = useState<
    "public" | "unlisted" | "private"
  >("public");

  // Track Catalog state
  const [isSyncing, setIsSyncing] = useState(false);
  const [trackDialogOpen, setTrackDialogOpen] = useState(false);
  const [editingItemId, setEditingItemId] = useState<string | undefined>(undefined);
  const [itemType, setItemType] = useState<CatalogItemType>("track");
  const [itemTitle, setItemTitle] = useState("");
  const [itemAlbum, setItemAlbum] = useState("");
  const [itemReleaseDate, setItemReleaseDate] = useState(new Date().toISOString().slice(0, 10));
  const [itemBpm, setItemBpm] = useState("200");
  const [itemSpotify, setItemSpotify] = useState("");
  const [itemSoundcloud, setItemSoundcloud] = useState("");
  const [itemArtwork, setItemArtwork] = useState("");
  const [itemMasterAudioPath, setItemMasterAudioPath] = useState("");
  const [itemAudioPreviewUrl, setItemAudioPreviewUrl] = useState("");
  const [isUploadingMaster, setIsUploadingMaster] = useState(false);
  const [isSavingTrack, setIsSavingTrack] = useState(false);
  const [trackToDelete, setTrackToDelete] = useState<ArtistCatalogItemRecord | null>(null);
  const [isDeletingTrack, setIsDeletingTrack] = useState(false);
  const [analyzingTrackId, setAnalyzingTrackId] = useState<string | null>(null);
  const [isAnalyzingAll, setIsAnalyzingAll] = useState(false);
  const masterInputRef = useRef<HTMLInputElement | null>(null);

  // Audio Brain v2 interactive audition & manual marker state
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [auditioning, setAuditioning] = useState<{
    trackId: string;
    trackTitle: string;
    markerKey: string;
    label: string;
    targetSec: number;
  } | null>(null);
  const [addingMarkerTrackId, setAddingMarkerTrackId] = useState<string | null>(null);
  const [newMarkerKind, setNewMarkerKind] = useState<TrackSectionKind>("highlight");
  const [newMarkerTimeInput, setNewMarkerTimeInput] = useState("");
  const [editingBpmTrackId, setEditingBpmTrackId] = useState<string | null>(null);
  const [editingBpmValue, setEditingBpmValue] = useState<string>("200");
  const [savingMetaTrackId, setSavingMetaTrackId] = useState<string | null>(null);

  // Hashtag Presets state
  const [showAddPreset, setShowAddPreset] = useState(false);
  const [presetName, setPresetName] = useState("");
  const [presetTagsInput, setPresetTagsInput] = useState("");
  const [presetToDelete, setPresetToDelete] = useState<HashtagPresetRecord | null>(null);
  const [isDeletingPreset, setIsDeletingPreset] = useState(false);
  const [isRunningCleanup, setIsRunningCleanup] = useState(false);

  const activeAnalyzeJobs = recentJobs.filter(
    (j) => j.jobType === "analyze_track" && (j.status === "queued" || j.status === "running"),
  );

  useEffect(() => {
    if (activeAnalyzeJobs.length === 0) return;
    const timer = setInterval(() => {
      void onRefresh();
    }, 2_000);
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
  };

  const handleAuditionTimestamp = (
    item: ArtistCatalogItemRecord,
    targetSec: number,
    markerKey: string,
    label: string,
    leadInSec = 2,
  ) => {
    if (auditioning?.trackId === item.id && auditioning.markerKey === markerKey) {
      stopAudition();
      return;
    }

    const url = resolveAuditionAudioUrl(item);
    if (!url) {
      toast.error("No playable audio URL found for this track.");
      return;
    }

    if (!audioRef.current) {
      audioRef.current = new Audio();
      audioRef.current.addEventListener("ended", () => setAuditioning(null));
    }

    const audio = audioRef.current;
    const seekTo = Math.max(0, Number((targetSec - leadInSec).toFixed(2)));
    const nextAbsoluteUrl =
      typeof window !== "undefined" ? new URL(url, window.location.origin).href : url;

    const startPlayback = () => {
      try {
        audio.currentTime = seekTo;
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
    });
  };

  const handleToggleBpmLock = async (item: ArtistCatalogItemRecord, overrideBpm?: number) => {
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
      await onRefresh();
      setEditingBpmTrackId(null);
      toast.success(
        nextLocked
          ? `Locked "${item.title}" to ${nextBpm} BPM (re-analyze to align grid)`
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
    markerId: string | undefined,
    markerIdx: number,
    label: string,
  ) => {
    setSavingMetaTrackId(item.id);
    try {
      await updateTrackAudioMetadataServerFn({
        data: {
          catalogItemId: item.id,
          ...(markerId ? { removeMarkerId: markerId } : { removeMarkerIndex: markerIdx }),
        },
      });
      await onRefresh();
      toast.success(`Removed ${label} marker`);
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
          },
        },
      });
      await onRefresh();
      setNewMarkerTimeInput("");
      setAddingMarkerTrackId(null);
      toast.success(`Added marker at ${formatSec(sec)}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not add marker");
    } finally {
      setSavingMetaTrackId(null);
    }
  };

  const handleRunCleanupNow = async () => {
    setIsRunningCleanup(true);
    try {
      const res = await runMediaCleanupNowServerFn();
      await onRefresh();
      const s = res.summary;
      const totalDeleted = s.scratchFilesDeleted + s.rawClipsDeleted + s.renderedVideosDeleted;
      toast.success(
        totalDeleted > 0
          ? `Cleaned ${totalDeleted} file(s) — freed ${formatMb(s.bytesFreed)}.`
          : "Storage is already clean — nothing expired yet.",
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Cleanup failed");
    } finally {
      setIsRunningCleanup(false);
    }
  };

  const toggleCadenceDay = (day: number) => {
    setCadenceDays((prev) =>
      prev.includes(day)
        ? prev.length > 1
          ? prev.filter((d) => d !== day)
          : prev
        : [...prev, day],
    );
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingSettings(true);
    const parsedHeadroom = Number(audioHeadroomDb);
    const parsedRawDays = Math.max(1, Math.min(90, Number(rawRetentionDays) || 7));
    const parsedRenderedDays = Math.max(7, Math.min(3650, Number(renderedRetentionDays) || 90));
    const parsedCapGb = Math.max(1, Math.min(500, Number(storageCapGb) || 8));

    try {
      await updateArtistProfileServerFn({
        data: {
          stageName: stageName.trim() || "LIL SBD",
          genre: profile.genre,
          tagline: profile.tagline,
          primaryLanguage: "en",
          defaultBioLink: defaultBioLink.trim(),
          weeklyPostTarget: cadenceDays.length,
          timezone,
          cadenceDays,
          cadenceTime,
          avoidConsecutiveTrack,
          fullAutopilot,
          defaultEditPreset,
          defaultColorGrade,
          burnHookOverlay,
          autoFirstComment,
          audioHeadroomDb: Number.isFinite(parsedHeadroom) ? parsedHeadroom : -1.5,
          rawRetentionDays: parsedRawDays,
          renderedRetentionDays: parsedRenderedDays,
          storageCapGb: parsedCapGb,
          geminiModel: geminiModel.trim(),
          discordWebhookUrl: discordWebhookUrl.trim(),
        },
      });
      await onRefresh();
      toast.success("Saved Autopilot cadence & studio defaults.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save settings");
    } finally {
      setIsSavingSettings(false);
    }
  };

  const handleTestDiscordWebhook = async () => {
    if (!discordWebhookUrl.trim()) {
      toast.error("Paste a Discord webhook URL first.");
      return;
    }
    setIsTestingDiscord(true);
    try {
      const res = await testDiscordWebhookServerFn({
        data: { webhookUrl: discordWebhookUrl.trim() },
      });
      if (res.ok) {
        toast.success("Sent test alert to Discord! Click Save Defaults to store it.");
      } else {
        toast.error(res.error || "Discord webhook test failed");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Discord webhook test failed");
    } finally {
      setIsTestingDiscord(false);
    }
  };

  const handleSendWeeklyDigestNow = async () => {
    if (!discordWebhookUrl.trim()) {
      toast.error("Paste a Discord webhook URL first.");
      return;
    }
    setIsSendingDigest(true);
    try {
      const res = await sendWeeklyDigestNowServerFn({
        data: { webhookUrl: discordWebhookUrl.trim() },
      });
      if (res.ok) {
        toast.success("Sent Weekly Autopilot Digest to Discord!");
      } else {
        toast.error(res.error || "Could not send weekly digest");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not send weekly digest");
    } finally {
      setIsSendingDigest(false);
    }
  };

  const openConfigurePlatform = (platform: PublishablePlatform) => {
    const existing = connections.find((c) => c.platform === platform);
    setConfiguringPlatform(platform);
    setConnAccountName(
      existing?.accountName ?? `@${profile.stageName.toLowerCase().replace(/\s+/g, "")}`,
    );
    setConnExternalId(existing?.externalAccountId ?? "auto");
    setConnAccessToken("");
    setConnRefreshToken("");
    setConnTiktokMode(existing?.metadata?.tiktokPostMode ?? "inbox");
    setConnYoutubePrivacy(existing?.metadata?.youtubePrivacy ?? "public");
  };

  const handleSaveConnection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!configuringPlatform) return;

    const existing = connections.find((c) => c.platform === configuringPlatform);
    const tokenToUse = connAccessToken.trim() || (existing ? "__KEEP_EXISTING__" : "");
    if (!tokenToUse) {
      toast.error("Paste an Access Token to connect this account.");
      return;
    }

    setIsSavingConnection(true);
    try {
      await upsertSocialConnectionServerFn({
        data: {
          platform: configuringPlatform,
          accountName: connAccountName.trim() || configuringPlatform,
          externalAccountId: connExternalId.trim() || "auto",
          accessToken: tokenToUse,
          refreshToken: connRefreshToken.trim() || (existing ? "__KEEP_EXISTING__" : undefined),
          metadata: {
            tiktokPostMode: connTiktokMode,
            youtubePrivacy: connYoutubePrivacy,
          },
        },
      });
      await onRefresh();
      toast.success(`Saved ${PLATFORM_META[configuringPlatform].label} connection.`);
      setConfiguringPlatform(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save connection");
    } finally {
      setIsSavingConnection(false);
    }
  };

  const handleTestConnection = async (platform: PublishablePlatform) => {
    setTestingPlatform(platform);
    try {
      const res = await testSocialConnectionServerFn({ data: { platform } });
      await onRefresh();
      if (res.ok) toast.success(res.message);
      else toast.error(res.message);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Connection test failed");
    } finally {
      setTestingPlatform(null);
    }
  };

  const confirmDisconnect = async () => {
    if (!disconnectingPlatform) return;
    setIsDisconnecting(true);
    try {
      await disconnectSocialAccountServerFn({ data: { platform: disconnectingPlatform } });
      await onRefresh();
      toast.success(`Disconnected ${PLATFORM_META[disconnectingPlatform].label}`);
      setDisconnectingPlatform(null);
    } catch {
      toast.error("Could not disconnect account");
    } finally {
      setIsDisconnecting(false);
    }
  };

  const openAddTrackDialog = () => {
    setEditingItemId(undefined);
    setItemType("track");
    setItemTitle("");
    setItemAlbum("");
    setItemReleaseDate(new Date().toISOString().slice(0, 10));
    setItemBpm("200");
    setItemSpotify("");
    setItemSoundcloud("");
    setItemArtwork("");
    setItemMasterAudioPath("");
    setItemAudioPreviewUrl("");
    setTrackDialogOpen(true);
  };

  const handleEditItem = (item: ArtistCatalogItemRecord) => {
    setEditingItemId(item.id);
    setItemType(item.type as CatalogItemType);
    setItemTitle(item.title);
    setItemAlbum(item.albumOrChapter ?? "");
    setItemReleaseDate(new Date(item.releaseDate).toISOString().slice(0, 10));
    setItemBpm(String(item.bpm ?? 200));
    setItemSpotify(item.streamingLinks?.spotify ?? "");
    setItemSoundcloud(item.streamingLinks?.soundcloud ?? "");
    setItemArtwork(item.artworkUrl ?? "");
    setItemMasterAudioPath(item.masterAudioPath ?? "");
    setItemAudioPreviewUrl(item.audioPreviewUrl ?? "");
    setTrackDialogOpen(true);
  };

  const handleMasterAudioUpload = async (file: File) => {
    setIsUploadingMaster(true);
    try {
      const formData = new FormData();
      formData.append("audio", file);
      const res = await fetch("/api/socials/master-upload", {
        method: "POST",
        body: formData,
      });
      const json = (await res.json()) as {
        masterAudioPath?: string;
        audioPreviewUrl?: string;
        error?: string;
      };
      if (!res.ok || !json.masterAudioPath) {
        throw new Error(json.error || "Audio upload failed");
      }
      setItemMasterAudioPath(json.masterAudioPath);
      if (json.audioPreviewUrl) setItemAudioPreviewUrl(json.audioPreviewUrl);
      if (!itemTitle.trim()) {
        setItemTitle(file.name.replace(/\.[^/.]+$/, "").toUpperCase());
      }
      toast.success(`Uploaded master "${file.name}"`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not upload master audio");
    } finally {
      setIsUploadingMaster(false);
    }
  };

  const handleAnalyzeTrack = async (catalogItemId: string, title: string) => {
    setAnalyzingTrackId(catalogItemId);
    try {
      const res = await analyzeCatalogTrackServerFn({
        data: { catalogItemId, runImmediately: true },
      });
      await onRefresh();
      if (res.analysis) {
        const bpmText = res.analysis.bpmRange
          ? `${res.analysis.bpmRange[0]}–${res.analysis.bpmRange[1]} BPM`
          : `${res.analysis.bpm} BPM`;
        const dropsCount = res.analysis.drops.filter((d) => (d.kind ?? "drop") === "drop").length;
        const highlightCount = res.analysis.drops.filter(
          (d) => (d.kind ?? "drop") !== "drop",
        ).length;
        toast.success(
          `Analyzed "${title}": ${bpmText} • ${dropsCount} drop(s), ${highlightCount} highlight(s)`,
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

  const tracksNeedingV2 = catalog.filter(
    (item) =>
      Boolean(item.masterAudioPath || item.audioPreviewUrl) &&
      (!item.audioAnalysis || (item.audioAnalysis.version ?? 1) < 2),
  ).length;

  const handleAnalyzeAllTracks = async (forceReanalyze = false) => {
    setIsAnalyzingAll(true);
    try {
      const res = await analyzeAllCatalogTracksServerFn({
        data: { forceReanalyze },
      });
      await onRefresh();
      toast.success(
        res.queuedCount > 0
          ? `Queued Audio Brain v2 analysis for ${res.queuedCount} track(s)`
          : "All tracks with audio are already up to date.",
      );
    } catch {
      toast.error("Failed to queue track analysis");
    } finally {
      setIsAnalyzingAll(false);
    }
  };

  const handleSyncCatalog = async () => {
    setIsSyncing(true);
    try {
      const res = await syncLilSbdCatalogServerFn();
      await onRefresh();
      toast.success(
        res.syncedCount > 0
          ? `Imported ${res.syncedCount} release(s) from lilsbd.com.`
          : "All site tracks are already in your catalog.",
      );
    } catch {
      toast.error("Failed to import site catalog");
    } finally {
      setIsSyncing(false);
    }
  };

  const handleSaveCatalogItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!itemTitle.trim()) return;
    setIsSavingTrack(true);
    try {
      await upsertCatalogItemServerFn({
        data: {
          id: editingItemId,
          type: itemType,
          title: itemTitle.trim(),
          albumOrChapter: itemAlbum.trim() || undefined,
          releaseDate: itemReleaseDate,
          bpm: Math.max(60, Math.min(350, Number(itemBpm) || 200)),
          keySignature: "F Minor",
          genreTag: profile.genre,
          artworkUrl: itemArtwork.trim() || undefined,
          audioPreviewUrl: itemAudioPreviewUrl.trim() || undefined,
          masterAudioPath: itemMasterAudioPath.trim() || undefined,
          streamingLinks: {
            spotify: itemSpotify.trim() || undefined,
            soundcloud: itemSoundcloud.trim() || undefined,
          },
        },
      });
      await onRefresh();
      toast.success(
        editingItemId ? `Updated "${itemTitle.trim()}"` : `Added "${itemTitle.trim()}"`,
      );
      setTrackDialogOpen(false);
    } catch {
      toast.error("Could not save track");
    } finally {
      setIsSavingTrack(false);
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

  const handleCreatePreset = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsedTags = presetTagsInput
      .split(/[\s,]+/)
      .map((t) => t.trim())
      .filter(Boolean)
      .map((t) => (t.startsWith("#") ? t : `#${t}`));
    if (!presetName.trim() || parsedTags.length === 0) {
      toast.error("Provide a pack name and at least one hashtag");
      return;
    }
    try {
      await createHashtagPresetServerFn({
        data: { name: presetName.trim(), platform: "all", tags: parsedTags },
      });
      await onRefresh();
      setPresetName("");
      setPresetTagsInput("");
      setShowAddPreset(false);
      toast.success(`Saved hashtag pack "${presetName.trim()}"`);
    } catch {
      toast.error("Failed to save hashtag pack");
    }
  };

  const confirmDeletePreset = async () => {
    if (!presetToDelete) return;
    setIsDeletingPreset(true);
    try {
      await deleteHashtagPresetServerFn({ data: { id: presetToDelete.id } });
      await onRefresh();
      toast.success(`Deleted hashtag pack "${presetToDelete.name}"`);
      setPresetToDelete(null);
    } catch {
      toast.error("Could not delete hashtag pack");
    } finally {
      setIsDeletingPreset(false);
    }
  };

  const expiringCount = connections.filter(
    (c) => c.tokenHealth === "expired" || c.tokenHealth === "expiring_soon",
  ).length;
  const systemNeedsAction = Boolean(
    diagnostics && (!diagnostics.ffmpegAvailable || !diagnostics.publicHttpsReady),
  );

  const sectionTabs: Array<{
    id: SettingsSection;
    label: string;
    Icon: typeof IconDisc;
    meta?: string;
    warning?: boolean;
  }> = [
    {
      id: "catalog",
      label: "Tracks & Audio",
      Icon: IconDisc,
      meta: String(catalog.length),
    },
    {
      id: "channels",
      label: "Social Channels",
      Icon: IconPlugConnected,
      meta: expiringCount > 0 ? `${expiringCount}!` : `${connections.length}/3`,
      warning: expiringCount > 0,
    },
    {
      id: "cadence",
      label: "Cadence & Defaults",
      Icon: IconCalendarClock,
      meta: `${cadenceDays.length}x/wk`,
    },
    {
      id: "system",
      label: "System & Storage",
      Icon: IconServer,
      meta: systemNeedsAction ? "!" : undefined,
      warning: systemNeedsAction,
    },
  ];

  const capGbNum = Math.max(1, Number(storageCapGb) || 8);

  return (
    <div className="space-y-5">
      {/* Section Sub-Navigation Bar */}
      <div
        role="tablist"
        aria-label="Settings sections"
        className="grid grid-cols-2 gap-1.5 border border-border/75 bg-card/55 p-1.5 backdrop-blur-md sm:grid-cols-4"
      >
        {sectionTabs.map((tab) => {
          const active = currentSection === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setSection(tab.id)}
              className={cn(
                "flex cursor-pointer items-center justify-between gap-2 px-3 py-2 text-xs font-semibold transition-colors",
                active
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:bg-background/60 hover:text-foreground",
              )}
            >
              <span className="inline-flex min-w-0 items-center gap-2">
                <tab.Icon className="size-4 shrink-0" />
                <span className="truncate">{tab.label}</span>
              </span>
              {tab.meta ? (
                <span
                  className={cn(
                    "shrink-0 px-1.5 py-0.5 text-[0.64rem] font-bold tabular-nums",
                    tab.warning
                      ? "bg-amber-500/25 text-amber-200"
                      : active
                        ? "bg-black/25 text-primary-foreground"
                        : "bg-background/80 text-muted-foreground",
                  )}
                >
                  {tab.meta}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {/* ====================================================================
          SECTION 1: TRACK & UNRELEASED DEMO CATALOG (AUDIO BRAIN)
          ==================================================================== */}
      {currentSection === "catalog" ? (
        <Card className="border border-border/75 bg-card/50">
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <CardTitle className="flex items-center gap-2 text-base sm:text-lg">
                  <IconDisc className="size-5 text-violet-300" />
                  <span>Track &amp; Demo Catalog ({catalog.length})</span>
                </CardTitle>
                <CardDescription className="text-xs">
                  Released tracks and unreleased WAV/MP3 demos with cached BPM, beat grids, and
                  auditionable drop markers.
                </CardDescription>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="xs"
                  variant={tracksNeedingV2 > 0 ? "default" : "outline"}
                  disabled={isAnalyzingAll || catalog.length === 0 || activeAnalyzeJobs.length > 0}
                  onClick={() => void handleAnalyzeAllTracks(tracksNeedingV2 === 0)}
                  title={
                    tracksNeedingV2 > 0
                      ? "Upgrade tracks to Audio Brain v2 (precise BPM, multi-BPM, drops & kick switches)"
                      : "Re-analyze every track in catalog with Audio Brain v2"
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
                        : tracksNeedingV2 > 0
                          ? `Analyze Pending (${tracksNeedingV2})`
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
                <Button size="xs" onClick={openAddTrackDialog}>
                  <IconPlus className="size-3.5" />
                  <span>Add Track / Demo</span>
                </Button>
              </div>
            </div>
          </CardHeader>

          <CardContent className="space-y-4">
            {auditioning ? (
              <div className="sticky top-16 z-20 flex flex-wrap items-center justify-between gap-2 border border-violet-400/60 bg-background/95 px-3.5 py-2.5 text-xs shadow-lg backdrop-blur-md">
                <div className="flex min-w-0 items-center gap-2">
                  <IconPlayerPlay className="size-4 shrink-0 animate-pulse text-violet-300" />
                  <span className="truncate font-bold text-foreground">
                    {auditioning.trackTitle}
                  </span>
                  <span className="truncate text-muted-foreground">
                    {auditioning.label} @ {formatSec(auditioning.targetSec)} (2s pre-roll)
                  </span>
                </div>
                <Button size="xs" variant="outline" onClick={stopAudition}>
                  <IconPlayerStop className="size-3.5" />
                  <span>Stop</span>
                </Button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>
                  Click any marker pill or waveform bar to audition 2 seconds before the hit.
                </span>
                <div className="flex flex-wrap items-center gap-3 text-[0.7rem]">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block size-2 bg-primary" /> Drop
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block size-2 bg-fuchsia-400" /> Highlight
                  </span>
                </div>
              </div>
            )}

            {catalog.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-3 border border-dashed border-border/70 bg-background/40 py-10 text-center">
                <p className="text-sm font-semibold text-foreground">No tracks in catalog yet</p>
                <p className="max-w-md text-xs text-muted-foreground">
                  Import your released tracks from lilsbd.com or upload an unreleased WAV/MP3 demo
                  to unlock acoustic Auto-Edit.
                </p>
                <div className="flex items-center gap-2">
                  <Button size="xs" variant="outline" onClick={handleSyncCatalog}>
                    Sync Site Releases
                  </Button>
                  <Button size="xs" onClick={openAddTrackDialog}>
                    Add Track / Demo
                  </Button>
                </div>
              </div>
            ) : (
              <div className="grid gap-3 xl:grid-cols-2">
                {catalog.map((item) => {
                  const analysis = item.audioAnalysis;
                  const isAnalyzing = analyzingTrackId === item.id;
                  const isSavingMeta = savingMetaTrackId === item.id;
                  const hasAudio = Boolean(item.masterAudioPath || item.audioPreviewUrl);
                  const isMultiBpm = Boolean(analysis?.bpmRange);
                  const bpmDisplay = analysis?.bpmRange
                    ? `${analysis.bpmRange[0]}–${analysis.bpmRange[1]} BPM`
                    : `${analysis ? analysis.bpm : (item.bpm ?? 200)} BPM`;

                  return (
                    <div
                      key={item.id}
                      className={cn(
                        "flex flex-col justify-between gap-3 border bg-background/65 p-3.5 transition-colors",
                        auditioning?.trackId === item.id
                          ? "border-violet-400/75 bg-primary/10"
                          : "border-border/65",
                      )}
                    >
                      <div className="flex items-start justify-between gap-2.5">
                        <div className="flex min-w-0 items-center gap-3">
                          {item.artworkUrl ? (
                            <img
                              src={item.artworkUrl}
                              alt={item.title}
                              className="size-11 shrink-0 border border-white/10 object-cover"
                            />
                          ) : (
                            <div className="flex size-11 shrink-0 items-center justify-center border border-border/70 bg-card/80 text-muted-foreground">
                              <IconDisc className="size-5" />
                            </div>
                          )}
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <p className="truncate text-sm font-bold text-foreground">
                                {item.title}
                              </p>
                              {analysis && (analysis.version ?? 1) < 2 ? (
                                <span className="shrink-0 border border-amber-500/40 bg-amber-500/10 px-1 text-[0.6rem] font-semibold text-amber-300">
                                  v1
                                </span>
                              ) : null}
                            </div>

                            {editingBpmTrackId === item.id ? (
                              <div className="mt-1 flex items-center gap-1.5">
                                <input
                                  type="number"
                                  aria-label="Manual BPM"
                                  min={60}
                                  max={350}
                                  value={editingBpmValue}
                                  onChange={(e) => setEditingBpmValue(e.target.value)}
                                  className="h-6 w-16 border border-violet-400/70 bg-background px-1.5 text-xs text-foreground focus-visible:outline-none"
                                />
                                <Button
                                  type="button"
                                  size="xs"
                                  disabled={isSavingMeta}
                                  onClick={() =>
                                    void handleToggleBpmLock(item, Number(editingBpmValue) || 200)
                                  }
                                >
                                  Lock
                                </Button>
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

                        <div className="flex shrink-0 items-center gap-0.5">
                          {analysis ? (
                            <Button
                              size="icon-xs"
                              variant="ghost"
                              disabled={isSavingMeta}
                              onClick={() => void handleToggleBpmLock(item)}
                              aria-label={
                                analysis.bpmLocked ? "Unlock BPM" : "Lock detected BPM"
                              }
                              title={
                                analysis.bpmLocked
                                  ? "BPM is locked (click to unlock auto-detection)"
                                  : "Lock detected BPM"
                              }
                            >
                              {analysis.bpmLocked ? (
                                <IconLock className="size-3.5 text-amber-300" />
                              ) : (
                                <IconLockOpen className="size-3.5 text-muted-foreground" />
                              )}
                            </Button>
                          ) : null}
                          {hasAudio ? (
                            <Button
                              size="icon-xs"
                              variant="ghost"
                              disabled={isAnalyzing}
                              onClick={() => void handleAnalyzeTrack(item.id, item.title)}
                              aria-label={`Analyze ${item.title}`}
                              title="Re-analyze BPM, beat grid, drops & kick switches"
                            >
                              {isAnalyzing ? (
                                <IconLoader2 className="size-3.5 animate-spin text-violet-300" />
                              ) : (
                                <IconWaveSine
                                  className={cn(
                                    "size-3.5",
                                    analysis && (analysis.version ?? 1) >= 2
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
                            size="icon-xs"
                            variant="ghost"
                            onClick={() => handleEditItem(item)}
                            aria-label={`Edit ${item.title}`}
                            title="Edit track"
                          >
                            <IconEdit className="size-3.5" />
                          </Button>
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            onClick={() => setTrackToDelete(item)}
                            aria-label={`Delete ${item.title}`}
                            title="Delete track"
                          >
                            <IconTrash className="size-3.5 text-destructive" />
                          </Button>
                        </div>
                      </div>

                      {analysis ? (
                        <div className="space-y-2 border-t border-border/45 pt-2.5">
                          {/* Clickable Waveform Bar */}
                          <div className="flex h-7 items-end gap-[1px] overflow-hidden bg-card/50 px-1 py-0.5">
                            {analysis.energyEnvelope.slice(0, 80).map((amp, idx) => {
                              const totalBars = Math.max(
                                1,
                                Math.min(80, analysis.energyEnvelope.length),
                              );
                              const barTime = (idx / totalBars) * analysis.durationSec;
                              const stepSec = analysis.durationSec / totalBars;
                              const hasHighlight = analysis.drops.some(
                                (d) =>
                                  (d.kind ?? "drop") !== "drop" &&
                                  Math.abs(barTime - d.dropImpactSec) <= Math.max(1.2, stepSec),
                              );
                              const inDrop = analysis.drops.some(
                                (d) =>
                                  (d.kind ?? "drop") === "drop" &&
                                  barTime >= d.dropImpactSec &&
                                  barTime <= d.endSec,
                              );
                              return (
                                <button
                                  key={idx}
                                  type="button"
                                  onClick={() =>
                                    handleAuditionTimestamp(
                                      item,
                                      barTime,
                                      `wave-${idx}`,
                                      "Waveform",
                                      0,
                                    )
                                  }
                                  aria-label={`Play ${item.title} from ${formatSec(barTime)}`}
                                  title={`Play from ${formatSec(barTime)}`}
                                  style={{ height: `${Math.max(12, Math.round(amp * 100))}%` }}
                                  className={cn(
                                    "flex-1 cursor-pointer rounded-[1px] transition-opacity hover:opacity-100",
                                    hasHighlight
                                      ? "bg-fuchsia-400"
                                      : inDrop
                                        ? "bg-violet-400"
                                        : "bg-muted-foreground/35",
                                  )}
                                />
                              );
                            })}
                          </div>

                          {/* Auditionable Markers */}
                          <div className="flex flex-wrap items-center gap-1.5 text-[0.68rem] text-muted-foreground">
                            <span className="border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-0.5 font-medium text-emerald-300">
                              {analysis.barsSec.length} bars
                            </span>
                            {analysis.drops.map((d, i) => {
                              const isHighlight = (d.kind ?? "drop") !== "drop";
                              const markerKey =
                                d.id || `${d.kind ?? "drop"}-${i}-${d.dropImpactSec}`;
                              const isPlayingThis =
                                auditioning?.trackId === item.id &&
                                auditioning.markerKey === markerKey;
                              const pillStyle = isHighlight
                                ? isPlayingThis
                                  ? "border-fuchsia-400 bg-fuchsia-500/35 text-white"
                                  : "border-fuchsia-500/45 bg-fuchsia-500/12 text-fuchsia-200 hover:bg-fuchsia-500/25"
                                : isPlayingThis
                                  ? "border-violet-400 bg-primary/50 text-white"
                                  : "border-violet-400/40 bg-primary/15 text-violet-100 hover:bg-primary/28";

                              const shortPrefix = isHighlight
                                ? "Highlight"
                                : d.label.replace(/\s*\/\s*Kick Switch/i, "");

                              return (
                                <span
                                  key={markerKey}
                                  className={cn(
                                    "inline-flex items-center border transition-colors",
                                    pillStyle,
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
                                    className="inline-flex cursor-pointer items-center gap-1 px-2 py-0.5"
                                  >
                                    {isPlayingThis ? (
                                      <IconPlayerStop className="size-2.5 shrink-0" />
                                    ) : (
                                      <IconPlayerPlay className="size-2.5 shrink-0 opacity-75" />
                                    )}
                                    <span>
                                      {shortPrefix}
                                      {isMultiBpm && d.bpm ? ` · ${d.bpm}` : ""}:{" "}
                                      {formatSec(d.dropImpactSec)}
                                    </span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isSavingMeta}
                                    onClick={() =>
                                      void handleRemoveMarker(item, d.id, i, shortPrefix)
                                    }
                                    aria-label={`Remove ${shortPrefix} marker`}
                                    title="Remove marker"
                                    className="cursor-pointer border-l border-current/20 px-1.5 py-0.5 opacity-55 transition-colors hover:bg-rose-500/25 hover:text-rose-200 hover:opacity-100"
                                  >
                                    ×
                                  </button>
                                </span>
                              );
                            })}
                            <button
                              type="button"
                              onClick={() => {
                                setAddingMarkerTrackId(
                                  addingMarkerTrackId === item.id ? null : item.id,
                                );
                                setNewMarkerTimeInput("");
                              }}
                              title="Add manual Drop or Highlight marker"
                              className="inline-flex cursor-pointer items-center gap-0.5 border border-dashed border-border/75 px-2 py-0.5 text-muted-foreground transition-colors hover:border-violet-400/60 hover:text-foreground"
                            >
                              <IconPlus className="size-3" />
                              <span>Marker</span>
                            </button>
                          </div>

                          {addingMarkerTrackId === item.id ? (
                            <div className="flex flex-wrap items-center gap-2 border border-violet-400/35 bg-card/65 p-2 text-xs">
                              <StudioSelect
                                aria-label="Marker type"
                                value={newMarkerKind}
                                onChange={(e) =>
                                  setNewMarkerKind(e.target.value as TrackSectionKind)
                                }
                                wrapperClassName="w-28"
                                className="h-7 text-xs"
                              >
                                <option value="drop">Drop</option>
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
                                className="h-7 w-28 border border-border/75 bg-background px-2 font-mono text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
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
                        <div className="flex items-center justify-between border-t border-border/45 pt-2 text-xs text-muted-foreground">
                          <span>Not analyzed yet</span>
                          <button
                            type="button"
                            disabled={isAnalyzing}
                            onClick={() => void handleAnalyzeTrack(item.id, item.title)}
                            className="cursor-pointer font-semibold text-violet-300 hover:text-violet-200 hover:underline disabled:opacity-50"
                          >
                            {isAnalyzing ? "Analyzing..." : "Analyze beats & drops →"}
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center justify-between border-t border-border/45 pt-2 text-xs text-muted-foreground">
                          <span>No master audio attached</span>
                          <button
                            type="button"
                            onClick={() => handleEditItem(item)}
                            className="cursor-pointer font-semibold text-violet-300 hover:text-violet-200 hover:underline"
                          >
                            Upload WAV / MP3 →
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>
      ) : null}

      {/* ====================================================================
          SECTION 2: CONNECTED SOCIAL CHANNELS
          ==================================================================== */}
      {currentSection === "channels" ? (
        <Card className="border border-border/75 bg-card/50">
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="flex items-center gap-2 text-base sm:text-lg">
                  <IconPlugConnected className="size-5 text-violet-300" />
                  <span>Connected Social Channels</span>
                </CardTitle>
                <CardDescription className="text-xs">
                  Direct publishing to Instagram Reels, TikTok, and YouTube Shorts with automatic
                  retry backoff.
                </CardDescription>
              </div>
              <Badge variant="outline" className="text-xs">
                {connections.length} / 3 Linked
              </Badge>
            </div>
          </CardHeader>

          <CardContent>
            <div className="grid gap-3.5 md:grid-cols-3">
              {PUBLISHABLE_PLATFORMS.map((platform) => {
                const meta = PLATFORM_META[platform];
                const conn = connections.find((c) => c.platform === platform);
                const isTesting = testingPlatform === platform;
                const hasOAuthEnv = oauthEnvConfigured[platform];
                const expiryLabel =
                  conn?.daysUntilExpiry === 0
                    ? "Expires today"
                    : conn?.daysUntilExpiry !== null && conn?.daysUntilExpiry !== undefined
                      ? `Expires in ${conn.daysUntilExpiry}d`
                      : "Expiring soon";

                return (
                  <div
                    key={platform}
                    className={cn(
                      "flex flex-col justify-between gap-4 border p-4 transition-colors",
                      conn?.tokenHealth === "expired"
                        ? "border-rose-500/50 bg-rose-500/10"
                        : conn?.tokenHealth === "expiring_soon"
                          ? "border-amber-500/50 bg-amber-500/10"
                          : conn
                            ? "border-emerald-500/40 bg-emerald-500/8"
                            : "border-border/75 bg-background/60",
                    )}
                  >
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-2 text-sm font-bold text-foreground">
                          <meta.Icon className="size-4.5 text-violet-300" />
                          <span>{meta.label}</span>
                        </span>
                        {conn ? (
                          conn.tokenHealth === "expired" ? (
                            <Badge className="border-rose-500/50 bg-rose-500/20 text-[0.64rem] text-rose-200">
                              <IconAlertTriangle className="mr-1 size-3" />
                              Expired
                            </Badge>
                          ) : conn.tokenHealth === "expiring_soon" ? (
                            <Badge className="border-amber-500/50 bg-amber-500/20 text-[0.64rem] text-amber-200">
                              {expiryLabel}
                            </Badge>
                          ) : (
                            <Badge className="border-emerald-500/40 bg-emerald-500/20 text-[0.64rem] text-emerald-200">
                              {conn.hasRefreshToken ? "Auto-Refresh" : "Connected"}
                            </Badge>
                          )
                        ) : (
                          <Badge
                            variant="outline"
                            className="text-[0.64rem] text-muted-foreground"
                          >
                            Not Linked
                          </Badge>
                        )}
                      </div>

                      {conn ? (
                        <div className="space-y-1 text-xs">
                          <p className="truncate font-semibold text-foreground">
                            {conn.accountName}
                          </p>
                          <p
                            className="truncate font-mono text-[0.68rem] text-muted-foreground"
                            title={conn.externalAccountId}
                          >
                            ID: {conn.externalAccountId}
                          </p>
                          {platform === "tiktok" ? (
                            <p className="text-[0.7rem] text-cyan-300">
                              Mode:{" "}
                              {conn.metadata?.tiktokPostMode === "direct"
                                ? "Direct Public Post"
                                : "Inbox Draft Push"}
                            </p>
                          ) : null}
                          {platform === "youtube_shorts" ? (
                            <p className="text-[0.7rem] text-red-300 capitalize">
                              Visibility: {conn.metadata?.youtubePrivacy ?? "public"}
                            </p>
                          ) : null}
                        </div>
                      ) : (
                        <p className="text-xs text-muted-foreground">{meta.publishModeHint}</p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 border-t border-border/45 pt-3">
                      {hasOAuthEnv ? (
                        <Button
                          size="xs"
                          variant={conn ? "outline" : "default"}
                          nativeButton={false}
                          render={<a href={`/api/socials/oauth/${platform}`} />}
                        >
                          {conn ? "Reconnect OAuth" : "Connect OAuth"}
                        </Button>
                      ) : null}

                      <Button
                        size="xs"
                        variant={conn || hasOAuthEnv ? "outline" : "default"}
                        onClick={() => openConfigurePlatform(platform)}
                      >
                        <IconKey className="size-3.5" />
                        <span>{conn ? "Configure" : "Setup Token"}</span>
                      </Button>

                      {conn ? (
                        <>
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={isTesting}
                            onClick={() => void handleTestConnection(platform)}
                          >
                            {isTesting ? (
                              <IconLoader2 className="size-3 animate-spin" />
                            ) : (
                              <IconRefresh className="size-3" />
                            )}
                            <span>Verify</span>
                          </Button>
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            onClick={() => setDisconnectingPlatform(platform)}
                            aria-label={`Disconnect ${meta.label}`}
                            title="Disconnect account"
                          >
                            <IconTrash className="size-3.5 text-destructive" />
                          </Button>
                        </>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>
      ) : null}

      {/* ====================================================================
          SECTION 3: CADENCE, DEFAULTS & HASHTAG PACKS
          ==================================================================== */}
      {currentSection === "cadence" ? (
        <div className="space-y-6">
          <Card className="border border-border/75 bg-card/50">
            <CardHeader className="pb-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <CardTitle className="flex items-center gap-2 text-base sm:text-lg">
                    <IconCalendarClock className="size-5 text-violet-300" />
                    <span>Autopilot Cadence &amp; Studio Defaults</span>
                  </CardTitle>
                  <CardDescription className="text-xs">
                    Set your weekly release schedule, audio mastering trim, and default editing
                    behavior.
                  </CardDescription>
                </div>
                {isSettingsDirty ? (
                  <Badge className="border-amber-500/50 bg-amber-500/15 text-xs text-amber-200">
                    Unsaved changes
                  </Badge>
                ) : null}
              </div>
            </CardHeader>

            <CardContent>
              <form onSubmit={handleSaveSettings} className="space-y-6">
                {/* 1. Weekly Schedule */}
                <div className="space-y-3">
                  <h4 className="text-[0.7rem] font-bold uppercase tracking-wider text-violet-300">
                    Weekly Posting Schedule
                  </h4>
                  <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
                    <div className="space-y-1.5">
                      <span className="block text-xs font-medium text-muted-foreground">
                        Posting Days ({cadenceDays.length}x / week)
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {WEEKDAY_OPTIONS.map((w) => {
                          const active = cadenceDays.includes(w.day);
                          return (
                            <button
                              key={w.day}
                              type="button"
                              aria-pressed={active}
                              onClick={() => toggleCadenceDay(w.day)}
                              className={cn(
                                "h-9 cursor-pointer border px-3 text-xs font-bold transition-colors",
                                active
                                  ? "border-primary bg-primary text-primary-foreground"
                                  : "border-border/75 bg-background/60 text-muted-foreground hover:border-border hover:text-foreground",
                              )}
                            >
                              {w.short}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1.5">
                        <label
                          htmlFor={`${idPrefix}-cadence-time`}
                          className="block text-xs font-medium text-muted-foreground"
                        >
                          Post Time
                        </label>
                        <input
                          id={`${idPrefix}-cadence-time`}
                          type="time"
                          value={cadenceTime}
                          onChange={(e) => setCadenceTime(e.target.value)}
                          className="h-9 w-full border border-border/80 bg-background/85 px-3 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label
                          htmlFor={`${idPrefix}-timezone`}
                          className="block text-xs font-medium text-muted-foreground"
                        >
                          Timezone
                        </label>
                        <StudioSelect
                          id={`${idPrefix}-timezone`}
                          value={timezone}
                          onChange={(e) => setTimezone(e.target.value)}
                        >
                          {COMMON_TIMEZONES.map((tz) => (
                            <option key={tz} value={tz}>
                              {tz}
                            </option>
                          ))}
                        </StudioSelect>
                      </div>
                    </div>
                  </div>
                </div>

                {/* 2. Audio & Edit Defaults */}
                <div className="space-y-3 border-t border-border/55 pt-5">
                  <h4 className="text-[0.7rem] font-bold uppercase tracking-wider text-violet-300">
                    Audio &amp; Edit Defaults
                  </h4>
                  <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                    <div className="space-y-1.5">
                      <label
                        htmlFor={`${idPrefix}-headroom`}
                        className="block text-xs font-medium text-muted-foreground"
                      >
                        Master Headroom Trim (dB)
                      </label>
                      <input
                        id={`${idPrefix}-headroom`}
                        type="number"
                        step="0.5"
                        min={-6}
                        max={0}
                        value={audioHeadroomDb}
                        onChange={(e) => setAudioHeadroomDb(e.target.value)}
                        className="h-9 w-full border border-border/80 bg-background/85 px-3 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                      />
                      <p className="text-[0.68rem] text-muted-foreground">
                        Preserves uptempo loudness without -14 LUFS flattening.
                      </p>
                    </div>

                    <div className="space-y-1.5">
                      <label
                        htmlFor={`${idPrefix}-preset`}
                        className="block text-xs font-medium text-muted-foreground"
                      >
                        Default Beat FX Preset
                      </label>
                      <StudioSelect
                        id={`${idPrefix}-preset`}
                        value={defaultEditPreset}
                        onChange={(e) => setDefaultEditPreset(e.target.value as EditPreset)}
                      >
                        <option value="subtle">Subtle (light punch-zoom)</option>
                        <option value="punchy">Punchy (recommended)</option>
                        <option value="hard">Hard (aggressive zaag shakes)</option>
                      </StudioSelect>
                    </div>

                    <div className="space-y-1.5">
                      <label
                        htmlFor={`${idPrefix}-color-grade`}
                        className="block text-xs font-medium text-muted-foreground"
                      >
                        Default Signature Color Look
                      </label>
                      <StudioSelect
                        id={`${idPrefix}-color-grade`}
                        value={defaultColorGrade}
                        onChange={(e) => setDefaultColorGrade(e.target.value as ColorGradePreset)}
                      >
                        {COLOR_GRADE_LIST.map((grade) => (
                          <option key={grade} value={grade}>
                            {COLOR_GRADE_META[grade].label}
                          </option>
                        ))}
                      </StudioSelect>
                      <p className="text-[0.68rem] text-muted-foreground">
                        {COLOR_GRADE_META[defaultColorGrade].hint}
                      </p>
                    </div>

                    <div className="space-y-1.5">
                      <label
                        htmlFor={`${idPrefix}-gemini-model`}
                        className="block text-xs font-medium text-muted-foreground"
                      >
                        AI Model Override (optional)
                      </label>
                      <input
                        id={`${idPrefix}-gemini-model`}
                        type="text"
                        value={geminiModel}
                        onChange={(e) => setGeminiModel(e.target.value)}
                        placeholder="Default from server env"
                        className="h-9 w-full border border-border/80 bg-background/85 px-3 font-mono text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                      />
                    </div>
                  </div>
                </div>

                {/* 3. Automation Behavior Switches */}
                <div className="space-y-2.5 border-t border-border/55 pt-5">
                  <h4 className="text-[0.7rem] font-bold uppercase tracking-wider text-violet-300">
                    Automation Behavior
                  </h4>
                  <div className="divide-y divide-border/50 border border-border/65 bg-background/55">
                    <label
                      htmlFor={`${idPrefix}-rotate`}
                      className="flex cursor-pointer items-center justify-between gap-4 p-3"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-foreground">
                          Track Rotation
                        </p>
                        <p className="text-[0.7rem] text-muted-foreground">
                          Avoid scheduling back-to-back posts using the exact same track.
                        </p>
                      </div>
                      <Switch
                        id={`${idPrefix}-rotate`}
                        checked={avoidConsecutiveTrack}
                        onCheckedChange={setAvoidConsecutiveTrack}
                      />
                    </label>

                    <label
                      htmlFor={`${idPrefix}-full-autopilot`}
                      className="flex cursor-pointer items-center justify-between gap-4 p-3"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-foreground">
                          Full Autopilot by Default
                        </p>
                        <p className="text-[0.7rem] text-muted-foreground">
                          Auto-approve and schedule rendered edits when sync ≥ 35% and AI succeeds;
                          hold in Review Inbox otherwise.
                        </p>
                      </div>
                      <Switch
                        id={`${idPrefix}-full-autopilot`}
                        checked={fullAutopilot}
                        onCheckedChange={setFullAutopilot}
                      />
                    </label>

                    <label
                      htmlFor={`${idPrefix}-burn-hook-default`}
                      className="flex cursor-pointer items-center justify-between gap-4 p-3"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-foreground">
                          Burn On-Screen Hook Text
                        </p>
                        <p className="text-[0.7rem] text-muted-foreground">
                          Overlay safe-zone text hooks directly onto rendered videos by default.
                        </p>
                      </div>
                      <Switch
                        id={`${idPrefix}-burn-hook-default`}
                        checked={burnHookOverlay}
                        onCheckedChange={setBurnHookOverlay}
                      />
                    </label>

                    <label
                      htmlFor={`${idPrefix}-auto-first-comment`}
                      className="flex cursor-pointer items-center justify-between gap-4 p-3"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-foreground">
                          Auto First Comment (YT Shorts &amp; IG Reels)
                        </p>
                        <p className="text-[0.7rem] text-muted-foreground">
                          Immediately comment Track ID, BPM, and your /listen or /download link
                          right after publishing.
                        </p>
                      </div>
                      <Switch
                        id={`${idPrefix}-auto-first-comment`}
                        checked={autoFirstComment}
                        onCheckedChange={setAutoFirstComment}
                      />
                    </label>
                  </div>
                </div>

                {/* 4. Artist Identity & Retention */}
                <div className="grid gap-6 border-t border-border/55 pt-5 lg:grid-cols-2">
                  <div className="space-y-3">
                    <h4 className="text-[0.7rem] font-bold uppercase tracking-wider text-violet-300">
                      Artist Identity
                    </h4>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="space-y-1.5">
                        <label
                          htmlFor={`${idPrefix}-stage-name`}
                          className="block text-xs font-medium text-muted-foreground"
                        >
                          Stage Name
                        </label>
                        <input
                          id={`${idPrefix}-stage-name`}
                          type="text"
                          value={stageName}
                          onChange={(e) => setStageName(e.target.value)}
                          placeholder="LIL SBD"
                          className="h-9 w-full border border-border/80 bg-background/85 px-3 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label
                          htmlFor={`${idPrefix}-bio-link`}
                          className="block text-xs font-medium text-muted-foreground"
                        >
                          Default Bio Link
                        </label>
                        <input
                          id={`${idPrefix}-bio-link`}
                          type="url"
                          value={defaultBioLink}
                          onChange={(e) => setDefaultBioLink(e.target.value)}
                          placeholder="https://lilsbd.com"
                          className="h-9 w-full border border-border/80 bg-background/85 px-3 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                        />
                      </div>
                    </div>
                  </div>

                  <div className="space-y-3">
                    <h4 className="text-[0.7rem] font-bold uppercase tracking-wider text-violet-300">
                      Media Retention &amp; Cap
                    </h4>
                    <div className="grid grid-cols-3 gap-2.5">
                      <div className="space-y-1.5">
                        <label
                          htmlFor={`${idPrefix}-raw-days`}
                          className="block text-xs font-medium text-muted-foreground"
                        >
                          Raw (days)
                        </label>
                        <input
                          id={`${idPrefix}-raw-days`}
                          type="number"
                          min={1}
                          max={90}
                          value={rawRetentionDays}
                          onChange={(e) => setRawRetentionDays(e.target.value)}
                          className="h-9 w-full border border-border/80 bg-background/85 px-2.5 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label
                          htmlFor={`${idPrefix}-rendered-days`}
                          className="block text-xs font-medium text-muted-foreground"
                        >
                          Final (days)
                        </label>
                        <input
                          id={`${idPrefix}-rendered-days`}
                          type="number"
                          min={7}
                          max={3650}
                          value={renderedRetentionDays}
                          onChange={(e) => setRenderedRetentionDays(e.target.value)}
                          className="h-9 w-full border border-border/80 bg-background/85 px-2.5 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label
                          htmlFor={`${idPrefix}-cap-gb`}
                          className="block text-xs font-medium text-muted-foreground"
                        >
                          Cap (GB)
                        </label>
                        <input
                          id={`${idPrefix}-cap-gb`}
                          type="number"
                          min={1}
                          max={500}
                          value={storageCapGb}
                          onChange={(e) => setStorageCapGb(e.target.value)}
                          className="h-9 w-full border border-border/80 bg-background/85 px-2.5 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                        />
                      </div>
                    </div>
                  </div>
                </div>

                {/* 5. Discord Webhook Alerts */}
                <div className="space-y-2 border-t border-border/55 pt-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label
                      htmlFor={`${idPrefix}-discord`}
                      className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground"
                    >
                      <IconBrandDiscord className="size-4 text-indigo-400" />
                      <span>Discord Webhook Alerts (optional)</span>
                    </label>
                    <span className="text-[0.68rem] text-muted-foreground">
                      Notifies on held clips, publish failures, TikTok drafts, low queue runway,
                      Sunday weekly digests, and expiring tokens.
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      id={`${idPrefix}-discord`}
                      type="url"
                      value={discordWebhookUrl}
                      onChange={(e) => setDiscordWebhookUrl(e.target.value)}
                      placeholder="https://discord.com/api/webhooks/..."
                      className="h-9 min-w-60 flex-1 border border-border/80 bg-background/85 px-3 font-mono text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isTestingDiscord || !discordWebhookUrl.trim()}
                      onClick={() => void handleTestDiscordWebhook()}
                    >
                      {isTestingDiscord ? (
                        <IconLoader2 className="size-3.5 animate-spin" />
                      ) : (
                        <IconBrandDiscord className="size-3.5 text-indigo-400" />
                      )}
                      <span>{isTestingDiscord ? "Sending..." : "Send Test"}</span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isSendingDigest || !discordWebhookUrl.trim()}
                      onClick={() => void handleSendWeeklyDigestNow()}
                    >
                      {isSendingDigest ? (
                        <IconLoader2 className="size-3.5 animate-spin" />
                      ) : (
                        <IconCalendarClock className="size-3.5 text-violet-300" />
                      )}
                      <span>{isSendingDigest ? "Sending..." : "Send Digest Now"}</span>
                    </Button>
                  </div>
                </div>

                {/* Submit Bar */}
                <div className="flex items-center justify-between border-t border-border/55 pt-4">
                  <span className="text-xs text-muted-foreground">
                    {isSettingsDirty
                      ? "You have unsaved changes."
                      : "All studio defaults are saved."}
                  </span>
                  <Button type="submit" size="sm" disabled={isSavingSettings}>
                    {isSavingSettings ? (
                      <IconLoader2 className="size-4 animate-spin" />
                    ) : (
                      <IconCheck className="size-4" />
                    )}
                    <span>{isSavingSettings ? "Saving..." : "Save Defaults"}</span>
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>

          {/* Saved Hashtag Packs */}
          <Card className="border border-border/75 bg-card/50">
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <CardTitle className="text-base">
                    Saved Hashtag Packs ({hashtagPresets.length})
                  </CardTitle>
                  <CardDescription className="text-xs">
                    One-tap tag bundles available inside Review Inbox.
                  </CardDescription>
                </div>
                <Button size="xs" variant="outline" onClick={() => setShowAddPreset((v) => !v)}>
                  <IconPlus className="size-3.5" />
                  <span>{showAddPreset ? "Close" : "New Pack"}</span>
                </Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              {showAddPreset ? (
                <form
                  onSubmit={handleCreatePreset}
                  className="flex flex-wrap gap-2 border border-violet-400/35 bg-background/80 p-3"
                >
                  <input
                    type="text"
                    required
                    aria-label="Hashtag pack name"
                    value={presetName}
                    onChange={(e) => setPresetName(e.target.value)}
                    placeholder="Pack name (e.g., Zaag Core)"
                    className="h-8 min-w-36 flex-1 border border-border/75 bg-card/60 px-2.5 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                  />
                  <input
                    type="text"
                    required
                    aria-label="Hashtags"
                    value={presetTagsInput}
                    onChange={(e) => setPresetTagsInput(e.target.value)}
                    placeholder="#uptempohardcore #zaagkick #harddance"
                    className="h-8 min-w-52 flex-2 border border-border/75 bg-card/60 px-2.5 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                  />
                  <Button type="submit" size="sm">
                    Save Pack
                  </Button>
                </form>
              ) : null}

              {hashtagPresets.length === 0 ? (
                <p className="text-xs text-muted-foreground">No saved hashtag packs yet.</p>
              ) : (
                <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                  {hashtagPresets.map((preset) => (
                    <div
                      key={preset.id}
                      className="flex items-center justify-between gap-2 border border-border/65 bg-background/65 p-3 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-bold text-foreground">{preset.name}</p>
                        <p
                          className="truncate text-[0.7rem] text-muted-foreground"
                          title={preset.tags.join(" ")}
                        >
                          {preset.tags.join(" ")}
                        </p>
                      </div>
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={`Delete hashtag pack ${preset.name}`}
                        title="Delete hashtag pack"
                        onClick={() => setPresetToDelete(preset)}
                      >
                        <IconTrash className="size-3.5 text-destructive" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      ) : null}

      {/* ====================================================================
          SECTION 4: SYSTEM, STORAGE & READINESS DIAGNOSTICS
          ==================================================================== */}
      {currentSection === "system" ? (
        <div className="grid gap-6 lg:grid-cols-2">
          {storageStats ? (
            <Card className="border border-border/75 bg-card/50">
              <CardHeader className="pb-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <CardTitle className="flex items-center gap-2 text-base">
                      <IconDatabase className="size-4.5 text-violet-300" />
                      <span>Media Storage &amp; Cleanup</span>
                    </CardTitle>
                    <CardDescription className="text-xs">
                      Adapter:{" "}
                      <strong className="text-foreground">
                        {storageStats.storageMode === "s3_r2"
                          ? "Cloudflare R2 / S3"
                          : "Local NVMe"}
                      </strong>{" "}
                      • Auto-cleans every 12h
                    </CardDescription>
                  </div>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={isRunningCleanup}
                    onClick={() => void handleRunCleanupNow()}
                  >
                    {isRunningCleanup ? (
                      <IconLoader2 className="size-3.5 animate-spin" />
                    ) : (
                      <IconTrash className="size-3.5" />
                    )}
                    <span>{isRunningCleanup ? "Cleaning..." : "Run Cleanup Now"}</span>
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                {(() => {
                  const capBytes = capGbNum * 1024 * 1024 * 1024;
                  const pct = Math.min(100, Math.round((storageStats.totalBytes / capBytes) * 100));
                  return (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-foreground">
                          {formatMb(storageStats.totalBytes)} used
                        </span>
                        <span className="text-muted-foreground">
                          Cap: {capGbNum} GB ({pct}%)
                        </span>
                      </div>
                      <div className="h-2 w-full overflow-hidden bg-muted">
                        <div
                          className={cn(
                            "h-full transition-all",
                            pct >= 85
                              ? "bg-rose-400"
                              : pct >= 60
                                ? "bg-amber-400"
                                : "bg-primary",
                          )}
                          style={{ width: `${Math.max(2, pct)}%` }}
                        />
                      </div>
                    </div>
                  );
                })()}

                <div className="grid grid-cols-2 gap-2.5 text-xs sm:grid-cols-3">
                  {(
                    [
                      ["raw", "Raw Takes"],
                      ["vault", "B-Roll Vault"],
                      ["rendered", "Final Renders"],
                      ["masters", "Demo Masters"],
                      ["thumbs", "Thumbnails"],
                      ["stories", "Promo Stories"],
                    ] as const
                  ).map(([ns, label]) => {
                    const info = storageStats.byNamespace[ns] ?? { files: 0, bytes: 0 };
                    return (
                      <div
                        key={ns}
                        className="border border-border/65 bg-background/65 p-2.5 text-center"
                      >
                        <p className="text-[0.66rem] text-muted-foreground">{label}</p>
                        <p className="mt-0.5 font-bold text-foreground">{formatMb(info.bytes)}</p>
                        <p className="text-[0.64rem] text-muted-foreground">
                          {info.files} file{info.files === 1 ? "" : "s"}
                        </p>
                      </div>
                    );
                  })}
                </div>
              </CardContent>
            </Card>
          ) : null}

          {diagnostics ? (
            <Card className="border border-border/75 bg-card/50">
              <CardHeader className="pb-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <CardTitle className="flex items-center gap-2 text-base">
                      <IconServer className="size-4.5 text-violet-300" />
                      <span>Live Readiness &amp; Health Checks</span>
                    </CardTitle>
                    <CardDescription className="text-xs">
                      Run real non-destructive probes (storage write/read/delete, Gemini model check,
                      FFmpeg + x264, DB, Discord webhook GET) before trusting any integration.
                    </CardDescription>
                  </div>
                  <Button
                    type="button"
                    size="xs"
                    disabled={isProbingAll || Boolean(probingSingleId)}
                    onClick={() => void handleRunReadinessProbes()}
                  >
                    {isProbingAll ? (
                      <IconLoader2 className="size-3.5 animate-spin" />
                    ) : (
                      <IconRefresh className="size-3.5" />
                    )}
                    <span>{isProbingAll ? "Testing All..." : "Run Live Health Check"}</span>
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="space-y-2 text-xs">
                {(
                  [
                    {
                      id: "database" as ReadinessProbeId,
                      initialStatus: "configured_untested" as const,
                      label: "Database Connection & Schema",
                      detail: "Run live check to verify SELECT 1 and core studio tables.",
                    },
                    {
                      id: "ffmpeg" as ReadinessProbeId,
                      initialStatus: diagnostics.ffmpegAvailable
                        ? ("configured_untested" as const)
                        : ("failed" as const),
                      label: "Native FFmpeg, ffprobe & libx264",
                      detail: diagnostics.ffmpegAvailable
                        ? "Binary detected — run live check to verify ffprobe & libx264 encoder."
                        : "Not found in PATH — install ffmpeg in your server environment.",
                    },
                    {
                      id: "media_storage" as ReadinessProbeId,
                      initialStatus: "configured_untested" as const,
                      label: `Media Storage (${diagnostics.storageMode === "s3_r2" ? "Cloudflare R2 / S3" : "Local NVMe"})`,
                      detail:
                        diagnostics.storageMode === "s3_r2"
                          ? "S3_* env vars detected — not yet verified. Click Test to run a real write/read/delete probe."
                          : "Local NVMe configured — click Test to verify uploads volume is writable.",
                    },
                    {
                      id: "gemini_ai" as ReadinessProbeId,
                      initialStatus: diagnostics.geminiConfigured
                        ? ("configured_untested" as const)
                        : ("optional" as const),
                      label: `AI Director (${diagnostics.geminiModel})`,
                      detail: diagnostics.geminiConfigured
                        ? "GEMINI_API_KEY present — click Test to verify the key & model live (0 tokens)."
                        : "Optional: add GEMINI_API_KEY in .env (DSP fallback is active).",
                    },
                    {
                      id: "public_url" as ReadinessProbeId,
                      initialStatus: diagnostics.publicHttpsReady
                        ? ("configured_untested" as const)
                        : ("warning" as const),
                      label: "Public HTTPS URL (IG Reels & Stories)",
                      detail: diagnostics.publicHttpsReady
                        ? `${diagnostics.publicBaseUrl} — click Test to verify live HTTPS reachability.`
                        : `Currently ${diagnostics.publicBaseUrl} — set PUBLIC_APP_URL=https://... for IG Reels & Stories.`,
                    },
                    {
                      id: "discord_webhook" as ReadinessProbeId,
                      initialStatus: diagnostics.discordWebhookConfigured
                        ? ("configured_untested" as const)
                        : ("optional" as const),
                      label: "Discord Autopilot Alerts",
                      detail: diagnostics.discordWebhookConfigured
                        ? "Webhook URL saved — click Test to verify it is still active on Discord (no spam sent)."
                        : "Optional: configure a webhook URL in Cadence & Defaults.",
                    },
                    {
                      id: "cron_secret" as ReadinessProbeId,
                      initialStatus: diagnostics.cronSecretConfigured
                        ? ("configured_untested" as const)
                        : ("optional" as const),
                      label: "External Cron Heartbeat (/api/socials/cron)",
                      detail: diagnostics.cronSecretConfigured
                        ? "CRON_SECRET configured — click Test to validate strength."
                        : "Optional: worker auto-boots on startup; add CRON_SECRET for Coolify/Uptime Kuma pings.",
                    },
                    {
                      id: "social_channels" as ReadinessProbeId,
                      initialStatus:
                        connections.length > 0
                          ? ("configured_untested" as const)
                          : ("warning" as const),
                      label: `Connected Channels (${connections.length}/3)`,
                      detail:
                        connections.length > 0
                          ? "Click Test to audit token expiry across connected channels."
                          : "No publishing channels linked yet — connect accounts under Channels.",
                    },
                  ] as const
                ).map((row) => {
                  const live = probeResults[row.id];
                  const status = live?.status ?? row.initialStatus;
                  const summary = live?.summary ?? row.detail;
                  const isBusyRow = isProbingAll || probingSingleId === row.id;

                  const badgeMeta: Record<
                    typeof status,
                    { label: string; className: string }
                  > = {
                    verified: {
                      label: live?.latencyMs ? `Verified · ${live.latencyMs}ms` : "Verified",
                      className: "border-emerald-500/45 bg-emerald-500/15 text-emerald-300",
                    },
                    configured_untested: {
                      label: "Configured (Untested)",
                      className: "border-sky-400/45 bg-sky-500/10 text-sky-200",
                    },
                    warning: {
                      label: "Action Needed",
                      className: "border-amber-500/50 bg-amber-500/15 text-amber-200",
                    },
                    failed: {
                      label: "Failed",
                      className: "border-rose-500/50 bg-rose-500/15 text-rose-200",
                    },
                    optional: {
                      label: "Optional",
                      className: "border-border/70 text-muted-foreground",
                    },
                  };

                  return (
                    <div
                      key={row.id}
                      className="flex items-start justify-between gap-3 border border-border/55 bg-background/65 p-2.5"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <p className="font-semibold text-foreground">{live?.label ?? row.label}</p>
                        <p className="text-[0.7rem] text-muted-foreground">{summary}</p>
                        {live?.detail ? (
                          <p className="font-mono text-[0.65rem] text-muted-foreground/85">
                            {live.detail}
                          </p>
                        ) : null}
                        {live?.actionHint ? (
                          <p className="text-[0.68rem] text-amber-200/90">
                            Fix: {live.actionHint}
                          </p>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <Badge
                          variant="outline"
                          className={cn("text-[0.64rem]", badgeMeta[status].className)}
                        >
                          {badgeMeta[status].label}
                        </Badge>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          className="h-6 px-2 text-[0.66rem]"
                          disabled={isBusyRow}
                          onClick={() => void handleRunReadinessProbes([row.id])}
                        >
                          {isBusyRow ? (
                            <IconLoader2 className="size-3 animate-spin" />
                          ) : (
                            <span>Test</span>
                          )}
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </CardContent>
            </Card>
          ) : null}

          {/* Actionable Studio Setup Reminders */}
          {setupReminders.length > 0 ? (
            <Card className="border border-violet-400/35 bg-card/50 lg:col-span-2">
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <IconAlertTriangle className="size-4.5 text-amber-300" />
                  <span>Studio Setup Reminders ({setupReminders.length})</span>
                </CardTitle>
                <CardDescription className="text-xs">
                  Actionable reminders based on your live catalog, connected channels, B-Roll Vault,
                  and queue runway.
                </CardDescription>
              </CardHeader>
              <CardContent className="grid gap-2.5 sm:grid-cols-2">
                {setupReminders.map((rem) => (
                  <div
                    key={rem.id}
                    className={cn(
                      "flex items-start justify-between gap-3 border p-3 text-xs",
                      rem.severity === "action"
                        ? "border-amber-500/40 bg-amber-500/8"
                        : "border-border/65 bg-background/65",
                    )}
                  >
                    <div className="min-w-0 space-y-0.5">
                      <p className="font-semibold text-foreground">{rem.title}</p>
                      <p className="text-[0.7rem] text-muted-foreground">{rem.detail}</p>
                    </div>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      className="shrink-0"
                      onClick={() => {
                        if (rem.targetTab === "settings" && rem.targetSection) {
                          setSection(rem.targetSection);
                        } else if (rem.targetTab !== "settings" && onNavigateTab) {
                          onNavigateTab(rem.targetTab);
                        }
                      }}
                    >
                      <span>{rem.ctaLabel}</span>
                    </Button>
                  </div>
                ))}
              </CardContent>
            </Card>
          ) : null}
        </div>
      ) : null}

      {/* ====================================================================
          DIALOG: ADD / EDIT TRACK OR DEMO
          ==================================================================== */}
      <Dialog open={trackDialogOpen} onOpenChange={setTrackDialogOpen}>
        <DialogContent className="border border-border/80 bg-popover/98 sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-base font-bold">
              {editingItemId ? "Edit Track / Demo" : "Add Track / Unreleased Demo"}
            </DialogTitle>
            <DialogDescription className="text-xs">
              Attach a WAV or MP3 master so Auto-Edit can acoustically sync clips and swap clean
              audio.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSaveCatalogItem} className="space-y-4">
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
                  onChange={(e) => setItemTitle(e.target.value)}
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
                  onChange={(e) => setItemType(e.target.value as CatalogItemType)}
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
                  onChange={(e) => setItemAlbum(e.target.value)}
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
                  onChange={(e) => setItemBpm(e.target.value)}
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
                  onChange={(e) => setItemReleaseDate(e.target.value)}
                  className="h-9 w-full border border-border/80 bg-background/85 px-3 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                />
              </div>

              <div className="space-y-1.5 sm:col-span-2">
                <span className="block text-xs font-medium text-muted-foreground">
                  Master Audio (.WAV / .MP3 / .FLAC)
                </span>
                <div className="flex flex-wrap items-center gap-2 border border-border/70 bg-background/60 p-2.5">
                  <input
                    ref={masterInputRef}
                    type="file"
                    accept="audio/wav,audio/mpeg,audio/flac,audio/mp4,audio/ogg,.wav,.mp3,.flac,.m4a,.ogg"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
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
                        ? "Uploading..."
                        : itemMasterAudioPath
                          ? "Replace Audio"
                          : "Upload Master Audio"}
                    </span>
                  </Button>
                  {itemMasterAudioPath ? (
                    <span className="min-w-0 flex-1 truncate font-mono text-[0.7rem] text-emerald-300">
                      {itemMasterAudioPath}
                    </span>
                  ) : (
                    <span className="text-[0.7rem] text-muted-foreground">
                      Used for acoustic sync &amp; clean audio swap
                    </span>
                  )}
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor={`${idPrefix}-track-spotify`}
                  className="block text-xs font-medium text-muted-foreground"
                >
                  Spotify Link (optional)
                </label>
                <input
                  id={`${idPrefix}-track-spotify`}
                  type="url"
                  value={itemSpotify}
                  onChange={(e) => setItemSpotify(e.target.value)}
                  placeholder="https://open.spotify.com/..."
                  className="h-9 w-full border border-border/80 bg-background/85 px-3 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor={`${idPrefix}-track-soundcloud`}
                  className="block text-xs font-medium text-muted-foreground"
                >
                  SoundCloud Link (optional)
                </label>
                <input
                  id={`${idPrefix}-track-soundcloud`}
                  type="url"
                  value={itemSoundcloud}
                  onChange={(e) => setItemSoundcloud(e.target.value)}
                  placeholder="https://soundcloud.com/..."
                  className="h-9 w-full border border-border/80 bg-background/85 px-3 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                />
              </div>
            </div>

            <DialogFooter>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setTrackDialogOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={isSavingTrack || isUploadingMaster}>
                {isSavingTrack ? <IconLoader2 className="size-3.5 animate-spin" /> : null}
                <span>{editingItemId ? "Update Track" : "Save Track"}</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ====================================================================
          DIALOG: CONFIGURE SOCIAL CHANNEL
          ==================================================================== */}
      <Dialog
        open={Boolean(configuringPlatform)}
        onOpenChange={(open) => !open && setConfiguringPlatform(null)}
      >
        <DialogContent className="border border-border/80 bg-popover/98 sm:max-w-lg">
          {configuringPlatform ? (
            <>
              <DialogHeader>
                <DialogTitle className="text-base font-bold">
                  Configure {PLATFORM_META[configuringPlatform].label}
                </DialogTitle>
                <DialogDescription className="text-xs leading-relaxed">
                  {PLATFORM_SETUP_GUIDES[configuringPlatform].helperText}
                </DialogDescription>
              </DialogHeader>

              <form onSubmit={handleSaveConnection} className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border border-border/70 bg-background/60 px-3 py-2 text-xs">
                  <div className="min-w-0 flex-1">
                    <span className="font-semibold text-muted-foreground">Redirect URI: </span>
                    <code className="block truncate font-mono text-[0.7rem] text-foreground">
                      {typeof window !== "undefined"
                        ? `${window.location.origin}/api/socials/oauth/${configuringPlatform}`
                        : `http://localhost:3000/api/socials/oauth/${configuringPlatform}`}
                    </code>
                  </div>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      const uri =
                        typeof window !== "undefined"
                          ? `${window.location.origin}/api/socials/oauth/${configuringPlatform}`
                          : `http://localhost:3000/api/socials/oauth/${configuringPlatform}`;
                      void navigator.clipboard.writeText(uri);
                      toast.success("Copied OAuth Redirect URI");
                    }}
                  >
                    <IconCopy className="size-3.5" />
                    <span>Copy</span>
                  </Button>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <label
                      htmlFor={`${idPrefix}-conn-handle`}
                      className="block text-xs font-medium text-muted-foreground"
                    >
                      Display Handle / Name *
                    </label>
                    <input
                      id={`${idPrefix}-conn-handle`}
                      type="text"
                      required
                      value={connAccountName}
                      onChange={(e) => setConnAccountName(e.target.value)}
                      placeholder="@lilsbd"
                      className="h-9 w-full border border-border/80 bg-background/85 px-3 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label
                      htmlFor={`${idPrefix}-conn-ext-id`}
                      className="block text-xs font-medium text-muted-foreground"
                    >
                      {PLATFORM_SETUP_GUIDES[configuringPlatform].idLabel} *
                    </label>
                    <input
                      id={`${idPrefix}-conn-ext-id`}
                      type="text"
                      required
                      value={connExternalId}
                      onChange={(e) => setConnExternalId(e.target.value)}
                      placeholder={PLATFORM_SETUP_GUIDES[configuringPlatform].idPlaceholder}
                      className="h-9 w-full border border-border/80 bg-background/85 px-3 font-mono text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                    />
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <label
                      htmlFor={`${idPrefix}-conn-token`}
                      className="block text-xs font-medium text-muted-foreground"
                    >
                      {PLATFORM_SETUP_GUIDES[configuringPlatform].tokenLabel}{" "}
                      {connections.some((c) => c.platform === configuringPlatform)
                        ? "(blank = keep)"
                        : "*"}
                    </label>
                    <input
                      id={`${idPrefix}-conn-token`}
                      type="password"
                      value={connAccessToken}
                      onChange={(e) => setConnAccessToken(e.target.value)}
                      placeholder="Paste access token..."
                      className="h-9 w-full border border-border/80 bg-background/85 px-3 font-mono text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label
                      htmlFor={`${idPrefix}-conn-refresh`}
                      className="block text-xs font-medium text-muted-foreground"
                    >
                      Refresh Token (optional)
                    </label>
                    <input
                      id={`${idPrefix}-conn-refresh`}
                      type="password"
                      value={connRefreshToken}
                      onChange={(e) => setConnRefreshToken(e.target.value)}
                      placeholder="Auto-renews access token..."
                      className="h-9 w-full border border-border/80 bg-background/85 px-3 font-mono text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                    />
                  </div>
                </div>

                {configuringPlatform === "tiktok" ? (
                  <div className="space-y-1.5">
                    <label
                      htmlFor={`${idPrefix}-tiktok-mode`}
                      className="block text-xs font-medium text-muted-foreground"
                    >
                      TikTok Delivery Mode
                    </label>
                    <StudioSelect
                      id={`${idPrefix}-tiktok-mode`}
                      value={connTiktokMode}
                      onChange={(e) => setConnTiktokMode(e.target.value as "inbox" | "direct")}
                    >
                      <option value="inbox">Inbox Draft Push (no app audit required)</option>
                      <option value="direct">Direct Public Post (requires audited app)</option>
                    </StudioSelect>
                  </div>
                ) : null}

                {configuringPlatform === "youtube_shorts" ? (
                  <div className="space-y-1.5">
                    <label
                      htmlFor={`${idPrefix}-yt-privacy`}
                      className="block text-xs font-medium text-muted-foreground"
                    >
                      Default YouTube Shorts Visibility
                    </label>
                    <StudioSelect
                      id={`${idPrefix}-yt-privacy`}
                      value={connYoutubePrivacy}
                      onChange={(e) =>
                        setConnYoutubePrivacy(
                          e.target.value as "public" | "unlisted" | "private",
                        )
                      }
                    >
                      <option value="public">Public (verified Google project)</option>
                      <option value="unlisted">Unlisted</option>
                      <option value="private">Private (unverified project default)</option>
                    </StudioSelect>
                  </div>
                ) : null}

                <p className="text-[0.68rem] text-muted-foreground">
                  Tip: Set {PLATFORM_SETUP_GUIDES[configuringPlatform].oauthEnvHint} in your
                  environment for 1-click OAuth.
                </p>

                <DialogFooter>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setConfiguringPlatform(null)}
                  >
                    Cancel
                  </Button>
                  <Button type="submit" size="sm" disabled={isSavingConnection}>
                    {isSavingConnection ? (
                      <IconLoader2 className="size-4 animate-spin" />
                    ) : (
                      <IconCheck className="size-4" />
                    )}
                    <span>{isSavingConnection ? "Saving..." : "Save Channel"}</span>
                  </Button>
                </DialogFooter>
              </form>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* ====================================================================
          CONFIRMATION DIALOGS FOR DESTRUCTIVE ACTIONS
          ==================================================================== */}
      <ConfirmActionDialog
        open={Boolean(disconnectingPlatform)}
        onOpenChange={(open) => !open && setDisconnectingPlatform(null)}
        title={
          disconnectingPlatform
            ? `Disconnect ${PLATFORM_META[disconnectingPlatform].label}?`
            : "Disconnect channel?"
        }
        description="Stored OAuth tokens will be removed and scheduled posts will no longer publish to this channel until you reconnect."
        confirmLabel="Disconnect"
        variant="destructive"
        isPending={isDisconnecting}
        onConfirm={confirmDisconnect}
      />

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

      <ConfirmActionDialog
        open={Boolean(presetToDelete)}
        onOpenChange={(open) => !open && setPresetToDelete(null)}
        title="Delete hashtag pack?"
        description={`"${presetToDelete?.name || "This pack"}" will be removed from your saved presets.`}
        confirmLabel="Delete Pack"
        variant="destructive"
        isPending={isDeletingPreset}
        onConfirm={confirmDeletePreset}
      />
    </div>
  );
}
