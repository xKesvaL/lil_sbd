import {
  buildTrackDownloadLink,
  buildTrackSmartLink,
  isFreeDownloadBootleg,
  normalizeBaseSiteUrl,
  resolvePrimaryTrackLink,
} from "@lilsbd/catalog/urls";
import type {
  ArtistCatalogItemRecord,
  CampaignType,
  ContentPillar,
  PublishablePlatform,
  ReleaseChecklistItem,
  ReleasePhase,
} from "@lilsbd/db/schema";

export {
  buildTrackDownloadLink,
  buildTrackSmartLink,
  isFreeDownloadBootleg,
  normalizeBaseSiteUrl,
  resolvePrimaryTrackLink,
};

import {
  getZonedDateParts,
  parseCadenceTime,
  zonedWallClockToUtc,
} from "./autopilot-scheduler.server";

const DAY_MS = 86_400_000;
const SHORT_UTC_DATE_FMT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

export function formatShortUtcDate(date: Date | string): string {
  const d = typeof date === "string" ? new Date(date) : date;
  if (Number.isNaN(d.getTime())) return "";
  return SHORT_UTC_DATE_FMT.format(d);
}

export function extractCollaborators(
  artists?: string[] | null,
  stageName = "LIL SBD",
): string[] {
  const selfNorm = stageName.trim().toLowerCase().replace(/\s+/g, "");
  return (artists ?? [])
    .map((a) => a.trim())
    .filter((a) => {
      if (!a) return false;
      const norm = a.toLowerCase().replace(/\s+/g, "");
      return norm !== selfNorm && norm !== "lilsbd";
    });
}

export function normalizeCollaboratorHandles(handles?: string[] | null): string[] {
  return Array.from(
    new Set(
      (handles ?? [])
        .map((h) => h.trim().replace(/^@+/, ""))
        .filter(Boolean)
        .map((h) => `@${h}`),
    ),
  );
}

export interface ReleasePhaseEvaluation {
  phase: ReleasePhase;
  /** Positive = days remaining until release; 0 = release day; negative = days since release. */
  daysUntilRelease: number;
  canSayOutNow: boolean;
  label: string;
  badgeSuggestion: string;
  aiCopyDirective: string;
}

function startOfUtcDayMs(date: Date): number {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

/**
 * Evaluates a track's release phase relative to `referenceDate` (typically a post's
 * `scheduledFor` timestamp, or `now` when posting immediately).
 * Guarantees AI copy NEVER says "Out now" before `releaseDate`.
 */
export function computeReleasePhase(
  releaseDateInput?: Date | string | null,
  referenceDateInput?: Date | string | null,
  isFreeDownload = false,
): ReleasePhaseEvaluation {
  if (!releaseDateInput) {
    return {
      phase: "catalog",
      daysUntilRelease: -30,
      canSayOutNow: true,
      label: "Released",
      badgeSuggestion: isFreeDownload ? "FREE DL" : "OUT NOW",
      aiCopyDirective: isFreeDownload
        ? "Track is live as a free DJ download / bootleg. Direct listeners to grab the WAV/MP3 at the download link."
        : "Track is released and live on streaming platforms. Mention the smart link naturally.",
    };
  }

  const releaseDate = new Date(releaseDateInput);
  const referenceDate = referenceDateInput ? new Date(referenceDateInput) : new Date();
  if (Number.isNaN(releaseDate.getTime()) || Number.isNaN(referenceDate.getTime())) {
    return {
      phase: "catalog",
      daysUntilRelease: -30,
      canSayOutNow: true,
      label: "Released",
      badgeSuggestion: isFreeDownload ? "FREE DL" : "OUT NOW",
      aiCopyDirective: "Track is released. Mention the listen link naturally.",
    };
  }

  const daysUntilRelease = Math.round(
    (startOfUtcDayMs(releaseDate) - startOfUtcDayMs(referenceDate)) / DAY_MS,
  );

  const formattedDate = formatShortUtcDate(releaseDate);

  if (daysUntilRelease >= 4) {
    return {
      phase: "teaser",
      daysUntilRelease,
      canSayOutNow: false,
      label: `Teaser (T-${daysUntilRelease}d)`,
      badgeSuggestion: `OUT ${formattedDate.toUpperCase()}`,
      aiCopyDirective: `PRE-RELEASE TEASER (${daysUntilRelease} days before release on ${formattedDate}). STRICT RULE: NEVER say "out now", "streaming now", or "listen now". Frame it as an upcoming release/ID dropping ${formattedDate}${isFreeDownload ? " as a free download" : ""}.`,
    };
  }

  if (daysUntilRelease >= 1) {
    const dayPhrase =
      daysUntilRelease === 1 ? "tomorrow" : `in ${daysUntilRelease} days (${formattedDate})`;
    return {
      phase: "countdown",
      daysUntilRelease,
      canSayOutNow: false,
      label: daysUntilRelease === 1 ? "Countdown (Tomorrow)" : `Countdown (T-${daysUntilRelease}d)`,
      badgeSuggestion: daysUntilRelease === 1 ? "TOMORROW" : `${daysUntilRelease} DAYS`,
      aiCopyDirective: `COUNTDOWN PUSH (drops ${dayPhrase}). STRICT RULE: NEVER say "out now". Say it drops ${dayPhrase} and point fans to the pre-save / smart link page.`,
    };
  }

  if (daysUntilRelease === 0) {
    return {
      phase: "release_day",
      daysUntilRelease: 0,
      canSayOutNow: true,
      label: "Release Day (T-0)",
      badgeSuggestion: isFreeDownload ? "FREE DL LIVE" : "OUT NOW",
      aiCopyDirective: isFreeDownload
        ? `RELEASE DAY: Free DJ tool / bootleg is live TODAY. Tell DJs & fans they can grab the free WAV/MP3 download right now at the download link.`
        : `RELEASE DAY: Track is officially out everywhere TODAY. Lead directly with the release announcement and include the /listen smart link.`,
    };
  }

  if (daysUntilRelease >= -14) {
    return {
      phase: "post_release",
      daysUntilRelease,
      canSayOutNow: true,
      label: `Post-Release (T+${Math.abs(daysUntilRelease)}d)`,
      badgeSuggestion: isFreeDownload ? "FREE DL" : "OUT NOW",
      aiCopyDirective: isFreeDownload
        ? `POST-RELEASE PUSH: Free bootleg/tool is live now. Highlight the kick switch or club energy and drop the free download link.`
        : `POST-RELEASE PUSH (released ${Math.abs(daysUntilRelease)} days ago): Highlight this specific drop/kick switch and include the /listen smart link.`,
    };
  }

  return {
    phase: "catalog",
    daysUntilRelease,
    canSayOutNow: true,
    label: "Catalog",
    badgeSuggestion: isFreeDownload ? "FREE DL" : "OUT NOW",
    aiCopyDirective: isFreeDownload
      ? `CATALOG FREE DOWNLOAD: Highlight the track's energy and remind DJs/listeners the free download is available at the download link.`
      : `CATALOG TRACK: Direct music showcase highlighting the drop or standout section, with the smart link.`,
  };
}

export interface PlannedRolloutStep {
  dayOffset: number;
  phase: ReleasePhase;
  titleSuffix: string;
  pillar: ContentPillar;
  platforms: PublishablePlatform[];
  audioTimestamp: string;
  onScreenHook: string;
  caption: string;
  shotList: string[];
}

export interface ReleaseRolloutPlan {
  startDate: Date;
  releaseDate: Date;
  endDate: Date;
  checklist: ReleaseChecklistItem[];
  steps: PlannedRolloutStep[];
}

export function buildDateAtCadenceTime(
  releaseDate: Date,
  dayOffset: number,
  cadenceTime = "18:00",
  timezone = "UTC",
): Date {
  const { hour: hours, minute: mins } = parseCadenceTime(cadenceTime);
  const shifted = new Date(releaseDate.getTime() + dayOffset * DAY_MS);
  const zoned = getZonedDateParts(shifted, timezone || "UTC");
  return zonedWallClockToUtc(zoned.year, zoned.month, zoned.day, hours, mins, timezone || "UTC");
}

export function buildReleaseRolloutPlan(params: {
  track?:
    | (Pick<
        ArtistCatalogItemRecord,
        "title" | "slug" | "bpm" | "artists" | "collaboratorHandles" | "isFreeDownload" | "streamingLinks"
      > & { genreTag?: string | null })
    | null;
  title: string;
  campaignType: CampaignType;
  releaseDate: Date;
  stageName?: string;
  genre?: string | null;
  defaultBioLink?: string;
  cadenceTime?: string;
  timezone?: string;
}): ReleaseRolloutPlan {
  const title = params.track?.title || params.title;
  const bpm = params.track?.bpm ?? 128;
  const resolvedGenre = (params.genre ?? params.track?.genreTag ?? "").trim();
  const genreDescriptor = resolvedGenre ? ` ${resolvedGenre}` : "";
  const freeBootleg =
    params.campaignType === "free_bootleg_drop" ||
    (params.track ? isFreeDownloadBootleg(params.track) : false);
  const rawBio = params.defaultBioLink?.trim() || "";
  const smartLink = params.track?.slug
    ? freeBootleg
      ? buildTrackDownloadLink(params.track.slug, rawBio || undefined)
      : buildTrackSmartLink(params.track.slug, rawBio || undefined)
    : rawBio
      ? normalizeBaseSiteUrl(rawBio)
      : "";
  const linkTail = smartLink ? ` — ${smartLink}` : "";
  const linkLine = smartLink ? `\n\nListen everywhere: ${smartLink}` : "";
  const downloadLine = smartLink ? `\n\nGrab it directly at ${smartLink}` : "";

  const collaborators = extractCollaborators(params.track?.artists, params.stageName);
  const handles = normalizeCollaboratorHandles(params.track?.collaboratorHandles);
  const collabSuffix =
    handles.length > 0
      ? ` with ${handles.join(" ")}`
      : collaborators.length > 0
        ? ` with ${collaborators.join(" & ")}`
        : "";

  const releaseDateStr = formatShortUtcDate(params.releaseDate);

  let rawSteps: PlannedRolloutStep[];

  if (freeBootleg) {
    rawSteps = [
      {
        dayOffset: -4,
        phase: "teaser",
        titleSuffix: "ID Teaser — First Drop Preview",
        pillar: "drop_showcase",
        platforms: ["instagram_reels", "tiktok", "youtube_shorts"],
        audioTimestamp: "0:40 - 0:56 (1st Drop)",
        onScreenHook: `${title} (${bpm} BPM) — free tool dropping ${releaseDateStr}`,
        caption: `Testing our ${bpm} BPM bootleg "${title}"${collabSuffix} before dropping it as a free DJ download on ${releaseDateStr}.`,
        shotList: [
          "Shoot 15s raw performance or studio monitor reaction over the main drop",
          "Upload clip in Create tab to auto-sync with master audio",
        ],
      },
      {
        dayOffset: -1,
        phase: "countdown",
        titleSuffix: "Drops Tomorrow (Free DL)",
        pillar: "release_promo",
        platforms: ["instagram_reels", "tiktok", "youtube_shorts"],
        audioTimestamp: "1:08 - 1:24 (Kick Switch)",
        onScreenHook: `${title} — free WAV/MP3 drops tomorrow`,
        caption: `${title}${collabSuffix} goes live tomorrow (${releaseDateStr}) as a free WAV & MP3 download for DJs and listeners.`,
        shotList: [
          "Highlight the hardest kick switch in the track",
          "Generate and post the TOMORROW 9:16 Promo Story Card",
        ],
      },
      {
        dayOffset: 0,
        phase: "release_day",
        titleSuffix: "OUT NOW — Free Download Live",
        pillar: "release_promo",
        platforms: ["instagram_reels", "tiktok", "youtube_shorts"],
        audioTimestamp: "0:42 - 1:00 (Main Drop)",
        onScreenHook: `${title} — Free Download Out Now`,
        caption: `${title}${collabSuffix} (${bpm} BPM) is live now as a free WAV & MP3 download.${downloadLine}`,
        shotList: [
          "Post highest-energy drop cut",
          "Publish the FREE DL 9:16 Promo Story Card to IG Stories",
        ],
      },
      {
        dayOffset: 4,
        phase: "post_release",
        titleSuffix: "Second Drop / Switch Cut",
        pillar: "drop_showcase",
        platforms: ["instagram_reels", "tiktok", "youtube_shorts"],
        audioTimestamp: "1:15 - 1:32 (2nd Drop)",
        onScreenHook: `2nd drop on ${title} (${bpm} BPM)`,
        caption: `Second half of ${title}${collabSuffix}. Free WAV & MP3 still up for DJ sets${linkTail}`,
        shotList: ["Pair 2nd drop with fresh Vault B-roll or performance take"],
      },
    ];
  } else if (params.campaignType === "ep_rollout") {
    rawSteps = [
      {
        dayOffset: -10,
        phase: "teaser",
        titleSuffix: "EP First Teaser — Lead Track Drop",
        pillar: "release_promo",
        platforms: ["instagram_reels", "tiktok", "youtube_shorts"],
        audioTimestamp: "0:40 - 0:56 (Lead Drop)",
        onScreenHook: `${title} — dropping ${releaseDateStr}`,
        caption: `First look at ${title}${collabSuffix} (${bpm} BPM${genreDescriptor}). Full project lands ${releaseDateStr}.`,
        shotList: ["Quick performance cut or studio teaser on the lead drop"],
      },
      {
        dayOffset: -5,
        phase: "teaser",
        titleSuffix: "Contrast & Energy Cut",
        pillar: "drop_showcase",
        platforms: ["instagram_reels", "tiktok", "youtube_shorts"],
        audioTimestamp: "0:55 - 1:15 (Switch)",
        onScreenHook: `${title} — buildup into full impact`,
        caption: `How ${title}${collabSuffix} builds tension into the main drop. Out ${releaseDateStr}.`,
        shotList: ["Frame buildup -> drop transition cleanly"],
      },
      {
        dayOffset: -1,
        phase: "countdown",
        titleSuffix: "24h Countdown — Drops Tomorrow",
        pillar: "release_promo",
        platforms: ["instagram_reels", "tiktok", "youtube_shorts"],
        audioTimestamp: "0:42 - 0:58 (Climax)",
        onScreenHook: `${title} drops tomorrow`,
        caption: `Tomorrow. ${title}${collabSuffix} goes live everywhere${linkTail}`,
        shotList: ["Generate TOMORROW Promo Story Card and schedule IG Story"],
      },
      {
        dayOffset: 0,
        phase: "release_day",
        titleSuffix: "EP OUT NOW — Official Launch Cut",
        pillar: "release_promo",
        platforms: ["instagram_reels", "tiktok", "youtube_shorts"],
        audioTimestamp: "0:42 - 1:02 (Main Drop)",
        onScreenHook: `${title} — Out Now Everywhere`,
        caption: `${title}${collabSuffix} is officially out on all streaming platforms.${linkLine}`,
        shotList: ["Publish launch Reel/Short + OUT NOW Promo Story Card"],
      },
      {
        dayOffset: 4,
        phase: "post_release",
        titleSuffix: "Standout Section Showcase",
        pillar: "drop_showcase",
        platforms: ["instagram_reels", "tiktok", "youtube_shorts"],
        audioTimestamp: "1:12 - 1:30 (2nd Drop)",
        onScreenHook: `Favorite moment from ${title} (${bpm} BPM)`,
        caption: `One of the standout sections on ${title}${collabSuffix}. Full project live now${linkTail}`,
        shotList: ["Use 2nd drop or Vault B-roll mashup"],
      },
      {
        dayOffset: 10,
        phase: "post_release",
        titleSuffix: "Late-Drop Energy Push",
        pillar: "drop_showcase",
        platforms: ["instagram_reels", "tiktok", "youtube_shorts"],
        audioTimestamp: "1:35 - 1:52 (Final Drop)",
        onScreenHook: `${title} · ${bpm} BPM`,
        caption: `Still spinning ${title}${collabSuffix} at full volume.${smartLink ? ` Stream it here: ${smartLink}` : ""}`,
        shotList: ["High-energy cut highlighting the climax drop"],
      },
    ];
  } else {
    // Default: single_release (or evergreen_growth)
    rawSteps = [
      {
        dayOffset: -10,
        phase: "teaser",
        titleSuffix: "First Teaser — Main Drop ID",
        pillar: "behind_the_scenes",
        platforms: ["instagram_reels", "tiktok", "youtube_shorts"],
        audioTimestamp: "0:40 - 0:56 (1st Drop)",
        onScreenHook: `New ID: ${title} (${bpm} BPM) — out ${releaseDateStr}`,
        caption: `First preview of ${title}${collabSuffix} (${bpm} BPM${genreDescriptor}). Dropping ${releaseDateStr}.`,
        shotList: [
          "Film raw vertical performance take or pull high-energy Vault clip",
          "Sync buildup into 1st drop impact",
        ],
      },
      {
        dayOffset: -6,
        phase: "teaser",
        titleSuffix: "Second Section Preview",
        pillar: "drop_showcase",
        platforms: ["instagram_reels", "tiktok", "youtube_shorts"],
        audioTimestamp: "1:08 - 1:24 (2nd Section)",
        onScreenHook: `${title} — second section preview (${bpm} BPM)`,
        caption: `Dialing in the second section of ${title}${collabSuffix}. Drops ${releaseDateStr}${linkTail}`,
        shotList: ["Frame the section switch transition on a bar boundary"],
      },
      {
        dayOffset: -3,
        phase: "countdown",
        titleSuffix: "3-Day Countdown Push",
        pillar: "release_promo",
        platforms: ["instagram_reels", "tiktok", "youtube_shorts"],
        audioTimestamp: "0:38 - 0:56 (Buildup + Drop)",
        onScreenHook: `${title} drops in 3 days`,
        caption: `3 days until ${title}${collabSuffix} (${bpm} BPM) goes live.${smartLink ? ` Pre-save / details: ${smartLink}` : ""}`,
        shotList: [
          "Generate 3 DAYS 9:16 Promo Story Card",
          "Share countdown Reel across IG, TikTok & Shorts",
        ],
      },
      {
        dayOffset: -1,
        phase: "countdown",
        titleSuffix: "24h Countdown — Out Tomorrow",
        pillar: "release_promo",
        platforms: ["instagram_reels", "tiktok", "youtube_shorts"],
        audioTimestamp: "0:42 - 1:00 (Peak Drop)",
        onScreenHook: `${title} drops tomorrow`,
        caption: `Tomorrow. ${title}${collabSuffix} lands on Spotify, SoundCloud, Apple Music & YouTube Music${linkTail}`,
        shotList: ["Generate TOMORROW Promo Story Card and publish/schedule to IG Stories"],
      },
      {
        dayOffset: 0,
        phase: "release_day",
        titleSuffix: "RELEASE DAY — Out Now Everywhere",
        pillar: "release_promo",
        platforms: ["instagram_reels", "tiktok", "youtube_shorts"],
        audioTimestamp: "0:42 - 1:02 (Main Drop)",
        onScreenHook: `${title} — Out Now (${bpm} BPM)`,
        caption: `${title}${collabSuffix} (${bpm} BPM) is officially out everywhere.${smartLink ? `\n\nListen on Spotify, SoundCloud, Apple Music & YouTube: ${smartLink}` : ""}`,
        shotList: [
          "Publish main Release Day Reel/Short/TikTok",
          "Publish OUT NOW 9:16 Promo Story Card to IG Stories",
        ],
      },
      {
        dayOffset: 3,
        phase: "post_release",
        titleSuffix: "Post-Release 2nd Drop Showcase",
        pillar: "drop_showcase",
        platforms: ["instagram_reels", "tiktok", "youtube_shorts"],
        audioTimestamp: "1:15 - 1:32 (2nd Drop)",
        onScreenHook: `2nd drop on ${title} (${bpm} BPM)`,
        caption: `The second drop on ${title}${collabSuffix} hits differently on full volume.${smartLink ? ` Stream it everywhere: ${smartLink}` : ""}`,
        shotList: ["Cut right into the 2nd drop switch"],
      },
      {
        dayOffset: 8,
        phase: "post_release",
        titleSuffix: "Post-Release Vault Mashup Cut",
        pillar: "drop_showcase",
        platforms: ["instagram_reels", "tiktok", "youtube_shorts"],
        audioTimestamp: "0:44 - 1:00 (Drop Cut)",
        onScreenHook: `${title} · ${bpm} BPM`,
        caption: `${title}${collabSuffix} is out now across all platforms${linkTail}`,
        shotList: ["Quick 1-click Vault B-roll cut for sustained week-2 momentum"],
      },
    ];
  }

  const checklist: ReleaseChecklistItem[] = [
    {
      id: "chk-master",
      label: "Upload master WAV/MP3 & run Audio Brain analysis",
      phase: "teaser",
      dayOffset: -10,
      completed: false,
    },
    {
      id: "chk-smartlink",
      label: smartLink
        ? `Verify smart link & collaborator handles (${smartLink})`
        : "Verify streaming links & collaborator handles",
      phase: "countdown",
      dayOffset: -3,
      completed: false,
    },
    {
      id: "chk-countdown-story",
      label: "Generate & share countdown 9:16 IG Story card (3 Days / Tomorrow)",
      phase: "countdown",
      dayOffset: -1,
      completed: false,
    },
    {
      id: "chk-launch-reel",
      label: "Approve Release Day launch Reel/Short & OUT NOW IG Story",
      phase: "release_day",
      dayOffset: 0,
      completed: false,
    },
    {
      id: "chk-post-push",
      label: "Queue 2 post-release cuts (2nd drop / kick switch)",
      phase: "post_release",
      dayOffset: 3,
      completed: false,
    },
  ];

  const minOffset = Math.min(...rawSteps.map((s) => s.dayOffset), 0);
  const maxOffset = Math.max(...rawSteps.map((s) => s.dayOffset), 7);

  return {
    startDate: buildDateAtCadenceTime(
      params.releaseDate,
      minOffset,
      params.cadenceTime,
      params.timezone,
    ),
    releaseDate: params.releaseDate,
    endDate: buildDateAtCadenceTime(
      params.releaseDate,
      maxOffset,
      params.cadenceTime,
      params.timezone,
    ),
    checklist,
    steps: rawSteps,
  };
}
