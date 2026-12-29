import {
  IconBolt,
  IconBooks,
  IconBrandInstagram,
  IconBrandTiktok,
  IconBrandYoutube,
  IconCheck,
  IconDisc,
  IconFlame,
  IconLayoutCards,
  IconMicrophone2,
  IconMovie,
  IconSparkles,
  IconVideo,
  IconWand,
} from "@tabler/icons-react";
import type { ComponentType, SVGProps } from "react";
import type {
  BrollEnergyLevel,
  BrollVibeTag,
  ColorGradePreset,
  ContentPillar,
  DeliveryStatus,
  IdeaCategory,
  PerformanceRating,
  PostStatus,
  PublishablePlatform,
  SocialConnectionMetadata,
  SocialPlatform,
} from "@lilsbd/db/schema";

export type TokenHealthStatus = "healthy" | "expiring_soon" | "expired" | "no_expiry";

export interface SafeSocialConnection {
  id: string;
  platform: PublishablePlatform;
  accountName: string;
  externalAccountId: string;
  hasRefreshToken: boolean;
  tokenExpiresAt: Date | string | null;
  tokenHealth: TokenHealthStatus;
  daysUntilExpiry: number | null;
  metadata: SocialConnectionMetadata;
  updatedAt: Date | string;
}

export interface StorageStatsSummary {
  storageMode: "s3_r2" | "local_nvme";
  dataDir: string;
  totalBytes: number;
  byNamespace: Record<string, { files: number; bytes: number }>;
}

export const WEEKDAY_OPTIONS: Array<{ day: number; short: string; label: string }> = [
  { day: 1, short: "Mon", label: "Monday" },
  { day: 2, short: "Tue", label: "Tuesday" },
  { day: 3, short: "Wed", label: "Wednesday" },
  { day: 4, short: "Thu", label: "Thursday" },
  { day: 5, short: "Fri", label: "Friday" },
  { day: 6, short: "Sat", label: "Saturday" },
  { day: 0, short: "Sun", label: "Sunday" },
];

export const COMMON_TIMEZONES = [
  "Europe/Paris",
  "Europe/Amsterdam",
  "Europe/London",
  "Europe/Berlin",
  "Europe/Madrid",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "America/Sao_Paulo",
  "Asia/Tokyo",
  "Asia/Seoul",
  "Asia/Singapore",
  "Australia/Sydney",
  "UTC",
];

export const STATUS_TONE_CLASSES = {
  brand: "border-primary/45 bg-primary/15 text-violet-200",
  success: "border-emerald-500/35 bg-emerald-500/12 text-emerald-300",
  warning: "border-amber-500/35 bg-amber-500/12 text-amber-200",
  danger: "border-rose-500/35 bg-rose-500/12 text-rose-200",
  info: "border-sky-500/35 bg-sky-500/12 text-sky-200",
  neutral: "border-border bg-muted/50 text-muted-foreground",
} as const;

export const PUBLISHABLE_PLATFORMS: PublishablePlatform[] = [
  "instagram_reels",
  "tiktok",
  "youtube_shorts",
];

export const PLATFORM_META: Record<
  SocialPlatform,
  {
    label: string;
    shortLabel: string;
    Icon: ComponentType<SVGProps<SVGSVGElement>>;
    badgeClass: string;
    optimalHashtagCount: [number, number];
    publishModeHint: string;
  }
> = {
  instagram_reels: {
    label: "Instagram Reels",
    shortLabel: "IG Reel",
    Icon: IconBrandInstagram,
    badgeClass: "border-pink-500/40 bg-pink-500/15 text-pink-300",
    optimalHashtagCount: [3, 6],
    publishModeHint: "Auto-publishes directly to Instagram Reels",
  },
  tiktok: {
    label: "TikTok",
    shortLabel: "TikTok",
    Icon: IconBrandTiktok,
    badgeClass: "border-cyan-500/40 bg-cyan-500/15 text-cyan-300",
    optimalHashtagCount: [3, 5],
    publishModeHint: "Pushes to TikTok inbox or direct post",
  },
  youtube_shorts: {
    label: "YouTube Shorts",
    shortLabel: "YT Short",
    Icon: IconBrandYoutube,
    badgeClass: "border-red-500/40 bg-red-500/15 text-red-300",
    optimalHashtagCount: [3, 5],
    publishModeHint: "Auto-uploads as a YouTube Short",
  },
  instagram_carousel: {
    label: "Instagram Carousel",
    shortLabel: "IG Carousel",
    Icon: IconLayoutCards,
    badgeClass: "border-fuchsia-500/40 bg-fuchsia-500/15 text-fuchsia-300",
    optimalHashtagCount: [3, 8],
    publishModeHint: "Manual Carousel",
  },
  instagram_story: {
    label: "Instagram Story",
    shortLabel: "IG Story",
    Icon: IconBrandInstagram,
    badgeClass: "border-amber-500/40 bg-amber-500/15 text-amber-300",
    optimalHashtagCount: [0, 2],
    publishModeHint: "Publishes or schedules as a 9:16 IG Story",
  },
};

export function resolveDisplayPlatforms(platforms: SocialPlatform[]): SocialPlatform[] {
  if (platforms.includes("instagram_story")) {
    return ["instagram_story"];
  }
  const publishable = platforms.filter((p) =>
    PUBLISHABLE_PLATFORMS.includes(p as PublishablePlatform),
  );
  return publishable.length > 0 ? publishable : platforms;
}

export const DELIVERY_STATUS_META: Record<
  DeliveryStatus,
  {
    label: string;
    dotClass: string;
    badgeClass: string;
  }
> = {
  idle: {
    label: "Not Scheduled",
    dotClass: "bg-slate-400",
    badgeClass: "border-border/60 bg-background/60 text-muted-foreground",
  },
  scheduled: {
    label: "Scheduled",
    dotClass: "bg-amber-400",
    badgeClass: "border-amber-500/40 bg-amber-500/15 text-amber-200",
  },
  publishing: {
    label: "Uploading...",
    dotClass: "bg-sky-400 animate-pulse",
    badgeClass: "border-sky-500/40 bg-sky-500/15 text-sky-200",
  },
  published: {
    label: "Published Live",
    dotClass: "bg-emerald-400",
    badgeClass: "border-emerald-500/40 bg-emerald-500/15 text-emerald-200",
  },
  inbox_ready: {
    label: "Sent to TikTok Inbox",
    dotClass: "bg-cyan-400",
    badgeClass: "border-cyan-500/40 bg-cyan-500/15 text-cyan-200",
  },
  failed: {
    label: "Failed",
    dotClass: "bg-rose-400",
    badgeClass: "border-rose-500/40 bg-rose-500/15 text-rose-200",
  },
};

export const STATUS_COLUMNS: Array<{
  id: PostStatus;
  label: string;
  description: string;
  dotClass: string;
  badgeClass: string;
  Icon: ComponentType<SVGProps<SVGSVGElement>>;
}> = [
  {
    id: "idea",
    label: "Idea Backlog",
    description: "Hooks & concepts ready to record",
    dotClass: "bg-slate-400",
    badgeClass: "border-slate-500/40 bg-slate-500/15 text-slate-300",
    Icon: IconSparkles,
  },
  {
    id: "filming",
    label: "DAW / Filming",
    description: "Screen recording or studio capture",
    dotClass: "bg-amber-400",
    badgeClass: "border-amber-500/40 bg-amber-500/15 text-amber-300",
    Icon: IconVideo,
  },
  {
    id: "editing",
    label: "Editing",
    description: "Cutting clips, text hooks & audio sync",
    dotClass: "bg-violet-400",
    badgeClass: "border-violet-500/40 bg-violet-500/15 text-violet-300",
    Icon: IconMovie,
  },
  {
    id: "ready",
    label: "Ready / Scheduled",
    description: "Video attached & scheduled to post",
    dotClass: "bg-emerald-400",
    badgeClass: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
    Icon: IconBolt,
  },
  {
    id: "posted",
    label: "Posted",
    description: "Live on socials",
    dotClass: "bg-primary",
    badgeClass: "border-primary/40 bg-primary/20 text-primary-foreground",
    Icon: IconCheck,
  },
];

export const PILLAR_META: Record<
  ContentPillar,
  {
    label: string;
    badgeClass: string;
    Icon: ComponentType<SVGProps<SVGSVGElement>>;
  }
> = {
  drop_showcase: {
    label: "Drop Showcase",
    badgeClass: "border-purple-500/40 bg-purple-500/15 text-purple-300",
    Icon: IconFlame,
  },
  sound_design_tutorial: {
    label: "Sound Design & Production",
    badgeClass: "border-indigo-500/40 bg-indigo-500/15 text-indigo-300",
    Icon: IconWand,
  },
  behind_the_scenes: {
    label: "Studio & Behind the Scenes",
    badgeClass: "border-sky-500/40 bg-sky-500/15 text-sky-300",
    Icon: IconMicrophone2,
  },
  meme_relatable: {
    label: "Hot Take / Creator Story",
    badgeClass: "border-orange-500/40 bg-orange-500/15 text-orange-300",
    Icon: IconBolt,
  },
  course_funnel: {
    label: "Workflow Breakdown",
    badgeClass: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
    Icon: IconBooks,
  },
  release_promo: {
    label: "Release Promo",
    badgeClass: "border-pink-500/40 bg-pink-500/15 text-pink-300",
    Icon: IconDisc,
  },
};

export const IDEA_CATEGORY_LABELS: Record<IdeaCategory, string> = {
  kick_sound_design: "Sound Design & Production",
  drop_reaction: "Hooks & Drop Switches",
  gym_hard_edit: "High-Energy Performance Edits",
  producer_hot_take: "Artist & Creator Takes",
  course_teaser: "Studio Workflow Clips",
  release_story: "Direct Release Storytelling",
};

export type SettingsSection =
  | "catalog"
  | "channels"
  | "cadence"
  | "storage"
  | "billing"
  | "developers"
  | "compliance"
  | "system";
export type ReleasesSection = "tracks" | "rollouts" | "stories" | "links" | "promos";

const VALIDATED_TZ_CACHE = new Map<string, string>();
const FORMATTER_CACHE = new Map<string, Intl.DateTimeFormat>();
let cachedBrowserTimeZone: string | null = null;

const UTC_DATE_KEY_LONG_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  weekday: "short",
  month: "short",
  day: "numeric",
  year: "numeric",
});

const UTC_MONTH_DAY_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  month: "short",
  day: "numeric",
});

function getCachedIntlFormatter(
  preset: string,
  locale: string,
  tz: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  const key = `${preset}:${tz}`;
  const existing = FORMATTER_CACHE.get(key);
  if (existing) return existing;
  const fmt = new Intl.DateTimeFormat(locale, { timeZone: tz, ...options });
  if (FORMATTER_CACHE.size >= 128) FORMATTER_CACHE.clear();
  FORMATTER_CACHE.set(key, fmt);
  return fmt;
}

export function getStudioTimeZone(timeZone?: string | null): string {
  const tz = (timeZone || "Europe/Paris").trim();
  const cached = VALIDATED_TZ_CACHE.get(tz);
  if (cached) return cached;
  let resolved = tz;
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
  } catch {
    resolved = "Europe/Paris";
  }
  if (VALIDATED_TZ_CACHE.size >= 128) VALIDATED_TZ_CACHE.clear();
  VALIDATED_TZ_CACHE.set(tz, resolved);
  return resolved;
}

export function getBrowserTimeZone(): string {
  if (cachedBrowserTimeZone) return cachedBrowserTimeZone;
  try {
    cachedBrowserTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    cachedBrowserTimeZone = "UTC";
  }
  return cachedBrowserTimeZone;
}

export function isBrowserTimezoneDifferent(studioTz?: string | null): boolean {
  const target = getStudioTimeZone(studioTz);
  const browser = getBrowserTimeZone();
  return target !== browser;
}

export function getStudioDateKey(dateLike?: Date | string | null, timeZone?: string | null): string {
  if (!dateLike) return "";
  const d = typeof dateLike === "string" ? new Date(dateLike) : dateLike;
  if (Number.isNaN(d.getTime())) return "";
  const tz = getStudioTimeZone(timeZone);
  try {
    return getCachedIntlFormatter("dateKey", "en-CA", tz, {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

export function formatStudioDateTime(
  dateLike?: Date | string | null,
  timeZone?: string | null,
): string {
  if (!dateLike) return "Unscheduled";
  const d = typeof dateLike === "string" ? new Date(dateLike) : dateLike;
  if (Number.isNaN(d.getTime())) return "Unscheduled";
  const tz = getStudioTimeZone(timeZone);
  return getCachedIntlFormatter("dateTime", "en-US", tz, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

export function formatStudioDateShort(
  dateLike?: Date | string | null,
  timeZone?: string | null,
): string {
  if (!dateLike) return "TBD";
  const d =
    typeof dateLike === "string" && /^\d{4}-\d{2}-\d{2}$/.test(dateLike)
      ? new Date(`${dateLike}T12:00:00.000Z`)
      : new Date(dateLike);
  if (Number.isNaN(d.getTime())) return "TBD";
  const tz = getStudioTimeZone(timeZone);
  return getCachedIntlFormatter("dateShort", "en-US", tz, {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(d);
}

export function formatStudioMonthDay(
  dateLike?: Date | string | null,
  timeZone?: string | null,
): string {
  if (!dateLike) return "";
  const d = typeof dateLike === "string" ? new Date(dateLike) : dateLike;
  if (Number.isNaN(d.getTime())) return "";
  const tz = getStudioTimeZone(timeZone);
  return getCachedIntlFormatter("monthDay", "en-US", tz, {
    month: "short",
    day: "numeric",
  }).format(d);
}

export function formatStudioTime(
  dateLike?: Date | string | null,
  timeZone?: string | null,
): string {
  if (!dateLike) return "";
  const d = typeof dateLike === "string" ? new Date(dateLike) : dateLike;
  if (Number.isNaN(d.getTime())) return "";
  const tz = getStudioTimeZone(timeZone);
  return getCachedIntlFormatter("time", "en-US", tz, {
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

export function formatStudioInputDateTime(
  dateLike?: Date | string | null,
  timeZone?: string | null,
): string {
  if (!dateLike) return "";
  const d = typeof dateLike === "string" ? new Date(dateLike) : dateLike;
  if (Number.isNaN(d.getTime())) return "";
  const tz = getStudioTimeZone(timeZone);
  const parts = getCachedIntlFormatter("inputDateTime", "en-GB", tz, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  let year = "0000";
  let month = "01";
  let day = "01";
  let hour = "00";
  let minute = "00";
  for (const p of parts) {
    if (p.type === "year") year = p.value;
    else if (p.type === "month") month = p.value;
    else if (p.type === "day") day = p.value;
    else if (p.type === "hour") hour = p.value === "24" ? "00" : p.value;
    else if (p.type === "minute") minute = p.value;
  }
  return `${year}-${month}-${day}T${hour}:${minute}`;
}

export function parseStudioDateTimeLocalToIso(
  localValue: string,
  timeZone?: string | null,
): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(localValue.trim());
  if (!match) return null;
  const [, yStr, mStr, dStr, hStr, minStr] = match;
  const tz = getStudioTimeZone(timeZone);
  const fmt = getCachedIntlFormatter("inputDateTime", "en-GB", tz, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const desiredUtcMs = Date.UTC(
    Number(yStr),
    Number(mStr) - 1,
    Number(dStr),
    Number(hStr),
    Number(minStr),
    0,
  );
  // Iteratively resolve offset in target timezone
  let guess = desiredUtcMs;
  for (let i = 0; i < 3; i++) {
    const parts = fmt.formatToParts(new Date(guess));
    let y = 0;
    let m = 1;
    let d = 1;
    let hr = 0;
    let min = 0;
    for (const p of parts) {
      if (p.type === "year") y = Number(p.value);
      else if (p.type === "month") m = Number(p.value);
      else if (p.type === "day") d = Number(p.value);
      else if (p.type === "hour") {
        const h = Number(p.value);
        hr = h === 24 ? 0 : h;
      } else if (p.type === "minute") min = Number(p.value);
    }
    const renderedMs = Date.UTC(y, m - 1, d, hr, min, 0);
    const diff = desiredUtcMs - renderedMs;
    if (diff === 0) break;
    guess += diff;
  }
  return new Date(guess).toISOString();
}

export function studioDateKeyToCalendarDate(dateKey?: string | null): Date | undefined {
  if (!dateKey) return undefined;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey.trim());
  if (!match) return undefined;
  const [, yStr, mStr, dStr] = match;
  return new Date(Number(yStr), Number(mStr) - 1, Number(dStr), 12, 0, 0);
}

export function calendarDateToStudioDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function splitStudioInputDateTime(
  inputValue: string,
  fallbackTime = "18:00",
): { dateStr: string; timeStr: string } {
  const trimmed = inputValue.trim();
  const [rawDate, rawTime] = trimmed.split("T");
  const dateStr = rawDate && /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : "";
  const timeMatch = rawTime ? /^(\d{2}:\d{2})/.exec(rawTime) : null;
  const fallbackMatch = /^(\d{2}:\d{2})/.exec(fallbackTime.trim());
  return {
    dateStr,
    timeStr: timeMatch?.[1] ?? fallbackMatch?.[1] ?? "18:00",
  };
}

export function formatStudioDateKeyLong(dateKey?: string | null): string {
  if (!dateKey || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey.trim())) return "Select date";
  const dt = new Date(`${dateKey.trim()}T12:00:00.000Z`);
  if (Number.isNaN(dt.getTime())) return "Select date";
  return UTC_DATE_KEY_LONG_FMT.format(dt);
}

export function formatDurationSec(
  sec?: number | null,
  options?: { floor?: boolean; allowNegative?: boolean },
): string {
  if (sec === null || sec === undefined || Number.isNaN(sec)) return "0:00";
  const raw = options?.floor ? Math.floor(sec) : Math.round(sec);
  const sign = options?.allowNegative && raw < 0 ? "-" : "";
  const s = options?.allowNegative ? Math.abs(raw) : Math.max(0, raw);
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${sign}${m}:${String(rem).padStart(2, "0")}`;
}

export function formatCompactNumber(n: number): string {
  if (!Number.isFinite(n)) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

export function stringSetsEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  if (a.length === 0) return true;
  const setA = new Set(a);
  if (setA.size !== new Set(b).size) return false;
  for (const item of b) {
    if (!setA.has(item)) return false;
  }
  return true;
}

export function downsampleWaveformEnvelope(envelope: number[], targetBars = 72): number[] {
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

export const JOB_TYPE_LABELS: Record<string, string> = {
  render_video: "Video Render",
  render_visualizer: "Audio Visualizer",
  render_creator_video: "Creator Retention Edit",
  analyze_track: "Audio Analysis",
  publish_post: "Auto-Publish",
  media_cleanup: "Media Cleanup",
  cleanup_media: "Media Cleanup",
  sync_analytics: "Analytics Sync",
  auto_replenish: "Auto-Replenish",
};

export function formatRelativeTime(dateLike?: Date | string | null): string {
  if (!dateLike) return "";
  const d = new Date(dateLike);
  if (Number.isNaN(d.getTime())) return "";
  const diffSec = Math.round((Date.now() - d.getTime()) / 1000);
  if (diffSec < 45) return "just now";
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.round(diffHr / 24);
  if (diffDays < 7) return `${diffDays}d ago`;
  return UTC_MONTH_DAY_FMT.format(d);
}

export const COLOR_GRADE_META: Record<
  ColorGradePreset,
  { label: string; shortLabel: string; hint: string; swatchClass: string }
> = {
  clean_natural: {
    label: "Clean Natural",
    shortLabel: "Natural",
    hint: "Minimal contrast & saturation polish — true-to-camera baseline",
    swatchClass: "bg-slate-400",
  },
  midnight_purple: {
    label: "Midnight Purple",
    shortLabel: "Midnight",
    hint: "Deep indigo-violet shadows & cool studio midtones with clean skin highlights",
    swatchClass: "bg-violet-400",
  },
  club_tungsten: {
    label: "Club Tungsten",
    shortLabel: "Club",
    hint: "Deep ink shadows with warm amber-tungsten club lighting",
    swatchClass: "bg-amber-400",
  },
  raw_hard: {
    label: "Raw Contrast",
    shortLabel: "Raw",
    hint: "Bleach-bypass punch — crushed blacks, steely desaturated color & crisp detail",
    swatchClass: "bg-rose-400",
  },
};

export const COLOR_GRADE_LIST: ColorGradePreset[] = [
  "clean_natural",
  "midnight_purple",
  "club_tungsten",
  "raw_hard",
];

export const BROLL_VIBE_META: Record<
  BrollVibeTag,
  { label: string; hint: string; badgeClass: string }
> = {
  rave: {
    label: "Rave / Club",
    hint: "High-energy strobe, stage, or festival footage",
    badgeClass: "border-violet-400/45 bg-violet-500/18 text-violet-200",
  },
  studio: {
    label: "Studio",
    hint: "Desk, monitors, headphones, or production vibes",
    badgeClass: "border-sky-400/45 bg-sky-500/15 text-sky-200",
  },
  dark_night: {
    label: "Dark / Night",
    hint: "Late-night city, driving, or moody aesthetic shots",
    badgeClass: "border-indigo-400/45 bg-indigo-500/18 text-indigo-200",
  },
  performance: {
    label: "Performance",
    hint: "DJing, dancing, or high-energy camera takes",
    badgeClass: "border-fuchsia-400/45 bg-fuchsia-500/18 text-fuchsia-200",
  },
  crowd: {
    label: "Crowd",
    hint: "Hands up, hakken, moshpits, or crowd reactions",
    badgeClass: "border-amber-400/45 bg-amber-500/15 text-amber-200",
  },
  behind_the_scenes: {
    label: "BTS",
    hint: "Travel, backstage, or casual lifestyle clips",
    badgeClass: "border-emerald-400/45 bg-emerald-500/15 text-emerald-200",
  },
};

export const BROLL_VIBE_LIST: BrollVibeTag[] = [
  "rave",
  "studio",
  "dark_night",
  "performance",
  "crowd",
  "behind_the_scenes",
];

export const BROLL_ENERGY_META: Record<BrollEnergyLevel, { label: string; badgeClass: string }> = {
  low: {
    label: "Low / Chill",
    badgeClass: "border-slate-500/45 bg-slate-500/15 text-slate-300",
  },
  medium: {
    label: "Medium",
    badgeClass: "border-amber-400/45 bg-amber-500/15 text-amber-200",
  },
  high: {
    label: "High Energy",
    badgeClass: "border-rose-400/45 bg-rose-500/15 text-rose-200",
  },
};

export const PERFORMANCE_RATING_META: Record<
  PerformanceRating,
  { label: string; badgeClass: string }
> = {
  viral: {
    label: "Viral Outlier",
    badgeClass: "border-emerald-500/50 bg-emerald-500/20 text-emerald-300",
  },
  above_average: {
    label: "Above Average",
    badgeClass: "border-sky-500/50 bg-sky-500/20 text-sky-300",
  },
  average: {
    label: "Solid Baseline",
    badgeClass: "border-slate-500/50 bg-slate-500/20 text-slate-300",
  },
  underperformed: {
    label: "Underperformed",
    badgeClass: "border-rose-500/50 bg-rose-500/20 text-rose-300",
  },
};
