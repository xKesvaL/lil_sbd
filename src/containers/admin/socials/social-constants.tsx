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
} from "#/db/schema";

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
  "UTC",
  "America/New_York",
  "America/Los_Angeles",
];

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
    publishModeHint: "100% Public Auto-Publish (Graph API)",
  },
  tiktok: {
    label: "TikTok",
    shortLabel: "TikTok",
    Icon: IconBrandTiktok,
    badgeClass: "border-cyan-500/40 bg-cyan-500/15 text-cyan-300",
    optimalHashtagCount: [3, 5],
    publishModeHint: "Auto-Push to TikTok Inbox / Direct Post",
  },
  youtube_shorts: {
    label: "YouTube Shorts",
    shortLabel: "YT Short",
    Icon: IconBrandYoutube,
    badgeClass: "border-red-500/40 bg-red-500/15 text-red-300",
    optimalHashtagCount: [3, 5],
    publishModeHint: "Resumable Auto-Upload (#Shorts)",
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
    publishModeHint: "Manual Story",
  },
};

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
    label: "Pre-Programmed",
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
    description: "Video attached & pre-programmed to post",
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
    label: "Zaag & Sound Design",
    badgeClass: "border-indigo-500/40 bg-indigo-500/15 text-indigo-300",
    Icon: IconWand,
  },
  behind_the_scenes: {
    label: "Studio & Stem Breakdown",
    badgeClass: "border-sky-500/40 bg-sky-500/15 text-sky-300",
    Icon: IconMicrophone2,
  },
  meme_relatable: {
    label: "Hot Take / A-B Poll",
    badgeClass: "border-orange-500/40 bg-orange-500/15 text-orange-300",
    Icon: IconBolt,
  },
  course_funnel: {
    label: "Studio Breakdown",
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
  kick_sound_design: "Zaag & Kick Surgery",
  drop_reaction: "Fakeouts & Drop Switches",
  gym_hard_edit: "Gym / SBD Heavy Edits",
  producer_hot_take: "Producer Hot Takes",
  course_teaser: "Studio Workflow Clips",
  release_story: "Direct Release Storytelling",
};

export type SettingsSection = "catalog" | "channels" | "cadence" | "system";

export const JOB_TYPE_LABELS: Record<string, string> = {
  render_video: "Video Render",
  analyze_track: "Audio Analysis",
  publish_post: "Auto-Publish",
  media_cleanup: "Media Cleanup",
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
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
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
    hint: "Very subtle cool-violet shadows with clean skin highlights (Lil SBD signature)",
    swatchClass: "bg-violet-400",
  },
  club_tungsten: {
    label: "Club Tungsten",
    shortLabel: "Club",
    hint: "Deep club shadows with subtle warm-neutral highlights",
    swatchClass: "bg-amber-400",
  },
  raw_hard: {
    label: "Raw Hard",
    shortLabel: "Raw",
    hint: "Crisp micro-contrast & slightly tightened saturation for gritty uptempo clips",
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
    label: "Chill",
    badgeClass: "border-slate-500/45 bg-slate-500/15 text-slate-300",
  },
  medium: {
    label: "Mid",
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
