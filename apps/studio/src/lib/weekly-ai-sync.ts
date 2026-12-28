import type {
  ContentMode,
  CtaTypeTag,
  EditPreset,
  ExperimentVariable,
  FeatureIdeaEffort,
  FeatureIdeaImpact,
  HookStyleTag,
  HookVariants,
  SocialPlatform,
} from "@lilsbd/db/schema";
import {
  type WeeklyAiSyncPayload,
  weeklyAiSyncPayloadSchema,
} from "../server/socials.schemas";

export interface WeeklyTelemetryPostSample {
  title: string;
  postedAt: string | null;
  contentMode: ContentMode;
  editPreset: EditPreset | null;
  hookStyle: HookStyleTag;
  ctaType: CtaTypeTag;
  hookText: string | null;
  platforms: SocialPlatform[];
  views: number;
  likes: number;
  comments: number;
  shares: number;
  saves: number;
  downstreamClicks: number;
  engagementRatePct: number;
  completionRatePct: number | null;
}

export interface WeeklyTelemetryExport {
  workspaceName: string;
  windowStartIso: string;
  windowEndIso: string;
  sampleGate: {
    minTrackedPosts: number;
    minViewsThreshold: number;
    trackedPostsTotal: number;
    trackedPosts7d: number;
    totalViewsTotal: number;
    totalViews7d: number;
    isSampleSufficient: boolean;
  };
  overallTotals: {
    views: number;
    engagementRatePct: number;
    avgCompletionRatePct: number | null;
    downstreamClicks: number;
    publishedPostsCount: number;
    trackedPostsCount: number;
  };
  window7dTotals: {
    views: number;
    likes: number;
    comments: number;
    shares: number;
    saves: number;
    downstreamClicks: number;
    engagementRatePct: number;
    avgCompletionRatePct: number | null;
    trackedPostsCount: number;
  };
  directorPolicy: {
    status: "gathering_baseline" | "active_loop";
    exploreRatioPct: number;
    exploitRatioPct: number;
    winningPreset: EditPreset | null;
    leadingPresetCandidate: EditPreset | null;
    preferredPreset: EditPreset | null;
    preferredContentMode: ContentMode | null;
    preferredHookStyle: HookStyleTag | null;
    preferredCtaType: CtaTypeTag | null;
    retiredVariants: Array<{ variable: ExperimentVariable; value: string; reason: string }>;
  };
  platformBreakdown: Array<{
    platform: SocialPlatform;
    postsTracked: number;
    views: number;
    engagementRatePct: number;
    avgCompletionRatePct: number | null;
    downstreamClicks: number;
  }>;
  modeComparison: Array<{
    mode: ContentMode;
    postsTracked: number;
    totalViews: number;
    avgViewsPerPost: number;
    engagementRatePct: number;
    shareOfViewsPct: number;
  }>;
  buildingBlocks: {
    presets: Array<{
      value: string;
      postsTracked: number;
      avgViews: number;
      engagementRatePct: number;
      avgCompletionRatePct: number | null;
      downstreamClicks: number;
      baselineDeltaPct: number | null;
      guardrailStatus: "healthy" | "insufficient_sample" | "warning" | "retired";
    }>;
    hookStyles: Array<{
      value: string;
      postsTracked: number;
      avgViews: number;
      engagementRatePct: number;
      avgCompletionRatePct: number | null;
    }>;
    ctaTypes: Array<{
      value: string;
      postsTracked: number;
      avgViews: number;
      downstreamClicks: number;
      ctrPct: number | null;
    }>;
  };
  activeExperiments: Array<{
    title: string;
    variable: ExperimentVariable;
    controlValue: string;
    challengerValue: string;
    hypothesis: string;
    targetPlatform: SocialPlatform | null;
    currentPosts: number;
    targetSamplePosts: number;
    currentViews: number;
    targetMinViews: number;
    status: string;
  }>;
  recentPosts7d: WeeklyTelemetryPostSample[];
}

export const EXPERIMENT_VARIABLE_LABELS: Record<ExperimentVariable, string> = {
  pacing_preset: "Pacing Preset",
  content_mode: "Content Mode",
  hook_style: "Hook Style",
  cta_type: "CTA Type",
  platform_focus: "Platform Focus",
};

export const HOOK_STYLE_LABELS: Record<HookStyleTag, string> = {
  curiosity: "Curiosity Gap",
  contrarian: "Contrarian / Hot Take",
  tutorial: "Tutorial / Breakdown",
  pov: "POV / Relatable",
  showcase: "Drop Showcase",
  direct_drop: "Direct Drop / No Hook",
  story: "Story / BTS",
  other: "Other",
};

export const CTA_TYPE_LABELS: Record<CtaTypeTag, string> = {
  bio_link: "Link in Bio",
  stream_now: "Stream Now",
  pre_save: "Pre-Save",
  free_download: "Free Download",
  comment_prompt: "Comment Prompt",
  follow: "Follow / Subscribe",
  none: "No CTA",
};

export function computeFeaturePriorityScore(
  impact: FeatureIdeaImpact,
  effort: FeatureIdeaEffort,
): number {
  const table: Record<FeatureIdeaImpact, Record<FeatureIdeaEffort, number>> = {
    high: { low: 95, medium: 82, high: 66 },
    medium: { low: 74, medium: 56, high: 36 },
    low: { low: 44, medium: 26, high: 14 },
  };
  return table[impact][effort];
}

export function classifyHookStyle(input: {
  explicitHookStyle?: HookStyleTag | null;
  hookText?: string | null;
  hookVariants?: HookVariants | null;
  pillar?: string | null;
}): HookStyleTag {
  if (input.explicitHookStyle) return input.explicitHookStyle;
  const text = (input.hookText ?? "").trim().toLowerCase();
  if (!text) {
    if (input.pillar === "behind_the_scenes") return "story";
    if (input.pillar === "sound_design_tutorial") return "tutorial";
    return "direct_drop";
  }

  // If the hook matches one of the explicit variant slots on the post, inherit that key
  if (input.hookVariants) {
    for (const key of ["curiosity", "contrarian", "tutorial", "pov", "showcase"] as const) {
      const val = input.hookVariants[key]?.trim().toLowerCase();
      if (val && val === text) return key;
    }
  }

  if (/\bpov\b|when you|me when/i.test(text)) return "pov";
  if (/how to|how i|tutorial|breakdown|layering|secret to|steps to/i.test(text)) return "tutorial";
  if (/unpopular|stop doing|nobody|wrong|hot take|don't|never|overrated/i.test(text)) {
    return "contrarian";
  }
  if (/wait for|watch till|what happens|guess|you won't|can you hear|\?/i.test(text)) {
    return "curiosity";
  }
  if (/bts|behind the scenes|tour|studio day|making of|story|vlog/i.test(text)) {
    return "story";
  }
  if (/bpm|drop|kick|zaag|switch|out now|preview|snippet|id/i.test(text)) {
    return "showcase";
  }
  return "other";
}

export function classifyCtaType(input: {
  explicitCtaType?: CtaTypeTag | null;
  ctaText?: string | null;
  caption?: string | null;
  firstComment?: string | null;
}): CtaTypeTag {
  if (input.explicitCtaType) return input.explicitCtaType;
  const combined = `${input.ctaText ?? ""} ${input.caption ?? ""} ${input.firstComment ?? ""}`
    .trim()
    .toLowerCase();
  if (!combined) return "none";

  if (/pre-?save|presave|drops (tomorrow|friday|soon|in \d)/i.test(combined)) return "pre_save";
  if (/free (download|dl|wav|mp3|bootleg)/i.test(combined)) return "free_download";
  if (/comment|let me know|which one|rate this|drop a|tell me/i.test(combined)) {
    return "comment_prompt";
  }
  if (/link in bio|bio link|in bio/i.test(combined)) return "bio_link";
  if (/out (now|everywhere)|spotify|soundcloud|stream|listen/i.test(combined)) return "stream_now";
  if (/follow|subscribe/i.test(combined)) return "follow";
  return "none";
}

/**
 * Generates a complete, copy-paste-ready BYO-AI Weekly Sync prompt containing the
 * workspace's last 7 days of telemetry and an exact JSON output contract at the end.
 */
export function buildWeeklyAiSyncPrompt(telemetry: WeeklyTelemetryExport): string {
  const startLabel = telemetry.windowStartIso.slice(0, 10);
  const endLabel = telemetry.windowEndIso.slice(0, 10);

  const telemetryJson = JSON.stringify(telemetry, null, 2);

  return [
    `You are my short-form video growth strategist & SaaS product advisor for "${telemetry.workspaceName}".`,
    `Review the last 7 days of telemetry (${startLabel} to ${endLabel}) along with our overall baseline below.`,
    ``,
    `## Instructions`,
    `1. **Diagnose the biggest bottleneck this week.** Be direct and quantitative. If sample sizes are small (fewer than ${telemetry.sampleGate.minTrackedPosts} tracked posts or missing completion/click metrics), explicitly call that out and do NOT over-index on tiny samples.`,
    `2. **80/20 Explore vs. Exploit plan for next week:**`,
    `   - Recommend what to **keep** for ~80% of videos (our Exploit formula).`,
    `   - Propose **1 to 2 single-variable experiments** for ~20% of videos (e.g., testing Creator Brand Mode if it's at 0%, testing a new hook style on an underperforming platform, or testing a pacing preset or CTA). Each experiment must isolate ONE variable.`,
    `   - Respect any guardrail-retired variants listed in the telemetry unless you have a strong reason to revisit them.`,
    `3. **SaaS Product Roadmap Ideas (Impact vs. Effort):**`,
    `   - Based on where videos underperformed or lacked telemetry, suggest **2 to 4 concrete new features** to build into our Studio SaaS across:`,
    `     - \`editing\`: video editing, hook overlays, pacing, retention, or beat-sync tooling`,
    `     - \`marketing_growth\`: distribution, analytics attribution, hooks, CTAs, or growth automation`,
    `   - Rate each idea's \`impact\` ("high" | "medium" | "low") and \`effort\` ("low" | "medium" | "high").`,
    `4. **Structured Output Block (REQUIRED):**`,
    `   - After your human-readable analysis, end your reply with a single fenced \`\`\`json block matching the EXACT schema below so our app can import it automatically.`,
    ``,
    `## Telemetry Snapshot (${startLabel} -> ${endLabel})`,
    "```json",
    telemetryJson,
    "```",
    ``,
    `## Required Final JSON Block Schema`,
    `End your response with ONLY ONE fenced \`\`\`json block matching this exact structure (allowed enums listed in comments — do NOT include comments in the actual JSON):`,
    "```json",
    JSON.stringify(
      {
        schemaVersion: 1,
        bottleneckDiagnosis:
          "Concise diagnosis of this week's #1 bottleneck grounded in the numbers above.",
        sampleSizeWarning:
          "Optional warning if tracked posts or views are below statistical confidence, or null.",
        keepFormulaSummary:
          "What to keep for 80% of next week's output (mode, preset, hook pattern, CTA).",
        directorBias: {
          preferredPreset: "punchy",
          preferredContentMode: "music",
          preferredHookStyle: "curiosity",
          preferredCtaType: "stream_now",
          exploreRatioPct: 20,
          directorNotes: "Short operational rule for AI Director next week.",
        },
        experiments: [
          {
            title: "Test Creator Brand Mode talking-head opener",
            hypothesis:
              "Testing Creator Brand Mode on 20% of slots will unlock higher saves/comments than pure music drops.",
            variable: "content_mode",
            controlValue: "music",
            challengerValue: "creator_brand",
            targetPlatform: "tiktok",
            targetSamplePosts: 5,
            targetMinViews: 2500,
          },
        ],
        featureIdeas: [
          {
            category: "editing",
            title: "First-2-second retention hook caption templates",
            rationale:
              "Avg completion rate is missing or below target; faster kinetic text openers reduce early swipe-away.",
            impact: "high",
            effort: "low",
          },
          {
            category: "marketing_growth",
            title: "Automated smart-link UTM click attribution per video",
            rationale:
              "Downstream clicks are currently 0; per-post UTM tagging links short-form views directly to streams.",
            impact: "high",
            effort: "medium",
          },
        ],
      },
      null,
      2,
    ),
    "```",
    ``,
    `Allowed enum values:`,
    `- \`directorBias.preferredPreset\`: "subtle" | "punchy" | "hard" | null`,
    `- \`directorBias.preferredContentMode\`: "music" | "creator_brand" | null`,
    `- \`directorBias.preferredHookStyle\`: "curiosity" | "contrarian" | "tutorial" | "pov" | "showcase" | "direct_drop" | "story" | "other" | null`,
    `- \`directorBias.preferredCtaType\`: "bio_link" | "stream_now" | "pre_save" | "free_download" | "comment_prompt" | "follow" | "none" | null`,
    `- \`experiments[].variable\`: "pacing_preset" | "content_mode" | "hook_style" | "cta_type" | "platform_focus"`,
    `- \`experiments[].targetPlatform\`: "instagram_reels" | "tiktok" | "youtube_shorts" | "instagram_story" | "instagram_carousel" | null`,
    `- \`featureIdeas[].category\`: "editing" | "marketing_growth"`,
    `- \`featureIdeas[].impact\`: "high" | "medium" | "low"`,
    `- \`featureIdeas[].effort\`: "low" | "medium" | "high"`,
  ].join("\n");
}

export type ParseWeeklyAiSyncResult =
  | {
      ok: true;
      payload: WeeklyAiSyncPayload;
      warnings: string[];
    }
  | {
      ok: false;
      error: string;
      details: string[];
    };

/**
 * Extracts balanced JSON object candidates from free-form text when the user pastes
 * an AI response without markdown code fences.
 */
function extractBalancedJsonObjects(text: string): string[] {
  const candidates: string[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === "}") {
      if (depth > 0) {
        depth--;
        if (depth === 0 && start !== -1) {
          candidates.push(text.slice(start, i + 1));
          start = -1;
        }
      }
    }
  }
  return candidates;
}

function stripTrailingCommas(jsonText: string): string {
  return jsonText.replace(/,\s*([}\]])/g, "$1");
}

function tryJsonParse(candidate: string): { ok: true; value: unknown } | { ok: false; error: string } {
  const trimmed = candidate.trim();
  try {
    return { ok: true, value: JSON.parse(trimmed) };
  } catch (err) {
    // Retry once after stripping accidental trailing commas from LLM output
    const cleaned = stripTrailingCommas(trimmed);
    if (cleaned !== trimmed) {
      try {
        return { ok: true, value: JSON.parse(cleaned) };
      } catch {
        // Fall through to report original error
      }
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Invalid JSON syntax",
    };
  }
}

/**
 * Extracts and strictly validates the structured Weekly AI Sync JSON block from
 * an arbitrary external AI reply (prose + ```json block, or raw JSON).
 */
export function parseWeeklyAiSyncResponse(rawText: string): ParseWeeklyAiSyncResult {
  const cleanedInput = rawText.replace(/^\uFEFF/, "").trim();
  if (!cleanedInput) {
    return {
      ok: false,
      error: "Paste your AI's reply first.",
      details: [
        "Copy the prompt from Step 1, run it in your AI tool, and paste the full reply here.",
      ],
    };
  }

  // 1. Collect all fenced code blocks (preferring ```json blocks, searching from the end)
  const fenceRegex = /```(?:json|JSON)?\s*([\s\S]*?)```/g;
  const fencedBlocks: string[] = [];
  let match: RegExpExecArray | null = fenceRegex.exec(cleanedInput);
  while (match !== null) {
    if (match[1]?.trim()) {
      fencedBlocks.push(match[1].trim());
    }
    match = fenceRegex.exec(cleanedInput);
  }

  let parsedRaw: unknown = null;
  let lastJsonError: string | null = null;
  let foundAnyCandidate = false;

  // Prefer the last fenced block that parses cleanly as a JSON object
  for (let i = fencedBlocks.length - 1; i >= 0; i--) {
    const block = fencedBlocks[i]!;
    if (!block.startsWith("{")) continue;
    foundAnyCandidate = true;
    const attempt = tryJsonParse(block);
    if (attempt.ok && attempt.value && typeof attempt.value === "object") {
      parsedRaw = attempt.value;
      break;
    }
    if (!attempt.ok) {
      lastJsonError = attempt.error;
    }
  }

  // Fallback: look for balanced JSON objects directly in the response
  if (parsedRaw === null) {
    const balanced = extractBalancedJsonObjects(cleanedInput);
    for (let i = balanced.length - 1; i >= 0; i--) {
      const candidate = balanced[i]!;
      foundAnyCandidate = true;
      const attempt = tryJsonParse(candidate);
      if (attempt.ok && attempt.value && typeof attempt.value === "object") {
        parsedRaw = attempt.value;
        break;
      }
      if (!attempt.ok) {
        lastJsonError = attempt.error;
      }
    }
  }

  if (parsedRaw === null) {
    if (!foundAnyCandidate) {
      return {
        ok: false,
        error: "No JSON block found in the pasted response.",
        details: [
          "Make sure you copied the entire AI reply including the final ```json { ... } ``` block.",
          "If your AI omitted the JSON block, reply to it: 'Output the final ```json block matching schemaVersion: 1.'",
        ],
      };
    }
    return {
      ok: false,
      error: "Found a JSON block, but it has a syntax error.",
      details: [
        lastJsonError ? `JSON parser reported: ${lastJsonError}` : "Malformed JSON syntax.",
        "Check for unescaped quotes, comments (// ...), or truncated output at the end of the reply.",
      ],
    };
  }

  const validated = weeklyAiSyncPayloadSchema.safeParse(parsedRaw);
  if (!validated.success) {
    const details = validated.error.issues.slice(0, 6).map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join(".") : "root";
      return `${path}: ${issue.message}`;
    });
    return {
      ok: false,
      error: "The JSON block doesn't match the Weekly Sync schema.",
      details,
    };
  }

  const payload = validated.data;
  const warnings: string[] = [];
  if (payload.experiments.length === 0) {
    warnings.push("No new experiments were proposed in this sync — only the digest and bias will update.");
  }
  if (payload.featureIdeas.length === 0) {
    warnings.push("No SaaS feature ideas were included in this sync.");
  }

  return {
    ok: true,
    payload,
    warnings,
  };
}
