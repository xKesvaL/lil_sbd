import {
  IconAlertTriangle,
  IconChartBar,
  IconCheck,
  IconCopy,
  IconExternalLink,
  IconEye,
  IconFlame,
  IconGift,
  IconHeart,
  IconLayersSubtract,
  IconLink,
  IconLoader2,
  IconMusic,
  IconPlayerPlay,
  IconPlus,
  IconRefresh,
  IconShare3,
  IconShieldCheck,
  IconSparkles,
  IconTrash,
  IconTrophy,
  IconUserStar,
  IconX,
} from "@tabler/icons-react";
import { useEffect, useId, useMemo, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@lilsbd/ui/components/badge";
import { Button } from "@lilsbd/ui/components/button";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  type ChartConfig,
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  XAxis,
  YAxis,
} from "@lilsbd/ui/components/chart";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@lilsbd/ui/components/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@lilsbd/ui/components/empty";
import { Input } from "@lilsbd/ui/components/input";
import { Label } from "@lilsbd/ui/components/label";
import { Progress } from "@lilsbd/ui/components/progress";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@lilsbd/ui/components/table";
import type {
  ExperimentVariable,
  ReferralCodeRecord,
  ReviewLinkRecord,
  SocialPlatform,
  SocialPostRecord,
} from "@lilsbd/db/schema";
import { CTA_TYPE_LABELS, HOOK_STYLE_LABELS } from "#/lib/weekly-ai-sync";
import type {
  BuildingBlockStat,
  WorkspaceAnalyticsSummary,
} from "#/server/analytics.server";
import {
  createReviewLinkServerFn,
  recordManualPostMetricsServerFn,
  revokeReviewLinkServerFn,
  syncWorkspaceAnalyticsServerFn,
  updateDirectorConfigServerFn,
} from "#/server/socials";
import { BestTimeHeatmap } from "./best-time-heatmap";
import { GrowthExperimentsPanel } from "./growth-experiments-panel";
import { formatCompactNumber, PLATFORM_META } from "./social-constants";
import { ConfirmActionDialog, StudioSelect, StudioStamp, StudioSubNav } from "./studio-ui";
import { WeeklyAiSyncDialog } from "./weekly-ai-sync-dialog";
import { WeeklySyncBacklogPanel } from "./weekly-sync-backlog-panel";

interface AnalyticsGrowthTabProps {
  workspaceName: string;
  posts: SocialPostRecord[];
  analytics: WorkspaceAnalyticsSummary;
  reviewLinks: Array<ReviewLinkRecord & { postTitle: string; commentCount: number }>;
  referral: ReferralCodeRecord;
  onRefresh: () => Promise<void>;
}

type BuildingBlockTab = "presets" | "hookStyles" | "ctaTypes" | "modes";

const PLATFORM_BAR_COLORS: Record<string, string> = {
  instagram_reels: "var(--chart-1)",
  tiktok: "var(--chart-2)",
  youtube_shorts: "var(--chart-3)",
  instagram_story: "var(--chart-4)",
};

const platformChartConfig = {
  views: {
    label: "Views",
    color: "var(--chart-1)",
  },
} satisfies ChartConfig;

const modeChartConfig = {
  avgViews: {
    label: "Avg Views / Post",
    color: "var(--chart-1)",
  },
} satisfies ChartConfig;

export function AnalyticsGrowthTab({
  workspaceName,
  posts,
  analytics,
  reviewLinks,
  referral,
  onRefresh,
}: AnalyticsGrowthTabProps) {
  const idPrefix = useId();
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncErrors, setSyncErrors] = useState<string[]>([]);
  const [weeklySyncOpen, setWeeklySyncOpen] = useState(false);
  const [blockTab, setBlockTab] = useState<BuildingBlockTab>("presets");
  const [unretiringKey, setUnretiringKey] = useState<string | null>(null);

  const retiredVariantSet = useMemo(
    () =>
      new Set(
        analytics.directorState.config.retiredVariants.map((r) => `${r.variable}:${r.value}`),
      ),
    [analytics.directorState.config.retiredVariants],
  );

  // Log Metrics Dialog state
  const [logDialogOpen, setLogDialogOpen] = useState(false);
  const [logPostId, setLogPostId] = useState(posts[0]?.id ?? "");
  const [logPlatform, setLogPlatform] = useState<SocialPlatform>("instagram_reels");
  const [logViews, setLogViews] = useState("");
  const [logLikes, setLogLikes] = useState("");
  const [logShares, setLogShares] = useState("");
  const [logSaves, setLogSaves] = useState("");
  const [logDownstreamClicks, setLogDownstreamClicks] = useState("");
  const [logCompletion, setLogCompletion] = useState("");
  const [isLoggingMetrics, setIsLoggingMetrics] = useState(false);

  // Approval links state
  const [sharePostId, setSharePostId] = useState(posts[0]?.id ?? "");
  const [shareLabel, setShareLabel] = useState(`${workspaceName} — Client Review`);
  const [isCreatingLink, setIsCreatingLink] = useState(false);
  const [copiedLinkId, setCopiedLinkId] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<{ id: string; title: string } | null>(null);
  const [isRevokingLink, setIsRevokingLink] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [clientOrigin, setClientOrigin] = useState("");

  useEffect(() => {
    setClientOrigin(window.location.origin);
  }, []);

  const referralUrl = clientOrigin
    ? `${clientOrigin}/login?ref=${encodeURIComponent(referral.code)}`
    : `/login?ref=${encodeURIComponent(referral.code)}`;

  const platformChartData = useMemo(
    () =>
      analytics.platformBreakdown.map((row) => ({
        platform: row.platform,
        label: PLATFORM_META[row.platform]?.label ?? row.platform,
        views: row.views,
        engagementRatePct: row.engagementRatePct,
        postsTracked: row.postsTracked,
        fill: PLATFORM_BAR_COLORS[row.platform] ?? "var(--chart-1)",
      })),
    [analytics.platformBreakdown],
  );

  const modeSummary = useMemo(() => {
    const music = analytics.modeComparison.find((m) => m.mode === "music");
    const creator = analytics.modeComparison.find((m) => m.mode === "creator_brand");
    const totalModeViews = (music?.totalViews ?? 0) + (creator?.totalViews ?? 0);
    const musicShare =
      totalModeViews > 0 ? Math.round(((music?.totalViews ?? 0) / totalModeViews) * 100) : 0;
    const creatorShare = totalModeViews > 0 ? 100 - musicShare : 0;

    // Require at least 2 tracked posts in BOTH modes before declaring a mode leader
    let winner: { label: string; deltaPct: number } | null = null;
    if (music && creator && music.postsTracked >= 2 && creator.postsTracked >= 2) {
      if (music.avgViewsPerPost > creator.avgViewsPerPost && creator.avgViewsPerPost > 0) {
        winner = {
          label: "Music Mode leads",
          deltaPct: Math.round(
            ((music.avgViewsPerPost - creator.avgViewsPerPost) / creator.avgViewsPerPost) * 100,
          ),
        };
      } else if (creator.avgViewsPerPost > music.avgViewsPerPost && music.avgViewsPerPost > 0) {
        winner = {
          label: "Creator Brand leads",
          deltaPct: Math.round(
            ((creator.avgViewsPerPost - music.avgViewsPerPost) / music.avgViewsPerPost) * 100,
          ),
        };
      }
    }

    const chartData = [
      {
        mode: "Music Mode",
        avgViews: music?.avgViewsPerPost ?? 0,
        fill: "var(--chart-1)",
      },
      {
        mode: "Creator Brand",
        avgViews: creator?.avgViewsPerPost ?? 0,
        fill: "var(--chart-3)",
      },
    ];

    return { music, creator, totalModeViews, musicShare, creatorShare, winner, chartData };
  }, [analytics.modeComparison]);

  const activeBlockRows: BuildingBlockStat[] = useMemo(() => {
    return analytics.buildingBlocks[blockTab] ?? [];
  }, [analytics.buildingBlocks, blockTab]);

  const topHook = analytics.topPosts.find((p) => p.hookText?.trim())?.hookText ?? null;
  const referralMilestoneGoal = Math.max(5, Math.ceil((referral.signupsCount + 1) / 5) * 5);
  const referralProgressPct = Math.min(
    100,
    Math.round((referral.signupsCount / referralMilestoneGoal) * 100),
  );

  const { directorState } = analytics;
  const { sampleGate } = directorState;

  const handleSyncAnalytics = async () => {
    setIsSyncing(true);
    setSyncErrors([]);
    try {
      const res = await syncWorkspaceAnalyticsServerFn();
      await onRefresh();
      const errs = res.errors ?? [];
      if (errs.length > 0) {
        setSyncErrors(errs);
      }

      if (res.syncedCount > 0 && errs.length === 0) {
        toast.success(`Synced live metrics for ${res.syncedCount} channel post(s).`);
      } else if (res.syncedCount > 0 && errs.length > 0) {
        toast.warning(
          `Synced ${res.syncedCount} post(s), with ${errs.length} channel issue${errs.length === 1 ? "" : "s"}.`,
          { description: errs[0] },
        );
      } else if (errs.length > 0) {
        toast.error("Channel sync failed", { description: errs[0] });
      } else if ((res.checkedCount ?? 0) === 0) {
        toast.info(
          "No published YouTube, Instagram, or TikTok posts found to sync yet. Use Log Metrics for manually posted clips.",
        );
      } else {
        toast.info("No newly published YouTube, Instagram, or TikTok metrics available to sync yet.");
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not sync analytics";
      setSyncErrors([message]);
      toast.error(message);
    } finally {
      setIsSyncing(false);
    }
  };

  const handleLogManualSnapshot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!logPostId) {
      toast.error("Select a post first.");
      return;
    }
    const views = Number.parseInt(logViews, 10);
    if (!Number.isFinite(views) || views < 0) {
      toast.error("Enter a valid view count.");
      return;
    }
    setIsLoggingMetrics(true);
    try {
      await recordManualPostMetricsServerFn({
        data: {
          postId: logPostId,
          platform: logPlatform,
          views,
          likes: Number.parseInt(logLikes, 10) || 0,
          shares: Number.parseInt(logShares, 10) || 0,
          saves: Number.parseInt(logSaves, 10) || 0,
          downstreamClicks: Number.parseInt(logDownstreamClicks, 10) || 0,
          completionRatePct: logCompletion ? Number.parseFloat(logCompletion) : null,
        },
      });
      setLogViews("");
      setLogLikes("");
      setLogShares("");
      setLogSaves("");
      setLogDownstreamClicks("");
      setLogCompletion("");
      setLogDialogOpen(false);
      await onRefresh();
      toast.success("Performance snapshot logged — AI Director insights updated.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not log metrics");
    } finally {
      setIsLoggingMetrics(false);
    }
  };

  const handleUnretireVariant = async (variable: ExperimentVariable, value: string) => {
    const key = `${variable}:${value}`;
    setUnretiringKey(key);
    try {
      await updateDirectorConfigServerFn({
        data: { unretireVariant: { variable, value } },
      });
      await onRefresh();
      toast.success(`Re-enabled "${value}" in AI Director.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not re-enable variant");
    } finally {
      setUnretiringKey(null);
    }
  };

  const handleCreateReviewLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sharePostId) {
      toast.error("Select a post to share.");
      return;
    }
    setIsCreatingLink(true);
    try {
      const link = await createReviewLinkServerFn({
        data: {
          postId: sharePostId,
          label: shareLabel.trim() || "Client / Label Review",
          allowApproval: true,
          expiresInDays: 14,
        },
      });
      const url = `${window.location.origin}/review/${link.token}`;
      await navigator.clipboard?.writeText(url).catch(() => {});
      await onRefresh();
      toast.success("Approval link created and copied to clipboard", { description: url });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create link");
    } finally {
      setIsCreatingLink(false);
    }
  };

  const handleCopyReviewLink = async (token: string, id: string) => {
    const url = `${window.location.origin}/review/${token}`;
    await navigator.clipboard?.writeText(url).catch(() => {});
    setCopiedLinkId(id);
    setTimeout(() => setCopiedLinkId((cur) => (cur === id ? null : cur)), 1800);
    toast.success("Review link copied");
  };

  const handleConfirmRevokeLink = async () => {
    if (!revokeTarget) return;
    setIsRevokingLink(true);
    try {
      await revokeReviewLinkServerFn({ data: { linkId: revokeTarget.id } });
      await onRefresh();
      toast.success("Approval link revoked");
      setRevokeTarget(null);
    } catch {
      toast.error("Could not revoke review link");
    } finally {
      setIsRevokingLink(false);
    }
  };

  const copyReferralLink = async () => {
    await navigator.clipboard?.writeText(referralUrl).catch(() => {});
    setCopiedCode(true);
    setTimeout(() => setCopiedCode(false), 2000);
    toast.success("Referral invite link copied");
  };

  const totalInteractions =
    analytics.totalLikes + analytics.totalComments + analytics.totalShares + analytics.totalSaves;
  const trackingCoveragePct =
    analytics.publishedPostsCount > 0
      ? Math.min(100, Math.round((analytics.trackedPostsCount / analytics.publishedPostsCount) * 100))
      : 0;

  return (
    <div className="space-y-7">
      {/* 1. Header & KPI Ledger */}
      <section className="space-y-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="space-y-0.5">
            <h2 className="text-lg font-semibold tracking-tight text-foreground">
              Performance &amp; Growth · {workspaceName}
            </h2>
            <p className="text-xs text-muted-foreground">
              Active experimentation engine &amp; weekly BYO-AI sync loop feeding verified insights back into AI Director.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {posts.length > 0 ? (
              <Button size="sm" variant="outline" onClick={() => setLogDialogOpen(true)}>
                <IconPlus className="size-3.5" />
                <span>Log Metrics</span>
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="outline"
              disabled={isSyncing}
              onClick={() => void handleSyncAnalytics()}
            >
              {isSyncing ? (
                <IconLoader2 className="size-3.5 animate-spin" />
              ) : (
                <IconRefresh className="size-3.5" />
              )}
              <span>Sync Channels</span>
            </Button>
            <Button size="sm" onClick={() => setWeeklySyncOpen(true)}>
              <IconSparkles className="size-3.5" />
              <span>Weekly AI Sync</span>
            </Button>
          </div>
        </div>

        {/* Sync Diagnostics Banner */}
        {syncErrors.length > 0 ? (
          <div
            role="alert"
            className="flex items-start justify-between gap-3 rounded-[4px] border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs text-amber-100"
          >
            <div className="flex items-start gap-2.5">
              <IconAlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-300" />
              <div className="space-y-1">
                <p className="font-semibold text-amber-100">
                  Channel sync reported {syncErrors.length} issue{syncErrors.length === 1 ? "" : "s"}
                </p>
                <ul className="list-disc space-y-0.5 pl-4 text-amber-200/90">
                  {syncErrors.map((err) => (
                    <li key={err}>{err}</li>
                  ))}
                </ul>
              </div>
            </div>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Dismiss sync issues"
              onClick={() => setSyncErrors([])}
              className="shrink-0 text-amber-200 hover:bg-amber-500/20 hover:text-amber-100"
            >
              <IconX className="size-3.5" />
            </Button>
          </div>
        ) : null}

        {/* 5-Column Hairline KPI Ledger */}
        <div className="grid grid-cols-2 divide-y divide-border border-y border-border bg-card/45 lg:grid-cols-5 lg:divide-x lg:divide-y-0">
          {[
            {
              label: "Total Views",
              value: formatCompactNumber(analytics.totalViews),
              meta: `${formatCompactNumber(analytics.totalLikes)} likes`,
              Icon: IconEye,
            },
            {
              label: "Engagement Rate",
              value: `${analytics.engagementRatePct}%`,
              meta: `${formatCompactNumber(totalInteractions)} interactions`,
              Icon: IconHeart,
            },
            {
              label: "Avg Completion",
              value:
                analytics.avgCompletionRatePct !== null
                  ? `${analytics.avgCompletionRatePct}%`
                  : "—",
              meta:
                analytics.avgCompletionRatePct !== null
                  ? "Watch-through"
                  : "Not reported yet",
              Icon: IconPlayerPlay,
            },
            {
              label: "Shares, Saves & Clicks",
              value: formatCompactNumber(analytics.totalShares + analytics.totalSaves),
              meta:
                analytics.totalDownstreamClicks > 0
                  ? `${formatCompactNumber(analytics.totalDownstreamClicks)} clicks (${analytics.clickThroughRatePct ?? 0}% CTR)`
                  : `${formatCompactNumber(analytics.totalShares)} sh · ${formatCompactNumber(analytics.totalSaves)} sv`,
              Icon: IconShare3,
            },
            {
              label: "Tracked Posts",
              value: `${analytics.trackedPostsCount} / ${analytics.publishedPostsCount}`,
              meta: sampleGate.isMet
                ? `${trackingCoveragePct}% coverage · gate met`
                : `Baseline: ${sampleGate.currentTrackedPosts}/${sampleGate.minTrackedPosts} posts`,
              Icon: IconFlame,
            },
          ].map((stat) => (
            <div key={stat.label} className="px-4 py-3.5">
              <div className="flex items-center justify-between gap-2 text-muted-foreground">
                <span className="text-[11px] font-medium">{stat.label}</span>
                <stat.Icon className="size-3.5 shrink-0 opacity-75" />
              </div>
              <p className="mt-1.5 font-mono text-2xl font-semibold tracking-tight text-foreground tabular-nums">
                {stat.value}
              </p>
              <p className="mt-0.5 font-mono text-[11px] text-muted-foreground tabular-nums">
                {stat.meta}
              </p>
            </div>
          ))}
        </div>

        {/* Closed-Loop AI Director Intelligence Strip (Sample-Gated + 80/20 Policy + Guardrails) */}
        <div className="rounded-[4px] border border-primary/40 bg-well p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <IconSparkles className="size-4 text-violet-300" />
              <span className="text-xs font-semibold text-foreground">
                Closed-Loop AI Director Intelligence
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {sampleGate.isMet ? (
                <StudioStamp tone="success" dot>
                  {directorState.exploitRatioPct}/{directorState.exploreRatioPct} Loop Active
                </StudioStamp>
              ) : (
                <StudioStamp tone="warning" dot>
                  Gathering Baseline ({sampleGate.currentTrackedPosts}/{sampleGate.minTrackedPosts}{" "}
                  posts)
                </StudioStamp>
              )}

              {analytics.winningPreset ? (
                <StudioStamp tone="brand" className="capitalize">
                  Winning Preset: {analytics.winningPreset}
                </StudioStamp>
              ) : directorState.config.preferredPreset ? (
                <StudioStamp tone="brand" className="capitalize">
                  Sync Bias: {directorState.config.preferredPreset}
                </StudioStamp>
              ) : null}

              {modeSummary.winner ? (
                <StudioStamp tone="success">
                  {modeSummary.winner.label} (+{modeSummary.winner.deltaPct}%)
                </StudioStamp>
              ) : null}

              <StudioStamp tone={directorState.nextSlotArm === "explore" ? "info" : "neutral"}>
                Next Clip: {directorState.nextSlotArm === "explore" ? "Explore (20%)" : "Exploit (80%)"}
              </StudioStamp>
            </div>
          </div>

          {!sampleGate.isMet ? (
            <div className="mt-3 space-y-2.5 border-t border-border pt-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-foreground">
                  Still gathering baseline data — AI Director will not lock a winning preset until at least{" "}
                  <strong className="font-mono">{sampleGate.minTrackedPosts}</strong> tracked posts and{" "}
                  <strong className="font-mono">
                    {formatCompactNumber(sampleGate.minViewsThreshold)}
                  </strong>{" "}
                  views are logged.
                </p>
                <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                  {sampleGate.currentTrackedPosts}/{sampleGate.minTrackedPosts} posts ·{" "}
                  {formatCompactNumber(sampleGate.currentTotalViews)}/
                  {formatCompactNumber(sampleGate.minViewsThreshold)} views
                </span>
              </div>
              <Progress value={sampleGate.progressPct} className="h-1.5" />
              {directorState.leadingPresetCandidate ? (
                <p className="text-[11px] text-muted-foreground">
                  Early unconfirmed signal:{" "}
                  <span className="font-medium text-foreground capitalize">
                    {directorState.leadingPresetCandidate.preset}
                  </span>{" "}
                  ({formatCompactNumber(directorState.leadingPresetCandidate.avgViews)} avg views across{" "}
                  {directorState.leadingPresetCandidate.postsTracked} post
                  {directorState.leadingPresetCandidate.postsTracked === 1 ? "" : "s"} — held open until baseline gate clears).
                </p>
              ) : null}
            </div>
          ) : (
            <div className="mt-3 grid divide-y divide-border border-t border-border pt-3 text-xs sm:grid-cols-3 sm:divide-x sm:divide-y-0">
              <div className="pb-2.5 sm:pr-4 sm:pb-0">
                <p className="text-[11px] font-medium text-muted-foreground">
                  Exploit Formula ({directorState.exploitRatioPct}%)
                </p>
                <p className="mt-0.5 text-foreground">
                  {directorState.config.preferredPreset || analytics.winningPreset
                    ? `Favoring "${directorState.config.preferredPreset ?? analytics.winningPreset}" pacing${
                        directorState.config.preferredHookStyle
                          ? ` + ${HOOK_STYLE_LABELS[directorState.config.preferredHookStyle]} hooks`
                          : ""
                      } (rolling baseline: ${formatCompactNumber(directorState.rollingBaseline.avgViewsPerPost)} avg views).`
                    : `Using workspace default pacing across ${directorState.rollingBaseline.postsInWindow} baseline clips (${formatCompactNumber(directorState.rollingBaseline.avgViewsPerPost)} avg views).`}
                </p>
              </div>
              <div className="py-2.5 sm:px-4 sm:py-0">
                <p className="text-[11px] font-medium text-muted-foreground">
                  Explore Allocation ({directorState.exploreRatioPct}%)
                </p>
                <p className="mt-0.5 text-foreground">{directorState.nextSlotSummary}</p>
              </div>
              <div className="pt-2.5 sm:pt-0 sm:pl-4">
                <p className="text-[11px] font-medium text-muted-foreground">
                  Top-Performing Hook Pattern
                </p>
                <p className="mt-0.5 truncate text-foreground">
                  {topHook
                    ? `"${topHook}"`
                    : "Add on-screen hooks in Create & Review to surface your highest-converting opener."}
                </p>
              </div>
            </div>
          )}

          {/* Safety Guardrail Alerts */}
          {directorState.guardrailAlerts.length > 0 ? (
            <div className="mt-3 space-y-2 border-t border-border pt-3">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-rose-200">
                <IconShieldCheck className="size-3.5 text-rose-300" />
                <span>Safety Guardrail Flags ({directorState.guardrailAlerts.length})</span>
              </div>
              <div className="space-y-1.5">
                {directorState.guardrailAlerts.map((alert) => {
                  const key = `${alert.variable}:${alert.value}`;
                  const isPersistedRetired = retiredVariantSet.has(key);
                  return (
                    <div
                      key={key}
                      className={`flex flex-wrap items-center justify-between gap-2 rounded-[4px] border px-3 py-2 text-xs ${
                        alert.severity === "retired"
                          ? "border-rose-500/35 bg-rose-500/10 text-rose-100"
                          : "border-amber-500/35 bg-amber-500/10 text-amber-100"
                      }`}
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <StudioStamp tone={alert.severity === "retired" ? "danger" : "warning"}>
                            {alert.severity === "retired" ? "Auto-Retired" : "Performance Warning"}
                          </StudioStamp>
                          <span className="font-medium">{alert.label}</span>
                          <span className="font-mono text-[11px] opacity-85 tabular-nums">
                            ({alert.deltaPct}% vs baseline)
                          </span>
                        </div>
                        <p className="text-[11px] opacity-90">{alert.reason}</p>
                      </div>
                      {isPersistedRetired ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={unretiringKey === key}
                          onClick={() => void handleUnretireVariant(alert.variable, alert.value)}
                        >
                          {unretiringKey === key ? (
                            <IconLoader2 className="size-3.5 animate-spin" />
                          ) : null}
                          <span>Re-enable</span>
                        </Button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>
      </section>

      {/* 2. Active Experiments & Explore Queue */}
      <GrowthExperimentsPanel
        experiments={analytics.experiments}
        autoSuggested={directorState.autoSuggestedExperiment}
        exploreRatioPct={directorState.exploreRatioPct}
        onRefresh={onRefresh}
      />

      {/* 2B. Best Posting Times & Background Auto-Sync */}
      {analytics.postingTimes ? (
        <BestTimeHeatmap postingTimes={analytics.postingTimes} onRefresh={onRefresh} />
      ) : null}

      {/* 3. Building Blocks Attribution (Hook Style, Pacing Preset, CTA, Mode) */}
      <section className="space-y-4 border-t border-border pt-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <IconLayersSubtract className="size-4.5 text-violet-300" />
            <div>
              <h3 className="text-sm font-semibold text-foreground">
                Modular Building Blocks Attribution
              </h3>
              <p className="text-xs text-muted-foreground">
                Isolate which video component (pacing, hook style, CTA, or mode) drives retention and clicks vs. rolling baseline
              </p>
            </div>
          </div>
          {directorState.rollingBaseline.postsInWindow > 0 ? (
            <StudioStamp tone="neutral">
              Baseline: {formatCompactNumber(directorState.rollingBaseline.avgViewsPerPost)} avg views
            </StudioStamp>
          ) : null}
        </div>

        <StudioSubNav<BuildingBlockTab>
          ariaLabel="Building block attribution dimensions"
          value={blockTab}
          onChange={setBlockTab}
          items={[
            {
              id: "presets",
              label: "Pacing Presets",
              count: analytics.buildingBlocks.presets.filter((b) => b.postsTracked > 0).length,
            },
            {
              id: "hookStyles",
              label: "Hook Styles",
              count: analytics.buildingBlocks.hookStyles.length,
            },
            {
              id: "ctaTypes",
              label: "CTAs",
              count: analytics.buildingBlocks.ctaTypes.length,
            },
            {
              id: "modes",
              label: "Content Modes",
              count: analytics.buildingBlocks.modes.filter((b) => b.postsTracked > 0).length,
            },
          ]}
        />

        {analytics.trackedPostsCount === 0 || activeBlockRows.length === 0 ? (
          <Empty className="rounded-[4px] border border-dashed border-border bg-well/60 py-7">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <IconLayersSubtract />
              </EmptyMedia>
              <EmptyTitle>No building-block data yet</EmptyTitle>
              <EmptyDescription>
                Sync channels or log metrics to attribute views, completion rates, and downstream clicks across pacing presets, hooks, and CTAs.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="rounded-[4px] border border-border bg-well/55">
            <Table>
              <TableHeader>
                <TableRow className="border-border/70 hover:bg-transparent">
                  <TableHead className="text-xs">Component</TableHead>
                  <TableHead className="text-right text-xs">Posts</TableHead>
                  <TableHead className="text-right text-xs">Avg Views</TableHead>
                  <TableHead className="text-right text-xs">Eng %</TableHead>
                  <TableHead className="text-right text-xs">Comp %</TableHead>
                  <TableHead className="text-right text-xs">Clicks</TableHead>
                  <TableHead className="text-right text-xs">vs. Baseline</TableHead>
                  <TableHead className="text-right text-xs">Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {activeBlockRows.map((row) => (
                  <TableRow key={`${row.variable}-${row.value}`} className="border-border/60">
                    <TableCell className="text-xs font-medium text-foreground">
                      {row.label}
                    </TableCell>
                    <TableCell className="text-right font-mono text-xs tabular-nums text-muted-foreground">
                      {row.postsTracked}
                    </TableCell>
                    <TableCell className="text-right font-mono text-xs font-semibold tabular-nums text-foreground">
                      {row.postsTracked > 0 ? formatCompactNumber(row.avgViews) : "—"}
                    </TableCell>
                    <TableCell className="text-right font-mono text-xs tabular-nums text-muted-foreground">
                      {row.postsTracked > 0 ? `${row.engagementRatePct}%` : "—"}
                    </TableCell>
                    <TableCell className="text-right font-mono text-xs tabular-nums text-muted-foreground">
                      {row.avgCompletionRatePct !== null ? `${row.avgCompletionRatePct}%` : "—"}
                    </TableCell>
                    <TableCell className="text-right font-mono text-xs tabular-nums text-muted-foreground">
                      {row.downstreamClicks > 0
                        ? `${formatCompactNumber(row.downstreamClicks)}${row.ctrPct !== null ? ` (${row.ctrPct}%)` : ""}`
                        : "—"}
                    </TableCell>
                    <TableCell className="text-right font-mono text-xs tabular-nums">
                      {row.baselineDeltaPct !== null ? (
                        <span
                          className={
                            row.baselineDeltaPct >= 10
                              ? "text-emerald-300"
                              : row.baselineDeltaPct <= -35
                                ? "text-rose-300"
                                : "text-muted-foreground"
                          }
                        >
                          {row.baselineDeltaPct > 0 ? "+" : ""}
                          {row.baselineDeltaPct}%
                        </span>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      {row.guardrailStatus === "retired" ? (
                        <StudioStamp tone="danger">Retired</StudioStamp>
                      ) : row.guardrailStatus === "warning" ? (
                        <StudioStamp tone="warning">Watch</StudioStamp>
                      ) : row.postsTracked === 0 ? (
                        <StudioStamp tone="neutral">Untested</StudioStamp>
                      ) : row.guardrailStatus === "insufficient_sample" ? (
                        <StudioStamp tone="neutral">Gathering</StudioStamp>
                      ) : (
                        <StudioStamp tone="success">Healthy</StudioStamp>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </section>

      {/* 4. Platform Breakdown Chart + Music vs Creator Brand Comparison */}
      <div className="grid gap-8 border-t border-border pt-6 lg:grid-cols-2">
        <section className="flex flex-col">
          <div className="mb-4 flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-foreground">Platform Breakdown</h3>
              <p className="text-xs text-muted-foreground">
                Views and engagement distribution across publishing channels
              </p>
            </div>
            <StudioStamp tone="neutral">
              {analytics.platformBreakdown.length} active
            </StudioStamp>
          </div>

          {platformChartData.length === 0 ? (
            <Empty className="flex-1 border border-dashed border-border/70 bg-background/40 py-8">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <IconChartBar />
                </EmptyMedia>
                <EmptyTitle>No channel metrics yet</EmptyTitle>
                <EmptyDescription>
                  Sync connected YouTube, Instagram, or TikTok channels, or log a manual snapshot.
                </EmptyDescription>
              </EmptyHeader>
              {posts.length > 0 ? (
                <Button size="sm" variant="outline" onClick={() => setLogDialogOpen(true)}>
                  <IconPlus className="size-3.5" />
                  <span>Log First Snapshot</span>
                </Button>
              ) : null}
            </Empty>
          ) : (
            <div className="space-y-4">
              <ChartContainer config={platformChartConfig} className="h-[190px] w-full aspect-auto">
                <BarChart
                  data={platformChartData}
                  layout="vertical"
                  margin={{ top: 4, right: 16, left: 4, bottom: 4 }}
                >
                  <CartesianGrid
                    horizontal={false}
                    strokeDasharray="3 3"
                    stroke="rgba(255,255,255,0.08)"
                  />
                  <YAxis
                    dataKey="label"
                    type="category"
                    tickLine={false}
                    axisLine={false}
                    width={108}
                    tick={{ fontSize: 11 }}
                  />
                  <XAxis
                    type="number"
                    tickLine={false}
                    axisLine={false}
                    tickFormatter={(v) => formatCompactNumber(Number(v))}
                    tick={{ fontSize: 11 }}
                  />
                  <ChartTooltip
                    cursor={{ fill: "rgba(255,255,255,0.04)" }}
                    content={<ChartTooltipContent hideLabel />}
                  />
                  <Bar dataKey="views" radius={[0, 6, 6, 0]} maxBarSize={26}>
                    {platformChartData.map((entry) => (
                      <Cell key={entry.platform} fill={entry.fill} />
                    ))}
                  </Bar>
                </BarChart>
              </ChartContainer>

              <div className="space-y-2 border-t border-border/65 pt-3">
                {analytics.platformBreakdown.map((row) => {
                  const meta = PLATFORM_META[row.platform];
                  const sharePct =
                    analytics.totalViews > 0
                      ? Math.round((row.views / analytics.totalViews) * 100)
                      : 0;
                  return (
                    <div
                      key={row.platform}
                      className="rounded-lg border border-border/65 bg-background/50 p-2.5 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          {meta ? <meta.Icon className="size-4 text-violet-300" /> : null}
                          <span className="font-medium text-foreground">
                            {meta?.label ?? row.platform}
                          </span>
                          <span className="text-[0.7rem] text-muted-foreground">
                            ({row.postsTracked} post{row.postsTracked === 1 ? "" : "s"})
                          </span>
                        </div>
                        <div className="font-mono text-right tabular-nums">
                          <span className="font-semibold text-foreground">
                            {formatCompactNumber(row.views)}
                          </span>
                          <span className="ml-2 text-muted-foreground">
                            {row.engagementRatePct}% eng
                            {row.avgCompletionRatePct !== null
                              ? ` · ${row.avgCompletionRatePct}% comp`
                              : ""}
                          </span>
                        </div>
                      </div>
                      <Progress value={sharePct} className="mt-2 h-1.5" />
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </section>

        <section className="flex flex-col lg:border-l lg:border-border lg:pl-8">
          <div className="mb-4 flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-foreground">
                Music Mode vs. Creator Brand Mode
              </h3>
              <p className="text-xs text-muted-foreground">
                Compare beat-synced release promos against talking-head brand content
              </p>
            </div>
            {modeSummary.winner ? (
              <Badge className="border-primary/40 bg-primary/20 text-[0.7rem] text-violet-200">
                +{modeSummary.winner.deltaPct}% avg
              </Badge>
            ) : analytics.trackedPostsCount > 0 ? (
              <StudioStamp tone="neutral">
                {(modeSummary.creator?.postsTracked ?? 0) === 0
                  ? "Creator Brand untested"
                  : "Gathering split"}
              </StudioStamp>
            ) : null}
          </div>

          {analytics.trackedPostsCount === 0 ? (
            <Empty className="flex-1 rounded-[4px] border border-dashed border-border bg-well/60 py-8">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <IconMusic />
                </EmptyMedia>
                <EmptyTitle>No mode comparison yet</EmptyTitle>
                <EmptyDescription>
                  Publish or log metrics on Music Mode and Creator Brand posts to compare average views and engagement side by side.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <>
              {/* Proportional Share Split Bar (honest 0% when untested — never fabricated 50/50) */}
              <div className="mb-4 space-y-1.5">
                <div className="flex items-center justify-between text-[0.7rem] font-medium">
                  <span className="flex items-center gap-1.5 text-violet-200">
                    <IconMusic className="size-3.5" />
                    Music Mode ({modeSummary.musicShare}%)
                  </span>
                  <span className="flex items-center gap-1.5 text-sky-200">
                    Creator Brand ({modeSummary.creatorShare}%)
                    <IconUserStar className="size-3.5" />
                  </span>
                </div>
                <div className="flex h-2 w-full overflow-hidden rounded-full bg-well">
                  <div
                    className="bg-primary transition-all"
                    style={{ width: `${modeSummary.musicShare}%` }}
                  />
                  <div
                    className="bg-sky-400/80 transition-all"
                    style={{ width: `${modeSummary.creatorShare}%` }}
                  />
                </div>
                {(modeSummary.creator?.postsTracked ?? 0) === 0 ? (
                  <p className="text-[11px] text-muted-foreground">
                    Creator Brand Mode has 0 tracked posts — activate the 20% Explore experiment above to benchmark it against Music Mode.
                  </p>
                ) : null}
              </div>

              <ChartContainer config={modeChartConfig} className="h-[155px] w-full aspect-auto">
                <BarChart
                  data={modeSummary.chartData}
                  margin={{ top: 8, right: 12, left: 0, bottom: 0 }}
                >
                  <CartesianGrid
                    vertical={false}
                    strokeDasharray="3 3"
                    stroke="rgba(255,255,255,0.08)"
                  />
                  <XAxis dataKey="mode" tickLine={false} axisLine={false} tick={{ fontSize: 11 }} />
                  <YAxis
                    tickLine={false}
                    axisLine={false}
                    tickFormatter={(v) => formatCompactNumber(Number(v))}
                    tick={{ fontSize: 11 }}
                  />
                  <ChartTooltip
                    cursor={{ fill: "rgba(255,255,255,0.04)" }}
                    content={<ChartTooltipContent />}
                  />
                  <Bar dataKey="avgViews" radius={[4, 4, 0, 0]} maxBarSize={56}>
                    {modeSummary.chartData.map((entry) => (
                      <Cell key={entry.mode} fill={entry.fill} />
                    ))}
                  </Bar>
                </BarChart>
              </ChartContainer>

              <div className="mt-4 grid grid-cols-2 divide-x divide-border border-y border-border bg-card/45 text-xs">
                {analytics.modeComparison.map((item) => (
                  <div key={item.mode} className="space-y-1 px-4 py-3">
                    <div className="flex items-center gap-1.5 font-medium text-foreground">
                      {item.mode === "music" ? (
                        <IconMusic className="size-3.5 text-violet-300" />
                      ) : (
                        <IconUserStar className="size-3.5 text-sky-300" />
                      )}
                      <span>{item.mode === "music" ? "Music Mode" : "Creator Brand"}</span>
                    </div>
                    <p className="font-mono text-lg font-semibold text-foreground tabular-nums">
                      {item.postsTracked > 0 ? formatCompactNumber(item.avgViewsPerPost) : "—"}
                      <span className="ml-1 font-sans text-[11px] font-normal text-muted-foreground">
                        {item.postsTracked > 0 ? "avg views" : "untested"}
                      </span>
                    </p>
                    <p className="font-mono text-[11px] text-muted-foreground tabular-nums">
                      {item.postsTracked} tracked
                      {item.postsTracked > 0 ? ` · ${item.engagementRatePct}% eng` : ""}
                    </p>
                  </div>
                ))}
              </div>
            </>
          )}
        </section>
      </div>

      {/* 5. Weekly AI Digest & SaaS Feature Ideas Backlog */}
      <WeeklySyncBacklogPanel
        latestDigest={analytics.latestWeeklyDigest}
        weeklyDigestsCount={analytics.weeklyDigestsCount}
        featureIdeas={analytics.featureIdeas}
        onOpenWeeklySync={() => setWeeklySyncOpen(true)}
        onRefresh={onRefresh}
      />

      {/* 6. Top Performing Posts Leaderboard */}
      <section className="border-t border-border pt-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <IconTrophy className="size-4.5 text-violet-300" />
            <div>
              <h3 className="text-sm font-semibold text-foreground">Top Performing Posts</h3>
              <p className="text-xs text-muted-foreground">
                Ranked by cross-platform reach with modular hook, CTA, preset, and retention breakdown
              </p>
            </div>
          </div>
          <StudioStamp tone="neutral">Top {analytics.topPosts.length}</StudioStamp>
        </div>

        {analytics.topPosts.length === 0 ? (
          <Empty className="rounded-[4px] border border-dashed border-border bg-well/60 py-8">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <IconTrophy />
              </EmptyMedia>
              <EmptyTitle>No ranked posts yet</EmptyTitle>
              <EmptyDescription>
                Once posts have synced or logged snapshots, your top hooks and presets appear here.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="rounded-[4px] border border-border bg-well/55">
            <Table>
              <TableHeader>
                <TableRow className="border-border/70 hover:bg-transparent">
                  <TableHead className="w-10 text-xs">#</TableHead>
                  <TableHead className="text-xs">Post &amp; Hook</TableHead>
                  <TableHead className="text-xs">Blocks</TableHead>
                  <TableHead className="text-right text-xs">Views</TableHead>
                  <TableHead className="text-right text-xs">Eng %</TableHead>
                  <TableHead className="text-right text-xs">Comp %</TableHead>
                  <TableHead className="text-right text-xs">Clicks</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {analytics.topPosts.map((post, idx) => (
                  <TableRow key={post.postId} className="border-border/60">
                    <TableCell className="font-mono text-xs text-muted-foreground">
                      {idx + 1}
                    </TableCell>
                    <TableCell className="max-w-[280px]">
                      <div className="flex items-center gap-1.5">
                        <p className="truncate text-xs font-medium text-foreground">{post.title}</p>
                        {post.experimentArm === "explore" ? (
                          <StudioStamp tone="info">Explore</StudioStamp>
                        ) : null}
                      </div>
                      {post.hookText ? (
                        <p className="truncate text-[0.7rem] text-muted-foreground">
                          Hook: {post.hookText}
                        </p>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-1">
                        <Badge variant="outline" className="text-[0.6875rem]">
                          {post.contentMode === "music" ? "Music" : "Creator"}
                        </Badge>
                        {post.editPreset ? (
                          <Badge
                            variant="outline"
                            className="border-primary/35 bg-primary/10 text-[0.6875rem] text-violet-200 capitalize"
                          >
                            {post.editPreset}
                          </Badge>
                        ) : null}
                        <Badge variant="outline" className="text-[0.6875rem] text-muted-foreground">
                          {HOOK_STYLE_LABELS[post.hookStyle]}
                        </Badge>
                        {post.ctaType !== "none" ? (
                          <Badge variant="outline" className="text-[0.6875rem] text-muted-foreground">
                            {CTA_TYPE_LABELS[post.ctaType]}
                          </Badge>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell className="text-right font-mono text-xs font-semibold tabular-nums text-foreground">
                      {formatCompactNumber(post.totalViews)}
                    </TableCell>
                    <TableCell className="text-right font-mono text-xs tabular-nums text-muted-foreground">
                      {post.engagementRatePct}%
                    </TableCell>
                    <TableCell className="text-right font-mono text-xs tabular-nums text-muted-foreground">
                      {post.avgCompletionRatePct !== null ? `${post.avgCompletionRatePct}%` : "—"}
                    </TableCell>
                    <TableCell className="text-right font-mono text-xs tabular-nums text-muted-foreground">
                      {post.downstreamClicks > 0 ? formatCompactNumber(post.downstreamClicks) : "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </section>

      {/* 7. Shareable Client / Label Approval Links & PLG Referrals */}
      <div className="grid gap-8 border-t border-border pt-6 lg:grid-cols-2">
        <section className="space-y-4">
          <div className="flex items-start gap-2.5">
            <IconLink className="mt-0.5 size-4.5 shrink-0 text-violet-300" />
            <div>
              <h3 className="text-sm font-semibold text-foreground">
                Client &amp; Label Approval Links
              </h3>
              <p className="text-xs text-muted-foreground">
                Send no-login review links to managers or labels for frame-accurate timestamp notes and 1-click sign-off.
              </p>
            </div>
          </div>

          {posts.length > 0 ? (
            <form
              onSubmit={(e) => void handleCreateReviewLink(e)}
              className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]"
            >
              <StudioSelect
                aria-label="Select post to share"
                value={sharePostId}
                onChange={(e) => setSharePostId(e.target.value)}
              >
                {posts.slice(0, 30).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </StudioSelect>
              <Input
                aria-label="Reviewer label"
                value={shareLabel}
                onChange={(e) => setShareLabel(e.target.value)}
                placeholder="Label / reviewer note"
              />
              <Button type="submit" disabled={isCreatingLink}>
                {isCreatingLink ? (
                  <IconLoader2 className="size-3.5 animate-spin" />
                ) : (
                  <IconPlus className="size-3.5" />
                )}
                <span>Create</span>
              </Button>
            </form>
          ) : null}

          {reviewLinks.length === 0 ? (
            <Empty className="border border-dashed border-border/70 bg-background/40 py-6">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <IconLink />
                </EmptyMedia>
                <EmptyTitle>No active approval links</EmptyTitle>
                <EmptyDescription>
                  Create a link above to invite collaborators without requiring an account.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <div className="rounded-lg border border-border/70 bg-background/45">
              <Table>
                <TableHeader>
                  <TableRow className="border-border/70 hover:bg-transparent">
                    <TableHead className="text-xs">Post &amp; Label</TableHead>
                    <TableHead className="text-right text-xs">Notes</TableHead>
                    <TableHead className="text-right text-xs">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {reviewLinks.map((link) => (
                    <TableRow key={link.id} className="border-border/60">
                      <TableCell className="max-w-[200px]">
                        <p className="truncate text-xs font-medium text-foreground">
                          {link.postTitle}
                        </p>
                        <p className="truncate text-[0.7rem] text-muted-foreground">
                          {link.label}
                        </p>
                      </TableCell>
                      <TableCell className="text-right font-mono text-xs tabular-nums text-muted-foreground">
                        {link.commentCount}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="inline-flex items-center gap-1">
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label="Copy review link"
                            title="Copy review link"
                            onClick={() => void handleCopyReviewLink(link.token, link.id)}
                          >
                            {copiedLinkId === link.id ? (
                              <IconCheck className="size-3.5 text-emerald-300" />
                            ) : (
                              <IconCopy className="size-3.5" />
                            )}
                          </Button>
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label="Open review page"
                            title="Open review page"
                            nativeButton={false}
                            render={
                              <a href={`/review/${link.token}`} target="_blank" rel="noreferrer" />
                            }
                          >
                            <IconExternalLink className="size-3.5" />
                          </Button>
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label="Revoke link"
                            title="Revoke link"
                            onClick={() =>
                              setRevokeTarget({ id: link.id, title: link.postTitle })
                            }
                          >
                            <IconTrash className="size-3.5 text-destructive" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </section>

        {/* PLG Referral Program Sheet */}
        <section className="flex flex-col justify-between space-y-5 lg:border-l lg:border-border lg:pl-8">
          <div className="space-y-4">
            <div className="flex items-start gap-2.5">
              <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-[4px] border border-primary/40 bg-primary/14 text-violet-200">
                <IconGift className="size-4" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-foreground">
                  Invite Artists &amp; Labels — Earn Bonus Renders
                </h3>
                <p className="text-xs text-muted-foreground">
                  Every artist or label that joins with your link unlocks +15 bonus cloud renders for your organization.
                </p>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">Shareable Invite URL</Label>
              <div className="flex items-center gap-2 rounded-[4px] border border-border bg-well p-2">
                <code className="flex-1 truncate font-mono text-xs text-violet-200">
                  {referralUrl}
                </code>
                <Button size="sm" onClick={() => void copyReferralLink()}>
                  {copiedCode ? (
                    <IconCheck className="size-3.5" />
                  ) : (
                    <IconCopy className="size-3.5" />
                  )}
                  <span>{copiedCode ? "Copied" : "Copy"}</span>
                </Button>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-muted-foreground">Next reward milestone</span>
                <span className="font-mono text-foreground tabular-nums">
                  {referral.signupsCount} / {referralMilestoneGoal} invites
                </span>
              </div>
              <Progress value={referralProgressPct} className="h-1.5" />
            </div>
          </div>

          <div className="grid grid-cols-2 divide-x divide-border border-y border-border bg-card/45 text-xs">
            <div className="px-4 py-3">
              <p className="text-muted-foreground">Artists Invited</p>
              <p className="mt-1 font-mono text-xl font-semibold text-foreground tabular-nums">
                {referral.signupsCount}
              </p>
            </div>
            <div className="px-4 py-3">
              <p className="text-muted-foreground">Bonus Renders Earned</p>
              <p className="mt-1 font-mono text-xl font-semibold text-violet-200 tabular-nums">
                +{referral.creditsAwarded}
              </p>
            </div>
          </div>
        </section>
      </div>

      {/* Weekly AI Sync 2-Step Dialog */}
      <WeeklyAiSyncDialog
        open={weeklySyncOpen}
        onOpenChange={setWeeklySyncOpen}
        telemetry={analytics.weeklyTelemetry7d}
        onApplied={onRefresh}
      />

      {/* Log Manual Metrics Dialog */}
      <Dialog open={logDialogOpen} onOpenChange={setLogDialogOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Log Performance Snapshot</DialogTitle>
            <DialogDescription>
              Record views, retention, and link clicks from TikTok, Reels, or Shorts to train your AI Director loop.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => void handleLogManualSnapshot(e)} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor={`${idPrefix}-log-post`} className="text-xs text-muted-foreground">
                  Post
                </Label>
                <StudioSelect
                  id={`${idPrefix}-log-post`}
                  value={logPostId}
                  onChange={(e) => setLogPostId(e.target.value)}
                >
                  {posts.slice(0, 30).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title}
                    </option>
                  ))}
                </StudioSelect>
              </div>
              <div className="space-y-1.5">
                <Label
                  htmlFor={`${idPrefix}-log-platform`}
                  className="text-xs text-muted-foreground"
                >
                  Platform
                </Label>
                <StudioSelect
                  id={`${idPrefix}-log-platform`}
                  value={logPlatform}
                  onChange={(e) => setLogPlatform(e.target.value as SocialPlatform)}
                >
                  <option value="instagram_reels">Instagram Reels</option>
                  <option value="tiktok">TikTok</option>
                  <option value="youtube_shorts">YouTube Shorts</option>
                </StudioSelect>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor={`${idPrefix}-log-views`} className="text-xs text-muted-foreground">
                  Views *
                </Label>
                <Input
                  id={`${idPrefix}-log-views`}
                  type="number"
                  min={0}
                  required
                  value={logViews}
                  onChange={(e) => setLogViews(e.target.value)}
                  placeholder="12400"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${idPrefix}-log-likes`} className="text-xs text-muted-foreground">
                  Likes
                </Label>
                <Input
                  id={`${idPrefix}-log-likes`}
                  type="number"
                  min={0}
                  value={logLikes}
                  onChange={(e) => setLogLikes(e.target.value)}
                  placeholder="840"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${idPrefix}-log-shares`} className="text-xs text-muted-foreground">
                  Shares
                </Label>
                <Input
                  id={`${idPrefix}-log-shares`}
                  type="number"
                  min={0}
                  value={logShares}
                  onChange={(e) => setLogShares(e.target.value)}
                  placeholder="112"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${idPrefix}-log-saves`} className="text-xs text-muted-foreground">
                  Saves
                </Label>
                <Input
                  id={`${idPrefix}-log-saves`}
                  type="number"
                  min={0}
                  value={logSaves}
                  onChange={(e) => setLogSaves(e.target.value)}
                  placeholder="205"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${idPrefix}-log-clicks`} className="text-xs text-muted-foreground">
                  Downstream Clicks
                </Label>
                <Input
                  id={`${idPrefix}-log-clicks`}
                  type="number"
                  min={0}
                  value={logDownstreamClicks}
                  onChange={(e) => setLogDownstreamClicks(e.target.value)}
                  placeholder="48"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${idPrefix}-log-comp`} className="text-xs text-muted-foreground">
                  Completion (%)
                </Label>
                <Input
                  id={`${idPrefix}-log-comp`}
                  type="number"
                  min={0}
                  max={100}
                  step="0.1"
                  value={logCompletion}
                  onChange={(e) => setLogCompletion(e.target.value)}
                  placeholder="64.5"
                />
              </div>
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setLogDialogOpen(false)}
                disabled={isLoggingMetrics}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={isLoggingMetrics}>
                {isLoggingMetrics ? (
                  <IconLoader2 className="size-3.5 animate-spin" />
                ) : (
                  <IconCheck className="size-3.5" />
                )}
                <span>Save Snapshot</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Confirm Revoke Approval Link */}
      <ConfirmActionDialog
        open={Boolean(revokeTarget)}
        onOpenChange={(open) => {
          if (!open) setRevokeTarget(null);
        }}
        title="Revoke client approval link?"
        description={
          revokeTarget
            ? `Anyone using the review link for "${revokeTarget.title}" will immediately lose access.`
            : ""
        }
        confirmLabel="Revoke Link"
        variant="destructive"
        isPending={isRevokingLink}
        onConfirm={() => void handleConfirmRevokeLink()}
      />
    </div>
  );
}
