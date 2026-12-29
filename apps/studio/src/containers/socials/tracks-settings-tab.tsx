import {
  IconAlertTriangle,
  IconBrandDiscord,
  IconCalendarClock,
  IconCheck,
  IconChevronDown,
  IconChevronUp,
  IconCopy,
  IconDisc,
  IconEdit,
  IconEye,
  IconEyeOff,
  IconKey,
  IconLoader2,
  IconMusic,
  IconPlugConnected,
  IconPlus,
  IconRefresh,
  IconServer,
  IconTrash,
  IconVideo,
  IconX,
} from "@tabler/icons-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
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
import type {
  ArtistCatalogItemRecord,
  ArtistProfileRecord,
  AutoReplenishMode,
  BackgroundJobRecord,
  ColorGradePreset,
  ContentMode,
  CopyTemplatesConfig,
  EditPreset,
  HashtagPresetRecord,
  PublishablePlatform,
} from "@lilsbd/db/schema";
import { cn } from "@lilsbd/ui/lib/utils";
import {
  buildCopyFromTemplates,
  COPY_TEMPLATE_PLACEHOLDERS,
  DEFAULT_COPY_TEMPLATES,
  normalizeCopyTemplatesConfig,
} from "#/lib/copy-templates";
import { captureStudioError, trackStudioEvent } from "#/lib/posthog";
import type {
  MonthlyUsageSummary,
  PlanEntitlements,
} from "#/server/entitlements.server";
import type {
  ReadinessProbeId,
  ReadinessProbeResult,
  StudioReminder,
} from "#/server/readiness-probes.server";
import {
  createHashtagPresetServerFn,
  deleteHashtagPresetServerFn,
  disconnectSocialAccountServerFn,
  runReadinessProbesServerFn,
  sendWeeklyDigestNowServerFn,
  testDiscordWebhookServerFn,
  testSocialConnectionServerFn,
  updateArtistProfileServerFn,
  updateHashtagPresetServerFn,
  upsertSocialConnectionServerFn,
} from "#/server/socials";
import {
  COLOR_GRADE_LIST,
  COLOR_GRADE_META,
  COMMON_TIMEZONES,
  formatRelativeTime,
  formatStudioDateShort,
  formatStudioDateTime,
  getStudioTimeZone,
  PLATFORM_META,
  PUBLISHABLE_PLATFORMS,
  type ReleasesSection,
  type SafeSocialConnection,
  type SettingsSection,
  type StorageStatsSummary,
  stringSetsEqual,
  WEEKDAY_OPTIONS,
} from "./social-constants";
import { MediaStoragePanel } from "./media-storage-panel";
import { ConfirmActionDialog, StudioSelect, useRegisterStudioDirty } from "./studio-ui";
import { TrackCatalogSection } from "./track-catalog-section";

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
  entitlements?: PlanEntitlements;
  usage?: MonthlyUsageSummary;
  workspaceCount?: number;
  isPlatformAdmin?: boolean;
  setupReminders?: StudioReminder[];
  recentJobs?: BackgroundJobRecord[];
  activeSection?: SettingsSection;
  hideCatalogTab?: boolean;
  hideSubNav?: boolean;
  hideStorageInSystem?: boolean;
  oauthErrorBanner?: string | null;
  onDismissOAuthError?: () => void;
  initialSetupPlatform?: PublishablePlatform | null;
  onConsumeSetupPlatform?: () => void;
  onChangeSection?: (section: SettingsSection) => void;
  onNavigateTab?: (
    tab: "create" | "queue" | "vault" | "releases",
    section?: SettingsSection | ReleasesSection,
  ) => void;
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
      "Works in Meta App Development Mode without App Review. Use 1-click OAuth or paste a token with instagram_basic, instagram_content_publish, instagram_manage_insights, pages_show_list, pages_read_engagement, and business_management.",
    oauthEnvHint: "META_APP_ID & META_APP_SECRET",
  },
  tiktok: {
    idLabel: "TikTok Open ID (or 'auto' to auto-detect)",
    idPlaceholder: "auto",
    tokenLabel: "TikTok OAuth Access Token",
    helperText:
      "Default mode is Inbox Draft Push (video.upload scope) and requests video.list (Display API) so Analytics & Growth can sync views, likes, comments, and shares.",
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

const HASHTAG_PLATFORM_LABELS: Record<"all" | "instagram" | "tiktok" | "youtube_shorts", string> = {
  all: "All Channels",
  instagram: "Instagram",
  tiktok: "TikTok",
  youtube_shorts: "YouTube Shorts",
};

const PREVIEW_WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

function computeNextCadenceSlotPreview(
  cadenceDays: number[],
  cadenceTime: string,
  timeZone: string,
): string {
  if (cadenceDays.length === 0) return "Select at least one posting day";
  const [hRaw = "18", mRaw = "00"] = cadenceTime.split(":");
  const targetHour = Math.max(0, Math.min(23, Number(hRaw) || 18));
  const targetMin = Math.max(0, Math.min(59, Number(mRaw) || 0));
  const tz = getStudioTimeZone(timeZone);
  const now = new Date();
  const allowedDays = new Set(cadenceDays);
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  for (let offset = 0; offset < 14; offset++) {
    const probe = new Date(now.getTime() + offset * 86_400_000);
    const parts = fmt.formatToParts(probe);
    let weekday = "";
    let month = "";
    let day = "";
    let hour = 0;
    let minute = 0;
    for (const p of parts) {
      if (p.type === "weekday") weekday = p.value;
      else if (p.type === "month") month = p.value;
      else if (p.type === "day") day = p.value;
      else if (p.type === "hour") hour = Number(p.value) % 24;
      else if (p.type === "minute") minute = Number(p.value);
    }
    const dayNum = PREVIEW_WEEKDAY_MAP[weekday] ?? -1;
    if (!allowedDays.has(dayNum)) continue;
    if (offset === 0 && (hour > targetHour || (hour === targetHour && minute >= targetMin))) {
      continue;
    }
    return `${weekday} ${month}/${day} at ${String(targetHour).padStart(2, "0")}:${String(targetMin).padStart(2, "0")} (${tz})`;
  }
  return formatStudioDateTime(now, tz);
}

function getProfilePublishablePlatforms(profile: ArtistProfileRecord): PublishablePlatform[] {
  const valid = (profile.targetPlatforms ?? []).filter((p): p is PublishablePlatform =>
    PUBLISHABLE_PLATFORMS.includes(p as PublishablePlatform),
  );
  return valid.length > 0 ? valid : [...PUBLISHABLE_PLATFORMS];
}

export function TracksSettingsTab({
  profile,
  catalog,
  hashtagPresets,
  connections,
  oauthEnvConfigured,
  storageStats,
  diagnostics,
  entitlements,
  usage,
  workspaceCount = 1,
  isPlatformAdmin,
  setupReminders = [],
  recentJobs = [],
  activeSection,
  hideCatalogTab = false,
  hideSubNav = false,
  hideStorageInSystem = false,
  oauthErrorBanner = null,
  onDismissOAuthError,
  initialSetupPlatform = null,
  onConsumeSetupPlatform,
  onChangeSection,
  onNavigateTab,
  onRefresh,
}: TracksSettingsTabProps) {
  const idPrefix = useId();
  const defaultSection: SettingsSection = hideCatalogTab ? "channels" : "catalog";
  const [localSection, setLocalSection] = useState<SettingsSection>(activeSection ?? defaultSection);
  const currentSection = onChangeSection ? (activeSection ?? defaultSection) : localSection;
  const setSection = (next: SettingsSection) => {
    if (onChangeSection) onChangeSection(next);
    else setLocalSection(next);
  };
  const tabButtonRefs = useRef<Array<HTMLButtonElement | null>>([]);

  // Autopilot Cadence & Defaults state (REC-49, REC-54)
  const [stageName, setStageName] = useState(profile.stageName);
  const [genre, setGenre] = useState(profile.genre || "Electronic / Pop");
  const [brandVoice, setBrandVoice] = useState(profile.brandVoice ?? "");
  const [primaryLanguage, setPrimaryLanguage] = useState<"en" | "fr" | "bilingual">(
    (profile.primaryLanguage as "en" | "fr" | "bilingual") || "en",
  );
  const [defaultBioLink, setDefaultBioLink] = useState(profile.defaultBioLink);
  const [timezone, setTimezone] = useState(profile.timezone || "UTC");
  const [cadenceDays, setCadenceDays] = useState<number[]>(
    profile.cadenceDays?.length ? profile.cadenceDays : [1, 3, 5, 0],
  );
  const [cadenceTime, setCadenceTime] = useState(profile.cadenceTime || "18:00");
  const [targetPlatforms, setTargetPlatforms] = useState<PublishablePlatform[]>(() =>
    getProfilePublishablePlatforms(profile),
  );
  const [avoidConsecutiveTrack, setAvoidConsecutiveTrack] = useState(
    profile.avoidConsecutiveTrack ?? true,
  );
  const [smartSlotsEnabled, setSmartSlotsEnabled] = useState(profile.smartSlotsEnabled ?? false);
  const [autoReplenishEnabled, setAutoReplenishEnabled] = useState(
    profile.autoReplenishEnabled ?? false,
  );
  const [autoReplenishMinRunwayDays, setAutoReplenishMinRunwayDays] = useState(
    String(profile.autoReplenishMinRunwayDays ?? 5),
  );
  const [autoReplenishMode, setAutoReplenishMode] = useState<AutoReplenishMode>(
    profile.autoReplenishMode === "autopilot_queue" ? "autopilot_queue" : "review_inbox",
  );
  const [defaultContentMode, setDefaultContentMode] = useState<ContentMode>(
    profile.defaultContentMode === "creator_brand" ? "creator_brand" : "music",
  );
  const [fullAutopilot, setFullAutopilot] = useState(profile.fullAutopilot ?? false);
  const [alwaysPreviewSync, setAlwaysPreviewSync] = useState(profile.alwaysPreviewSync ?? false);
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
  const [copyTitleTpl, setCopyTitleTpl] = useState(profile.copyTemplates?.title ?? "");
  const [copyCaptionTpl, setCopyCaptionTpl] = useState(profile.copyTemplates?.caption ?? "");
  const [copyHookTpl, setCopyHookTpl] = useState(profile.copyTemplates?.hookOverlay ?? "");
  const [copyHashtagsTpl, setCopyHashtagsTpl] = useState(profile.copyTemplates?.hashtags ?? "");
  const [activeTemplateField, setActiveTemplateField] = useState<keyof CopyTemplatesConfig>(
    "caption",
  );
  const [isTestingDiscord, setIsTestingDiscord] = useState(false);
  const [isSendingDigest, setIsSendingDigest] = useState(false);
  const [isSavingSettings, setIsSavingSettings] = useState(false);

  const resetCadenceForm = useCallback((nextProfile: ArtistProfileRecord) => {
    setStageName(nextProfile.stageName);
    setGenre(nextProfile.genre || "Electronic / Pop");
    setBrandVoice(nextProfile.brandVoice ?? "");
    setPrimaryLanguage((nextProfile.primaryLanguage as "en" | "fr" | "bilingual") || "en");
    setDefaultBioLink(nextProfile.defaultBioLink);
    setTimezone(nextProfile.timezone || "UTC");
    setCadenceDays(nextProfile.cadenceDays?.length ? nextProfile.cadenceDays : [1, 3, 5, 0]);
    setCadenceTime(nextProfile.cadenceTime || "18:00");
    setTargetPlatforms(getProfilePublishablePlatforms(nextProfile));
    setAvoidConsecutiveTrack(nextProfile.avoidConsecutiveTrack ?? true);
    setSmartSlotsEnabled(nextProfile.smartSlotsEnabled ?? false);
    setAutoReplenishEnabled(nextProfile.autoReplenishEnabled ?? false);
    setAutoReplenishMinRunwayDays(String(nextProfile.autoReplenishMinRunwayDays ?? 5));
    setAutoReplenishMode(
      nextProfile.autoReplenishMode === "autopilot_queue" ? "autopilot_queue" : "review_inbox",
    );
    setDefaultContentMode(
      nextProfile.defaultContentMode === "creator_brand" ? "creator_brand" : "music",
    );
    setFullAutopilot(nextProfile.fullAutopilot ?? false);
    setAlwaysPreviewSync(nextProfile.alwaysPreviewSync ?? false);
    setDefaultEditPreset(nextProfile.defaultEditPreset || "punchy");
    setDefaultColorGrade(nextProfile.defaultColorGrade || "clean_natural");
    setBurnHookOverlay(nextProfile.burnHookOverlay ?? false);
    setAutoFirstComment(nextProfile.autoFirstComment ?? true);
    setAudioHeadroomDb(String(nextProfile.audioHeadroomDb ?? -1.5));
    setRawRetentionDays(String(nextProfile.rawRetentionDays ?? 7));
    setRenderedRetentionDays(String(nextProfile.renderedRetentionDays ?? 90));
    setStorageCapGb(String(nextProfile.storageCapGb ?? 8));
    setGeminiModel(nextProfile.geminiModel ?? "");
    setDiscordWebhookUrl(nextProfile.discordWebhookUrl ?? "");
    setCopyTitleTpl(nextProfile.copyTemplates?.title ?? "");
    setCopyCaptionTpl(nextProfile.copyTemplates?.caption ?? "");
    setCopyHookTpl(nextProfile.copyTemplates?.hookOverlay ?? "");
    setCopyHashtagsTpl(nextProfile.copyTemplates?.hashtags ?? "");
  }, []);

  const profileUpdatedKey = String(profile.updatedAt ?? "");
  useEffect(() => {
    resetCadenceForm(profile);
  }, [profileUpdatedKey, resetCadenceForm]);

  // Live readiness probes (REC-55)
  const [probeResults, setProbeResults] = useState<
    Partial<Record<ReadinessProbeId, ReadinessProbeResult>>
  >({});
  const [isProbingAll, setIsProbingAll] = useState(false);
  const [probingSingleId, setProbingSingleId] = useState<ReadinessProbeId | null>(null);

  const connectionsSignature = connections.map((c) => `${c.platform}:${String(c.updatedAt)}`).join("|");
  useEffect(() => {
    setProbeResults({});
  }, [profileUpdatedKey, connectionsSignature]);

  const initialCadenceDays = profile.cadenceDays?.length ? profile.cadenceDays : [1, 3, 5, 0];
  const initialTargetPlatforms = getProfilePublishablePlatforms(profile);

  const isSettingsDirty =
    stageName !== profile.stageName ||
    genre !== (profile.genre || "Electronic / Pop") ||
    brandVoice !== (profile.brandVoice ?? "") ||
    primaryLanguage !== ((profile.primaryLanguage as "en" | "fr" | "bilingual") || "en") ||
    defaultBioLink !== profile.defaultBioLink ||
    timezone !== (profile.timezone || "UTC") ||
    !stringSetsEqual(cadenceDays.map(String), initialCadenceDays.map(String)) ||
    !stringSetsEqual(targetPlatforms, initialTargetPlatforms) ||
    cadenceTime !== (profile.cadenceTime || "18:00") ||
    avoidConsecutiveTrack !== (profile.avoidConsecutiveTrack ?? true) ||
    smartSlotsEnabled !== (profile.smartSlotsEnabled ?? false) ||
    autoReplenishEnabled !== (profile.autoReplenishEnabled ?? false) ||
    autoReplenishMinRunwayDays !== String(profile.autoReplenishMinRunwayDays ?? 5) ||
    autoReplenishMode !==
      (profile.autoReplenishMode === "autopilot_queue" ? "autopilot_queue" : "review_inbox") ||
    defaultContentMode !==
      (profile.defaultContentMode === "creator_brand" ? "creator_brand" : "music") ||
    fullAutopilot !== (profile.fullAutopilot ?? false) ||
    alwaysPreviewSync !== (profile.alwaysPreviewSync ?? false) ||
    defaultEditPreset !== (profile.defaultEditPreset || "punchy") ||
    defaultColorGrade !== (profile.defaultColorGrade || "clean_natural") ||
    burnHookOverlay !== (profile.burnHookOverlay ?? false) ||
    autoFirstComment !== (profile.autoFirstComment ?? true) ||
    audioHeadroomDb !== String(profile.audioHeadroomDb ?? -1.5) ||
    rawRetentionDays !== String(profile.rawRetentionDays ?? 7) ||
    renderedRetentionDays !== String(profile.renderedRetentionDays ?? 90) ||
    storageCapGb !== String(profile.storageCapGb ?? 8) ||
    geminiModel !== (profile.geminiModel ?? "") ||
    discordWebhookUrl !== (profile.discordWebhookUrl ?? "") ||
    copyTitleTpl !== (profile.copyTemplates?.title ?? "") ||
    copyCaptionTpl !== (profile.copyTemplates?.caption ?? "") ||
    copyHookTpl !== (profile.copyTemplates?.hookOverlay ?? "") ||
    copyHashtagsTpl !== (profile.copyTemplates?.hashtags ?? "");

  const insertCopyPlaceholder = (token: string) => {
    const append = (prev: string) => {
      if (!prev) return token;
      const needsSpace =
        token !== "{{collab}}" && !/\s$/.test(prev) && !/[({[#]$/.test(prev);
      return `${prev}${needsSpace ? " " : ""}${token}`;
    };
    switch (activeTemplateField) {
      case "title":
        setCopyTitleTpl(append);
        break;
      case "caption":
        setCopyCaptionTpl(append);
        break;
      case "hookOverlay":
        setCopyHookTpl(append);
        break;
      case "hashtags":
        setCopyHashtagsTpl(append);
        break;
    }
  };

  const liveCopyPreview = useMemo(() => {
    const sampleTrack = catalog[0];
    const sampleSlug = sampleTrack?.slug || "sample-track";
    const baseBio = (defaultBioLink.trim() || "https://lilsbd.com").replace(/\/$/, "");
    const isFree = Boolean(sampleTrack?.isFreeDownload);
    const sampleLink = isFree
      ? `${baseBio}/download/${sampleSlug}`
      : `${baseBio}/listen/${sampleSlug}`;
    const sampleSong = sampleTrack?.title || "INDUZAAG";
    const sampleBpm = String(Math.round(sampleTrack?.audioAnalysis?.bpm || sampleTrack?.bpm || 200));
    const sampleGenre = sampleTrack?.genreTag || genre.trim() || "Uptempo Hardcore";
    const sampleArtists = sampleTrack?.artists ?? [];
    const sampleHandles = sampleTrack?.collaboratorHandles ?? [];
    const sampleCollab =
      sampleHandles.length > 0
        ? ` w/ ${sampleHandles.join(" ")}`
        : sampleArtists.length > 1
          ? ` w/ ${sampleArtists.slice(1).join(" & ")}`
          : "";
    return buildCopyFromTemplates({
      templates: {
        title: copyTitleTpl,
        caption: copyCaptionTpl,
        hookOverlay: copyHookTpl,
        hashtags: copyHashtagsTpl,
      },
      values: {
        artist: stageName.trim() || "LIL SBD",
        song: sampleSong,
        bpm: sampleBpm,
        genre: sampleGenre,
        link: sampleLink,
        collab: sampleCollab,
        releaseStatus: isFree ? "Free download" : "Out now",
        cta: isFree ? `Free WAV & MP3 download — ${sampleLink}` : `Out everywhere — ${sampleLink}`,
        isFreeDownload: isFree,
      },
    });
  }, [
    catalog,
    stageName,
    genre,
    defaultBioLink,
    copyTitleTpl,
    copyCaptionTpl,
    copyHookTpl,
    copyHashtagsTpl,
  ]);

  useRegisterStudioDirty("settings-cadence", isSettingsDirty, "Cadence & Defaults");

  // Pending OAuth redirect guard when Cadence form has unsaved edits (REC-49)
  const [pendingOAuthHref, setPendingOAuthHref] = useState<string | null>(null);

  // Connected Social Accounts state (REC-48, REC-53)
  const [configuringPlatform, setConfiguringPlatform] = useState<PublishablePlatform | null>(null);
  const [setupNoticePlatform, setSetupNoticePlatform] = useState<PublishablePlatform | null>(null);
  const [showAdvancedTokens, setShowAdvancedTokens] = useState(false);
  const [revealAccessToken, setRevealAccessToken] = useState(false);
  const [revealRefreshToken, setRevealRefreshToken] = useState(false);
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
  const [connTiktokPrivacy, setConnTiktokPrivacy] = useState<
    "PUBLIC_TO_EVERYONE" | "MUTUAL_FOLLOW_FRIENDS" | "SELF_ONLY"
  >("PUBLIC_TO_EVERYONE");
  const [connYoutubePrivacy, setConnYoutubePrivacy] = useState<"public" | "unlisted" | "private">(
    "public",
  );

  // Hashtag Presets state (REC-54)
  const [showPresetForm, setShowPresetForm] = useState(false);
  const [editingPresetId, setEditingPresetId] = useState<string | null>(null);
  const [presetName, setPresetName] = useState("");
  const [presetPlatform, setPresetPlatform] = useState<
    "all" | "instagram" | "tiktok" | "youtube_shorts"
  >("all");
  const [presetTagsInput, setPresetTagsInput] = useState("");
  const [isSavingPreset, setIsSavingPreset] = useState(false);
  const [presetToDelete, setPresetToDelete] = useState<HashtagPresetRecord | null>(null);
  const [isDeletingPreset, setIsDeletingPreset] = useState(false);

  const openConfigurePlatform = useCallback(
    (platform: PublishablePlatform, withSetupNotice = false) => {
      const existing = connections.find((c) => c.platform === platform);
      setConfiguringPlatform(platform);
      setSetupNoticePlatform(withSetupNotice ? platform : null);
      setShowAdvancedTokens(!existing);
      setRevealAccessToken(false);
      setRevealRefreshToken(false);
      setConnAccountName(
        existing?.accountName ?? `@${profile.stageName.toLowerCase().replace(/\s+/g, "")}`,
      );
      setConnExternalId(existing?.externalAccountId ?? "auto");
      setConnAccessToken("");
      setConnRefreshToken("");
      setConnTiktokMode(existing?.metadata?.tiktokPostMode ?? "inbox");
      setConnTiktokPrivacy(existing?.metadata?.tiktokPrivacyLevel ?? "PUBLIC_TO_EVERYONE");
      setConnYoutubePrivacy(existing?.metadata?.youtubePrivacy ?? "public");
    },
    [connections, profile.stageName],
  );

  useEffect(() => {
    if (!initialSetupPlatform) return;
    openConfigurePlatform(initialSetupPlatform, true);
    onConsumeSetupPlatform?.();
  }, [initialSetupPlatform, openConfigurePlatform, onConsumeSetupPlatform]);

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
      trackStudioEvent("studio_readiness_probes_run", {
        overall_ok: failedCount === 0,
      });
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
      captureStudioError(err, { source: "settings", action: "run_readiness_probes" });
      toast.error(err instanceof Error ? err.message : "Live health check failed");
    } finally {
      setIsProbingAll(false);
      setProbingSingleId(null);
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

  const toggleTargetPlatform = (platform: PublishablePlatform) => {
    setTargetPlatforms((prev) =>
      prev.includes(platform)
        ? prev.length > 1
          ? prev.filter((p) => p !== platform)
          : prev
        : [...prev, platform],
    );
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingSettings(true);
    const parsedHeadroom = Number(audioHeadroomDb);
    const clampedHeadroom = Number.isFinite(parsedHeadroom)
      ? Math.max(-6, Math.min(0, parsedHeadroom))
      : -1.5;
    const parsedRawDays = Math.max(1, Math.min(90, Math.round(Number(rawRetentionDays) || 7)));
    const parsedRenderedDays = Math.max(
      7,
      Math.min(3650, Math.round(Number(renderedRetentionDays) || 90)),
    );
    const parsedMinRunwayDays = Math.max(
      1,
      Math.min(30, Math.round(Number(autoReplenishMinRunwayDays) || 5)),
    );
    const maxPlanCapGb = entitlements?.maxStorageCapGb ?? 500;
    const parsedCapGb = Math.max(1, Math.min(maxPlanCapGb, Math.round(Number(storageCapGb) || 2)));
    const normalizedStage = stageName.trim() || "Artist";
    const normalizedGenre = genre.trim() || "Electronic / Pop";
    const normalizedVoice = brandVoice.trim();
    const normalizedBioLink = defaultBioLink.trim();
    const normalizedGemini = geminiModel.trim();
    const normalizedDiscord = discordWebhookUrl.trim();
    const normalizedCopyTemplates = normalizeCopyTemplatesConfig({
      title: copyTitleTpl,
      caption: copyCaptionTpl,
      hookOverlay: copyHookTpl,
      hashtags: copyHashtagsTpl,
    });

    try {
      await updateArtistProfileServerFn({
        data: {
          stageName: normalizedStage,
          genre: normalizedGenre,
          tagline: profile.tagline,
          brandVoice: normalizedVoice,
          defaultContentMode,
          primaryLanguage,
          defaultBioLink: normalizedBioLink,
          weeklyPostTarget: cadenceDays.length,
          targetPlatforms,
          timezone,
          cadenceDays,
          cadenceTime,
          avoidConsecutiveTrack,
          smartSlotsEnabled,
          autoReplenishEnabled,
          autoReplenishMinRunwayDays: parsedMinRunwayDays,
          autoReplenishMode,
          fullAutopilot,
          alwaysPreviewSync,
          defaultEditPreset,
          defaultColorGrade,
          burnHookOverlay,
          autoFirstComment,
          audioHeadroomDb: clampedHeadroom,
          rawRetentionDays: parsedRawDays,
          renderedRetentionDays: parsedRenderedDays,
          storageCapGb: parsedCapGb,
          geminiModel: normalizedGemini,
          discordWebhookUrl: normalizedDiscord,
          copyTemplates: normalizedCopyTemplates,
        },
      });
      // Normalize inputs to match persisted values cleanly
      setStageName(normalizedStage);
      setGenre(normalizedGenre);
      setBrandVoice(normalizedVoice);
      setDefaultBioLink(normalizedBioLink);
      setAudioHeadroomDb(String(clampedHeadroom));
      setAutoReplenishMinRunwayDays(String(parsedMinRunwayDays));
      setRawRetentionDays(String(parsedRawDays));
      setRenderedRetentionDays(String(parsedRenderedDays));
      setStorageCapGb(String(parsedCapGb));
      setGeminiModel(normalizedGemini);
      setDiscordWebhookUrl(normalizedDiscord);
      setCopyTitleTpl(normalizedCopyTemplates.title ?? "");
      setCopyCaptionTpl(normalizedCopyTemplates.caption ?? "");
      setCopyHookTpl(normalizedCopyTemplates.hookOverlay ?? "");
      setCopyHashtagsTpl(normalizedCopyTemplates.hashtags ?? "");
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
        toast.success(
          discordWebhookUrl.trim() !== (profile.discordWebhookUrl ?? "")
            ? "Sent test alert! Click Save Defaults to store this webhook URL."
            : "Sent test alert to Discord!",
        );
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
            tiktokPrivacyLevel: connTiktokPrivacy,
            youtubePrivacy: connYoutubePrivacy,
          },
        },
      });
      await onRefresh();
      trackStudioEvent("studio_channel_connected", { platform: configuringPlatform });
      toast.success(`Saved ${PLATFORM_META[configuringPlatform].label} connection.`);
      setConfiguringPlatform(null);
      setSetupNoticePlatform(null);
    } catch (err) {
      captureStudioError(err, {
        source: "settings",
        action: "save_connection",
        extra: { platform: configuringPlatform },
      });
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
      trackStudioEvent("studio_channel_disconnected", { platform: disconnectingPlatform });
      toast.success(`Disconnected ${PLATFORM_META[disconnectingPlatform].label}`);
      setDisconnectingPlatform(null);
    } catch (err) {
      captureStudioError(err, {
        source: "settings",
        action: "disconnect_channel",
        extra: { platform: disconnectingPlatform },
      });
      toast.error("Could not disconnect account");
    } finally {
      setIsDisconnecting(false);
    }
  };

  const openNewPresetForm = () => {
    setEditingPresetId(null);
    setPresetName("");
    setPresetPlatform("all");
    setPresetTagsInput("");
    setShowPresetForm(true);
  };

  const openEditPresetForm = (preset: HashtagPresetRecord) => {
    setEditingPresetId(preset.id);
    setPresetName(preset.name);
    setPresetPlatform(preset.platform ?? "all");
    setPresetTagsInput(preset.tags.join(" "));
    setShowPresetForm(true);
  };

  const handleSavePreset = async (e: React.FormEvent) => {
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
    setIsSavingPreset(true);
    try {
      if (editingPresetId) {
        await updateHashtagPresetServerFn({
          data: {
            id: editingPresetId,
            name: presetName.trim(),
            platform: presetPlatform,
            tags: parsedTags,
          },
        });
        toast.success(`Updated hashtag pack "${presetName.trim()}"`);
      } else {
        await createHashtagPresetServerFn({
          data: {
            name: presetName.trim(),
            platform: presetPlatform,
            tags: parsedTags,
          },
        });
        toast.success(`Saved hashtag pack "${presetName.trim()}"`);
      }
      await onRefresh();
      setEditingPresetId(null);
      setPresetName("");
      setPresetPlatform("all");
      setPresetTagsInput("");
      setShowPresetForm(false);
    } catch {
      toast.error("Failed to save hashtag pack");
    } finally {
      setIsSavingPreset(false);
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

  const handleReminderNavigate = (rem: StudioReminder) => {
    if (rem.targetTab === "settings" && rem.targetSection) {
      setSection(rem.targetSection as SettingsSection);
    } else if (rem.targetTab !== "settings" && onNavigateTab) {
      onNavigateTab(rem.targetTab, rem.targetSection);
    }
  };

  // Dynamic timezone list (REC-54)
  const timezoneOptions = useMemo(() => {
    const set = new Set(COMMON_TIMEZONES);
    if (profile.timezone) set.add(profile.timezone);
    if (timezone) set.add(timezone);
    return Array.from(set);
  }, [profile.timezone, timezone]);

  const nextSlotPreview = useMemo(
    () => computeNextCadenceSlotPreview(cadenceDays, cadenceTime, timezone),
    [cadenceDays, cadenceTime, timezone],
  );

  // Storage cap based on persisted profile setting (REC-55)
  const savedCapGb = Math.max(1, Number(profile.storageCapGb ?? 8));
  const storagePct = storageStats
    ? Math.min(100, Math.round((storageStats.totalBytes / (savedCapGb * 1024 * 1024 * 1024)) * 100))
    : 0;

  // Readiness diagnostic definitions (REC-55)
  const diagnosticRows = useMemo(() => {
    if (!diagnostics) return [];
    return [
      {
        id: "database" as ReadinessProbeId,
        initialStatus: "verified" as const,
        label: "Database Connection & Schema",
        detail: "Connected for this dashboard load — click Test to verify latency & core tables.",
        configureSection: undefined as SettingsSection | undefined,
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
        configureSection: undefined,
      },
      {
        id: "media_storage" as ReadinessProbeId,
        initialStatus: "configured_untested" as const,
        label: `Media Storage (${diagnostics.storageMode === "s3_r2" ? "Cloudflare R2 / S3" : "Local NVMe"})`,
        detail:
          diagnostics.storageMode === "s3_r2"
            ? "S3_* env vars detected — not yet verified. Click Test to run a real write/read/delete probe."
            : "Local NVMe configured — click Test to verify uploads volume is writable.",
        configureSection: undefined,
      },
      {
        id: "gemini_ai" as ReadinessProbeId,
        initialStatus: diagnostics.geminiConfigured
          ? ("configured_untested" as const)
          : ("optional" as const),
        label: `AI Director (${diagnostics.geminiModel})`,
        detail: diagnostics.geminiConfigured
          ? "GEMINI_API_KEY present — click Test to run a 1-token live inference & billing check."
          : "Optional: add GEMINI_API_KEY in .env (DSP fallback is active).",
        configureSection: "cadence" as SettingsSection,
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
        configureSection: undefined,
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
        configureSection: "cadence" as SettingsSection,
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
        configureSection: undefined,
      },
      {
        id: "social_channels" as ReadinessProbeId,
        initialStatus:
          connections.length > 0 ? ("configured_untested" as const) : ("warning" as const),
        label: `Connected Channels (${connections.length}/3)`,
        detail:
          connections.length > 0
            ? "Click Test to audit token expiry across connected channels."
            : "No publishing channels linked yet — connect accounts under Channels.",
        configureSection: "channels" as SettingsSection,
      },
    ];
  }, [diagnostics, connections.length]);

  const readinessSummary = useMemo(() => {
    let verified = 0;
    let warning = 0;
    let failed = 0;
    let optional = 0;
    for (const row of diagnosticRows) {
      const status = probeResults[row.id]?.status ?? row.initialStatus;
      if (status === "verified") verified += 1;
      else if (status === "warning") warning += 1;
      else if (status === "failed") failed += 1;
      else if (status === "optional") optional += 1;
    }
    return { verified, warning, failed, optional };
  }, [diagnosticRows, probeResults]);

  const actionReminders = useMemo(
    () => setupReminders.filter((r) => r.severity === "action"),
    [setupReminders],
  );

  const expiringCount = connections.filter(
    (c) => c.tokenHealth === "expired" || c.tokenHealth === "expiring_soon",
  ).length;
  const systemNeedsAction = Boolean(
    (diagnostics && (!diagnostics.ffmpegAvailable || !diagnostics.publicHttpsReady)) ||
      readinessSummary.failed > 0 ||
      actionReminders.length > 0 ||
      storagePct >= 85,
  );

  const sectionTabs: Array<{
    id: SettingsSection;
    label: string;
    Icon: typeof IconDisc;
    meta?: string;
    warning?: boolean;
  }> = [
    ...(!hideCatalogTab
      ? [
          {
            id: "catalog" as SettingsSection,
            label: "Tracks & Audio",
            Icon: IconDisc,
            meta: String(catalog.length),
          },
        ]
      : []),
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
      meta: isSettingsDirty ? "Unsaved" : `${cadenceDays.length}x/wk`,
      warning: isSettingsDirty,
    },
    {
      id: "system",
      label: "System & Storage",
      Icon: IconServer,
      meta: systemNeedsAction ? "!" : undefined,
      warning: systemNeedsAction,
    },
  ];

  const handleSubTabKeyDown = (e: React.KeyboardEvent, idx: number) => {
    const count = sectionTabs.length;
    let nextIdx: number | null = null;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % count;
    else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + count) % count;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = count - 1;
    if (nextIdx !== null) {
      e.preventDefault();
      setSection(sectionTabs[nextIdx]!.id);
      tabButtonRefs.current[nextIdx]?.focus();
    }
  };

  const [clientOrigin, setClientOrigin] = useState<string | null>(null);
  useEffect(() => {
    if (typeof window !== "undefined") {
      setClientOrigin(window.location.origin);
    }
  }, []);

  const redirectBaseUrl =
    diagnostics?.publicBaseUrl?.replace(/\/$/, "") || clientOrigin || "https://lilsbd.com";

  const isDiscordWebhookUnsaved = discordWebhookUrl.trim() !== (profile.discordWebhookUrl ?? "");

  return (
    <div className="space-y-5">
      {/* Top Actionable Reminder Banner so critical items aren't buried inside System & Storage (REC-55) */}
      {actionReminders.length > 0 && currentSection !== "system" ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 border border-amber-500/45 bg-amber-500/10 px-4 py-3 text-xs"
        >
          <div className="flex min-w-0 items-start gap-2.5">
            <IconAlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-300" />
            <div className="min-w-0">
              <p className="font-semibold text-amber-100">
                {actionReminders.length} studio item{actionReminders.length === 1 ? "" : "s"} need
                attention: {actionReminders[0]?.title}
              </p>
              <p className="text-xs text-amber-200/80">{actionReminders[0]?.detail}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {actionReminders[0] ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => handleReminderNavigate(actionReminders[0]!)}
              >
                {actionReminders[0].ctaLabel}
              </Button>
            ) : null}
            {actionReminders.length > 1 ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => setSection("system")}
              >
                View all ({actionReminders.length})
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Section Sub-Navigation Bar (WAI-ARIA Underline Tabs matching all Studio routes) */}
      {!hideSubNav ? (
        <div
          role="tablist"
          aria-label="Settings sections"
          className="flex items-center gap-1 overflow-x-auto border-b border-border"
        >
          {sectionTabs.map((tab, idx) => {
            const active = currentSection === tab.id;
            return (
              <button
                key={tab.id}
                ref={(el) => {
                  tabButtonRefs.current[idx] = el;
                }}
                id={`${idPrefix}-settings-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls={`${idPrefix}-settings-panel-${tab.id}`}
                tabIndex={active ? 0 : -1}
                onClick={() => setSection(tab.id)}
                onKeyDown={(e) => handleSubTabKeyDown(e, idx)}
                className={cn(
                  "-mb-px flex shrink-0 cursor-pointer items-center gap-2 border-b-2 px-3 py-2.5 text-[13px] font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none focus-visible:ring-inset",
                  active
                    ? "border-primary text-foreground"
                    : "border-transparent text-muted-foreground hover:border-border hover:text-foreground",
                )}
              >
                <tab.Icon className={cn("size-4 shrink-0", active && "text-violet-300")} />
                <span className="truncate">{tab.label}</span>
                {tab.meta ? (
                  <span
                    className={cn(
                      "shrink-0 rounded-[3px] px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums",
                      tab.warning
                        ? "bg-amber-500/18 text-amber-200"
                        : active
                          ? "bg-primary/22 text-violet-200"
                          : "bg-muted text-muted-foreground",
                    )}
                  >
                    {tab.meta}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      ) : null}

      {currentSection === "storage" && storageStats ? (
        <MediaStoragePanel
          storageStats={storageStats}
          savedCapGb={savedCapGb}
          rawRetentionDays={profile.rawRetentionDays ?? 7}
          renderedRetentionDays={profile.renderedRetentionDays ?? 90}
          timeZone={profile.timezone}
          onRefreshDashboard={onRefresh}
        />
      ) : null}

      {/* ====================================================================
          SECTION 1 (OPTIONAL FALLBACK): TRACK & UNRELEASED DEMO CATALOG
          ==================================================================== */}
      {currentSection === "catalog" ? (
        <div
          id={`${idPrefix}-settings-panel-catalog`}
          role="tabpanel"
          aria-labelledby={`${idPrefix}-settings-tab-catalog`}
        >
          <TrackCatalogSection
            profile={profile}
            catalog={catalog}
            recentJobs={recentJobs}
            onRefresh={onRefresh}
          />
        </div>
      ) : null}

      {/* ====================================================================
          SECTION 2: CONNECTED SOCIAL CHANNELS (REC-48, REC-53)
          ==================================================================== */}
      {currentSection === "channels" ? (
        <div
          id={`${idPrefix}-settings-panel-channels`}
          role="tabpanel"
          aria-labelledby={`${idPrefix}-settings-tab-channels`}
          className="space-y-4"
        >
          {oauthErrorBanner ? (
            <div
              role="alert"
              className="flex items-start justify-between gap-3 border border-rose-500/50 bg-rose-500/12 px-4 py-3 text-xs text-rose-200"
            >
              <div className="flex items-start gap-2">
                <IconAlertTriangle className="mt-0.5 size-4 shrink-0 text-rose-300" />
                <div>
                  <p className="font-semibold text-rose-100">OAuth Connection Failed</p>
                  <p className="mt-0.5 break-words text-rose-200/90">{oauthErrorBanner}</p>
                </div>
              </div>
              {onDismissOAuthError ? (
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Dismiss OAuth error"
                  onClick={onDismissOAuthError}
                >
                  <IconX className="size-4" />
                </Button>
              ) : null}
            </div>
          ) : null}

          <section className="space-y-5">
            <div className="flex flex-wrap items-end justify-between gap-2 border-b border-border pb-3">
              <div>
                <h2 className="flex items-center gap-2 text-base font-semibold tracking-tight text-foreground">
                  <IconPlugConnected className="size-4.5 text-violet-300" />
                  <span>Connected Social Channels</span>
                </h2>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Direct publishing to Instagram Reels, TikTok, and YouTube Shorts with automatic
                  retry backoff.
                </p>
              </div>
              <span className="rounded-[3px] border border-border bg-well px-2 py-0.5 font-mono text-[11px] font-medium text-muted-foreground tabular-nums">
                {connections.length} / 3 Linked
              </span>
            </div>

            <div className="divide-y divide-border border-y border-border">
              {PUBLISHABLE_PLATFORMS.map((platform) => {
                const meta = PLATFORM_META[platform];
                const guide = PLATFORM_SETUP_GUIDES[platform];
                const conn = connections.find((c) => c.platform === platform);
                const isTesting = testingPlatform === platform;
                const hasOAuthEnv = oauthEnvConfigured[platform];
                const oauthHref = `/api/socials/oauth/${platform}`;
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
                      "flex flex-col justify-between gap-4 py-4 sm:flex-row sm:items-start",
                      conn?.tokenHealth === "expired" && "bg-rose-500/[0.06] px-3",
                      conn?.tokenHealth === "expiring_soon" && "bg-amber-500/[0.06] px-3",
                    )}
                  >
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <span className="inline-flex items-center gap-2 text-sm font-semibold text-foreground">
                          <meta.Icon className="size-4.5 text-violet-300" />
                          <span>{meta.label}</span>
                        </span>
                        {conn ? (
                          conn.tokenHealth === "expired" ? (
                            <Badge className="rounded-[3px] border-rose-500/45 bg-rose-500/14 font-mono text-[11px] text-rose-200">
                              <IconAlertTriangle className="mr-1 size-3" />
                              Expired
                            </Badge>
                          ) : conn.tokenHealth === "expiring_soon" ? (
                            <Badge className="rounded-[3px] border-amber-500/45 bg-amber-500/14 font-mono text-[11px] text-amber-200">
                              {expiryLabel}
                            </Badge>
                          ) : (
                            <Badge className="rounded-[3px] border-emerald-500/40 bg-emerald-500/14 font-mono text-[11px] text-emerald-200">
                              {conn.hasRefreshToken ? "Auto-Refresh" : "Connected"}
                            </Badge>
                          )
                        ) : (
                          <Badge
                            variant="outline"
                            className="rounded-[3px] font-mono text-[11px] text-muted-foreground"
                          >
                            Not Linked
                          </Badge>
                        )}
                      </div>

                      {conn ? (
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
                          <span className="font-semibold text-foreground">{conn.accountName}</span>
                          <span
                            className="font-mono text-[11px] text-muted-foreground"
                            title={conn.externalAccountId}
                          >
                            ID: {conn.externalAccountId}
                          </span>
                          {platform === "instagram_reels" && conn.metadata?.igPageId ? (
                            <span
                              className="font-mono text-[11px] text-muted-foreground"
                              title={conn.metadata.igPageId}
                            >
                              FB Page: {conn.metadata.igPageId}
                            </span>
                          ) : null}
                          {platform === "tiktok" ? (
                            <span className="text-xs text-cyan-300">
                              Mode:{" "}
                              {conn.metadata?.tiktokPostMode === "direct"
                                ? `Direct (${(conn.metadata?.tiktokPrivacyLevel ?? "PUBLIC_TO_EVERYONE").replaceAll("_", " ").toLowerCase()})`
                                : "Inbox Draft Push"}
                            </span>
                          ) : null}
                          {platform === "youtube_shorts" ? (
                            <span className="text-xs text-red-300 capitalize">
                              Visibility: {conn.metadata?.youtubePrivacy ?? "public"}
                            </span>
                          ) : null}
                          {conn.tokenExpiresAt ? (
                            <span className="text-muted-foreground">
                              Expires{" "}
                              <span className="font-mono text-foreground/90">
                                {formatStudioDateShort(conn.tokenExpiresAt, profile.timezone)}
                              </span>
                            </span>
                          ) : null}
                          {conn.updatedAt ? (
                            <span className="text-muted-foreground" suppressHydrationWarning>
                              Verified {formatRelativeTime(conn.updatedAt)}
                            </span>
                          ) : null}
                        </div>
                      ) : (
                        <p className="text-xs text-muted-foreground">{meta.publishModeHint}</p>
                      )}

                      {platform === "instagram_reels" &&
                      diagnostics &&
                      !diagnostics.publicHttpsReady ? (
                        <p className="text-xs text-amber-200">
                          Requires HTTPS <code className="font-mono">PUBLIC_APP_URL</code> for IG
                          Reels &amp; Stories publishing.
                        </p>
                      ) : null}

                      {!hasOAuthEnv ? (
                        <p className="text-xs text-muted-foreground">
                          1-click OAuth inactive — set{" "}
                          <code className="font-mono text-foreground/90">{guide.oauthEnvHint}</code>{" "}
                          or use Setup Token.
                        </p>
                      ) : null}
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                      {hasOAuthEnv ? (
                        isSettingsDirty ? (
                          <Button
                            type="button"
                            size="xs"
                            variant={conn ? "outline" : "default"}
                            onClick={() => setPendingOAuthHref(oauthHref)}
                          >
                            <IconPlugConnected className="size-3.5" />
                            <span>{conn ? "Reconnect OAuth" : `Connect ${meta.shortLabel}`}</span>
                          </Button>
                        ) : (
                          <Button
                            size="xs"
                            variant={conn ? "outline" : "default"}
                            nativeButton={false}
                            render={<a href={oauthHref} />}
                          >
                            <IconPlugConnected className="size-3.5" />
                            <span>{conn ? "Reconnect OAuth" : `Connect ${meta.shortLabel}`}</span>
                          </Button>
                        )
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
                              <IconLoader2 className="size-3.5 animate-spin" />
                            ) : (
                              <IconRefresh className="size-3.5" />
                            )}
                            <span>Verify</span>
                          </Button>
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            onClick={() => setDisconnectingPlatform(platform)}
                            aria-label={`Disconnect ${meta.label}`}
                            title="Disconnect account"
                          >
                            <IconTrash className="size-4 text-destructive" />
                          </Button>
                        </>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* OAuth Callback URI Quick-Reference (flat ruled ledger, zero nested boxes) */}
            <div className="space-y-2.5 pt-1 text-xs">
              <div>
                <p className="font-medium text-foreground">OAuth Callback Redirect URIs</p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  Whitelist these exact URLs in your Meta, TikTok, and Google Cloud developer apps:
                </p>
              </div>
              <div className="divide-y divide-border border-y border-border bg-well/55">
                {PUBLISHABLE_PLATFORMS.map((platform) => {
                  const uri = `${redirectBaseUrl}/api/socials/oauth/${platform}`;
                  return (
                    <button
                      key={platform}
                      type="button"
                      onClick={() => {
                        void navigator.clipboard?.writeText(uri);
                        toast.success(`Copied ${PLATFORM_META[platform].shortLabel} redirect URI`);
                      }}
                      title="Click to copy redirect URI"
                      className="flex w-full cursor-pointer items-center justify-between gap-3 px-3 py-2 text-left transition-colors hover:bg-card/70"
                    >
                      <span className="w-32 shrink-0 text-xs font-medium text-foreground">
                        {PLATFORM_META[platform].label}
                      </span>
                      <code className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground">
                        {uri}
                      </code>
                      <IconCopy className="size-3.5 shrink-0 text-muted-foreground" />
                    </button>
                  );
                })}
              </div>
            </div>
          </section>
        </div>
      ) : null}

      {/* ====================================================================
          SECTION 3: CADENCE, DEFAULTS & HASHTAG PACKS (REC-49, REC-54)
          ==================================================================== */}
      {currentSection === "cadence" ? (
        <div
          id={`${idPrefix}-settings-panel-cadence`}
          role="tabpanel"
          aria-labelledby={`${idPrefix}-settings-tab-cadence`}
          className="space-y-5"
        >
          <form id={`${idPrefix}-cadence-form`} onSubmit={handleSaveSettings} className="space-y-5">
            {/* Card 1: Schedule & Default Channels */}
            <Card className="rounded-md border border-border bg-card">
              <CardHeader className="pb-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <CardTitle className="flex items-center gap-2 text-base">
                      <IconCalendarClock className="size-5 text-violet-300" />
                      <span>Schedule &amp; Default Channels</span>
                    </CardTitle>
                    <CardDescription className="text-xs">
                      Set your weekly release cadence, timezone, and default channels for new
                      drafts.
                    </CardDescription>
                  </div>
                  <Badge variant="outline" className="font-mono text-xs text-violet-200">
                    Next slot: {nextSlotPreview}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="space-y-5">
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
                        {timezoneOptions.map((tz) => (
                          <option key={tz} value={tz}>
                            {tz}
                          </option>
                        ))}
                      </StudioSelect>
                    </div>
                  </div>
                </div>

                {/* Default Studio Workflow Mode */}
                <div className="space-y-1.5 border-t border-border/50 pt-4">
                  <span className="block text-xs font-medium text-muted-foreground">
                    Default Studio Workflow
                  </span>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <button
                      type="button"
                      aria-pressed={defaultContentMode === "music"}
                      onClick={() => setDefaultContentMode("music")}
                      className={cn(
                        "flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 text-left transition-colors",
                        defaultContentMode === "music"
                          ? "border-violet-400/70 bg-primary/15 text-foreground"
                          : "border-border/75 bg-background/60 text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <IconMusic
                        className={cn(
                          "mt-0.5 size-4 shrink-0",
                          defaultContentMode === "music" ? "text-violet-300" : "",
                        )}
                      />
                      <span className="space-y-0.5">
                        <span className="block text-xs font-semibold text-foreground">
                          Music Mode (Track Sync &amp; Beat Cuts)
                        </span>
                        <span className="block text-[0.72rem] leading-relaxed text-muted-foreground">
                          Syncs raw footage to your master track audio and auto-edits cuts to drops
                          &amp; kicks.
                        </span>
                      </span>
                    </button>

                    <button
                      type="button"
                      aria-pressed={defaultContentMode === "creator_brand"}
                      onClick={() => setDefaultContentMode("creator_brand")}
                      className={cn(
                        "flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 text-left transition-colors",
                        defaultContentMode === "creator_brand"
                          ? "border-violet-400/70 bg-primary/15 text-foreground"
                          : "border-border/75 bg-background/60 text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <IconVideo
                        className={cn(
                          "mt-0.5 size-4 shrink-0",
                          defaultContentMode === "creator_brand" ? "text-violet-300" : "",
                        )}
                      />
                      <span className="space-y-0.5">
                        <span className="block text-xs font-semibold text-foreground">
                          Creator Brand (No Track Required)
                        </span>
                        <span className="block text-[0.72rem] leading-relaxed text-muted-foreground">
                          Upload or record talking-head, studio BTS, or vlog clips straight to
                          Review Inbox.
                        </span>
                      </span>
                    </button>
                  </div>
                </div>

                {/* Default Target Platforms (REC-54) */}
                <div className="space-y-1.5 border-t border-border/50 pt-4">
                  <span className="block text-xs font-medium text-muted-foreground">
                    Default Target Channels (pre-selected when creating new edits)
                  </span>
                  <div className="flex flex-wrap gap-2">
                    {PUBLISHABLE_PLATFORMS.map((platform) => {
                      const meta = PLATFORM_META[platform];
                      const active = targetPlatforms.includes(platform);
                      return (
                        <button
                          key={platform}
                          type="button"
                          aria-pressed={active}
                          onClick={() => toggleTargetPlatform(platform)}
                          className={cn(
                            "inline-flex min-h-9 cursor-pointer items-center gap-2 border px-3 text-xs font-semibold transition-colors",
                            active
                              ? "border-violet-400 bg-primary/20 text-foreground"
                              : "border-border/75 bg-background/60 text-muted-foreground hover:text-foreground",
                          )}
                        >
                          <meta.Icon className="size-4" />
                          <span>{meta.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* Card 2: Audio, Video & AI Defaults */}
            <Card className="rounded-md border border-border bg-card">
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Audio, Video &amp; AI Defaults</CardTitle>
                <CardDescription className="text-xs">
                  Mastering headroom, default beat-sync FX, color grading, and AI model override.
                </CardDescription>
              </CardHeader>
              <CardContent>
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
                    <p className="text-xs text-muted-foreground">
                      Preserves master loudness without -14 LUFS flattening.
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
                      <option value="subtle">Subtle (bar zooms + handheld drift)</option>
                      <option value="punchy">Punchy (recommended — half-bar zooms + shakes)</option>
                      <option value="hard">Hard (kinetic zooms, lens cuts &amp; Dutch-tilt kicks)</option>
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
                    <p className="text-xs text-muted-foreground">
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
                      list={`${idPrefix}-ai-models`}
                      value={geminiModel}
                      onChange={(e) => setGeminiModel(e.target.value)}
                      placeholder="Default from server env"
                      className="h-9 w-full border border-border/80 bg-background/85 px-3 font-mono text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                    />
                    <datalist id={`${idPrefix}-ai-models`}>
                      <option value="gemini-helium" />
                      <option value="gemini-4-neon" />
                      <option value="gemini-4-hydrogen" />
                      <option value="gemini-2.5-flash" />
                      <option value="gemini-2.5-pro" />
                    </datalist>
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* Card 3: Autopilot & Sync Rules */}
            <Card className="rounded-md border border-border bg-card">
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Autopilot &amp; Sync Rules</CardTitle>
                <CardDescription className="text-xs">
                  Control audio sync checks, Review Inbox approval, and post-publish engagement.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="divide-y divide-border/50 rounded-lg border border-border/65 bg-background/55">
                  <label
                    htmlFor={`${idPrefix}-always-preview-sync`}
                    className="flex cursor-pointer items-center justify-between gap-4 p-3.5"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-foreground">
                        Always Check Audio Sync Before Editing
                      </p>
                      <p className="text-xs text-muted-foreground">
                        Pause after uploading raw clips to preview and adjust clip-to-track
                        alignment before rendering. Opens automatically whenever room audio is too
                        quiet.
                      </p>
                    </div>
                    <Switch
                      id={`${idPrefix}-always-preview-sync`}
                      checked={alwaysPreviewSync}
                      onCheckedChange={setAlwaysPreviewSync}
                    />
                  </label>

                  <label
                    htmlFor={`${idPrefix}-full-autopilot`}
                    className="flex cursor-pointer items-center justify-between gap-4 p-3.5"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-foreground">
                        Skip Review Inbox (Full Autopilot)
                      </p>
                      <p className="text-xs text-muted-foreground">
                        Automatically approve and schedule rendered edits when audio sync is
                        confident; hold in Review Inbox if alignment needs a manual look.
                      </p>
                    </div>
                    <Switch
                      id={`${idPrefix}-full-autopilot`}
                      checked={fullAutopilot}
                      onCheckedChange={setFullAutopilot}
                    />
                  </label>

                  <label
                    htmlFor={`${idPrefix}-rotate`}
                    className="flex cursor-pointer items-center justify-between gap-4 p-3.5"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-foreground">Track Rotation</p>
                      <p className="text-xs text-muted-foreground">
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
                    htmlFor={`${idPrefix}-smart-slots`}
                    className="flex cursor-pointer items-center justify-between gap-4 p-3.5"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-foreground">
                        Smart Best-Time Slots
                      </p>
                      <p className="text-xs text-muted-foreground">
                        Automatically prioritize data-proven peak posting windows once 8+ posts are
                        tracked in Analytics.
                      </p>
                    </div>
                    <Switch
                      id={`${idPrefix}-smart-slots`}
                      checked={smartSlotsEnabled}
                      onCheckedChange={setSmartSlotsEnabled}
                    />
                  </label>

                  <div className="space-y-3 p-3.5">
                    <label
                      htmlFor={`${idPrefix}-auto-replenish`}
                      className="flex cursor-pointer items-center justify-between gap-4"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-foreground">
                          Auto-Replenish Queue Runway
                        </p>
                        <p className="text-xs text-muted-foreground">
                          When scheduled runway dips below your threshold, automatically render fresh
                          anti-repeat B-Roll Vault cuts so channels never go silent.
                        </p>
                      </div>
                      <Switch
                        id={`${idPrefix}-auto-replenish`}
                        checked={autoReplenishEnabled}
                        onCheckedChange={setAutoReplenishEnabled}
                      />
                    </label>

                    {autoReplenishEnabled ? (
                      <div className="grid gap-3 border-t border-border/50 pt-3 sm:grid-cols-2">
                        <div className="space-y-1">
                          <label
                            htmlFor={`${idPrefix}-replenish-runway`}
                            className="block text-[11px] font-medium text-muted-foreground"
                          >
                            Minimum Runway Threshold (days)
                          </label>
                          <input
                            id={`${idPrefix}-replenish-runway`}
                            type="number"
                            min={1}
                            max={30}
                            value={autoReplenishMinRunwayDays}
                            onChange={(e) => setAutoReplenishMinRunwayDays(e.target.value)}
                            className="h-9 w-full rounded-[4px] border border-border/80 bg-well px-3 font-mono text-xs text-foreground tabular-nums focus-visible:border-violet-400 focus-visible:outline-none"
                          />
                        </div>
                        <div className="space-y-1">
                          <label
                            htmlFor={`${idPrefix}-replenish-mode`}
                            className="block text-[11px] font-medium text-muted-foreground"
                          >
                            Replenished Draft Destination
                          </label>
                          <StudioSelect
                            id={`${idPrefix}-replenish-mode`}
                            value={autoReplenishMode}
                            onChange={(e) =>
                              setAutoReplenishMode(e.target.value as AutoReplenishMode)
                            }
                          >
                            <option value="review_inbox">
                              Stage in Review Inbox (Recommended)
                            </option>
                            <option
                              value="autopilot_queue"
                              disabled={entitlements ? !entitlements.allowFullAutopilot : false}
                            >
                              Auto-Queue to Autopilot
                              {entitlements && !entitlements.allowFullAutopilot
                                ? " (Creator Pro+)"
                                : ""}
                            </option>
                          </StudioSelect>
                        </div>
                      </div>
                    ) : null}
                  </div>

                  <label
                    htmlFor={`${idPrefix}-burn-hook-default`}
                    className="flex cursor-pointer items-center justify-between gap-4 p-3.5"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-foreground">
                        Burn On-Screen Hook Text
                      </p>
                      <p className="text-xs text-muted-foreground">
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
                    className="flex cursor-pointer items-center justify-between gap-4 p-3.5"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-foreground">
                        Auto First Comment (YT Shorts &amp; IG Reels)
                      </p>
                      <p className="text-xs text-muted-foreground">
                        Immediately comment Track ID, BPM, and your /listen or /download link right
                        after publishing.
                      </p>
                    </div>
                    <Switch
                      id={`${idPrefix}-auto-first-comment`}
                      checked={autoFirstComment}
                      onCheckedChange={setAutoFirstComment}
                    />
                  </label>
                </div>
              </CardContent>
            </Card>

            {/* Card 3B: Post Copy Templates & Placeholders */}
            <Card className="rounded-md border border-border bg-card">
              <CardHeader className="pb-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <CardTitle className="text-base">
                      Shared Copy Templates &amp; Placeholders
                    </CardTitle>
                    <CardDescription className="text-xs">
                      Fills the &ldquo;All (Shared)&rdquo; copy from your track metadata — no AI
                      calls. Platform tabs stay empty and inherit this shared copy unless you
                      customize a post individually.
                    </CardDescription>
                  </div>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      setCopyTitleTpl("");
                      setCopyCaptionTpl("");
                      setCopyHookTpl("");
                      setCopyHashtagsTpl("");
                    }}
                  >
                    Reset to Defaults
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="space-y-1.5">
                  <p className="text-[0.68rem] font-semibold uppercase tracking-wider text-muted-foreground">
                    Click a placeholder to insert into{" "}
                    <span className="text-violet-200">{activeTemplateField}</span>
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {COPY_TEMPLATE_PLACEHOLDERS.map((ph) => (
                      <button
                        key={ph.key}
                        type="button"
                        title={`${ph.label} — ${ph.description}`}
                        onClick={() => insertCopyPlaceholder(ph.token)}
                        className="inline-flex cursor-pointer items-center gap-1 border border-border/80 bg-background/70 px-2 py-1 font-mono text-[0.68rem] text-violet-200 transition-colors hover:border-violet-400 hover:bg-primary/15"
                      >
                        <span>{ph.token}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid gap-3.5 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <label
                      htmlFor={`${idPrefix}-copy-title-tpl`}
                      className="block text-xs font-medium text-muted-foreground"
                    >
                      Title Template
                    </label>
                    <input
                      id={`${idPrefix}-copy-title-tpl`}
                      type="text"
                      value={copyTitleTpl}
                      onFocus={() => setActiveTemplateField("title")}
                      onChange={(e) => setCopyTitleTpl(e.target.value)}
                      placeholder={DEFAULT_COPY_TEMPLATES.title}
                      className="h-9 w-full border border-border/80 bg-background/85 px-3 font-mono text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor={`${idPrefix}-copy-hook-tpl`}
                      className="block text-xs font-medium text-muted-foreground"
                    >
                      On-Screen Hook Template
                    </label>
                    <input
                      id={`${idPrefix}-copy-hook-tpl`}
                      type="text"
                      value={copyHookTpl}
                      onFocus={() => setActiveTemplateField("hookOverlay")}
                      onChange={(e) => setCopyHookTpl(e.target.value)}
                      placeholder={DEFAULT_COPY_TEMPLATES.hookOverlay}
                      className="h-9 w-full border border-border/80 bg-background/85 px-3 font-mono text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                    />
                  </div>

                  <div className="space-y-1.5 sm:col-span-2">
                    <label
                      htmlFor={`${idPrefix}-copy-caption-tpl`}
                      className="block text-xs font-medium text-muted-foreground"
                    >
                      Caption Template
                    </label>
                    <textarea
                      id={`${idPrefix}-copy-caption-tpl`}
                      rows={3}
                      value={copyCaptionTpl}
                      onFocus={() => setActiveTemplateField("caption")}
                      onChange={(e) => setCopyCaptionTpl(e.target.value)}
                      placeholder={DEFAULT_COPY_TEMPLATES.caption}
                      className="w-full resize-y border border-border/80 bg-background/85 px-3 py-2 font-mono text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                    />
                  </div>

                  <div className="space-y-1.5 sm:col-span-2">
                    <label
                      htmlFor={`${idPrefix}-copy-hashtags-tpl`}
                      className="block text-xs font-medium text-muted-foreground"
                    >
                      Hashtags Template
                    </label>
                    <input
                      id={`${idPrefix}-copy-hashtags-tpl`}
                      type="text"
                      value={copyHashtagsTpl}
                      onFocus={() => setActiveTemplateField("hashtags")}
                      onChange={(e) => setCopyHashtagsTpl(e.target.value)}
                      placeholder={DEFAULT_COPY_TEMPLATES.hashtags}
                      className="h-9 w-full border border-border/80 bg-background/85 px-3 font-mono text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                    />
                  </div>
                </div>

                {/* Live Rendered Preview */}
                <div className="space-y-2 border border-violet-500/30 bg-primary/8 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[0.68rem] font-semibold uppercase tracking-wider text-violet-200">
                      Live Preview
                      {catalog[0] ? ` (${catalog[0].title})` : " (Sample Track)"}
                    </span>
                    <span className="text-[0.68rem] text-muted-foreground">
                      Updated instantly from placeholders
                    </span>
                  </div>
                  <div className="space-y-1 text-xs">
                    <p className="font-semibold text-foreground">{liveCopyPreview.title}</p>
                    <p className="whitespace-pre-wrap text-muted-foreground">
                      {liveCopyPreview.caption}
                    </p>
                    <div className="flex flex-wrap items-center gap-2 pt-1 text-[0.7rem]">
                      {liveCopyPreview.hookOverlayText ? (
                        <span className="border border-border/70 bg-background/70 px-2 py-0.5 text-foreground">
                          Hook: {liveCopyPreview.hookOverlayText}
                        </span>
                      ) : null}
                      <span className="font-mono text-violet-300">
                        {liveCopyPreview.hashtags.join(" ")}
                      </span>
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* Card 4: Artist Identity & Retention */}
            <div className="grid gap-5 lg:grid-cols-2">
              <Card className="rounded-md border border-border bg-card">
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">Artist Identity</CardTitle>
                  <CardDescription className="text-xs">
                    Feeds into Smart Links, Story footers, and copy template placeholders.
                  </CardDescription>
                </CardHeader>
                <CardContent className="grid gap-3 sm:grid-cols-2">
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
                      htmlFor={`${idPrefix}-primary-lang`}
                      className="block text-xs font-medium text-muted-foreground"
                    >
                      Caption Language
                    </label>
                    <StudioSelect
                      id={`${idPrefix}-primary-lang`}
                      value={primaryLanguage}
                      onChange={(e) =>
                        setPrimaryLanguage(e.target.value as "en" | "fr" | "bilingual")
                      }
                    >
                      <option value="en">English</option>
                      <option value="fr">French</option>
                      <option value="bilingual">Bilingual (EN / FR)</option>
                    </StudioSelect>
                  </div>
                  <div className="space-y-1.5 sm:col-span-2">
                    <label
                      htmlFor={`${idPrefix}-genre`}
                      className="block text-xs font-medium text-muted-foreground"
                    >
                      Primary Genre (tunes Audio Brain BPM &amp; {"{{genre}}"} placeholder)
                    </label>
                    <input
                      id={`${idPrefix}-genre`}
                      type="text"
                      value={genre}
                      onChange={(e) => setGenre(e.target.value)}
                      placeholder="e.g. Melodic Techno, Hip-Hop / Trap, Pop, Uptempo Hardcore"
                      className="h-9 w-full border border-border/80 bg-background/85 px-3 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                    />
                  </div>
                  <div className="space-y-1.5 sm:col-span-2">
                    <label
                      htmlFor={`${idPrefix}-brand-voice`}
                      className="block text-xs font-medium text-muted-foreground"
                    >
                      Artist &amp; Creator Brand Voice
                    </label>
                    <textarea
                      id={`${idPrefix}-brand-voice`}
                      rows={2}
                      value={brandVoice}
                      onChange={(e) => setBrandVoice(e.target.value)}
                      placeholder="Describe your voice for AI captions (e.g. direct, human, no hype clichés, highlight synth design & live energy)"
                      className="w-full border border-border/80 bg-background/85 px-3 py-2 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                    />
                  </div>
                  <div className="space-y-1.5 sm:col-span-2">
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
                      placeholder="https://yourartistlink.com"
                      className="h-9 w-full border border-border/80 bg-background/85 px-3 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                    />
                  </div>
                </CardContent>
              </Card>

              <Card className="rounded-md border border-border bg-card">
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">Media Retention &amp; Storage Cap</CardTitle>
                  <CardDescription className="text-xs">
                    Automatic cleanup thresholds (B-Roll Vault &amp; Demo Masters are never deleted).
                  </CardDescription>
                </CardHeader>
                <CardContent className="grid grid-cols-3 gap-2.5">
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
                      Cap (max {entitlements?.maxStorageCapGb ?? 500} GB)
                    </label>
                    <input
                      id={`${idPrefix}-cap-gb`}
                      type="number"
                      min={1}
                      max={entitlements?.maxStorageCapGb ?? 500}
                      value={storageCapGb}
                      onChange={(e) => setStorageCapGb(e.target.value)}
                      className="h-9 w-full border border-border/80 bg-background/85 px-2.5 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                    />
                  </div>
                </CardContent>
              </Card>
            </div>

            {/* Card 5: Discord Notifications */}
            <Card className="rounded-md border border-border bg-card">
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <IconBrandDiscord className="size-4.5 text-indigo-400" />
                  <span>Discord Webhook Alerts (optional)</span>
                </CardTitle>
                <CardDescription className="text-xs">
                  Notifies on held clips, publish failures, TikTok drafts, low queue runway, Sunday
                  weekly digests, and expiring tokens.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-2.5">
                <label htmlFor={`${idPrefix}-discord`} className="sr-only">
                  Discord Webhook URL
                </label>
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
                {isDiscordWebhookUnsaved ? (
                  <p className="text-xs text-amber-300">
                    Testing uses the URL typed above — click <strong>Save Defaults</strong> to
                    persist it for automated alerts.
                  </p>
                ) : null}
              </CardContent>
            </Card>

            {/* Static Submit Bar when clean */}
            {!isSettingsDirty ? (
              <div className="flex items-center justify-between border border-border/65 bg-card/45 px-4 py-3">
                <span className="text-xs text-muted-foreground">
                  All studio defaults are saved.
                </span>
                <Button type="submit" size="sm" variant="outline" disabled={isSavingSettings}>
                  <IconCheck className="size-4" />
                  <span>Save Defaults</span>
                </Button>
              </div>
            ) : null}

            {/* Sticky Unsaved Save Bar (REC-49 P0) */}
            {isSettingsDirty ? (
              <div
                role="region"
                aria-label="Unsaved settings bar"
                className="sticky bottom-16 z-30 flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-500/45 bg-popover px-4 py-3 studio-elevated lg:bottom-4"
              >
                <div className="flex items-center gap-2 text-xs">
                  <Badge className="border-amber-500/50 bg-amber-500/20 text-xs text-amber-200">
                    Unsaved changes
                  </Badge>
                  <span className="text-muted-foreground">
                    Save or discard your Cadence &amp; Defaults edits.
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={isSavingSettings}
                    onClick={() => resetCadenceForm(profile)}
                  >
                    Discard
                  </Button>
                  <Button type="submit" size="sm" disabled={isSavingSettings}>
                    {isSavingSettings ? (
                      <IconLoader2 className="size-4 animate-spin" />
                    ) : (
                      <IconCheck className="size-4" />
                    )}
                    <span>{isSavingSettings ? "Saving..." : "Save Defaults"}</span>
                  </Button>
                </div>
              </div>
            ) : null}
          </form>

          {/* Saved Hashtag Packs (REC-54: Edit, Platform selector, wrapped tags, spinner) */}
          <Card className="rounded-md border border-border bg-card">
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
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    if (showPresetForm) {
                      setShowPresetForm(false);
                      setEditingPresetId(null);
                    } else {
                      openNewPresetForm();
                    }
                  }}
                >
                  <IconPlus className="size-3.5" />
                  <span>{showPresetForm ? "Close" : "New Pack"}</span>
                </Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              {showPresetForm ? (
                <form
                  onSubmit={handleSavePreset}
                  className="grid gap-2.5 border border-violet-400/35 bg-background/80 p-3 sm:grid-cols-[1fr_140px_2fr_auto]"
                >
                  <input
                    type="text"
                    required
                    aria-label="Hashtag pack name"
                    value={presetName}
                    onChange={(e) => setPresetName(e.target.value)}
                    placeholder="Pack name (e.g., Zaag Core)"
                    className="h-9 border border-border/75 bg-card/60 px-2.5 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                  />
                  <StudioSelect
                    aria-label="Target platform"
                    value={presetPlatform}
                    onChange={(e) =>
                      setPresetPlatform(
                        e.target.value as "all" | "instagram" | "tiktok" | "youtube_shorts",
                      )
                    }
                  >
                    <option value="all">All Channels</option>
                    <option value="instagram">Instagram</option>
                    <option value="tiktok">TikTok</option>
                    <option value="youtube_shorts">YouTube Shorts</option>
                  </StudioSelect>
                  <input
                    type="text"
                    required
                    aria-label="Hashtags"
                    value={presetTagsInput}
                    onChange={(e) => setPresetTagsInput(e.target.value)}
                    placeholder="#uptempohardcore #zaagkick #harddance"
                    className="h-9 border border-border/75 bg-card/60 px-2.5 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                  />
                  <Button type="submit" size="sm" disabled={isSavingPreset}>
                    {isSavingPreset ? <IconLoader2 className="size-3.5 animate-spin" /> : null}
                    <span>{editingPresetId ? "Update Pack" : "Save Pack"}</span>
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
                      className="flex flex-col justify-between gap-2.5 border border-border/65 bg-background/65 p-3 text-xs"
                    >
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <p className="truncate font-bold text-foreground">{preset.name}</p>
                          <Badge variant="outline" className="shrink-0 text-[0.66rem]">
                            {HASHTAG_PLATFORM_LABELS[preset.platform ?? "all"]}
                          </Badge>
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {preset.tags.map((tag) => (
                            <span
                              key={tag}
                              className="border border-border/60 bg-card/60 px-1.5 py-0.5 text-xs text-muted-foreground"
                            >
                              {tag}
                            </span>
                          ))}
                        </div>
                      </div>
                      <div className="flex items-center justify-end gap-1 border-t border-border/45 pt-2">
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="ghost"
                          aria-label={`Edit hashtag pack ${preset.name}`}
                          title="Edit hashtag pack"
                          onClick={() => openEditPresetForm(preset)}
                        >
                          <IconEdit className="size-4" />
                        </Button>
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="ghost"
                          aria-label={`Delete hashtag pack ${preset.name}`}
                          title="Delete hashtag pack"
                          onClick={() => setPresetToDelete(preset)}
                        >
                          <IconTrash className="size-4 text-destructive" />
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      ) : null}

      {/* ====================================================================
          SECTION 4: SYSTEM, STORAGE & READINESS DIAGNOSTICS (REC-55, REC-56)
          ==================================================================== */}
      {currentSection === "system" ? (
        <div
          id={`${idPrefix}-settings-panel-system`}
          role="tabpanel"
          aria-labelledby={`${idPrefix}-settings-tab-system`}
          className="grid gap-6 lg:grid-cols-2"
        >
          {entitlements && usage ? (
            <Card className="rounded-md border border-primary/40 bg-card lg:col-span-2">
              <CardHeader className="pb-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <CardTitle className="text-base">
                      Plan, Quotas &amp; Monthly Usage — {entitlements.label}
                    </CardTitle>
                    <CardDescription className="text-xs">{entitlements.tagline}</CardDescription>
                  </div>
                  <Badge className="border-violet-400/50 bg-primary/20 text-xs text-violet-100">
                    {entitlements.monthlyPriceUsd === 0
                      ? "Free Tier"
                      : `$${entitlements.monthlyPriceUsd}/mo`}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div className="space-y-1.5 border border-border/60 bg-background/60 p-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Monthly Renders</span>
                    <span className="font-semibold tabular-nums">
                      {usage.rendersUsed}/{entitlements.monthlyRenders}
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden bg-border/60">
                    <div
                      className="h-full bg-primary"
                      style={{
                        width: `${Math.min(
                          100,
                          Math.round(
                            (usage.rendersUsed / Math.max(1, entitlements.monthlyRenders)) * 100,
                          ),
                        )}%`,
                      }}
                    />
                  </div>
                </div>
                <div className="space-y-1.5 border border-border/60 bg-background/60 p-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">AI Director Calls</span>
                    <span className="font-semibold tabular-nums">
                      {usage.aiDirectionsUsed}/{entitlements.monthlyAiDirections}
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden bg-border/60">
                    <div
                      className="h-full bg-violet-400"
                      style={{
                        width: `${Math.min(
                          100,
                          Math.round(
                            (usage.aiDirectionsUsed /
                              Math.max(1, entitlements.monthlyAiDirections)) *
                              100,
                          ),
                        )}%`,
                      }}
                    />
                  </div>
                  {usage.aiTokensUsed > 0 ? (
                    <p className="text-[0.68rem] text-muted-foreground">
                      {usage.aiTokensUsed.toLocaleString()} tokens metered this month
                    </p>
                  ) : null}
                </div>
                <div className="space-y-1.5 border border-border/60 bg-background/60 p-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Artist Workspaces</span>
                    <span className="font-semibold tabular-nums">
                      {workspaceCount}/{entitlements.maxWorkspaces}
                    </span>
                  </div>
                  <p className="text-[0.68rem] text-muted-foreground">
                    Connected Channels: {connections.length}/{entitlements.maxSocialConnections}
                  </p>
                </div>
                <div className="space-y-1.5 border border-border/60 bg-background/60 p-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Plan Storage Cap</span>
                    <span className="font-semibold tabular-nums">
                      {entitlements.maxStorageCapGb} GB
                    </span>
                  </div>
                  <p className="text-[0.68rem] text-muted-foreground">
                    Full Autopilot: {entitlements.allowFullAutopilot ? "Included" : "Creator Pro+"}
                  </p>
                </div>
              </CardContent>
            </Card>
          ) : null}

          {storageStats && !hideStorageInSystem ? (
            <MediaStoragePanel
              storageStats={storageStats}
              savedCapGb={savedCapGb}
              rawRetentionDays={profile.rawRetentionDays ?? 7}
              renderedRetentionDays={profile.renderedRetentionDays ?? 90}
              timeZone={profile.timezone}
              onRefreshDashboard={onRefresh}
            />
          ) : null}

          {diagnostics && isPlatformAdmin !== false ? (
            <Card className="rounded-md border border-border bg-card lg:col-span-2">
              <CardHeader className="pb-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <CardTitle className="flex items-center gap-2 text-base">
                      <IconServer className="size-4.5 text-violet-300" />
                      <span>Live Readiness &amp; Health Checks</span>
                    </CardTitle>
                    <CardDescription className="text-xs">
                      Run real non-destructive probes (storage write/read/delete, AI model check,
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

                {/* Readiness summary pills (REC-55) */}
                <div className="flex flex-wrap items-center gap-1.5 pt-2">
                  <Badge
                    variant="outline"
                    className="border-emerald-500/45 bg-emerald-500/15 text-xs text-emerald-300"
                  >
                    Verified: {readinessSummary.verified}
                  </Badge>
                  <Badge
                    variant="outline"
                    className="border-amber-500/50 bg-amber-500/15 text-xs text-amber-200"
                  >
                    Action Needed: {readinessSummary.warning}
                  </Badge>
                  <Badge
                    variant="outline"
                    className="border-rose-500/50 bg-rose-500/15 text-xs text-rose-200"
                  >
                    Failed: {readinessSummary.failed}
                  </Badge>
                  <Badge variant="outline" className="text-xs text-muted-foreground">
                    Optional: {readinessSummary.optional}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="space-y-2 text-xs">
                {diagnosticRows.map((row) => {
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
                      className="flex flex-col gap-2 border border-border/55 bg-background/65 p-3 sm:flex-row sm:items-start sm:justify-between sm:gap-3"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <p className="font-semibold text-foreground">{live?.label ?? row.label}</p>
                        <p className="text-xs text-muted-foreground">{summary}</p>
                        {live?.detail ? (
                          <p className="break-words font-mono text-xs text-muted-foreground/90">
                            {live.detail}
                          </p>
                        ) : null}
                        {live?.actionHint ? (
                          <p className="text-xs text-amber-200/90">Fix: {live.actionHint}</p>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        <Badge
                          variant="outline"
                          className={cn("text-xs", badgeMeta[status].className)}
                        >
                          {badgeMeta[status].label}
                        </Badge>
                        {row.configureSection ? (
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            onClick={() => setSection(row.configureSection!)}
                          >
                            Configure →
                          </Button>
                        ) : null}
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          disabled={isBusyRow}
                          onClick={() => void handleRunReadinessProbes([row.id])}
                        >
                          {isBusyRow ? (
                            <IconLoader2 className="size-3.5 animate-spin" />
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
            <Card className="rounded-md border border-primary/35 bg-card lg:col-span-2">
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
                      "flex flex-col justify-between gap-3 border p-3 text-xs sm:flex-row sm:items-start",
                      rem.severity === "action"
                        ? "border-amber-500/40 bg-amber-500/8"
                        : "border-border/65 bg-background/65",
                    )}
                  >
                    <div className="min-w-0 space-y-0.5">
                      <p className="font-semibold text-foreground">{rem.title}</p>
                      <p className="text-xs text-muted-foreground">{rem.detail}</p>
                    </div>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      className="shrink-0 self-start"
                      onClick={() => handleReminderNavigate(rem)}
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
          DIALOG: CONFIGURE SOCIAL CHANNEL (REC-48, REC-53)
          ==================================================================== */}
      <Dialog
        open={Boolean(configuringPlatform)}
        onOpenChange={(open) => {
          if (!open) {
            setConfiguringPlatform(null);
            setSetupNoticePlatform(null);
          }
        }}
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
                {setupNoticePlatform === configuringPlatform ? (
                  <div
                    role="status"
                    className="border border-amber-500/45 bg-amber-500/12 px-3 py-2 text-xs text-amber-200"
                  >
                    1-click OAuth is not configured on this server yet. Set{" "}
                    <code className="font-mono">
                      {PLATFORM_SETUP_GUIDES[configuringPlatform].oauthEnvHint}
                    </code>{" "}
                    in your environment or paste a manual access token below.
                  </div>
                ) : null}

                <div className="flex flex-wrap items-center justify-between gap-2 border border-border/70 bg-background/60 px-3 py-2 text-xs">
                  <div className="min-w-0 flex-1">
                    <span className="font-semibold text-muted-foreground">Redirect URI: </span>
                    <code className="block truncate font-mono text-xs text-foreground">
                      {`${redirectBaseUrl}/api/socials/oauth/${configuringPlatform}`}
                    </code>
                  </div>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      const uri = `${redirectBaseUrl}/api/socials/oauth/${configuringPlatform}`;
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

                {configuringPlatform === "tiktok" ? (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div
                      className={cn(
                        "space-y-1.5",
                        connTiktokMode !== "direct" && "sm:col-span-2",
                      )}
                    >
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
                    {connTiktokMode === "direct" ? (
                      <div className="space-y-1.5">
                        <label
                          htmlFor={`${idPrefix}-tiktok-privacy`}
                          className="block text-xs font-medium text-muted-foreground"
                        >
                          Direct Post Privacy
                        </label>
                        <StudioSelect
                          id={`${idPrefix}-tiktok-privacy`}
                          value={connTiktokPrivacy}
                          onChange={(e) =>
                            setConnTiktokPrivacy(
                              e.target.value as
                                | "PUBLIC_TO_EVERYONE"
                                | "MUTUAL_FOLLOW_FRIENDS"
                                | "SELF_ONLY",
                            )
                          }
                        >
                          <option value="PUBLIC_TO_EVERYONE">Public (Everyone)</option>
                          <option value="MUTUAL_FOLLOW_FRIENDS">Friends Only</option>
                          <option value="SELF_ONLY">Self Only (Private)</option>
                        </StudioSelect>
                      </div>
                    ) : null}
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

                {/* Collapsible Manual Token Credentials (REC-53) */}
                {(() => {
                  const isConnected = connections.some((c) => c.platform === configuringPlatform);
                  return (
                    <div className="border border-border/70 bg-background/50">
                      <button
                        type="button"
                        aria-expanded={showAdvancedTokens}
                        onClick={() => setShowAdvancedTokens((v) => !v)}
                        className="flex w-full cursor-pointer items-center justify-between px-3 py-2 text-left text-xs font-semibold text-foreground hover:bg-background/70"
                      >
                        <span>
                          {isConnected
                            ? "Manual Token Credentials (Advanced — leave blank to keep current)"
                            : "Manual Token Credentials *"}
                        </span>
                        {showAdvancedTokens ? (
                          <IconChevronUp className="size-4 text-muted-foreground" />
                        ) : (
                          <IconChevronDown className="size-4 text-muted-foreground" />
                        )}
                      </button>

                      {showAdvancedTokens ? (
                        <div className="grid gap-3 border-t border-border/60 p-3 sm:grid-cols-2">
                          <div className="space-y-1.5">
                            <label
                              htmlFor={`${idPrefix}-conn-token`}
                              className="block text-xs font-medium text-muted-foreground"
                            >
                              {PLATFORM_SETUP_GUIDES[configuringPlatform].tokenLabel}{" "}
                              {isConnected ? "(blank = keep)" : "*"}
                            </label>
                            <div className="relative">
                              <input
                                id={`${idPrefix}-conn-token`}
                                type={revealAccessToken ? "text" : "password"}
                                value={connAccessToken}
                                onChange={(e) => setConnAccessToken(e.target.value)}
                                placeholder="Paste access token..."
                                className="h-9 w-full border border-border/80 bg-background/85 pr-9 pl-3 font-mono text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                              />
                              <button
                                type="button"
                                aria-label={
                                  revealAccessToken ? "Hide access token" : "Show access token"
                                }
                                onClick={() => setRevealAccessToken((v) => !v)}
                                className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer text-muted-foreground hover:text-foreground"
                              >
                                {revealAccessToken ? (
                                  <IconEyeOff className="size-4" />
                                ) : (
                                  <IconEye className="size-4" />
                                )}
                              </button>
                            </div>
                          </div>
                          <div className="space-y-1.5">
                            <label
                              htmlFor={`${idPrefix}-conn-refresh`}
                              className="block text-xs font-medium text-muted-foreground"
                            >
                              Refresh Token (optional)
                            </label>
                            <div className="relative">
                              <input
                                id={`${idPrefix}-conn-refresh`}
                                type={revealRefreshToken ? "text" : "password"}
                                value={connRefreshToken}
                                onChange={(e) => setConnRefreshToken(e.target.value)}
                                placeholder="Auto-renews access token..."
                                className="h-9 w-full border border-border/80 bg-background/85 pr-9 pl-3 font-mono text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                              />
                              <button
                                type="button"
                                aria-label={
                                  revealRefreshToken ? "Hide refresh token" : "Show refresh token"
                                }
                                onClick={() => setRevealRefreshToken((v) => !v)}
                                className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer text-muted-foreground hover:text-foreground"
                              >
                                {revealRefreshToken ? (
                                  <IconEyeOff className="size-4" />
                                ) : (
                                  <IconEye className="size-4" />
                                )}
                              </button>
                            </div>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  );
                })()}

                <p className="text-xs text-muted-foreground">
                  Tip: Set {PLATFORM_SETUP_GUIDES[configuringPlatform].oauthEnvHint} in your
                  environment for 1-click OAuth.
                </p>

                <DialogFooter>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setConfiguringPlatform(null);
                      setSetupNoticePlatform(null);
                    }}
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
          CONFIRMATION DIALOGS FOR DESTRUCTIVE / GUARDED ACTIONS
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
        open={Boolean(presetToDelete)}
        onOpenChange={(open) => !open && setPresetToDelete(null)}
        title="Delete hashtag pack?"
        description={`"${presetToDelete?.name || "This pack"}" will be removed from your saved presets.`}
        confirmLabel="Delete Pack"
        variant="destructive"
        isPending={isDeletingPreset}
        onConfirm={confirmDeletePreset}
      />

      <ConfirmActionDialog
        open={Boolean(pendingOAuthHref)}
        onOpenChange={(open) => !open && setPendingOAuthHref(null)}
        title="Leave with unsaved settings?"
        description="You have unsaved changes in Cadence & Defaults. Continuing to OAuth will navigate away and discard those edits."
        confirmLabel="Discard & Continue to OAuth"
        variant="destructive"
        onConfirm={() => {
          const href = pendingOAuthHref;
          setPendingOAuthHref(null);
          if (href && typeof window !== "undefined") {
            window.location.assign(href);
          }
        }}
      />
    </div>
  );
}
