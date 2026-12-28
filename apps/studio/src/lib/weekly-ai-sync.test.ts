// @vitest-environment node
import { describe, expect, it } from "vite-plus/test";
import {
  buildWeeklyAiSyncPrompt,
  classifyCtaType,
  classifyHookStyle,
  computeFeaturePriorityScore,
  parseWeeklyAiSyncResponse,
  type WeeklyTelemetryExport,
} from "./weekly-ai-sync";

const SAMPLE_TELEMETRY: WeeklyTelemetryExport = {
  workspaceName: "LIL SBD",
  windowStartIso: "2026-12-21T00:00:00.000Z",
  windowEndIso: "2026-12-28T00:00:00.000Z",
  sampleGate: {
    minTrackedPosts: 5,
    minViewsThreshold: 1000,
    trackedPostsTotal: 2,
    trackedPosts7d: 2,
    totalViewsTotal: 4200,
    totalViews7d: 4200,
    isSampleSufficient: false,
  },
  overallTotals: {
    views: 4200,
    engagementRatePct: 6.4,
    avgCompletionRatePct: null,
    downstreamClicks: 0,
    publishedPostsCount: 3,
    trackedPostsCount: 2,
  },
  window7dTotals: {
    views: 4200,
    likes: 220,
    comments: 12,
    shares: 18,
    saves: 19,
    downstreamClicks: 0,
    engagementRatePct: 6.4,
    avgCompletionRatePct: null,
    trackedPostsCount: 2,
  },
  directorPolicy: {
    status: "gathering_baseline",
    exploreRatioPct: 20,
    exploitRatioPct: 80,
    winningPreset: null,
    leadingPresetCandidate: "hard",
    preferredPreset: null,
    preferredContentMode: null,
    preferredHookStyle: null,
    preferredCtaType: null,
    retiredVariants: [],
  },
  platformBreakdown: [
    {
      platform: "instagram_reels",
      postsTracked: 2,
      views: 4200,
      engagementRatePct: 6.4,
      avgCompletionRatePct: null,
      downstreamClicks: 0,
    },
  ],
  modeComparison: [
    {
      mode: "music",
      postsTracked: 2,
      totalViews: 4200,
      avgViewsPerPost: 2100,
      engagementRatePct: 6.4,
      shareOfViewsPct: 100,
    },
    {
      mode: "creator_brand",
      postsTracked: 0,
      totalViews: 0,
      avgViewsPerPost: 0,
      engagementRatePct: 0,
      shareOfViewsPct: 0,
    },
  ],
  buildingBlocks: {
    presets: [
      {
        value: "hard",
        postsTracked: 2,
        avgViews: 2100,
        engagementRatePct: 6.4,
        avgCompletionRatePct: null,
        downstreamClicks: 0,
        baselineDeltaPct: 0,
        guardrailStatus: "insufficient_sample",
      },
    ],
    hookStyles: [
      {
        value: "curiosity",
        postsTracked: 2,
        avgViews: 2100,
        engagementRatePct: 6.4,
        avgCompletionRatePct: null,
      },
    ],
    ctaTypes: [
      {
        value: "stream_now",
        postsTracked: 2,
        avgViews: 2100,
        downstreamClicks: 0,
        ctrPct: null,
      },
    ],
  },
  activeExperiments: [],
  recentPosts7d: [],
};

describe("Weekly BYO-AI Sync Prompt & Parser", () => {
  it("builds a structured 7-day prompt with telemetry and exact JSON schema contract without referencing inactive course", () => {
    const prompt = buildWeeklyAiSyncPrompt(SAMPLE_TELEMETRY);
    expect(prompt).toContain("LIL SBD");
    expect(prompt).toContain("2026-12-21");
    expect(prompt).toContain("2026-12-28");
    expect(prompt).toContain("schemaVersion");
    expect(prompt).toContain("80/20 Explore vs. Exploit");
    expect(prompt).toContain("editing");
    expect(prompt).toContain("marketing_growth");
    expect(prompt.toLowerCase()).not.toContain("free production course");
  });

  it("extracts and validates the final JSON fence embedded in full markdown prose", () => {
    const aiReply = [
      "### Weekly Diagnosis",
      "You only have 2 tracked posts — too small to lock in a preset.",
      "",
      "```json",
      JSON.stringify(
        {
          schemaVersion: 1,
          bottleneckDiagnosis: "Sample size is too small (2 posts) and Creator Brand Mode is at 0%.",
          sampleSizeWarning: "Only 2 tracked posts logged this week; hold preset lock until 5+.",
          keepFormulaSummary: "Keep hard/punchy drop showcases for 80% of slots.",
          directorBias: {
            preferredPreset: "punchy",
            preferredContentMode: "music",
            preferredHookStyle: "curiosity",
            preferredCtaType: "stream_now",
            exploreRatioPct: 20,
            directorNotes: "Test Creator Brand clips on 1 in 5 slots.",
          },
          experiments: [
            {
              title: "Test Creator Brand Mode studio walkthrough",
              hypothesis: "Personal studio clips lift saves and profile clicks.",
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
              title: "First-2-second hook retention overlay presets",
              rationale: "Completion rate is untracked/weak; tighter visual hooks reduce drop-off.",
              impact: "high",
              effort: "low",
            },
            {
              category: "marketing_growth",
              title: "Smart-link click UTM tracker per post",
              rationale: "Zero downstream clicks recorded; attribute streams to specific clips.",
              impact: "high",
              effort: "medium",
            },
          ],
        },
        null,
        2,
      ),
      "```",
    ].join("\n");

    const parsed = parseWeeklyAiSyncResponse(aiReply);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.payload.experiments).toHaveLength(1);
      expect(parsed.payload.featureIdeas).toHaveLength(2);
      expect(parsed.payload.directorBias.preferredPreset).toBe("punchy");
    }
  });

  it("handles trailing commas in pasted JSON and returns clear actionable errors for malformed or invalid replies", () => {
    const withTrailingComma = `\`\`\`json
    {
      "schemaVersion": 1,
      "bottleneckDiagnosis": "Low completion on first 2 seconds.",
      "keepFormulaSummary": "Keep Music Mode drops at 80%.",
      "directorBias": { "exploreRatioPct": 20, },
      "experiments": [],
      "featureIdeas": [],
    }
    \`\`\``;
    const okRes = parseWeeklyAiSyncResponse(withTrailingComma);
    expect(okRes.ok).toBe(true);

    const noJson = parseWeeklyAiSyncResponse("Great week! Keep posting more reels.");
    expect(noJson.ok).toBe(false);
    if (!noJson.ok) {
      expect(noJson.error).toContain("No JSON block found");
    }

    const brokenJson = parseWeeklyAiSyncResponse('```json\n{ "schemaVersion": 1, bad }\n```');
    expect(brokenJson.ok).toBe(false);
    if (!brokenJson.ok) {
      expect(brokenJson.error).toContain("syntax error");
    }

    const wrongSchema = parseWeeklyAiSyncResponse(
      JSON.stringify({
        schemaVersion: 1,
        bottleneckDiagnosis: "x",
        keepFormulaSummary: "Keep music mode",
        experiments: [
          {
            title: "Bad variable test",
            hypothesis: "Testing invalid enum handling cleanly",
            variable: "not_a_real_variable",
            controlValue: "a",
            challengerValue: "b",
          },
        ],
      }),
    );
    expect(wrongSchema.ok).toBe(false);
    if (!wrongSchema.ok) {
      expect(wrongSchema.error).toContain("Weekly Sync schema");
      expect(wrongSchema.details.some((d) => d.includes("experiments.0.variable"))).toBe(true);
    }
  });

  it("classifies hook styles, CTA types, and impact-vs-effort priority scores deterministically", () => {
    expect(classifyHookStyle({ hookText: "Wait for the 220 BPM switch" })).toBe("curiosity");
    expect(classifyHookStyle({ hookText: "POV: you walk into the mainstage" })).toBe("pov");
    expect(classifyHookStyle({ hookText: "Stop doing this to your zaag kick" })).toBe("contrarian");
    expect(classifyHookStyle({ hookText: "" })).toBe("direct_drop");

    expect(classifyCtaType({ caption: "Free WAV download in bio" })).toBe("free_download");
    expect(classifyCtaType({ caption: "Out everywhere on Spotify" })).toBe("stream_now");
    expect(classifyCtaType({ caption: "Drops Friday — pre-save now" })).toBe("pre_save");
    expect(classifyCtaType({ caption: "Comment which kick hits harder" })).toBe("comment_prompt");

    expect(computeFeaturePriorityScore("high", "low")).toBeGreaterThan(
      computeFeaturePriorityScore("high", "high"),
    );
    expect(computeFeaturePriorityScore("medium", "low")).toBeGreaterThan(
      computeFeaturePriorityScore("low", "high"),
    );
  });
});
