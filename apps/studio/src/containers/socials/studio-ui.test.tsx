// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type {
  ArtistCatalogItemRecord,
  ArtistProfileRecord,
  ReleaseCampaignRecord,
  SocialPostRecord,
} from "@lilsbd/db/schema";
import { UploadPipelinePanel } from "./upload-pipeline-panel";
import type { BatchUploadController, BatchUploadSnapshot } from "#/lib/batch-upload-pipeline";
import {
  applyOptimalCadenceInputSchema,
  applyWeeklyAiSyncInputSchema,
  approveReviewPostInputSchema,
  autoFillCampaignPostsInputSchema,
  createAutoEditPostInputSchema,
  createAutopilotDraftInputSchema,
  createContentPackInputSchema,
  createGrowthExperimentInputSchema,
  createHookVariantPackInputSchema,
  createPromoKitInputSchema,
  createReviewLinkInputSchema,
  createVisualizerPostInputSchema,
  importTrackLinksInputSchema,
  previewSyncRawClipsInputSchema,
  recordManualPostMetricsInputSchema,
  renderCreatorVideoInputSchema,
  rerenderPostInputSchema,
  revokePromoKitInputSchema,
  revokeReviewLinkInputSchema,
  updateArtistProfileInputSchema,
  updateDirectorConfigInputSchema,
  updateFeatureIdeaStatusInputSchema,
  updateGrowthExperimentStatusInputSchema,
  updateReviewPostInputSchema,
} from "#/server/socials.schemas";

const mockRunReadinessProbes = vi.fn();
const mockGeneratePromoStory = vi.fn();
const mockGenerateRollout = vi.fn();
const mockListStoredMedia = vi.fn();
const mockDeleteStoredMedia = vi.fn();
const mockRunPipelinedBatchUpload = vi.fn();

const mockCreateContentPack = vi.fn(async (input: { data: unknown }) => {
  const parsed = createContentPackInputSchema.parse(input.data);
  return { postIds: parsed.rawClips.map((_, i) => `pack-post-${i + 1}`), count: 3 };
});
const mockCreateAutoEditPost = vi.fn(async (input: { data: unknown }) => {
  createAutoEditPostInputSchema.parse(input.data);
  return { postId: "auto-post-1" };
});
const mockCreateAutopilotDraft = vi.fn(async (input: { data: unknown }) => {
  createAutopilotDraftInputSchema.parse(input.data);
  return { postId: "draft-post-1" };
});
const mockApproveReviewPost = vi.fn(async (input: { data: unknown }) => {
  approveReviewPostInputSchema.parse(input.data);
  return { scheduledFor: new Date().toISOString() };
});
const mockUpdateReviewPost = vi.fn(async (input: { data: unknown }) => {
  updateReviewPostInputSchema.parse(input.data);
  return { ok: true };
});
const mockPreviewSyncRawClips = vi.fn(async (input: { data: unknown }) => {
  previewSyncRawClipsInputSchema.parse(input.data);
  return { trackAnalysis: null, results: [] };
});
const mockRerenderPost = vi.fn(async (input: { data: unknown }) => {
  rerenderPostInputSchema.parse(input.data);
  return { ok: true };
});
const mockUpdateArtistProfile = vi.fn(async (input: { data: unknown }) => {
  updateArtistProfileInputSchema.parse(input.data);
  return { ok: true };
});
const mockApplyOptimalCadence = vi.fn(async (input: { data: unknown }) => {
  const parsed = applyOptimalCadenceInputSchema.parse(input.data);
  return { ok: true, cadenceDays: parsed.cadenceDays, cadenceTime: parsed.cadenceTime };
});
const mockCreateVisualizerPost = vi.fn(async (input: { data: unknown }) => {
  createVisualizerPostInputSchema.parse(input.data);
  return { postId: "vis-post-1", jobId: "job-vis-1", scheduledFor: new Date().toISOString() };
});
const mockAutoFillCampaignPosts = vi.fn(async (input: { data: unknown }) => {
  autoFillCampaignPostsInputSchema.parse(input.data);
  return { filledCount: 2, postIds: ["p-1", "p-2"], jobIds: ["j-1", "j-2"] };
});
const mockRenderCreatorVideo = vi.fn(async (input: { data: unknown }) => {
  renderCreatorVideoInputSchema.parse(input.data);
  return { ok: true, postId: "post-creator-1", jobId: "job-creator-1" };
});
const mockCreateHookVariantPack = vi.fn(async (input: { data: unknown }) => {
  createHookVariantPackInputSchema.parse(input.data);
  return {
    experimentId: "exp-ab-1",
    postIds: ["p-a", "p-b", "p-c"],
    jobIds: ["j-a", "j-b", "j-c"],
    variants: [],
    aiSource: "deterministic_fallback",
  };
});
const mockImportTrackLinks = vi.fn(async (input: { data: unknown }) => {
  const parsed = importTrackLinksInputSchema.parse(input.data);
  return {
    platform: "spotify" as const,
    canonicalUrl: parsed.url,
    title: "IMPORTED ANTHEM",
    artists: ["Lil SBD", "Guest Artist"],
    artworkUrl: "https://i.scdn.co/image/imported-art",
    streamingLinks: { spotify: parsed.url },
  };
});
const mockCreatePromoKit = vi.fn(async (input: { data: unknown }) => {
  const parsed = createPromoKitInputSchema.parse(input.data);
  return {
    ok: true,
    kit: {
      id: "kit-new-1",
      token: "tok-new-1",
      workspaceId: "ws-u-1",
      createdByUserId: "u-1",
      catalogItemId: parsed.catalogItemId,
      campaignId: parsed.campaignId ?? null,
      title: parsed.title ?? "Promo Kit",
      pressNote: parsed.pressNote ?? "",
      requireFeedbackForDownload: parsed.requireFeedbackForDownload ?? true,
      allowMasterDownload: parsed.allowMasterDownload ?? true,
      includeTeaserClips: parsed.includeTeaserClips ?? true,
      viewsCount: 0,
      downloadsCount: 0,
      expiresAt: new Date(Date.now() + 30 * 86_400_000),
      revokedAt: null,
      createdAt: new Date(),
    },
  };
});
const mockRevokePromoKit = vi.fn(async (input: { data: unknown }) => {
  revokePromoKitInputSchema.parse(input.data);
  return { ok: true };
});
const mockCreateReviewLink = vi.fn(async (input: { data: unknown }) => {
  const parsed = createReviewLinkInputSchema.parse(input.data);
  return {
    id: "rev-link-1",
    token: "review-tok-123",
    postId: parsed.postId,
    workspaceId: "ws-u-1",
    createdByUserId: "u-1",
    label: parsed.label ?? "Client / Label Review",
    allowApproval: parsed.allowApproval ?? true,
    expiresAt: new Date(Date.now() + 14 * 86_400_000),
    revokedAt: null,
    createdAt: NOW,
  };
});
const mockRevokeReviewLink = vi.fn(async (input: { data: unknown }) => {
  revokeReviewLinkInputSchema.parse(input.data);
  return { ok: true };
});
const mockApplyWeeklyAiSync = vi.fn(async (input: { data: unknown }) => {
  applyWeeklyAiSyncInputSchema.parse(input.data);
  return { digestId: "digest-1", experimentsQueued: 1, ideasLogged: 2 };
});
const mockCreateGrowthExperiment = vi.fn(async (input: { data: unknown }) => {
  createGrowthExperimentInputSchema.parse(input.data);
  return { id: "exp-1", status: "active" };
});
const mockUpdateGrowthExperimentStatus = vi.fn(async (input: { data: unknown }) => {
  updateGrowthExperimentStatusInputSchema.parse(input.data);
  return { id: "exp-1", status: "completed_winner" };
});
const mockUpdateFeatureIdeaStatus = vi.fn(async (input: { data: unknown }) => {
  updateFeatureIdeaStatusInputSchema.parse(input.data);
  return { id: "idea-1", status: "planned" };
});
const mockUpdateDirectorConfig = vi.fn(async (input: { data: unknown }) => {
  updateDirectorConfigInputSchema.parse(input.data);
  return { id: "cfg-1" };
});
const mockRecordManualPostMetrics = vi.fn(async (input: { data: unknown }) => {
  recordManualPostMetricsInputSchema.parse(input.data);
  return { id: "snap-1" };
});

vi.mock("#/lib/batch-upload-pipeline", async (importOriginal) => {
  const actual = await importOriginal<typeof import("#/lib/batch-upload-pipeline")>();
  return {
    ...actual,
    runPipelinedBatchUpload: (...args: unknown[]) => mockRunPipelinedBatchUpload(...args),
  };
});

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    to,
    className,
  }: {
    children?: React.ReactNode;
    to?: string;
    className?: string;
  }) => (
    <a href={typeof to === "string" ? to : "#"} className={className}>
      {children}
    </a>
  ),
}));

vi.mock("#/server/socials", () => ({
  analyzeAllCatalogTracksServerFn: vi.fn(),
  analyzeCatalogTrackServerFn: vi.fn(),
  applyWeeklyAiSyncServerFn: (input: { data: unknown }) => mockApplyWeeklyAiSync(input),
  approveAllReviewPostsServerFn: vi.fn(),
  approveReviewPostServerFn: (input: { data: unknown }) => mockApproveReviewPost(input),
  createAutoEditPostServerFn: (input: { data: unknown }) => mockCreateAutoEditPost(input),
  createAutopilotDraftServerFn: (input: { data: unknown }) => mockCreateAutopilotDraft(input),
  createContentPackServerFn: (input: { data: unknown }) => mockCreateContentPack(input),
  createGrowthExperimentServerFn: (input: { data: unknown }) => mockCreateGrowthExperiment(input),
  createHashtagPresetServerFn: vi.fn(),
  createReviewLinkServerFn: (input: { data: unknown }) => mockCreateReviewLink(input),
  deleteCampaignServerFn: vi.fn(),
  deleteCatalogItemServerFn: vi.fn(),
  deleteHashtagPresetServerFn: vi.fn(),
  deleteSocialPostServerFn: vi.fn(),
  deleteStoredMediaServerFn: (...args: unknown[]) => mockDeleteStoredMedia(...args),
  disconnectSocialAccountServerFn: vi.fn(),
  generatePromoStoryCardServerFn: (...args: unknown[]) => mockGeneratePromoStory(...args),
  generateReleaseCampaignServerFn: (...args: unknown[]) => mockGenerateRollout(...args),
  listStoredMediaServerFn: (...args: unknown[]) => mockListStoredMedia(...args),
  previewSyncRawClipsServerFn: (input: { data: unknown }) => mockPreviewSyncRawClips(input),
  publishPostNowServerFn: vi.fn(),
  publishPromoStoryToInstagramServerFn: vi.fn(),
  rebalanceAutopilotQueueServerFn: vi.fn(),
  recordManualPostMetricsServerFn: (input: { data: unknown }) => mockRecordManualPostMetrics(input),
  rerenderPostServerFn: (input: { data: unknown }) => mockRerenderPost(input),
  rerollPostCopyServerFn: vi.fn(),
  rerollPostEditServerFn: vi.fn(),
  retryFailedPublishServerFn: vi.fn(),
  revokeReviewLinkServerFn: (input: { data: unknown }) => mockRevokeReviewLink(input),
  runMediaCleanupNowServerFn: vi.fn(),
  runReadinessProbesServerFn: (...args: unknown[]) => mockRunReadinessProbes(...args),
  saveRawClipToVaultServerFn: vi.fn(),
  sendWeeklyDigestNowServerFn: vi.fn(),
  syncLilSbdCatalogServerFn: vi.fn().mockResolvedValue({ syncedCount: 0 }),
  syncWorkspaceAnalyticsServerFn: vi.fn().mockResolvedValue({ syncedCount: 0, checkedCount: 0, errors: [] }),
  testDiscordWebhookServerFn: vi.fn(),
  testSocialConnectionServerFn: vi.fn(),
  toggleCampaignChecklistItemServerFn: vi.fn(),
  updateArtistProfileServerFn: (input: { data: unknown }) => mockUpdateArtistProfile(input),
  applyOptimalCadenceServerFn: (input: { data: unknown }) => mockApplyOptimalCadence(input),
  createVisualizerPostServerFn: (input: { data: unknown }) => mockCreateVisualizerPost(input),
  autoFillCampaignPostsServerFn: (input: { data: unknown }) => mockAutoFillCampaignPosts(input),
  renderCreatorVideoServerFn: (input: { data: unknown }) => mockRenderCreatorVideo(input),
  createHookVariantPackServerFn: (input: { data: unknown }) => mockCreateHookVariantPack(input),
  importTrackLinksServerFn: (input: { data: unknown }) => mockImportTrackLinks(input),
  createPromoKitServerFn: (input: { data: unknown }) => mockCreatePromoKit(input),
  revokePromoKitServerFn: (input: { data: unknown }) => mockRevokePromoKit(input),
  updateCampaignDetailsServerFn: vi.fn(),
  updateCampaignStatusServerFn: vi.fn(),
  updateDirectorConfigServerFn: (input: { data: unknown }) => mockUpdateDirectorConfig(input),
  updateFeatureIdeaStatusServerFn: (input: { data: unknown }) => mockUpdateFeatureIdeaStatus(input),
  updateGrowthExperimentStatusServerFn: (input: { data: unknown }) =>
    mockUpdateGrowthExperimentStatus(input),
  updateHashtagPresetServerFn: vi.fn(),
  updateReviewPostServerFn: (input: { data: unknown }) => mockUpdateReviewPost(input),
  updateTrackAudioMetadataServerFn: vi.fn(),
  updateTrackReleaseMetaServerFn: vi.fn(),
  upsertCatalogItemServerFn: vi.fn(),
  upsertSocialConnectionServerFn: vi.fn(),
}));

import { AnalyticsGrowthTab } from "./analytics-growth-tab";
import type { WorkspaceAnalyticsSummary } from "#/server/analytics.server";
import { StudioEventsProvider } from "#/lib/use-studio-events";

import { AutopilotQueueTab } from "./autopilot-queue-tab";
import { CreateReviewTab } from "./create-review-tab";
import { ReleasesTab } from "./releases-tab";
import { SafeZoneOverlay, WaveformTrimScrubber } from "./review-visual-tools";
import { StudioSelect } from "./studio-ui";
import { TracksSettingsTab } from "./tracks-settings-tab";

const NOW = new Date("2026-12-08T12:00:00.000Z");

const MOCK_PROFILE: ArtistProfileRecord = {
  id: "prof-1",
  userId: "u-1",
  workspaceId: "ws-u-1",
  stageName: "LIL SBD",
  genre: "Uptempo Hardcore",
  tagline: "Zaag kicks with a real musical backbone.",
  brandVoice: "",
  defaultContentMode: "music",
  onboardingCompletedAt: NOW,
  primaryLanguage: "en",
  defaultBioLink: "https://lilsbd.com",
  weeklyPostTarget: 4,
  targetPlatforms: ["instagram_reels", "tiktok", "youtube_shorts"],
  timezone: "Europe/Paris",
  cadenceDays: [1, 3, 5, 0],
  cadenceTime: "18:00",
  avoidConsecutiveTrack: true,
  smartSlotsEnabled: false,
  autoReplenishEnabled: false,
  autoReplenishMinRunwayDays: 5,
  autoReplenishMode: "review_inbox",
  lastAnalyticsSyncAt: null,
  fullAutopilot: false,
  alwaysPreviewSync: false,
  defaultEditPreset: "punchy",
  defaultColorGrade: "clean_natural",
  burnHookOverlay: false,
  autoFirstComment: true,
  audioHeadroomDb: -1.5,
  rawRetentionDays: 7,
  renderedRetentionDays: 90,
  storageCapGb: 8,
  geminiModel: "",
  discordWebhookUrl: "",
  copyTemplates: {},
  createdAt: NOW,
  updatedAt: NOW,
};

const MOCK_CATALOG: ArtistCatalogItemRecord[] = [
  {
    id: "track-1",
    userId: "u-1",
    workspaceId: "ws-u-1",
    type: "track",
    slug: "phonkyzaag",
    title: "PHONKYZAAG",
    albumOrChapter: "Single",
    releaseDate: new Date("2026-10-09T00:00:00.000Z"),
    artworkUrl: "/covers/PHONKYZAAG.png",
    audioPreviewUrl: "/songs/phonkyzaag.mp3",
    masterAudioPath: "/songs/phonkyzaag.wav",
    audioAnalysis: null,
    bpm: 200,
    keySignature: "F Minor",
    genreTag: "Uptempo Hardcore",
    description: null,
    artists: ["LIL SBD"],
    collaboratorHandles: [],
    isFreeDownload: false,
    streamingLinks: { spotify: "https://open.spotify.com/track/46TYLhbHCAiWFEO9yv6ijK" },
    hookTimestamps: [],
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: "track-2",
    userId: "u-1",
    workspaceId: "ws-u-1",
    type: "track",
    slug: "party-started",
    title: "PARTY STARTED",
    albumOrChapter: "Single",
    releaseDate: new Date("2026-09-04T00:00:00.000Z"),
    artworkUrl: "/covers/PARTY-STARTED.png",
    audioPreviewUrl: "/songs/party-started.mp3",
    masterAudioPath: "/songs/party-started.wav",
    audioAnalysis: null,
    bpm: 205,
    keySignature: "F Minor",
    genreTag: "Uptempo Hardcore",
    description: null,
    artists: ["Infliction", "Chapter V", "LIL SBD"],
    collaboratorHandles: ["@infliction_nl"],
    isFreeDownload: true,
    streamingLinks: { soundcloud: "https://soundcloud.com/lil_sbd/infliction-party-started-lil" },
    hookTimestamps: [],
    createdAt: NOW,
    updatedAt: NOW,
  },
];

const MOCK_CAMPAIGNS: ReleaseCampaignRecord[] = [];

describe("Admin Socials Studio React UI Tests (jsdom)", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("renders StudioSelect with native <option> children and fires onChange", () => {
    const onChange = vi.fn();
    render(
      <StudioSelect aria-label="Track picker" value="a" onChange={(e) => onChange(e.target.value)}>
        <option value="a">Track A</option>
        <option value="b">Track B</option>
      </StudioSelect>,
    );

    const select = screen.getByLabelText("Track picker") as HTMLSelectElement;
    expect(select.options.length).toBe(2);
    expect(select.value).toBe("a");

    fireEvent.change(select, { target: { value: "b" } });
    expect(onChange).toHaveBeenCalledWith("b");
  });

  it("renders ReleasesTab sub-tabs with populated Story Studio selects, Smart Links directory, and Rollout dialog", async () => {
    render(
      <ReleasesTab
        profile={MOCK_PROFILE}
        catalog={MOCK_CATALOG}
        campaigns={MOCK_CAMPAIGNS}
        posts={[]}
        connections={[]}
        onRefresh={async () => {}}
      />,
    );

    // Switch to Promo Stories sub-tab and verify all selects have real <option> items
    fireEvent.click(screen.getByRole("tab", { name: /Promo Stories/i }));
    const trackSelect = screen.getByLabelText("Track") as HTMLSelectElement;
    const badgeSelect = screen.getByLabelText("Release Badge") as HTMLSelectElement;
    const styleSelect = screen.getByLabelText("Visual Style") as HTMLSelectElement;

    expect(trackSelect.options.length).toBe(2);
    expect(trackSelect.options[0]?.textContent).toContain("PHONKYZAAG");
    expect(trackSelect.options[1]?.textContent).toContain("PARTY STARTED");

    expect(badgeSelect.options.length).toBeGreaterThanOrEqual(6);
    expect(styleSelect.options.length).toBe(3);

    // Changing selects updates state without throwing
    fireEvent.change(trackSelect, { target: { value: "track-2" } });
    expect(trackSelect.value).toBe("track-2");

    fireEvent.change(badgeSelect, { target: { value: "FREE DL" } });
    expect(badgeSelect.value).toBe("FREE DL");

    fireEvent.change(styleSelect, { target: { value: "raw_violet" } });
    expect(styleSelect.value).toBe("raw_violet");

    // Switch to Smart Links & Collabs sub-tab and verify directory details
    fireEvent.click(screen.getByRole("tab", { name: /Smart Links & Collabs/i }));
    expect(screen.getByText("PHONKYZAAG")).toBeTruthy();
    expect(screen.getByText("PARTY STARTED")).toBeTruthy();
    expect(screen.getByText("@infliction_nl")).toBeTruthy();
    expect(screen.getByText("Free Bootleg / Tool")).toBeTruthy();

    // Switch to Tracks & Audio Brain sub-tab and verify catalog renders inside Music & Releases
    fireEvent.click(screen.getByRole("tab", { name: /Tracks & Audio Brain/i }));
    expect(screen.getByText("Tracks & Audio Brain (2)")).toBeTruthy();

    // Open New Release Rollout dialog and verify its track select is also populated
    fireEvent.click(screen.getByRole("button", { name: /New Release Rollout/i }));
    await waitFor(() => {
      expect(screen.getByText("Plan Release Rollout")).toBeTruthy();
    });
    const dialogSelects = document.querySelectorAll("[role='dialog'] select");
    expect(dialogSelects.length).toBe(1);
    expect((dialogSelects[0] as HTMLSelectElement).options.length).toBe(3); // standalone + 2 tracks
  });

  it("guards Promo Story publishing when Track changes after generating a Story preview", async () => {
    mockGeneratePromoStory.mockResolvedValue({
      asset: {
        id: "story-1",
        url: "/stories/phonkyzaag.png",
        storageKey: "stories/phonkyzaag.png",
        badgeText: "OUT NOW",
        themeVariant: "dark_purple",
        createdAt: NOW.toISOString(),
      },
    });

    render(
      <ReleasesTab
        profile={MOCK_PROFILE}
        catalog={MOCK_CATALOG}
        campaigns={MOCK_CAMPAIGNS}
        posts={[]}
        connections={[
          {
            id: "conn-ig",
            platform: "instagram_reels",
            accountName: "@lilsbd",
            externalAccountId: "ig-1",
            hasRefreshToken: true,
            tokenExpiresAt: null,
            tokenHealth: "healthy",
            daysUntilExpiry: null,
            metadata: {},
            updatedAt: NOW,
          },
        ]}
        activeSection="stories"
        onRefresh={async () => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Generate 9:16 Story Card/i }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Publish IG Story Now/i })).toBeTruthy();
    });
    expect(
      (screen.getByRole("button", { name: /Publish IG Story Now/i }) as HTMLButtonElement).disabled,
    ).toBe(false);

    // Switching Track makes the preview stale and disables publishing until regenerated
    fireEvent.change(screen.getByLabelText("Track"), { target: { value: "track-2" } });
    expect(screen.getByText(/Preview is for/i)).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: /Publish IG Story Now/i }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole("button", { name: /Schedule Story/i }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("renders TracksSettingsTab System tab with honest Untested states, Setup Reminders, and live probe updates", async () => {
    mockRunReadinessProbes.mockResolvedValue({
      ok: false,
      checkedAt: NOW.toISOString(),
      results: [
        {
          id: "database",
          label: "Database (Local PGlite)",
          status: "verified",
          summary: "Local PGlite responded and core studio tables are healthy.",
          latencyMs: 4,
          checkedAt: NOW.toISOString(),
        },
        {
          id: "media_storage",
          label: "Media Storage (Local NVMe)",
          status: "verified",
          summary: "Write, read-back, and delete round-trip succeeded on Local NVMe.",
          latencyMs: 9,
          checkedAt: NOW.toISOString(),
        },
        {
          id: "gemini_ai",
          label: "AI Director (gemini-2.5-flash)",
          status: "failed",
          summary: 'Gemini API rejected the key or model "gemini-2.5-flash".',
          actionHint: "Verify GEMINI_API_KEY in your server environment.",
          latencyMs: 120,
          checkedAt: NOW.toISOString(),
        },
      ],
    });

    const onChangeSection = vi.fn();
    render(
      <TracksSettingsTab
        profile={MOCK_PROFILE}
        catalog={MOCK_CATALOG}
        hashtagPresets={[]}
        connections={[]}
        oauthEnvConfigured={{ instagram_reels: false, tiktok: false, youtube_shorts: false }}
        storageStats={{
          storageMode: "local_nvme",
          dataDir: ".data",
          totalBytes: 1024 * 1024 * 12,
          byNamespace: {
            raw: { files: 1, bytes: 4_000_000 },
            vault: { files: 2, bytes: 5_000_000 },
            rendered: { files: 1, bytes: 2_000_000 },
            masters: { files: 1, bytes: 1_000_000 },
            thumbs: { files: 3, bytes: 100_000 },
            stories: { files: 1, bytes: 200_000 },
          },
        }}
        diagnostics={{
          ffmpegAvailable: true,
          publicHttpsReady: false,
          publicBaseUrl: "http://localhost:3000",
          storageMode: "local_nvme",
          geminiConfigured: true,
          geminiModel: "gemini-2.5-flash",
          cronSecretConfigured: false,
          discordWebhookConfigured: false,
        }}
        setupReminders={[
          {
            id: "rem-analyze-tracks",
            severity: "action",
            title: "2 tracks not analyzed yet",
            detail: "Run Audio Brain v2 so beat-sync knows every drop.",
            targetTab: "settings",
            targetSection: "catalog",
            ctaLabel: "Analyze Catalog",
          },
        ]}
        activeSection="system"
        onChangeSection={onChangeSection}
        onRefresh={async () => {}}
      />,
    );

    // Before probing, Storage & Gemini must honestly say "Configured (Untested)" instead of falsely saying "Ready"
    expect(screen.getAllByText("Configured (Untested)").length).toBeGreaterThanOrEqual(3);
    expect(screen.getByText("B-Roll Vault")).toBeTruthy();
    expect(screen.getByText("Promo Stories")).toBeTruthy();
    expect(screen.getByText("2 tracks not analyzed yet")).toBeTruthy();

    // Clicking a reminder CTA navigates to the right Settings section
    fireEvent.click(screen.getByRole("button", { name: "Analyze Catalog" }));
    expect(onChangeSection).toHaveBeenCalledWith("catalog");

    // Clicking "Run Live Health Check" invokes server probe and displays Verified + Failed badges with fix hint
    fireEvent.click(screen.getByRole("button", { name: /Run Live Health Check/i }));
    await waitFor(() => {
      expect(mockRunReadinessProbes).toHaveBeenCalledTimes(1);
      expect(screen.getByText("Verified · 9ms")).toBeTruthy();
      expect(screen.getByText("Failed")).toBeTruthy();
      expect(screen.getByText(/Fix: Verify GEMINI_API_KEY/)).toBeTruthy();
    });
  });

  it("lets users inspect stored media files, filter by category or unused status, and delete files individually", async () => {
    mockListStoredMedia.mockResolvedValue({
      items: [
        {
          key: "raw/1765123456789-ab12cd-wrong-video.mp4",
          namespace: "raw",
          fileName: "1765123456789-ab12cd-wrong-video.mp4",
          displayName: "wrong-video.mp4",
          sizeBytes: 12 * 1024 * 1024,
          lastModifiedAt: NOW.toISOString(),
          contentType: "video/mp4",
          mediaKind: "video",
          publicUrl: "/api/socials/media/raw/1765123456789-ab12cd-wrong-video.mp4",
          thumbnailUrl: null,
          references: [],
          isOrphaned: true,
        },
        {
          key: "rendered/1765123456790-ef34gh-phonky-drop.mp4",
          namespace: "rendered",
          fileName: "1765123456790-ef34gh-phonky-drop.mp4",
          displayName: "phonky-drop.mp4",
          sizeBytes: 8 * 1024 * 1024,
          lastModifiedAt: new Date(NOW.getTime() - 3600_000).toISOString(),
          contentType: "video/mp4",
          mediaKind: "video",
          publicUrl: "/api/socials/media/rendered/1765123456790-ef34gh-phonky-drop.mp4",
          thumbnailUrl: "/api/socials/media/thumbs/phonky-drop.jpg",
          references: [
            {
              kind: "post_video",
              entityId: "post-1",
              label: "PHONKYZAAG Drop",
              detail: "Post Video · Ready / Scheduled",
            },
          ],
          isOrphaned: false,
        },
      ],
      stats: {
        storageMode: "local_nvme",
        dataDir: ".data",
        totalBytes: 20 * 1024 * 1024,
        byNamespace: {
          raw: { files: 1, bytes: 12 * 1024 * 1024 },
          vault: { files: 0, bytes: 0 },
          rendered: { files: 1, bytes: 8 * 1024 * 1024 },
          masters: { files: 0, bytes: 0 },
          thumbs: { files: 0, bytes: 0 },
          stories: { files: 0, bytes: 0 },
          socials: { files: 0, bytes: 0 },
        },
      },
      orphanedCount: 1,
      orphanedBytes: 12 * 1024 * 1024,
    });

    mockDeleteStoredMedia.mockResolvedValue({
      ok: true,
      deletedKeys: ["raw/1765123456789-ab12cd-wrong-video.mp4"],
      bytesFreed: 12 * 1024 * 1024,
      unlinkedCount: 0,
      stats: {
        storageMode: "local_nvme",
        dataDir: ".data",
        totalBytes: 8 * 1024 * 1024,
        byNamespace: {
          raw: { files: 0, bytes: 0 },
          vault: { files: 0, bytes: 0 },
          rendered: { files: 1, bytes: 8 * 1024 * 1024 },
          masters: { files: 0, bytes: 0 },
          thumbs: { files: 0, bytes: 0 },
          stories: { files: 0, bytes: 0 },
          socials: { files: 0, bytes: 0 },
        },
      },
    });

    const onRefresh = vi.fn().mockResolvedValue(undefined);
    render(
      <TracksSettingsTab
        profile={MOCK_PROFILE}
        catalog={MOCK_CATALOG}
        hashtagPresets={[]}
        connections={[]}
        oauthEnvConfigured={{ instagram_reels: false, tiktok: false, youtube_shorts: false }}
        storageStats={{
          storageMode: "local_nvme",
          dataDir: ".data",
          totalBytes: 20 * 1024 * 1024,
          byNamespace: {
            raw: { files: 1, bytes: 12 * 1024 * 1024 },
            vault: { files: 0, bytes: 0 },
            rendered: { files: 1, bytes: 8 * 1024 * 1024 },
            masters: { files: 0, bytes: 0 },
            thumbs: { files: 0, bytes: 0 },
            stories: { files: 0, bytes: 0 },
          },
        }}
        activeSection="system"
        onRefresh={onRefresh}
      />,
    );

    // Wait for stored files inventory to appear
    await waitFor(() => {
      expect(screen.getByText("wrong-video.mp4")).toBeTruthy();
      expect(screen.getByText("phonky-drop.mp4")).toBeTruthy();
    });
    expect(screen.getByText("Unused")).toBeTruthy();
    expect(screen.getByText(/Post Video · Ready \/ Scheduled: PHONKYZAAG Drop/)).toBeTruthy();

    // Filter to Unused files only -> hides linked render
    fireEvent.click(screen.getByRole("button", { name: "Unused (1)" }));
    expect(screen.getByText("wrong-video.mp4")).toBeTruthy();
    expect(screen.queryByText("phonky-drop.mp4")).toBeNull();

    // Delete the wrong video individually even though it was uploaded today
    fireEvent.click(screen.getByRole("button", { name: "Delete wrong-video.mp4" }));
    await waitFor(() => {
      expect(screen.getByText('Delete "wrong-video.mp4"?')).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "Delete Permanently" }));

    await waitFor(() => {
      expect(mockDeleteStoredMedia).toHaveBeenCalledWith({
        data: { storageKeys: ["raw/1765123456789-ab12cd-wrong-video.mp4"] },
      });
      expect(onRefresh).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByText("wrong-video.mp4")).toBeNull();
  });

  it("renders SafeZoneOverlay platform guides and WaveformTrimScrubber drop markers", () => {
    const { rerender } = render(<SafeZoneOverlay mode="instagram_reels" />);
    expect(screen.getByText("1:1 Grid Crop")).toBeTruthy();
    expect(screen.getByText("IG Reels Top UI")).toBeTruthy();

    rerender(<SafeZoneOverlay mode="tiktok" />);
    expect(screen.getByText("TikTok Top UI")).toBeTruthy();

    rerender(<SafeZoneOverlay mode="youtube_shorts" />);
    expect(screen.getByText("YT Shorts Top UI")).toBeTruthy();

    const onSnapDrop = vi.fn();
    const onChangeOffset = vi.fn();
    render(
      <WaveformTrimScrubber
        analysis={{
          version: 2,
          durationSec: 120,
          sampleRate: 22050,
          bpm: 200,
          beatConfidence: 0.9,
          firstBeatSec: 0,
          beatsSec: [],
          barsSec: [],
          drops: [
            {
              id: "d1",
              kind: "drop",
              label: "Main Zaag Drop",
              startSec: 38,
              endSec: 56,
              dropImpactSec: 42,
              peakEnergy: 1,
            },
          ],
          energyEnvelope: [0.2, 0.4, 0.9, 1.0, 0.8],
          envelopeStepSec: 24,
          analyzedAt: NOW.toISOString(),
        }}
        startSec={38}
        durationSec={18}
        offsetSec={38}
        onChangeStartSec={() => {}}
        onChangeDurationSec={() => {}}
        onChangeOffsetSec={onChangeOffset}
        onSnapDrop={onSnapDrop}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "+100ms" }));
    expect(onChangeOffset).toHaveBeenCalledWith(38.1);

    fireEvent.click(screen.getByTitle(/Snap to Main Zaag Drop/i));
    expect(onSnapDrop).toHaveBeenCalledWith(38.5);
  });

  it("auto-enables newly connected TikTok & YouTube Shorts even when legacy localStorage only had Instagram selected", async () => {
    window.localStorage.setItem(
      "lil-sbd:studio-drop-prefs:v1",
      JSON.stringify({ selectedPlatforms: ["instagram_reels"] }),
    );

    render(
      <CreateReviewTab
        profile={MOCK_PROFILE}
        catalog={MOCK_CATALOG}
        posts={[]}
        rawClips={[]}
        brollClips={[]}
        nextAvailableSlot={NOW.toISOString()}
        connections={[
          {
            id: "c-ig",
            platform: "instagram_reels",
            accountName: "@lilsbd",
            externalAccountId: "ig-1",
            hasRefreshToken: true,
            tokenExpiresAt: null,
            tokenHealth: "healthy",
            daysUntilExpiry: null,
            metadata: {},
            updatedAt: NOW,
          },
          {
            id: "c-tt",
            platform: "tiktok",
            accountName: "@lilsbd",
            externalAccountId: "tt-1",
            hasRefreshToken: true,
            tokenExpiresAt: null,
            tokenHealth: "healthy",
            daysUntilExpiry: null,
            metadata: { tiktokPostMode: "inbox" },
            updatedAt: NOW,
          },
          {
            id: "c-yt",
            platform: "youtube_shorts",
            accountName: "LIL SBD",
            externalAccountId: "yt-1",
            hasRefreshToken: true,
            tokenExpiresAt: null,
            tokenHealth: "healthy",
            daysUntilExpiry: null,
            metadata: { youtubePrivacy: "public" },
            updatedAt: NOW,
          },
        ]}
        hashtagPresets={[]}
        recentJobs={[]}
        geminiStatus={{ configured: true, model: "gemini-2.5-flash" }}
        onRefresh={async () => {}}
        onNavigateTab={() => {}}
      />,
    );

    // Open Upload Options popover to inspect selected Target Channels
    fireEvent.click(screen.getByRole("button", { name: /Upload options/i }));

    await waitFor(() => {
      const igBtn = screen.getByRole("button", { name: /^IG Reel$/i });
      const ttBtn = screen.getByRole("button", { name: /^TikTok$/i });
      const ytBtn = screen.getByRole("button", { name: /^YT Short$/i });
      expect(igBtn.getAttribute("aria-pressed")).toBe("true");
      expect(ttBtn.getAttribute("aria-pressed")).toBe("true");
      expect(ytBtn.getAttribute("aria-pressed")).toBe("true");
    });

    window.localStorage.removeItem("lil-sbd:studio-drop-prefs:v1");
  });

  it("places immediately-published posts on their postedAt date on the calendar instead of a stale future scheduledFor slot", () => {
    const today = new Date();
    const todayMidday = new Date(
      Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate(), 12, 0, 0),
    );
    const futureDay = new Date(todayMidday.getTime() + 3 * 86_400_000);
    // Keep both dates inside the current displayed month (if near end of month, pick 3 days ago as postedAt and today as scheduledFor)
    const inSameMonth = futureDay.getUTCMonth() === todayMidday.getUTCMonth();
    const postedDate = inSameMonth
      ? todayMidday
      : new Date(todayMidday.getTime() - 3 * 86_400_000);
    const staleScheduledDate = inSameMonth ? futureDay : todayMidday;

    const postedPost: SocialPostRecord = {
      id: "post-pub-now",
      userId: "u1",
      workspaceId: "ws-u1",
      contentMode: "music",
      campaignId: null,
      catalogItemId: "track-1",
      templateId: null,
      title: "Live Immediately Clip",
      status: "posted",
      reviewStatus: "published",
      editMode: "multi_take",
      platforms: ["instagram_reels", "tiktok", "youtube_shorts"],
      pillar: "drop_showcase",
      scheduledFor: staleScheduledDate,
      postedAt: postedDate,
      sortOrder: 0,
      videoUrl: "/api/socials/media/rendered/live.mp4",
      videoFileName: "live.mp4",
      videoSizeBytes: 5_000_000,
      thumbnailUrl: null,
      autoPublish: false,
      platformDeliveries: {
        instagram_reels: { status: "published", updatedAt: postedDate.toISOString() },
        tiktok: { status: "inbox_ready", updatedAt: postedDate.toISOString() },
        youtube_shorts: { status: "published", updatedAt: postedDate.toISOString() },
      },
      editRecipe: null,
      onScreenHookEn: "",
      onScreenHookFr: "",
      hookVariantsEn: {},
      hookVariantsFr: {},
      shotList: [],
      audioTimestamp: null,
      captionEn: "Live now",
      captionFr: "Live now",
      ctaEn: "",
      ctaFr: "",
      hashtags: [],
      platformCopy: {},
      autoFirstComment: true,
      firstCommentText: "",
      preFlightChecklist: {
        highResExport: true,
        coverFrameSelected: true,
        audioSynced: true,
        linkInBioUpdated: true,
      },
      publishedUrl: "https://www.instagram.com/reel/live/",
      views: 0,
      likes: 0,
      saves: 0,
      shares: 0,
      comments: 0,
      performanceRating: null,
      retrospectiveNotes: null,
      rawCleanedAt: null,
      createdAt: postedDate,
      updatedAt: postedDate,
    };

    render(
      <AutopilotQueueTab
        profile={MOCK_PROFILE}
        posts={[postedPost]}
        catalog={MOCK_CATALOG}
        connections={[]}
        recentJobs={[]}
        onRefresh={async () => {}}
        onNavigateTab={() => {}}
      />,
    );

    const postedDayLabel = new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      month: "long",
      day: "numeric",
    }).format(postedDate);
    const staleDayLabel = new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      month: "long",
      day: "numeric",
    }).format(staleScheduledDate);

    // Calendar cell for postedAt has 1 post; stale future scheduledFor cell has 0 posts
    expect(
      screen.getByRole("button", { name: new RegExp(`${postedDayLabel} — 1 post`, "i") }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: new RegExp(`${staleDayLabel} — 1 post`, "i") }),
    ).toBeNull();
  });

  it("renders UploadPipelinePanel with independent per-clip rows, telemetry, and per-clip Skip/Cancel/Retry actions", () => {
    const controller: BatchUploadController = {
      skipDeviceOptimization: vi.fn(),
      cancel: vi.fn(),
      skipItem: vi.fn(),
      cancelItem: vi.fn(),
      retryItem: vi.fn(async () => {}),
    };

    const snapshot: BatchUploadSnapshot = {
      overallPct: 68,
      aggregateSpeedBps: 42 * 1024 * 1024,
      etaSec: 4,
      totalOriginalBytes: 220 * 1024 * 1024,
      totalUploadBytes: 90 * 1024 * 1024,
      totalUploadedBytes: 60 * 1024 * 1024,
      completedCount: 1,
      failedCount: 1,
      activeCount: 2,
      totalCount: 4,
      allDone: false,
      items: [
        {
          id: "item-1",
          index: 0,
          file: new File([new Uint8Array(1024)], "angle-1-4k.mov", { type: "video/quicktime" }),
          fileName: "angle-1-4k.mov",
          originalSizeBytes: 120 * 1024 * 1024,
          uploadSizeBytes: 18 * 1024 * 1024,
          uploadedBytes: 18 * 1024 * 1024,
          stage: "ready",
          stagePct: 100,
          speedBps: 0,
          canSkip: false,
          normalizingInBackground: true,
          syncSummary: "Synced 94%",
          error: null,
        },
        {
          id: "item-2",
          index: 1,
          file: new File([new Uint8Array(1024)], "angle-2-raw.mp4", { type: "video/mp4" }),
          fileName: "angle-2-raw.mp4",
          originalSizeBytes: 50 * 1024 * 1024,
          uploadSizeBytes: 50 * 1024 * 1024,
          uploadedBytes: 32 * 1024 * 1024,
          stage: "uploading",
          stagePct: 64,
          speedBps: 28 * 1024 * 1024,
          canSkip: false,
          normalizingInBackground: false,
          syncSummary: null,
          error: null,
        },
        {
          id: "item-3",
          index: 2,
          file: new File([new Uint8Array(1024)], "angle-3-gpu.mov", { type: "video/quicktime" }),
          fileName: "angle-3-gpu.mov",
          originalSizeBytes: 40 * 1024 * 1024,
          uploadSizeBytes: 40 * 1024 * 1024,
          uploadedBytes: 0,
          stage: "optimizing_device",
          stagePct: 42,
          monotonicPct: 16,
          willOptimizeOnDevice: true,
          hasAudioSync: true,
          phaseDetail: "Hardware GPU active",
          speedBps: 0,
          canSkip: true,
          normalizingInBackground: false,
          syncSummary: null,
          error: null,
        },
        {
          id: "item-4",
          index: 3,
          file: new File([new Uint8Array(1024)], "angle-4-bad.mp4", { type: "video/mp4" }),
          fileName: "angle-4-bad.mp4",
          originalSizeBytes: 10 * 1024 * 1024,
          uploadSizeBytes: 10 * 1024 * 1024,
          uploadedBytes: 0,
          stage: "error",
          stagePct: 0,
          speedBps: 0,
          canSkip: false,
          normalizingInBackground: false,
          syncSummary: null,
          error: "Network dropped",
        },
      ],
    };

    render(<UploadPipelinePanel snapshot={snapshot} controller={controller} />);

    expect(screen.getByText("Uploading 4 clips")).toBeTruthy();
    expect(screen.getByText("68%")).toBeTruthy();
    expect(screen.getByText("42.0 MB/s")).toBeTruthy();
    expect(screen.getByText("~4s left")).toBeTruthy();

    expect(screen.getByText("angle-1-4k.mov")).toBeTruthy();
    expect(screen.getByText("Synced 94%")).toBeTruthy();
    expect(screen.getByText("Refining in background")).toBeTruthy();
    expect(screen.getByText("angle-2-raw.mp4")).toBeTruthy();
    expect(screen.getByText("Uploading · 64%")).toBeTruthy();
    expect(screen.getByText("angle-3-gpu.mov")).toBeTruthy();
    expect(screen.getByText("GPU Optimize · 42%")).toBeTruthy();
    expect(screen.getByText("Compress")).toBeTruthy();
    expect(screen.getByText(/Hardware GPU active/)).toBeTruthy();
    expect(screen.getByText("angle-4-bad.mp4")).toBeTruthy();
    expect(screen.getByText("Network dropped")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /^Skip$/i }));
    expect(controller.skipItem).toHaveBeenCalledWith("item-3");

    fireEvent.click(screen.getByRole("button", { name: /^Retry$/i }));
    expect(controller.retryItem).toHaveBeenCalledWith("item-4");

    fireEvent.click(screen.getByRole("button", { name: "Cancel angle-2-raw.mp4" }));
    expect(controller.cancelItem).toHaveBeenCalledWith("item-2");
  });

  it("submits 3 videos for a Content Pack when clip #3 has a negative detectedOffsetSec and passes real Zod schema validation", async () => {
    const mockAnalysis = {
      version: 3,
      durationSec: 120,
      sampleRate: 11025,
      bpm: 200,
      beatConfidence: 0.95,
      firstBeatSec: 0,
      beatsSec: [],
      barsSec: [],
      drops: [
        {
          id: "d1",
          kind: "drop" as const,
          label: "1st Drop",
          startSec: 2,
          endSec: 22,
          dropImpactSec: 4.5,
          peakEnergy: 1.0,
        },
      ],
      energyEnvelope: [0.3, 0.8, 1.0, 0.7],
      envelopeStepSec: 30,
      analyzedAt: NOW.toISOString(),
    };

    mockRunPipelinedBatchUpload.mockResolvedValueOnce({
      cancelled: false,
      outcomes: [
        {
          index: 0,
          ok: true,
          originalName: "take-1.mp4",
          result: {
            storageKey: "raw/take-1.mp4",
            fileName: "take-1.mp4",
            sizeBytes: 1_200_000,
            durationSec: 20,
            width: 1080,
            height: 1920,
            fps: 30,
            sync: {
              offsetSec: 1.5,
              confidence: 0.92,
              method: "acoustic_xcorr",
              audioRmsDb: -18,
              needsManualSync: false,
            },
            trackAnalysis: mockAnalysis,
          },
        },
        {
          index: 1,
          ok: true,
          originalName: "take-2.mp4",
          result: {
            storageKey: "raw/take-2.mp4",
            fileName: "take-2.mp4",
            sizeBytes: 1_300_000,
            durationSec: 20,
            width: 1080,
            height: 1920,
            fps: 30,
            sync: {
              offsetSec: 0.0,
              confidence: 0.9,
              method: "acoustic_xcorr",
              audioRmsDb: -19,
              needsManualSync: false,
            },
            trackAnalysis: mockAnalysis,
          },
        },
        {
          index: 2,
          ok: true,
          originalName: "take-3-preroll.mp4",
          result: {
            storageKey: "raw/take-3-preroll.mp4",
            fileName: "take-3-preroll.mp4",
            sizeBytes: 1_500_000,
            durationSec: 22,
            width: 1080,
            height: 1920,
            fps: 30,
            sync: {
              offsetSec: -2.15,
              confidence: 0.94,
              method: "acoustic_xcorr",
              audioRmsDb: -17,
              needsManualSync: false,
            },
            trackAnalysis: mockAnalysis,
          },
        },
      ],
    });

    const onRefresh = vi.fn(async () => {});
    const { container } = render(
      <CreateReviewTab
        profile={MOCK_PROFILE}
        catalog={MOCK_CATALOG}
        posts={[]}
        rawClips={[]}
        brollClips={[]}
        nextAvailableSlot={NOW.toISOString()}
        connections={[]}
        hashtagPresets={[]}
        recentJobs={[]}
        geminiStatus={{ configured: true, model: "gemini-2.5-flash" }}
        onRefresh={onRefresh}
        onNavigateTab={() => {}}
      />,
    );

    // Ensure Content Pack mode is active
    fireEvent.click(screen.getByRole("button", { name: /Content Pack/i }));

    // Upload 3 video files via hidden file input
    const fileInput = container.querySelector('input[type="file"][multiple]') as HTMLInputElement;
    expect(fileInput).toBeTruthy();

    const files = [
      new File([new Uint8Array(64)], "take-1.mp4", { type: "video/mp4" }),
      new File([new Uint8Array(64)], "take-2.mp4", { type: "video/mp4" }),
      new File([new Uint8Array(64)], "take-3-preroll.mp4", { type: "video/mp4" }),
    ];
    fireEvent.change(fileInput, { target: { files } });

    await waitFor(() => {
      expect(mockCreateContentPack).toHaveBeenCalledTimes(1);
    });

    const submitted = mockCreateContentPack.mock.calls[0]![0] as {
      data: { rawClips: Array<{ detectedOffsetSec?: number | null }> };
    };
    expect(submitted.data.rawClips).toHaveLength(3);
    expect(submitted.data.rawClips[2]?.detectedOffsetSec).toBe(-2.15);
    expect(onRefresh).toHaveBeenCalled();
  });

  it("preserves negative per-angle sync offsets during Quick Tweak re-render and passes real rerenderPostInputSchema", async () => {
    const multiTakePost: SocialPostRecord = {
      id: "post-neg-rerender",
      userId: "u-1",
      workspaceId: "ws-u-1",
      contentMode: "music",
      campaignId: null,
      catalogItemId: "track-1",
      templateId: null,
      title: "PHONKYZAAG — 1st Drop",
      status: "ready",
      reviewStatus: "needs_review",
      editMode: "multi_take",
      platforms: ["instagram_reels", "tiktok", "youtube_shorts"],
      pillar: "drop_showcase",
      scheduledFor: NOW,
      postedAt: null,
      sortOrder: 0,
      videoUrl: "/api/socials/media/rendered/test-pack.mp4",
      videoFileName: "test-pack.mp4",
      videoSizeBytes: 3_000_000,
      thumbnailUrl: null,
      autoPublish: false,
      platformDeliveries: {},
      editRecipe: {
        mode: "multi_take",
        preset: "punchy",
        colorGrade: "clean_natural",
        masterStartSec: 2,
        masterEndSec: 18,
        audioHeadroomDb: -1.5,
        burnHookOverlay: false,
        segments: [],
        fxEvents: [],
      },
      onScreenHookEn: "",
      onScreenHookFr: "",
      hookVariantsEn: {},
      hookVariantsFr: {},
      shotList: [],
      audioTimestamp: null,
      captionEn: "Test caption",
      captionFr: "Test caption",
      ctaEn: "",
      ctaFr: "",
      hashtags: ["#uptempohardcore"],
      platformCopy: {},
      autoFirstComment: true,
      firstCommentText: "",
      preFlightChecklist: {
        highResExport: true,
        coverFrameSelected: false,
        audioSynced: true,
        linkInBioUpdated: false,
      },
      publishedUrl: null,
      views: 0,
      likes: 0,
      saves: 0,
      shares: 0,
      comments: 0,
      performanceRating: null,
      retrospectiveNotes: null,
      rawCleanedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    };

    const postClips = [
      {
        id: "clip-1",
        userId: "u-1",
        workspaceId: "ws-u-1",
        postId: multiTakePost.id,
        storageKey: "raw/c1.mp4",
        fileName: "c1.mp4",
        sizeBytes: 1_000_000,
        durationSec: 20,
        width: 1080,
        height: 1920,
        fps: 30,
        detectedOffsetSec: 1.0,
        syncConfidence: 0.9,
        orderIndex: 0,
        createdAt: NOW,
      },
      {
        id: "clip-neg",
        userId: "u-1",
        workspaceId: "ws-u-1",
        postId: multiTakePost.id,
        storageKey: "raw/c2-neg.mp4",
        fileName: "c2-neg.mp4",
        sizeBytes: 1_000_000,
        durationSec: 22,
        width: 1080,
        height: 1920,
        fps: 30,
        detectedOffsetSec: -1.5,
        syncConfidence: 0.95,
        orderIndex: 1,
        createdAt: NOW,
      },
    ];

    render(
      <CreateReviewTab
        profile={MOCK_PROFILE}
        catalog={MOCK_CATALOG}
        posts={[multiTakePost]}
        rawClips={postClips}
        brollClips={[]}
        nextAvailableSlot={NOW.toISOString()}
        connections={[]}
        hashtagPresets={[]}
        recentJobs={[]}
        geminiStatus={{ configured: true, model: "gemini-2.5-flash" }}
        onRefresh={async () => {}}
        onNavigateTab={() => {}}
      />,
    );

    // Expand Edit & Sync section and trigger Re-Render
    fireEvent.click(screen.getByRole("button", { name: /Edit & Sync/i }));

    // Nudge Angle 2 negative offset by -.1 -> -1.60 (must NOT clamp to 0!)
    const angle2Input = screen.getByLabelText("Angle 2 sync offset seconds") as HTMLInputElement;
    expect(angle2Input.value).toBe("-1.50");

    const minusButtons = screen.getAllByRole("button", { name: "-.1" });
    fireEvent.click(minusButtons[1]!);
    expect(angle2Input.value).toBe("-1.60");

    fireEvent.click(screen.getByRole("button", { name: /Apply & Re-Render/i }));

    await waitFor(() => {
      expect(mockRerenderPost).toHaveBeenCalledTimes(1);
    });

    const payload = mockRerenderPost.mock.calls[0]![0] as {
      data: { overrideClipOffsets?: Record<string, number> };
    };
    expect(payload.data.overrideClipOffsets?.["clip-neg"]).toBe(-1.6);
  });

  it("switches Look on an existing render without clobbering untouched sync offsets or rounding the cut window", async () => {
    const existingPost: SocialPostRecord = {
      id: "post-look-switch",
      userId: "u-1",
      workspaceId: "ws-u-1",
      contentMode: "music",
      campaignId: null,
      catalogItemId: "track-1",
      templateId: null,
      title: "PHONKYZAAG — Look Test",
      status: "ready",
      reviewStatus: "needs_review",
      editMode: "single_take",
      platforms: ["instagram_reels", "tiktok", "youtube_shorts"],
      pillar: "drop_showcase",
      scheduledFor: NOW,
      postedAt: null,
      sortOrder: 0,
      videoUrl: "/api/socials/media/rendered/existing.mp4",
      videoFileName: "existing.mp4",
      videoSizeBytes: 2_500_000,
      thumbnailUrl: null,
      autoPublish: false,
      platformDeliveries: {},
      editRecipe: {
        mode: "single_take",
        preset: "punchy",
        colorGrade: "clean_natural",
        masterStartSec: 12.345,
        masterEndSec: 29.995,
        audioHeadroomDb: -1.5,
        burnHookOverlay: false,
        segments: [],
        fxEvents: [],
      },
      onScreenHookEn: "",
      onScreenHookFr: "",
      hookVariantsEn: {},
      hookVariantsFr: {},
      shotList: [],
      audioTimestamp: null,
      captionEn: "Test caption",
      captionFr: "Test caption",
      ctaEn: "",
      ctaFr: "",
      hashtags: ["#uptempohardcore"],
      platformCopy: {},
      autoFirstComment: true,
      firstCommentText: "",
      preFlightChecklist: {
        highResExport: true,
        coverFrameSelected: false,
        audioSynced: true,
        linkInBioUpdated: false,
      },
      publishedUrl: null,
      views: 0,
      likes: 0,
      saves: 0,
      shares: 0,
      comments: 0,
      performanceRating: null,
      retrospectiveNotes: null,
      rawCleanedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    };

    const clip = {
      id: "clip-look-1",
      userId: "u-1",
      workspaceId: "ws-u-1",
      postId: existingPost.id,
      storageKey: "raw/look-1.mp4",
      fileName: "look-1.mp4",
      sizeBytes: 1_000_000,
      durationSec: 30,
      width: 1080,
      height: 1920,
      fps: 30,
      detectedOffsetSec: 5.125,
      syncConfidence: 0.78,
      orderIndex: 0,
      createdAt: NOW,
    };

    render(
      <CreateReviewTab
        profile={MOCK_PROFILE}
        catalog={MOCK_CATALOG}
        posts={[existingPost]}
        rawClips={[clip]}
        brollClips={[]}
        nextAvailableSlot={NOW.toISOString()}
        connections={[]}
        hashtagPresets={[]}
        recentJobs={[]}
        geminiStatus={{ configured: true, model: "gemini-2.5-flash" }}
        onRefresh={async () => {}}
        onNavigateTab={() => {}}
      />,
    );

    // Clicking the already-active look ("Natural") should be a no-op
    fireEvent.click(screen.getByRole("button", { name: "Natural" }));
    expect(mockRerenderPost).not.toHaveBeenCalled();

    // Clicking "Midnight" triggers a validated re-render with exact cut window & untouched sync offset
    fireEvent.click(screen.getByRole("button", { name: "Midnight" }));
    await waitFor(() => {
      expect(mockRerenderPost).toHaveBeenCalledTimes(1);
    });

    const payload = mockRerenderPost.mock.calls[0]![0] as {
      data: {
        colorGrade?: string;
        overrideOffsetSec?: number;
        overrideMasterStartSec?: number;
        overrideDurationSec?: number;
      };
    };
    expect(payload.data.colorGrade).toBe("midnight_purple");
    expect(payload.data.overrideOffsetSec).toBeUndefined();
    expect(payload.data.overrideMasterStartSec).toBeCloseTo(12.345, 3);
    expect(payload.data.overrideDurationSec).toBeCloseTo(17.65, 2);
  });

  it("edits Copy Templates with placeholders in Settings, updates live preview, and validates payload against updateArtistProfileInputSchema", async () => {
    mockUpdateArtistProfile.mockClear();

    render(
      <TracksSettingsTab
        profile={MOCK_PROFILE}
        catalog={MOCK_CATALOG}
        connections={[]}
        hashtagPresets={[]}
        recentJobs={[]}
        storageStats={undefined}
        oauthEnvConfigured={{ instagram_reels: false, tiktok: false, youtube_shorts: false }}
        diagnostics={undefined}
        setupReminders={[]}
        activeSection="cadence"
        onRefresh={async () => {}}
      />,
    );

    const captionInput = screen.getByLabelText("Caption Template");
    fireEvent.focus(captionInput);
    fireEvent.change(captionInput, {
      target: { value: "{{artist}} — {{song}} ({{bpm}} BPM) -> {{link}}" },
    });

    // Live preview updates immediately using MOCK_CATALOG[0] ("PHONKYZAAG")
    expect(
      screen.getByText(/LIL SBD — PHONKYZAAG \(200 BPM\) -> https:\/\/lilsbd\.com\/listen\/phonkyzaag/),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Save Defaults/i }));

    await waitFor(() => {
      expect(mockUpdateArtistProfile).toHaveBeenCalledTimes(1);
    });

    const saved = mockUpdateArtistProfile.mock.calls[0]![0] as {
      data: { copyTemplates?: { caption?: string } };
    };
    expect(saved.data.copyTemplates?.caption).toBe(
      "{{artist}} — {{song}} ({{bpm}} BPM) -> {{link}}",
    );
  });

  it("supports cross-month drag & drop via right/left edge rails and guards against swiping into past months", async () => {
    mockUpdateReviewPost.mockClear();

    const now = new Date();
    const curY = now.getUTCFullYear();
    const curM = now.getUTCMonth();
    const daysInCurMonth = new Date(Date.UTC(curY, curM + 1, 0, 12, 0, 0)).getUTCDate();
    const scheduledDay = Math.min(now.getUTCDate() + 1, daysInCurMonth);
    const pad2 = (n: number) => String(n).padStart(2, "0");
    const scheduledDate = new Date(
      Date.UTC(curY, curM, scheduledDay, 17, 0, 0),
    );
    const nextMonthDate = new Date(Date.UTC(curY, curM + 1, 1, 12, 0, 0));
    const nextY = nextMonthDate.getUTCFullYear();
    const nextM = nextMonthDate.getUTCMonth();
    const nextMonthHeading = new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      month: "long",
      year: "numeric",
    }).format(nextMonthDate);
    const curMonthHeading = new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      month: "long",
      year: "numeric",
    }).format(new Date(Date.UTC(curY, curM, 1, 12, 0, 0)));
    const targetNextDateStr = `${nextY}-${pad2(nextM + 1)}-15`;

    const approvedPost: SocialPostRecord = {
      id: "post-cross-month-dnd",
      userId: "u-1",
      workspaceId: "ws-u-1",
      contentMode: "music",
      campaignId: null,
      catalogItemId: "track-1",
      templateId: null,
      title: "Cross Month Zaag Clip",
      status: "ready",
      reviewStatus: "approved",
      editMode: "single_take",
      platforms: ["instagram_reels", "tiktok", "youtube_shorts"],
      pillar: "drop_showcase",
      scheduledFor: scheduledDate,
      postedAt: null,
      sortOrder: 0,
      videoUrl: "/api/socials/media/rendered/cross.mp4",
      videoFileName: "cross.mp4",
      videoSizeBytes: 2_000_000,
      thumbnailUrl: null,
      autoPublish: true,
      platformDeliveries: {},
      editRecipe: null,
      onScreenHookEn: "",
      onScreenHookFr: "",
      hookVariantsEn: {},
      hookVariantsFr: {},
      shotList: [],
      audioTimestamp: null,
      captionEn: "Drop caption",
      captionFr: "Drop caption",
      ctaEn: "",
      ctaFr: "",
      hashtags: ["#uptempo"],
      platformCopy: {},
      autoFirstComment: true,
      firstCommentText: "",
      preFlightChecklist: {
        highResExport: true,
        coverFrameSelected: true,
        audioSynced: true,
        linkInBioUpdated: false,
      },
      publishedUrl: null,
      views: 0,
      likes: 0,
      saves: 0,
      shares: 0,
      comments: 0,
      performanceRating: null,
      retrospectiveNotes: null,
      rawCleanedAt: null,
      createdAt: scheduledDate,
      updatedAt: scheduledDate,
    };

    const onRefresh = vi.fn(async () => {});
    const { container } = render(
      <AutopilotQueueTab
        profile={MOCK_PROFILE}
        posts={[approvedPost]}
        catalog={MOCK_CATALOG}
        connections={[]}
        recentJobs={[]}
        onRefresh={onRefresh}
        onNavigateTab={() => {}}
      />,
    );

    const pill = screen.getByTitle(/Cross Month Zaag Clip/i);
    const dataTransfer = {
      effectAllowed: "move",
      setData: vi.fn(),
      getData: vi.fn(() => approvedPost.id),
    };

    fireEvent.dragStart(pill, { dataTransfer });

    // Both edge rails appear; left rail is disabled on current month (previous month is in the past)
    const prevEdge = await screen.findByTestId("calendar-drag-prev-edge");
    const nextEdge = await screen.findByTestId("calendar-drag-next-edge");
    expect(prevEdge.getAttribute("aria-disabled")).toBe("true");

    // Hovering right edge rail flips to the next month after dwell timer
    fireEvent.dragOver(nextEdge, { dataTransfer });
    await waitFor(
      () => {
        expect(screen.getByRole("heading", { name: nextMonthHeading })).toBeTruthy();
      },
      { timeout: 2000 },
    );

    // Leave right edge rail and verify left edge rail is now enabled (can swipe back)
    fireEvent.dragLeave(nextEdge, { relatedTarget: null });
    expect(screen.getByTestId("calendar-drag-prev-edge").getAttribute("aria-disabled")).toBe(
      "false",
    );

    // Swipe left back to current month, then right again to next month
    fireEvent.dragOver(screen.getByTestId("calendar-drag-prev-edge"), { dataTransfer });
    await waitFor(
      () => {
        expect(screen.getByRole("heading", { name: curMonthHeading })).toBeTruthy();
      },
      { timeout: 2000 },
    );
    fireEvent.dragLeave(screen.getByTestId("calendar-drag-prev-edge"), { relatedTarget: null });

    fireEvent.dragOver(screen.getByTestId("calendar-drag-next-edge"), { dataTransfer });
    await waitFor(
      () => {
        expect(screen.getByRole("heading", { name: nextMonthHeading })).toBeTruthy();
      },
      { timeout: 2000 },
    );
    fireEvent.dragLeave(screen.getByTestId("calendar-drag-next-edge"), { relatedTarget: null });

    // Drop on day 15 of next month
    const targetCell = container.querySelector(`[data-date="${targetNextDateStr}"]`);
    expect(targetCell).toBeTruthy();
    fireEvent.dragOver(targetCell!, { dataTransfer });
    fireEvent.drop(targetCell!, { dataTransfer });

    await waitFor(() => {
      expect(mockUpdateReviewPost).toHaveBeenCalledTimes(1);
    });
    const payload = mockUpdateReviewPost.mock.calls[0]![0] as {
      data: { postId: string; scheduledFor?: string };
    };
    expect(payload.data.postId).toBe(approvedPost.id);
    expect(payload.data.scheduledFor?.startsWith(targetNextDateStr)).toBe(true);
    expect(onRefresh).toHaveBeenCalled();
  });

  it("lets users manually change month, date, and time inside the Post Inspector datepicker and keeps published posts read-only", async () => {
    mockUpdateReviewPost.mockClear();

    const now = new Date();
    const curY = now.getUTCFullYear();
    const curM = now.getUTCMonth();
    const daysInCurMonth = new Date(Date.UTC(curY, curM + 1, 0, 12, 0, 0)).getUTCDate();
    const scheduledDay = Math.min(now.getUTCDate() + 1, daysInCurMonth);
    const pad2 = (n: number) => String(n).padStart(2, "0");
    const scheduledDate = new Date(Date.UTC(curY, curM, scheduledDay, 17, 0, 0));
    const nextMonthDate = new Date(Date.UTC(curY, curM + 1, 1, 12, 0, 0));
    const nextY = nextMonthDate.getUTCFullYear();
    const nextM = nextMonthDate.getUTCMonth();
    const expectedTargetDateStr = `${nextY}-${pad2(nextM + 1)}-15`;

    const scheduledPost: SocialPostRecord = {
      id: "post-inspector-picker",
      userId: "u-1",
      workspaceId: "ws-u-1",
      contentMode: "music",
      campaignId: null,
      catalogItemId: "track-1",
      templateId: null,
      title: "Inspector Datepicker Clip",
      status: "ready",
      reviewStatus: "approved",
      editMode: "single_take",
      platforms: ["instagram_reels", "tiktok", "youtube_shorts"],
      pillar: "drop_showcase",
      scheduledFor: scheduledDate,
      postedAt: null,
      sortOrder: 0,
      videoUrl: "/api/socials/media/rendered/insp.mp4",
      videoFileName: "insp.mp4",
      videoSizeBytes: 2_000_000,
      thumbnailUrl: null,
      autoPublish: true,
      platformDeliveries: {},
      editRecipe: null,
      onScreenHookEn: "",
      onScreenHookFr: "",
      hookVariantsEn: {},
      hookVariantsFr: {},
      shotList: [],
      audioTimestamp: null,
      captionEn: "Original caption",
      captionFr: "Original caption",
      ctaEn: "",
      ctaFr: "",
      hashtags: ["#uptempo"],
      platformCopy: {},
      autoFirstComment: true,
      firstCommentText: "",
      preFlightChecklist: {
        highResExport: true,
        coverFrameSelected: true,
        audioSynced: true,
        linkInBioUpdated: false,
      },
      publishedUrl: null,
      views: 0,
      likes: 0,
      saves: 0,
      shares: 0,
      comments: 0,
      performanceRating: null,
      retrospectiveNotes: null,
      rawCleanedAt: null,
      createdAt: scheduledDate,
      updatedAt: scheduledDate,
    };

    const publishedPost: SocialPostRecord = {
      ...scheduledPost,
      id: "post-inspector-published",
      title: "Already Live Clip",
      status: "posted",
      reviewStatus: "published",
      autoPublish: false,
      postedAt: scheduledDate,
    };

    const onRefresh = vi.fn(async () => {});
    render(
      <AutopilotQueueTab
        profile={MOCK_PROFILE}
        posts={[scheduledPost, publishedPost]}
        catalog={MOCK_CATALOG}
        connections={[]}
        recentJobs={[]}
        onRefresh={onRefresh}
        onNavigateTab={() => {}}
      />,
    );

    // 1. Click scheduled post pill on the calendar to open Post Inspector
    fireEvent.click(screen.getByTitle(/Inspector Datepicker Clip/i));
    await waitFor(() => {
      expect(screen.getByText("Post Inspector")).toBeTruthy();
    });

    // Open the Datepicker popover, move to next month, and pick the 15th
    const dateTrigger = screen.getByRole("button", { name: "Scheduled date" });
    fireEvent.click(dateTrigger);

    const nextMonthBtn = await screen.findByRole("button", { name: /Go to the Next Month/i });
    fireEvent.click(nextMonthBtn);

    const day15Button = screen
      .getAllByRole("button")
      .find((btn) => btn.textContent?.trim() === "15" && btn.getAttribute("data-day"));
    expect(day15Button).toBeTruthy();
    fireEvent.click(day15Button!);

    // Adjust time in studioTz
    const timeInput = screen.getByLabelText("Scheduled time") as HTMLInputElement;
    fireEvent.change(timeInput, { target: { value: "20:15" } });

    // Save changes -> must pass real updateReviewPostInputSchema
    fireEvent.click(screen.getByRole("button", { name: /Save Changes/i }));

    await waitFor(() => {
      expect(mockUpdateReviewPost).toHaveBeenCalledTimes(1);
    });
    const callData = mockUpdateReviewPost.mock.calls[0]![0] as {
      data: { postId: string; scheduledFor?: string };
    };
    expect(callData.data.postId).toBe(scheduledPost.id);
    expect(callData.data.scheduledFor).toBeTruthy();
    expect(callData.data.scheduledFor!.startsWith(expectedTargetDateStr)).toBe(true);
    expect(onRefresh).toHaveBeenCalled();

    // 2. Opening a published post shows read-only Published date (no editable datepicker)
    fireEvent.click(screen.getByTitle("Already Live Clip"));
    await waitFor(() => {
      expect(screen.getByText("Post Inspector")).toBeTruthy();
    });
    const inspectorDialog = screen.getByRole("dialog");
    expect(within(inspectorDialog).queryByRole("button", { name: "Scheduled date" })).toBeNull();
    expect(within(inspectorDialog).getByText(/Published /i)).toBeTruthy();
  });

  it("keeps secondary upload controls inside the Upload Options popover and persists workflow + audio sync defaults in Settings", async () => {
    mockUpdateArtistProfile.mockClear();

    const onNavigateTab = vi.fn();
    render(
      <CreateReviewTab
        profile={MOCK_PROFILE}
        catalog={MOCK_CATALOG}
        posts={[]}
        rawClips={[]}
        brollClips={[]}
        nextAvailableSlot={NOW.toISOString()}
        connections={[]}
        hashtagPresets={[]}
        recentJobs={[]}
        geminiStatus={{ configured: true, model: "gemini-2.5-flash" }}
        onRefresh={async () => {}}
        onNavigateTab={onNavigateTab}
      />,
    );

    // Secondary controls should NOT clutter the main upload card before opening Options
    expect(screen.queryByText(/Check Audio Sync Before Editing/i)).toBeNull();
    expect(screen.queryByRole("button", { name: /Creator Brand/i })).toBeNull();

    // Open Upload Options popover and verify every moved control is clearly explained and interactive
    fireEvent.click(screen.getByRole("button", { name: /Upload options/i }));
    await waitFor(() => {
      expect(screen.getByText("Upload Options")).toBeTruthy();
      expect(screen.getByText("Check Audio Sync Before Editing")).toBeTruthy();
      expect(screen.getByText("Skip Review (Full Autopilot)")).toBeTruthy();
      expect(screen.getByRole("button", { name: /Creator Brand/i })).toBeTruthy();
    });

    // Toggle "Check Audio Sync Before Editing" -> reflects cleanly in the summary bar
    fireEvent.click(screen.getByRole("switch", { name: /Check Audio Sync Before Editing/i }));
    expect(screen.getByText("Check audio sync before editing")).toBeTruthy();

    // Clicking "Studio Defaults" routes straight to Settings -> cadence
    fireEvent.click(screen.getByRole("button", { name: /Studio Defaults/i }));
    expect(onNavigateTab).toHaveBeenCalledWith("settings", "cadence");

    cleanup();

    // Now verify Settings persists both defaultContentMode and alwaysPreviewSync via real Zod schema
    render(
      <TracksSettingsTab
        profile={MOCK_PROFILE}
        catalog={MOCK_CATALOG}
        connections={[]}
        hashtagPresets={[]}
        recentJobs={[]}
        storageStats={undefined}
        oauthEnvConfigured={{ instagram_reels: false, tiktok: false, youtube_shorts: false }}
        diagnostics={undefined}
        setupReminders={[]}
        activeSection="cadence"
        onRefresh={async () => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Creator Brand/i }));
    fireEvent.click(
      screen.getByRole("switch", { name: /Always Check Audio Sync Before Editing/i }),
    );
    fireEvent.click(screen.getByRole("button", { name: /Save Defaults/i }));

    await waitFor(() => {
      expect(mockUpdateArtistProfile).toHaveBeenCalledTimes(1);
    });

    const saved = mockUpdateArtistProfile.mock.calls[0]![0] as {
      data: { defaultContentMode?: string; alwaysPreviewSync?: boolean };
    };
    expect(saved.data.defaultContentMode).toBe("creator_brand");
    expect(saved.data.alwaysPreviewSync).toBe(true);
  });

  it("renders AnalyticsGrowthTab with baseline-gathering gate, activates auto-suggested Creator Brand experiment, and runs the 2-step BYO-AI Weekly Sync flow with Zod validation", async () => {
    mockApplyWeeklyAiSync.mockClear();
    mockCreateGrowthExperiment.mockClear();

    const partialAnalytics: WorkspaceAnalyticsSummary = {
      totalViews: 4200,
      totalLikes: 220,
      totalComments: 12,
      totalShares: 18,
      totalSaves: 19,
      totalDownstreamClicks: 0,
      clickThroughRatePct: null,
      engagementRatePct: 6.4,
      avgCompletionRatePct: null,
      trackedPostsCount: 2,
      publishedPostsCount: 3,
      platformBreakdown: [
        {
          platform: "instagram_reels",
          postsTracked: 2,
          views: 4200,
          likes: 220,
          comments: 12,
          shares: 18,
          saves: 19,
          downstreamClicks: 0,
          engagementRatePct: 6.4,
          avgCompletionRatePct: null,
        },
      ],
      modeComparison: [
        {
          mode: "music",
          postsTracked: 2,
          totalViews: 4200,
          avgViewsPerPost: 2100,
          engagementRatePct: 6.4,
          avgCompletionRatePct: null,
          downstreamClicks: 0,
          shareOfViewsPct: 100,
        },
        {
          mode: "creator_brand",
          postsTracked: 0,
          totalViews: 0,
          avgViewsPerPost: 0,
          engagementRatePct: 0,
          avgCompletionRatePct: null,
          downstreamClicks: 0,
          shareOfViewsPct: 0,
        },
      ],
      topPosts: [
        {
          postId: "p-1",
          title: "PHONKYZAAG Drop",
          contentMode: "music",
          editPreset: "hard",
          hookStyle: "curiosity",
          ctaType: "stream_now",
          hookText: "Wait for the 200 BPM switch",
          totalViews: 2600,
          downstreamClicks: 0,
          engagementRatePct: 6.8,
          avgCompletionRatePct: null,
          platforms: ["instagram_reels"],
          experimentArm: null,
        },
      ],
      winningPreset: null,
      closedLoopPromptHint: "Gathering baseline (2/5 tracked posts).",
      directorState: {
        status: "gathering_baseline",
        sampleGate: {
          minTrackedPosts: 5,
          minVariantPosts: 3,
          minViewsThreshold: 1000,
          currentTrackedPosts: 2,
          currentTotalViews: 4200,
          postsRemaining: 3,
          progressPct: 40,
          isMet: false,
        },
        rollingBaseline: {
          postsInWindow: 2,
          avgViewsPerPost: 2100,
          avgEngagementRatePct: 6.4,
          avgCompletionRatePct: null,
          avgCtrPct: null,
        },
        winningPreset: null,
        leadingPresetCandidate: { preset: "hard", avgViews: 2100, postsTracked: 2 },
        exploitRatioPct: 80,
        exploreRatioPct: 20,
        nextSlotArm: "exploit",
        nextSlotSummary: "Baseline gathering (2/5 tracked posts).",
        config: {
          exploreRatioPct: 20,
          minSamplePosts: 5,
          minViewsThreshold: 1000,
          preferredPreset: null,
          preferredContentMode: null,
          preferredHookStyle: null,
          preferredCtaType: null,
          directorNotes: "",
          lastWeeklySyncAt: null,
          retiredVariants: [],
        },
        guardrailAlerts: [],
        autoSuggestedExperiment: {
          title: "Test Creator Brand Mode (0% baseline)",
          hypothesis: "Creator Brand Mode is sitting at 0% of tracked output.",
          variable: "content_mode",
          controlValue: "music",
          challengerValue: "creator_brand",
          targetPlatform: null,
          targetSamplePosts: 5,
          targetMinViews: 2500,
        },
      },
      buildingBlocks: {
        presets: [
          {
            variable: "pacing_preset",
            value: "hard",
            label: "Hard",
            postsTracked: 2,
            totalViews: 4200,
            avgViews: 2100,
            engagementRatePct: 6.4,
            avgCompletionRatePct: null,
            downstreamClicks: 0,
            ctrPct: null,
            baselineDeltaPct: 0,
            guardrailStatus: "insufficient_sample",
            guardrailReason: null,
          },
        ],
        modes: [],
        hookStyles: [],
        ctaTypes: [],
      },
      experiments: [],
      latestWeeklyDigest: null,
      weeklyDigestsCount: 0,
      featureIdeas: [],
      weeklyTelemetry7d: {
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
        platformBreakdown: [],
        modeComparison: [],
        buildingBlocks: { presets: [], hookStyles: [], ctaTypes: [] },
        activeExperiments: [],
        recentPosts7d: [],
      },
      postingTimes: {
        timezone: "Europe/Paris",
        minSamplePosts: 8,
        currentSamplePosts: 2,
        isBaselineMet: false,
        lastAutoSyncAt: null,
        recommendedSlots: [],
        recommendedDays: [],
        recommendedCadenceTime: null,
        heatmapCells: [],
        platformBestTimes: [
          {
            platform: "instagram_reels",
            postsTracked: 0,
            bestWeekday: null,
            bestHourBlock: null,
            bestTimeLabel: null,
            avgViews: 0,
          },
          {
            platform: "tiktok",
            postsTracked: 0,
            bestWeekday: null,
            bestHourBlock: null,
            bestTimeLabel: null,
            avgViews: 0,
          },
          {
            platform: "youtube_shorts",
            postsTracked: 0,
            bestWeekday: null,
            bestHourBlock: null,
            bestTimeLabel: null,
            avgViews: 0,
          },
        ],
      },
    };

    const onRefresh = vi.fn(async () => {});
    render(
      <AnalyticsGrowthTab
        workspaceName="LIL SBD"
        posts={[]}
        analytics={partialAnalytics}
        reviewLinks={[]}
        referral={{
          id: "ref-1",
          code: "LILSBD-123456",
          organizationId: "org-1",
          ownerUserId: "u-1",
          signupsCount: 0,
          creditsAwarded: 0,
          createdAt: NOW,
        }}
        onRefresh={onRefresh}
      />,
    );

    // 1. Sample-size gate prevents premature winner declaration & partial metrics render cleanly
    expect(screen.getByText(/Gathering Baseline \(2\/5 posts\)/i)).toBeTruthy();
    expect(screen.queryByText(/Winning Preset:/i)).toBeNull();
    expect(screen.getByText(/Creator Brand \(0%\)/i)).toBeTruthy();
    expect(screen.queryByText(/NaN/)).toBeNull();

    // 2. Activate auto-suggested Creator Brand experiment (validated via createGrowthExperimentInputSchema)
    fireEvent.click(screen.getByRole("button", { name: /Activate 20% Test/i }));
    await waitFor(() => {
      expect(mockCreateGrowthExperiment).toHaveBeenCalledTimes(1);
    });

    // 3. Open Weekly AI Sync 2-step dialog, verify formatting error feedback, then apply valid reply
    fireEvent.click(screen.getByRole("button", { name: /^Weekly AI Sync$/i }));
    await waitFor(() => {
      expect(screen.getByText(/Weekly AI Sync \(BYO-AI Loop\)/i)).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: /Next: Paste Reply/i }));
    const textarea = await screen.findByLabelText(/Paste your AI's full response/i);

    // Malformed reply -> clear error message, confirm disabled
    fireEvent.change(textarea, { target: { value: "Just some prose without JSON." } });
    expect(await screen.findByText(/No JSON block found/i)).toBeTruthy();
    const confirmBtn = screen.getByRole("button", { name: /Confirm & Apply Sync/i }) as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(true);

    // Valid reply -> preview renders & confirm calls applyWeeklyAiSyncServerFn (validated via applyWeeklyAiSyncInputSchema)
    const validReply = `Here is your weekly breakdown.\n\n\`\`\`json\n${JSON.stringify({
      schemaVersion: 1,
      bottleneckDiagnosis: "Only 2 tracked posts and 0% Creator Brand coverage.",
      sampleSizeWarning: "Wait for 5 tracked posts before locking a preset.",
      keepFormulaSummary: "Keep hard drop showcases for 80% of slots.",
      directorBias: {
        preferredPreset: "hard",
        preferredContentMode: "music",
        exploreRatioPct: 20,
        directorNotes: "Test Creator Brand clips on 20% of slots.",
      },
      experiments: [
        {
          title: "Test Creator Brand Mode opener",
          hypothesis: "Creator Brand clips lift saves.",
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
          title: "First-2-second hook caption presets",
          rationale: "Improve completion rate.",
          impact: "high",
          effort: "low",
        },
        {
          category: "marketing_growth",
          title: "Per-post smart-link UTM tracking",
          rationale: "Measure downstream clicks.",
          impact: "high",
          effort: "medium",
        },
      ],
    })}\n\`\`\``;

    fireEvent.change(textarea, { target: { value: validReply } });
    expect(await screen.findByText(/Preview of Changes Ready to Apply/i)).toBeTruthy();
    expect(confirmBtn.disabled).toBe(false);

    fireEvent.click(confirmBtn);
    await waitFor(() => {
      expect(mockApplyWeeklyAiSync).toHaveBeenCalledTimes(1);
    });
  });

  it("renders BestTimeHeatmap peak windows with 1-click cadence apply and persists Smart Slots + Auto-Replenish settings through Zod schemas", async () => {
    mockApplyOptimalCadence.mockClear();
    mockUpdateArtistProfile.mockClear();

    const onRefresh = vi.fn(async () => {});
    const { BestTimeHeatmap } = await import("./best-time-heatmap");
    const { unmount } = render(
      <BestTimeHeatmap
        postingTimes={{
          timezone: "Europe/Paris",
          minSamplePosts: 8,
          currentSamplePosts: 10,
          isBaselineMet: true,
          lastAutoSyncAt: NOW.toISOString(),
          recommendedSlots: [
            {
              weekday: 1,
              hourBlock: 18,
              timeLabel: "18:00",
              postsTracked: 4,
              avgViews: 9400,
              engagementRatePct: 8.2,
              score: 96,
              topPlatform: "instagram_reels",
            },
            {
              weekday: 5,
              hourBlock: 20,
              timeLabel: "20:00",
              postsTracked: 3,
              avgViews: 7800,
              engagementRatePct: 7.4,
              score: 84,
              topPlatform: "tiktok",
            },
          ],
          recommendedDays: [1, 5],
          recommendedCadenceTime: "18:00",
          heatmapCells: [
            {
              weekday: 1,
              hourBlock: 18,
              timeLabel: "18:00",
              postsTracked: 4,
              avgViews: 9400,
              engagementRatePct: 8.2,
              score: 96,
              topPlatform: "instagram_reels",
            },
          ],
          platformBestTimes: [
            {
              platform: "instagram_reels",
              postsTracked: 4,
              bestWeekday: 1,
              bestHourBlock: 18,
              bestTimeLabel: "18:00",
              avgViews: 9400,
            },
            {
              platform: "tiktok",
              postsTracked: 3,
              bestWeekday: 5,
              bestHourBlock: 20,
              bestTimeLabel: "20:00",
              avgViews: 7800,
            },
            {
              platform: "youtube_shorts",
              postsTracked: 0,
              bestWeekday: null,
              bestHourBlock: null,
              bestTimeLabel: null,
              avgViews: 0,
            },
          ],
        }}
        onRefresh={onRefresh}
      />,
    );

    expect(screen.getAllByText(/Mon 18:00/i).length).toBeGreaterThanOrEqual(1);
    fireEvent.click(screen.getByRole("button", { name: /Apply Top Slots to Cadence/i }));
    await waitFor(() => {
      expect(mockApplyOptimalCadence).toHaveBeenCalledTimes(1);
    });
    expect(mockApplyOptimalCadence.mock.calls[0]?.[0]?.data).toEqual({
      cadenceDays: [1, 5],
      cadenceTime: "18:00",
      enableSmartSlots: true,
    });
    unmount();

    render(
      <TracksSettingsTab
        profile={MOCK_PROFILE}
        catalog={MOCK_CATALOG}
        hashtagPresets={[]}
        connections={[]}
        oauthEnvConfigured={{ instagram_reels: false, tiktok: false, youtube_shorts: false }}
        activeSection="cadence"
        onRefresh={onRefresh}
      />,
    );

    const smartSlotsToggle = screen.getByRole("switch", { name: /Smart Best-Time Slots/i });
    fireEvent.click(smartSlotsToggle);

    const autoReplenishToggle = screen.getByRole("switch", {
      name: /Auto-Replenish Queue Runway/i,
    });
    fireEvent.click(autoReplenishToggle);

    const runwayInput = await screen.findByLabelText(/Minimum Runway Threshold/i);
    fireEvent.change(runwayInput, { target: { value: "7" } });

    const saveBtn = screen.getAllByRole("button", { name: /Save Defaults/i })[0]!;
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(mockUpdateArtistProfile).toHaveBeenCalledTimes(1);
    });
    const submitted = mockUpdateArtistProfile.mock.calls[0]?.[0]?.data as Record<string, unknown>;
    expect(submitted.smartSlotsEnabled).toBe(true);
    expect(submitted.autoReplenishEnabled).toBe(true);
    expect(submitted.autoReplenishMinRunwayDays).toBe(7);
    expect(submitted.autoReplenishMode).toBe("review_inbox");
  });

  it("renders DailyShootBriefCard + VisualizerModal and submits Audio Reel & Rollout Auto-Fill payloads through Zod schemas", async () => {
    mockCreateVisualizerPost.mockClear();
    mockAutoFillCampaignPosts.mockClear();

    const onShoot = vi.fn();
    const onGenVis = vi.fn();
    const onRefresh = vi.fn(async () => {});
    const { DailyShootBriefCard } = await import("./daily-shoot-brief");
    const { VisualizerModal } = await import("./visualizer-modal");

    const { unmount: unmountBrief } = render(
      <DailyShootBriefCard
        briefs={[
          {
            id: "brief-1",
            priorityReason: "Rollout · Countdown (T-3d)",
            priorityTone: "warning",
            title: "PHONKYZAAG — 3-Day Countdown Push",
            catalogItemId: "track-1",
            trackTitle: "PHONKYZAAG",
            trackBpm: 200,
            targetPostId: "post-empty-1",
            campaignId: "camp-1",
            campaignTitle: "PHONKYZAAG Rollout",
            dropLabel: "1st Drop",
            startSec: 38,
            recommendedDurationSec: 15,
            hookText: "PHONKYZAAG drops in 3 days",
            teleprompterScript: "PHONKYZAAG drops in 3 days",
            shotSteps: ["Cue track at 0:38", "Hold energy on drop"],
            estimatedMinutes: 3,
            contentMode: "music",
            hasTrackAudio: true,
          },
          {
            id: "brief-2",
            priorityReason: "Creator Brand · No Track Sync Needed",
            priorityTone: "neutral",
            title: "2-Min Studio Update",
            catalogItemId: null,
            trackTitle: null,
            trackBpm: null,
            targetPostId: null,
            campaignId: null,
            campaignTitle: null,
            dropLabel: null,
            startSec: 0,
            recommendedDurationSec: 20,
            hookText: "Quick studio takeaway",
            teleprompterScript: "Quick studio takeaway",
            shotSteps: ["Open straight into the hook"],
            estimatedMinutes: 2,
            contentMode: "creator_brand",
            hasTrackAudio: false,
          },
        ]}
        onShootBrief={onShoot}
        onGenerateVisualizer={onGenVis}
      />,
    );

    expect(screen.getByText(/PHONKYZAAG — 3-Day Countdown Push/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Shoot This Now/i }));
    expect(onShoot).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /Audio Reel Instead/i }));
    expect(onGenVis).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /Next Idea \(1\/2\)/i }));
    expect(screen.getByText(/2-Min Studio Update/i)).toBeTruthy();
    unmountBrief();

    const { unmount: unmountModal } = render(
      <VisualizerModal
        open={true}
        onOpenChange={() => {}}
        catalog={MOCK_CATALOG}
        initialTrackId="track-1"
        initialStartSec={38}
        initialHookText="Wait for the switch"
        onCreated={onRefresh}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Vinyl Spin/i }));
    fireEvent.click(screen.getByRole("button", { name: /Render Audio Reel/i }));

    await waitFor(() => {
      expect(mockCreateVisualizerPost).toHaveBeenCalledTimes(1);
    });
    expect(mockCreateVisualizerPost.mock.calls[0]?.[0]?.data).toMatchObject({
      catalogItemId: "track-1",
      template: "vinyl_spin",
      hookOverlayText: "Wait for the switch",
      overrideMasterStartSec: 38,
    });
    unmountModal();

    // ReleasesTab 1-click Auto-Fill Rollout modal validated via autoFillCampaignPostsInputSchema
    const emptyCampaign: ReleaseCampaignRecord = {
      id: "camp-1",
      userId: "u-1",
      workspaceId: "ws-u-1",
      catalogItemId: "track-1",
      title: "PHONKYZAAG Rollout",
      campaignType: "single_release",
      status: "active",
      startDate: NOW,
      releaseDate: new Date("2026-12-20T00:00:00.000Z"),
      endDate: new Date("2026-12-30T00:00:00.000Z"),
      notes: "",
      checklist: [],
      storyAssets: [],
      createdAt: NOW,
      updatedAt: NOW,
    };
    const emptyRolloutPost: SocialPostRecord = {
      id: "post-rollout-empty-1",
      userId: "u-1",
      workspaceId: "ws-u-1",
      contentMode: "music",
      campaignId: "camp-1",
      catalogItemId: "track-1",
      templateId: null,
      title: "PHONKYZAAG — First Teaser",
      status: "idea",
      platforms: ["instagram_reels", "tiktok", "youtube_shorts"],
      pillar: "drop_showcase",
      scheduledFor: new Date("2026-12-15T18:00:00.000Z"),
      postedAt: null,
      sortOrder: 0,
      videoUrl: null,
      videoFileName: null,
      videoSizeBytes: null,
      thumbnailUrl: null,
      editMode: "manual",
      reviewStatus: "needs_review",
      editRecipe: null,
      rawCleanedAt: null,
      autoPublish: false,
      platformDeliveries: {},
      onScreenHookEn: "New ID dropping soon",
      onScreenHookFr: "",
      hookVariantsEn: {},
      hookVariantsFr: {},
      shotList: [],
      audioTimestamp: "0:38 - 0:54",
      captionEn: "",
      captionFr: "",
      ctaEn: "",
      ctaFr: "",
      hashtags: [],
      platformCopy: {},
      autoFirstComment: true,
      firstCommentText: "",
      preFlightChecklist: {
        highResExport: false,
        coverFrameSelected: false,
        audioSynced: false,
        linkInBioUpdated: false,
      },
      publishedUrl: null,
      views: 0,
      likes: 0,
      saves: 0,
      shares: 0,
      comments: 0,
      performanceRating: null,
      retrospectiveNotes: null,
      createdAt: NOW,
      updatedAt: NOW,
    };

    render(
      <ReleasesTab
        profile={MOCK_PROFILE}
        catalog={MOCK_CATALOG}
        campaigns={[emptyCampaign]}
        posts={[emptyRolloutPost]}
        brollClips={[]}
        connections={[]}
        activeSection="rollouts"
        onRefresh={onRefresh}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Auto-Fill \(1\)/i }));
    const confirmFillBtn = await screen.findByRole("button", { name: /^Auto-Fill Rollout$/i });
    fireEvent.click(confirmFillBtn);

    await waitFor(() => {
      expect(mockAutoFillCampaignPosts).toHaveBeenCalledTimes(1);
    });
    expect(mockAutoFillCampaignPosts.mock.calls[0]?.[0]?.data).toMatchObject({
      campaignId: "camp-1",
      source: "visualizer",
      visualizerTemplate: "pulse_cover",
    });
  });

  it("renders CreatorEditControls and submits silence-cut, edited captions transcript, and ducked background track through renderCreatorVideoInputSchema", async () => {
    mockRenderCreatorVideo.mockClear();
    const onQueued = vi.fn(async () => {});
    const { CreatorEditControls } = await import("./creator-edit-controls");

    const creatorPost: SocialPostRecord = {
      id: "post-creator-1",
      userId: "u-1",
      workspaceId: "ws-u-1",
      contentMode: "creator_brand",
      campaignId: null,
      catalogItemId: null,
      templateId: null,
      title: "Studio Breakdown",
      status: "ready",
      platforms: ["instagram_reels", "tiktok"],
      pillar: "behind_the_scenes",
      scheduledFor: null,
      postedAt: null,
      sortOrder: 0,
      videoUrl: "/api/socials/media/socials/talking.mp4",
      videoFileName: "talking.mp4",
      videoSizeBytes: 2_000_000,
      thumbnailUrl: null,
      editMode: "manual",
      reviewStatus: "needs_review",
      editRecipe: {
        mode: "manual",
        preset: "subtle",
        masterStartSec: 0,
        masterEndSec: 12,
        audioHeadroomDb: 0,
        burnHookOverlay: false,
        segments: [],
        fxEvents: [],
        creatorEdit: {
          silenceCutMode: "natural",
          captionsEnabled: true,
          captionStyle: "studio_clean",
          transcript: [
            { word: "Wait", startSec: 0.1, endSec: 0.4 },
            { word: "for", startSec: 0.4, endSec: 0.6 },
            { word: "the", startSec: 0.6, endSec: 0.8 },
            { word: "drop", startSec: 0.8, endSec: 1.2 },
          ],
          backgroundTrackId: null,
          musicVolumeDb: -18,
        },
      },
      rawCleanedAt: null,
      autoPublish: false,
      platformDeliveries: {},
      onScreenHookEn: "",
      onScreenHookFr: "",
      hookVariantsEn: {},
      hookVariantsFr: {},
      shotList: [],
      audioTimestamp: null,
      captionEn: "",
      captionFr: "",
      ctaEn: "",
      ctaFr: "",
      hashtags: [],
      platformCopy: {},
      autoFirstComment: true,
      firstCommentText: "",
      preFlightChecklist: {
        highResExport: false,
        coverFrameSelected: false,
        audioSynced: false,
        linkInBioUpdated: false,
      },
      publishedUrl: null,
      views: 0,
      likes: 0,
      saves: 0,
      shares: 0,
      comments: 0,
      performanceRating: null,
      retrospectiveNotes: null,
      createdAt: NOW,
      updatedAt: NOW,
    };

    render(
      <CreatorEditControls
        post={creatorPost}
        catalog={MOCK_CATALOG}
        onQueued={onQueued}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Tight$/i }));
    fireEvent.change(screen.getByLabelText(/Caption visual style/i), {
      target: { value: "kinetic_pop" },
    });
    fireEvent.change(screen.getByLabelText(/Background Track/i), {
      target: { value: "track-1" },
    });
    fireEvent.change(screen.getByLabelText(/Transcript/i), {
      target: { value: "Wait for this drop" },
    });

    fireEvent.click(screen.getByRole("button", { name: /Render Retention Edit/i }));

    await waitFor(() => {
      expect(mockRenderCreatorVideo).toHaveBeenCalledTimes(1);
    });
    expect(mockRenderCreatorVideo.mock.calls[0]?.[0]?.data).toMatchObject({
      postId: "post-creator-1",
      silenceCutMode: "tight",
      captionsEnabled: true,
      captionStyle: "kinetic_pop",
      backgroundTrackId: "track-1",
      musicVolumeDb: -18,
      transcript: [
        { word: "Wait", startSec: 0.1, endSec: 0.4 },
        { word: "for", startSec: 0.4, endSec: 0.6 },
        { word: "this", startSec: 0.6, endSec: 0.8 },
        { word: "drop", startSec: 0.8, endSec: 1.2 },
      ],
    });
  });

  it("renders PromoKitManager in ReleasesTab promos sub-tab, creates a kit via createPromoKitInputSchema, and revokes via revokePromoKitInputSchema", async () => {
    mockCreatePromoKit.mockClear();
    mockRevokePromoKit.mockClear();
    const onRefresh = vi.fn(async () => {});

    render(
      <ReleasesTab
        profile={MOCK_PROFILE}
        catalog={MOCK_CATALOG}
        campaigns={[]}
        posts={[]}
        brollClips={[]}
        promoKits={[
          {
            id: "kit-existing-1",
            token: "tok-existing-1",
            workspaceId: "ws-u-1",
            createdByUserId: "u-1",
            catalogItemId: "track-1",
            campaignId: null,
            title: "PHONKYZAAG — DJ Promo Pool",
            pressNote: "200 BPM uptempo promo.",
            requireFeedbackForDownload: true,
            allowMasterDownload: true,
            includeTeaserClips: true,
            viewsCount: 12,
            downloadsCount: 4,
            expiresAt: new Date("2027-01-10T00:00:00.000Z"),
            revokedAt: null,
            createdAt: NOW,
            trackTitle: "PHONKYZAAG",
            trackBpm: 200,
            artworkUrl: null,
            feedbackCount: 1,
            avgRating: 5,
            supportCount: 1,
            feedback: [
              {
                id: "fb-1",
                promoKitId: "kit-existing-1",
                recipientName: "DJ Alpha",
                recipientEmail: "alpha@club.fm",
                affiliation: "Club Alpha",
                rating: 5,
                willSupport: true,
                favoriteDropLabel: "1st Drop",
                comment: "Massive kick switch!",
                downloadedAt: NOW,
                createdAt: NOW,
              },
            ],
          },
        ]}
        connections={[]}
        activeSection="promos"
        onRefresh={onRefresh}
      />,
    );

    expect(screen.getByText("PHONKYZAAG — DJ Promo Pool")).toBeTruthy();
    expect(screen.getByText("DJ Alpha")).toBeTruthy();
    expect(screen.getByText("Massive kick switch!")).toBeTruthy();

    // Open Create Promo Kit dialog & submit
    fireEvent.click(screen.getByRole("button", { name: /New Promo Kit/i }));
    const noteInput = await screen.findByLabelText(/Press \/ DJ Note/i);
    fireEvent.change(noteInput, { target: { value: "Embargo until Friday." } });
    fireEvent.click(screen.getByRole("button", { name: /Create & Copy Link/i }));

    await waitFor(() => {
      expect(mockCreatePromoKit).toHaveBeenCalledTimes(1);
    });
    expect(mockCreatePromoKit.mock.calls[0]?.[0]?.data).toMatchObject({
      catalogItemId: "track-1",
      pressNote: "Embargo until Friday.",
      requireFeedbackForDownload: true,
    });

    // Revoke existing kit
    fireEvent.click(screen.getByRole("button", { name: /^Revoke$/i }));
    const confirmRevokeBtn = await screen.findByRole("button", { name: /Revoke Link/i });
    fireEvent.click(confirmRevokeBtn);

    await waitFor(() => {
      expect(mockRevokePromoKit).toHaveBeenCalledWith({
        data: { kitId: "kit-existing-1" },
      });
    });
  });

  it("auto-fills Track Editor fields via 1-Paste URL import validated against importTrackLinksInputSchema", async () => {
    mockImportTrackLinks.mockClear();
    const { UnifiedTrackEditorModal } = await import("./track-catalog-section");

    render(
      <UnifiedTrackEditorModal
        open={true}
        onOpenChange={() => {}}
        editingItem={null}
        profile={MOCK_PROFILE}
        onSaved={async () => {}}
      />,
    );

    const urlInput = screen.getByLabelText(/1-Paste Auto-Import/i);
    fireEvent.change(urlInput, {
      target: { value: "https://open.spotify.com/track/abc123" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Import$/i }));

    await waitFor(() => {
      expect(mockImportTrackLinks).toHaveBeenCalledWith({
        data: { url: "https://open.spotify.com/track/abc123" },
      });
    });

    await waitFor(() => {
      const titleInput = screen.getByLabelText(/^Title \*/i) as HTMLInputElement;
      expect(titleInput.value).toBe("IMPORTED ANTHEM");
    });
  });

  it("closes the client review loop in Review Inbox: renders timestamped client feedback, shares review links validated by createReviewLinkInputSchema, and shows live SSE render progress", async () => {
    mockCreateReviewLink.mockClear();
    const postWithFeedback: SocialPostRecord = {
      id: "post-feedback-1",
      userId: "u-1",
      workspaceId: "ws-u-1",
      contentMode: "music",
      campaignId: null,
      catalogItemId: "track-1",
      templateId: null,
      title: "PHONKYZAAG Drop Cut",
      status: "editing",
      reviewStatus: "needs_review",
      editMode: "single_take",
      platforms: ["instagram_reels", "tiktok"],
      pillar: "drop_showcase",
      scheduledFor: NOW,
      postedAt: null,
      sortOrder: 0,
      videoUrl: "/api/socials/media/renders/post-feedback-1.mp4",
      videoFileName: "drop-cut.mp4",
      videoSizeBytes: 2_400_000,
      thumbnailUrl: "/api/socials/media/thumbs/post-feedback-1.jpg",
      autoPublish: false,
      platformDeliveries: {},
      editRecipe: null,
      onScreenHookEn: "",
      onScreenHookFr: "",
      hookVariantsEn: {},
      hookVariantsFr: {},
      shotList: [],
      audioTimestamp: null,
      captionEn: "Hard zaag switch at 0:42",
      captionFr: "",
      ctaEn: "",
      ctaFr: "",
      hashtags: ["#uptempo"],
      platformCopy: {},
      autoFirstComment: true,
      firstCommentText: "",
      preFlightChecklist: {
        highResExport: true,
        coverFrameSelected: true,
        audioSynced: true,
        linkInBioUpdated: true,
      },
      publishedUrl: null,
      views: 0,
      likes: 0,
      saves: 0,
      shares: 0,
      comments: 0,
      performanceRating: null,
      retrospectiveNotes: null,
      rawCleanedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    };

    render(
      <StudioEventsProvider
        value={{
          connected: true,
          reconnecting: false,
          liveJobProgress: {
            "job-sse-1": {
              jobId: "job-sse-1",
              jobType: "render_video",
              postId: "post-feedback-1",
              progress: 72,
              stageLabel: "Burning kinetic beat zooms...",
            },
          },
        }}
      >
        <CreateReviewTab
          profile={MOCK_PROFILE}
          catalog={MOCK_CATALOG}
          posts={[postWithFeedback]}
          rawClips={[]}
          reviewComments={[
            {
              id: "cm-1",
              postId: "post-feedback-1",
              reviewLinkId: "rl-1",
              authorName: "Alex — Label A&R",
              authorRole: "external_reviewer",
              timestampSec: 4.2,
              body: "Hit the zoom harder right on the drop",
              decision: "changes_requested",
              resolvedAt: null,
              createdAt: NOW,
            },
          ]}
          connections={[]}
          hashtagPresets={[]}
          recentJobs={[]}
          nextAvailableSlot={NOW.toISOString()}
          onRefresh={async () => {}}
          onNavigateTab={() => {}}
        />
      </StudioEventsProvider>,
    );

    // Inline client feedback + CHANGES REQUESTED stamp + clickable @timecode pin
    expect(screen.getByText(/Client \/ Label Feedback \(1\)/i)).toBeTruthy();
    expect(screen.getByText("CHANGES REQUESTED")).toBeTruthy();
    expect(screen.getByText("Hit the zoom harder right on the drop")).toBeTruthy();
    expect(screen.getByRole("button", { name: "@0:04.2" })).toBeTruthy();

    // Live SSE progress propagated directly to the Review card
    expect(screen.getAllByText("Burning kinetic beat zooms...").length).toBeGreaterThan(0);
    expect(screen.getByText("72%")).toBeTruthy();

    // 1-click Share Review Link validates against createReviewLinkInputSchema
    fireEvent.click(screen.getByRole("button", { name: /Share Review/i }));
    await waitFor(() => {
      expect(mockCreateReviewLink).toHaveBeenCalledTimes(1);
    });
    expect(mockCreateReviewLink.mock.calls[0]?.[0]?.data).toMatchObject({
      postId: "post-feedback-1",
      allowApproval: true,
    });
  });

  it("preserves confident acoustic sync offset when snapping to a drop in Review Inbox Quick Tweak and flags >100 char titles with aria-invalid", () => {
    const analyzedTrack: ArtistCatalogItemRecord = {
      ...MOCK_CATALOG[0]!,
      audioAnalysis: {
        version: 3,
        durationSec: 120,
        sampleRate: 11025,
        bpm: 200,
        beatConfidence: 0.95,
        firstBeatSec: 0,
        beatsSec: [],
        barsSec: [],
        drops: [
          {
            id: "d1",
            kind: "drop",
            label: "1st Drop",
            startSec: 10,
            endSec: 28,
            dropImpactSec: 14,
            peakEnergy: 0.95,
          },
          {
            id: "d2",
            kind: "drop",
            label: "2nd Drop",
            startSec: 56,
            endSec: 74,
            dropImpactSec: 60,
            peakEnergy: 1,
          },
        ],
        energyEnvelope: [0.3, 0.8, 0.5, 1.0],
        envelopeStepSec: 30,
        analyzedAt: NOW.toISOString(),
      },
    };

    const syncedPost: SocialPostRecord = {
      id: "post-sync-1",
      userId: "u-1",
      workspaceId: "ws-u-1",
      contentMode: "music",
      campaignId: null,
      catalogItemId: "track-1",
      templateId: null,
      title: "Synced Drop Cut",
      status: "editing",
      reviewStatus: "needs_review",
      editMode: "single_take",
      platforms: ["instagram_reels"],
      pillar: "drop_showcase",
      scheduledFor: NOW,
      postedAt: null,
      sortOrder: 0,
      videoUrl: "/api/socials/media/renders/post-sync-1.mp4",
      videoFileName: "sync.mp4",
      videoSizeBytes: 1_500_000,
      thumbnailUrl: null,
      autoPublish: false,
      platformDeliveries: {},
      editRecipe: {
        mode: "single_take",
        preset: "punchy",
        colorGrade: "clean_natural",
        masterStartSec: 10.5,
        masterEndSec: 26.5,
        audioHeadroomDb: -1.5,
        burnHookOverlay: false,
        hookOverlayText: "",
        segments: [],
        fxEvents: [],
      },
      onScreenHookEn: "",
      onScreenHookFr: "",
      hookVariantsEn: {},
      hookVariantsFr: {},
      shotList: [],
      audioTimestamp: null,
      captionEn: "Caption",
      captionFr: "",
      ctaEn: "",
      ctaFr: "",
      hashtags: [],
      platformCopy: {},
      autoFirstComment: true,
      firstCommentText: "",
      preFlightChecklist: {
        highResExport: true,
        coverFrameSelected: true,
        audioSynced: true,
        linkInBioUpdated: true,
      },
      publishedUrl: null,
      views: 0,
      likes: 0,
      saves: 0,
      shares: 0,
      comments: 0,
      performanceRating: null,
      retrospectiveNotes: null,
      rawCleanedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    };

    render(
      <CreateReviewTab
        profile={MOCK_PROFILE}
        catalog={[analyzedTrack]}
        posts={[syncedPost]}
        rawClips={[
          {
            id: "raw-1",
            userId: "u-1",
            workspaceId: "ws-u-1",
            postId: "post-sync-1",
            storageKey: "raw/clip-1.mp4",
            fileName: "clip-1.mp4",
            sizeBytes: 1_200_000,
            durationSec: 22,
            width: 1080,
            height: 1920,
            fps: 30,
            detectedOffsetSec: 12.4,
            syncConfidence: 0.92,
            orderIndex: 0,
            createdAt: NOW,
          },
        ]}
        connections={[]}
        hashtagPresets={[]}
        recentJobs={[]}
        nextAvailableSlot={NOW.toISOString()}
        onRefresh={async () => {}}
        onNavigateTab={() => {}}
      />,
    );

    // Over-limit title sets aria-invalid + aria-describedby error text
    const titleInput = screen.getByLabelText(/^Title$/i) as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: "A".repeat(105) } });
    expect(titleInput.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText(/YouTube Shorts titles truncate above 100 characters/i)).toBeTruthy();

    // Open Edit & Sync and snap to 2nd Drop (dropImpactSec 60 -> leadIn 56.5s)
    fireEvent.click(screen.getByRole("button", { name: /Edit & Sync/i }));
    fireEvent.click(screen.getByRole("button", { name: /^2nd Drop \(1:00\)$/i }));

    const startInput = screen.getByLabelText(/Clip Start \(sec\)/i) as HTMLInputElement;
    const offsetInput = screen.getByLabelText(/Sync Offset \(sec\)/i) as HTMLInputElement;
    expect(startInput.value).toBe("56.5");
    // Confident acoustic sync offset (12.40s) MUST NOT be overwritten!
    expect(offsetInput.value).toBe("12.40");
    // Out-of-coverage warning explains why and offers opt-in override
    expect(screen.getByText(/Acoustic sync was preserved/i)).toBeTruthy();
  });

  it("supports roving tabIndex and ArrowRight keyboard navigation on StudioSubNav in AutopilotQueueTab", () => {
    render(
      <AutopilotQueueTab
        profile={MOCK_PROFILE}
        posts={[]}
        catalog={MOCK_CATALOG}
        connections={[]}
        recentJobs={[]}
        onRefresh={async () => {}}
        onNavigateTab={() => {}}
      />,
    );

    const calTab = screen.getByRole("tab", { name: /Queue & Calendar/i });
    const gridTab = screen.getByRole("tab", { name: /Visual Grid/i });
    expect(calTab.getAttribute("aria-selected")).toBe("true");
    expect(calTab.getAttribute("tabindex")).toBe("0");
    expect(gridTab.getAttribute("tabindex")).toBe("-1");

    fireEvent.keyDown(calTab, { key: "ArrowRight" });
    expect(gridTab.getAttribute("aria-selected")).toBe("true");
    expect(gridTab.getAttribute("tabindex")).toBe("0");
  });
});
