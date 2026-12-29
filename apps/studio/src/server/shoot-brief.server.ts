import type {
  ArtistCatalogItemRecord,
  ArtistProfileRecord,
  ContentMode,
  GrowthExperimentRecord,
  IdeaTemplateRecord,
  ReleaseCampaignRecord,
  SocialPostRecord,
} from "@lilsbd/db/schema";
import { computeReleasePhase } from "./release-campaigns.server";

export interface DailyShootBrief {
  id: string;
  priorityReason: string;
  priorityTone: "brand" | "warning" | "info" | "neutral";
  title: string;
  catalogItemId: string | null;
  trackTitle: string | null;
  trackBpm: number | null;
  targetPostId: string | null;
  campaignId: string | null;
  campaignTitle: string | null;
  dropLabel: string | null;
  startSec: number;
  recommendedDurationSec: number;
  hookText: string;
  teleprompterScript: string;
  shotSteps: string[];
  estimatedMinutes: number;
  contentMode: ContentMode;
  hasTrackAudio: boolean;
}

function isDisallowedCourseTemplate(template: IdeaTemplateRecord): boolean {
  if (template.category === "course_teaser" || template.pillar === "course_funnel") {
    return true;
  }
  const combined =
    `${template.title} ${template.description} ${template.hookFormulaEn} ${template.captionTemplateEn} ${template.defaultCtaEn}`.toLowerCase();
  return combined.includes("course");
}

function pickDropCueForTrack(
  track: ArtistCatalogItemRecord | null,
  audioTimestampHint?: string | null,
): { startSec: number; dropLabel: string | null; recommendedDurationSec: number } {
  const analysis = track?.audioAnalysis;
  const drops = analysis?.drops ?? [];

  if (audioTimestampHint?.trim()) {
    const match = /(\d+):(\d{2})/.exec(audioTimestampHint);
    if (match) {
      const parsedSec = Number(match[1]) * 60 + Number(match[2]);
      if (Number.isFinite(parsedSec) && parsedSec >= 0) {
        return {
          startSec: Math.max(0, parsedSec),
          dropLabel: audioTimestampHint.trim().slice(0, 36),
          recommendedDurationSec: 15,
        };
      }
    }
  }

  if (drops.length > 0) {
    const primary = drops.find((d) => (d.kind ?? "drop") === "drop") ?? drops[0]!;
    const leadIn = Math.max(0, Number((primary.dropImpactSec - 3.2).toFixed(1)));
    return {
      startSec: leadIn,
      dropLabel: primary.label || "Main Drop",
      recommendedDurationSec: 15,
    };
  }

  const fallbackDur = analysis?.durationSec ?? 120;
  return {
    startSec: Math.max(0, Math.round(Math.min(35, fallbackDur * 0.25))),
    dropLabel: "Main Section",
    recommendedDurationSec: 15,
  };
}

function interpolateTemplateText(
  raw: string,
  values: { trackTitle: string; bpm: number; stageName: string; genre: string },
): string {
  return raw
    .replace(/\{\{\s*(song|track|track_title|title)\s*\}\}|\{\s*(track_title|title)\s*\}/gi, values.trackTitle)
    .replace(/\{\{\s*bpm\s*\}\}|\{\s*bpm\s*\}/gi, String(values.bpm))
    .replace(/\{\{\s*(artist|stage_name)\s*\}\}|\{\s*stage_name\s*\}/gi, values.stageName)
    .replace(/\{\{\s*genre\s*\}\}|\{\s*genre\s*\}/gi, values.genre)
    .trim();
}

/**
 * Generates up to 4 prioritized, ready-to-film "Today's 3-Minute Shoot Briefs"
 * combining active Release Rollouts with empty video slots, active Growth Experiments,
 * curated quick Idea Templates, and under-promoted catalog tracks.
 */
export function buildDailyShootBriefs(params: {
  profile?: Partial<ArtistProfileRecord> | null;
  catalog: ArtistCatalogItemRecord[];
  campaigns: ReleaseCampaignRecord[];
  posts: SocialPostRecord[];
  templates?: IdeaTemplateRecord[];
  activeExperiment?: Pick<
    GrowthExperimentRecord,
    "id" | "title" | "variable" | "challengerValue" | "hypothesis"
  > | null;
  now?: Date;
}): DailyShootBrief[] {
  const now = params.now ?? new Date();
  const stageName = params.profile?.stageName?.trim() || "Artist";
  const genre = params.profile?.genre?.trim() || "Electronic";
  const trackById = new Map(params.catalog.map((t) => [t.id, t]));
  const campaignById = new Map(params.campaigns.map((c) => [c.id, c]));

  const quickBucket: IdeaTemplateRecord[] = [];
  const dawBucket: IdeaTemplateRecord[] = [];
  const highBucket: IdeaTemplateRecord[] = [];
  for (const t of params.templates ?? []) {
    if (isDisallowedCourseTemplate(t)) continue;
    if (t.difficulty === "quick_5min") quickBucket.push(t);
    else if (t.difficulty === "daw_capture") dawBucket.push(t);
    else if (t.difficulty === "high_effort") highBucket.push(t);
  }
  const quickTemplates = [...quickBucket, ...dawBucket, ...highBucket];

  const briefs: DailyShootBrief[] = [];
  const usedTrackIds = new Set<string>();

  // 1. Highest priority: upcoming active Release Rollout posts that still need video footage
  const activeCampaignIds = new Set(
    params.campaigns.filter((c) => c.status !== "completed").map((c) => c.id),
  );
  const emptyRolloutPosts = params.posts
    .filter(
      (p) =>
        p.campaignId &&
        activeCampaignIds.has(p.campaignId) &&
        !p.videoUrl &&
        p.status !== "posted",
    )
    .map((post) => ({
      post,
      sortMs: post.scheduledFor ? new Date(post.scheduledFor).getTime() : Number.MAX_SAFE_INTEGER,
    }))
    .sort((a, b) => a.sortMs - b.sortMs)
    .map((entry) => entry.post);

  for (const post of emptyRolloutPosts.slice(0, 2)) {
    const track = post.catalogItemId ? (trackById.get(post.catalogItemId) ?? null) : null;
    const campaign = post.campaignId ? (campaignById.get(post.campaignId) ?? null) : null;
    const cue = pickDropCueForTrack(track, post.audioTimestamp);
    const hasAudio = Boolean(track && (track.masterAudioPath || track.audioPreviewUrl));
    const phase = track
      ? computeReleasePhase(track.releaseDate, post.scheduledFor ?? now, track.isFreeDownload)
      : null;

    const hookText =
      post.onScreenHookEn?.trim() ||
      (track ? `${track.title} (${Math.round(track.bpm ?? 128)} BPM)` : post.title);
    const shotSteps =
      post.shotList && post.shotList.length > 0
        ? post.shotList.map((s) => s.text).filter(Boolean).slice(0, 3)
        : [
            `Cue "${track?.title ?? post.title}" right before the drop and hit record`,
            "Hold eye contact or studio-monitor movement through the impact",
            "Keep energy up for 12–15 seconds so auto-edit can cut cleanly on the beat",
          ];

    const teleprompterScript = [
      hookText,
      "",
      ...shotSteps.map((step) => `• ${step}`),
    ].join("\n");

    briefs.push({
      id: `brief-rollout-${post.id}`,
      priorityReason: phase
        ? `Rollout · ${phase.label}`
        : `Rollout · ${campaign?.title ?? "Active Campaign"}`,
      priorityTone: phase && !phase.canSayOutNow ? "warning" : "brand",
      title: post.title,
      catalogItemId: track?.id ?? null,
      trackTitle: track?.title ?? null,
      trackBpm: track?.bpm ? Math.round(track.bpm) : null,
      targetPostId: post.id,
      campaignId: campaign?.id ?? null,
      campaignTitle: campaign?.title ?? null,
      dropLabel: cue.dropLabel,
      startSec: cue.startSec,
      recommendedDurationSec: cue.recommendedDurationSec,
      hookText,
      teleprompterScript,
      shotSteps,
      estimatedMinutes: 3,
      contentMode: hasAudio ? "music" : "creator_brand",
      hasTrackAudio: hasAudio,
    });

    if (track) usedTrackIds.add(track.id);
  }

  // 2. Next priority: under-promoted catalog tracks with audio (paired with active experiment or quick template)
  const postCountByTrack = new Map<string, number>();
  for (const p of params.posts) {
    if (p.catalogItemId) {
      postCountByTrack.set(p.catalogItemId, (postCountByTrack.get(p.catalogItemId) ?? 0) + 1);
    }
  }

  const eligibleTracks = params.catalog
    .filter((t) => Boolean(t.masterAudioPath || t.audioPreviewUrl) && !usedTrackIds.has(t.id))
    .map((track) => ({
      track,
      postCount: postCountByTrack.get(track.id) ?? 0,
      releaseMs: new Date(track.releaseDate).getTime(),
    }))
    .sort((a, b) => a.postCount - b.postCount || b.releaseMs - a.releaseMs)
    .map((entry) => entry.track);

  for (let i = 0; i < Math.min(2, eligibleTracks.length) && briefs.length < 3; i++) {
    const track = eligibleTracks[i]!;
    const bpm = Math.round(track.audioAnalysis?.bpm || track.bpm || 128);
    const cue = pickDropCueForTrack(track);
    const tpl = quickTemplates[i % Math.max(1, quickTemplates.length)] ?? null;
    const exp = i === 0 ? params.activeExperiment : null;

    const hookText = tpl
      ? interpolateTemplateText(tpl.hookFormulaEn, {
          trackTitle: track.title,
          bpm,
          stageName,
          genre: track.genreTag || genre,
        })
      : exp && exp.variable === "hook_style"
        ? `${track.title} (${bpm} BPM) — ${exp.challengerValue.replace(/_/g, " ")} opener`
        : `Wait for the switch on "${track.title}" (${bpm} BPM)`;

    const shotSteps =
      tpl && tpl.defaultShotList.length > 0
        ? tpl.defaultShotList.slice(0, 3)
        : [
            `Prop phone vertically at chest/eye height in your studio or desk`,
            `Start 3 seconds before ${cue.dropLabel ?? "the drop"} so tension builds naturally`,
            `React cleanly on the drop impact — Studio swaps in your master audio automatically`,
          ];

    const priorityReason = exp
      ? `Active Test · ${exp.title}`
      : (postCountByTrack.get(track.id) ?? 0) === 0
        ? "Catalog Spotlight · Never Promoted"
        : "Quick 3-Min Performance Cut";

    briefs.push({
      id: `brief-track-${track.id}`,
      priorityReason,
      priorityTone: exp ? "brand" : "info",
      title: tpl ? `${track.title} — ${tpl.title}` : `${track.title} — ${cue.dropLabel ?? "Drop"} Cut`,
      catalogItemId: track.id,
      trackTitle: track.title,
      trackBpm: bpm,
      targetPostId: null,
      campaignId: null,
      campaignTitle: null,
      dropLabel: cue.dropLabel,
      startSec: cue.startSec,
      recommendedDurationSec: cue.recommendedDurationSec,
      hookText,
      teleprompterScript: [hookText, "", ...shotSteps.map((s) => `• ${s}`)].join("\n"),
      shotSteps,
      estimatedMinutes: 3,
      contentMode: "music",
      hasTrackAudio: true,
    });
    usedTrackIds.add(track.id);
  }

  // 3. Always include 1 zero-track Creator Brand talking-head brief (2 minutes, no audio required)
  const latestTrack = params.catalog[0] ?? null;
  const creatorHook = latestTrack
    ? `How I built the main drop on "${latestTrack.title}" in 20 seconds`
    : `One thing I wish I knew sooner as an independent ${genre} artist`;
  const creatorSteps = latestTrack
    ? [
        `Open with: "${creatorHook}"`,
        `Play 3 seconds of the raw idea or explain the single hardest mix decision on ${latestTrack.title}`,
        `Close with: "Full track is linked in bio — tell me which section hits hardest."`,
      ]
    : [
        `Open straight into the hook without saying "Hey guys"`,
        "Share one honest behind-the-scenes takeaway from your current studio session",
        "Ask listeners one concrete question in the comments",
      ];

  briefs.push({
    id: `brief-creator-${latestTrack?.id ?? "brand"}`,
    priorityReason: "Creator Brand · No Track Sync Needed",
    priorityTone: "neutral",
    title: latestTrack
      ? `Studio Story: Behind "${latestTrack.title}"`
      : "2-Min Studio Update (Creator Brand)",
    catalogItemId: null,
    trackTitle: latestTrack?.title ?? null,
    trackBpm: latestTrack?.bpm ? Math.round(latestTrack.bpm) : null,
    targetPostId: null,
    campaignId: null,
    campaignTitle: null,
    dropLabel: null,
    startSec: 0,
    recommendedDurationSec: 20,
    hookText: creatorHook,
    teleprompterScript: [creatorHook, "", ...creatorSteps.map((s) => `• ${s}`)].join("\n"),
    shotSteps: creatorSteps,
    estimatedMinutes: 2,
    contentMode: "creator_brand",
    hasTrackAudio: Boolean(latestTrack && (latestTrack.masterAudioPath || latestTrack.audioPreviewUrl)),
  });

  return briefs.slice(0, 4);
}
