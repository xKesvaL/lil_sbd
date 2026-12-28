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
  IconLink,
  IconLoader2,
  IconMusic,
  IconPlayerPlay,
  IconPlus,
  IconRefresh,
  IconShare3,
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
  ReferralCodeRecord,
  ReviewLinkRecord,
  SocialPlatform,
  SocialPostRecord,
} from "@lilsbd/db/schema";
import type { WorkspaceAnalyticsSummary } from "#/server/analytics.server";
import {
  createReviewLinkServerFn,
  recordManualPostMetricsServerFn,
  revokeReviewLinkServerFn,
  syncWorkspaceAnalyticsServerFn,
} from "#/server/socials";
import { PLATFORM_META } from "./social-constants";
import { ConfirmActionDialog, StudioSelect, StudioStamp } from "./studio-ui";

interface AnalyticsGrowthTabProps {
  workspaceName: string;
  posts: SocialPostRecord[];
  analytics: WorkspaceAnalyticsSummary;
  reviewLinks: Array<ReviewLinkRecord & { postTitle: string; commentCount: number }>;
  referral: ReferralCodeRecord;
  onRefresh: () => Promise<void>;
}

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

function formatCompactNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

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

  // Log Metrics Dialog state
  const [logDialogOpen, setLogDialogOpen] = useState(false);
  const [logPostId, setLogPostId] = useState(posts[0]?.id ?? "");
  const [logPlatform, setLogPlatform] = useState<SocialPlatform>("instagram_reels");
  const [logViews, setLogViews] = useState("");
  const [logLikes, setLogLikes] = useState("");
  const [logShares, setLogShares] = useState("");
  const [logSaves, setLogSaves] = useState("");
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
      totalModeViews > 0 ? Math.round(((music?.totalViews ?? 0) / totalModeViews) * 100) : 50;
    const creatorShare = 100 - musicShare;

    let winner: { label: string; deltaPct: number } | null = null;
    if (music && creator && music.postsTracked > 0 && creator.postsTracked > 0) {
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

  const topHook = analytics.topPosts.find((p) => p.hookText?.trim())?.hookText ?? null;
  const referralMilestoneGoal = Math.max(5, Math.ceil((referral.signupsCount + 1) / 5) * 5);
  const referralProgressPct = Math.min(
    100,
    Math.round((referral.signupsCount / referralMilestoneGoal) * 100),
  );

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
          completionRatePct: logCompletion ? Number.parseFloat(logCompletion) : null,
        },
      });
      setLogViews("");
      setLogLikes("");
      setLogShares("");
      setLogSaves("");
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
              Cross-platform short-form telemetry feeding winning hooks and presets back into AI Director.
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
          </div>
        </div>

        {/* Sync Diagnostics Banner (shown whenever a channel API returns an error or missing scope) */}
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
              meta: analytics.avgCompletionRatePct !== null ? "Watch-through" : "Log or sync clips",
              Icon: IconPlayerPlay,
            },
            {
              label: "Shares & Saves",
              value: formatCompactNumber(analytics.totalShares + analytics.totalSaves),
              meta: `${formatCompactNumber(analytics.totalShares)} sh · ${formatCompactNumber(analytics.totalSaves)} sv`,
              Icon: IconShare3,
            },
            {
              label: "Tracked Posts",
              value: `${analytics.trackedPostsCount} / ${analytics.publishedPostsCount}`,
              meta:
                analytics.publishedPostsCount > 0
                  ? `${trackingCoveragePct}% coverage`
                  : "No published posts yet",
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

        {/* Closed-Loop AI Director Intelligence Strip */}
        <div className="rounded-[4px] border border-primary/40 bg-well p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <IconSparkles className="size-4 text-violet-300" />
              <span className="text-xs font-semibold text-foreground">
                Closed-Loop AI Director Intelligence
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {analytics.winningPreset ? (
                <StudioStamp tone="brand" className="capitalize">
                  Winning Preset: {analytics.winningPreset}
                </StudioStamp>
              ) : null}
              {modeSummary.winner ? (
                <StudioStamp tone="success">
                  {modeSummary.winner.label} (+{modeSummary.winner.deltaPct}%)
                </StudioStamp>
              ) : null}
            </div>
          </div>

          {analytics.trackedPostsCount > 0 ? (
            <div className="mt-3 grid divide-y divide-border border-t border-border pt-3 text-xs sm:grid-cols-2 sm:divide-x sm:divide-y-0">
              <div className="pb-2.5 sm:pr-4 sm:pb-0">
                <p className="text-[11px] font-medium text-muted-foreground">
                  Active Director Bias
                </p>
                <p className="mt-0.5 text-foreground">
                  {analytics.winningPreset
                    ? `Favoring "${analytics.winningPreset}" pacing & beat FX based on your highest-retention clips.`
                    : "Evaluating edit presets across your tracked posts to identify your top-retention cadence."}
                </p>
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
          ) : (
            <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
              Sync your connected channels or click <strong className="text-foreground">Log Metrics</strong> after publishing — AI Director automatically learns your winning Beat FX preset, hook style, and format mix.
            </p>
          )}
        </div>
      </section>

      {/* 2. Platform Breakdown Chart + Music vs Creator Brand Comparison */}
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
                  <CartesianGrid horizontal={false} strokeDasharray="3 3" stroke="rgba(255,255,255,0.08)" />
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
              {/* Proportional Share Split Bar */}
              <div className="mb-4 space-y-1.5">
                <div className="flex items-center justify-between text-[0.7rem] font-medium">
                  <span className="flex items-center gap-1.5 text-violet-200">
                    <IconMusic className="size-3.5" />
                    Music Mode ({modeSummary.musicShare}%)
                  </span>
                  <span className="flex items-center gap-1.5 text-amber-200">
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
                    className="bg-amber-400/80 transition-all"
                    style={{ width: `${modeSummary.creatorShare}%` }}
                  />
                </div>
              </div>

              <ChartContainer config={modeChartConfig} className="h-[155px] w-full aspect-auto">
                <BarChart
                  data={modeSummary.chartData}
                  margin={{ top: 8, right: 12, left: 0, bottom: 0 }}
                >
                  <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="rgba(255,255,255,0.08)" />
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
                        <IconUserStar className="size-3.5 text-amber-300" />
                      )}
                      <span>{item.mode === "music" ? "Music Mode" : "Creator Brand"}</span>
                    </div>
                    <p className="font-mono text-lg font-semibold text-foreground tabular-nums">
                      {formatCompactNumber(item.avgViewsPerPost)}
                      <span className="ml-1 font-sans text-[11px] font-normal text-muted-foreground">
                        avg views
                      </span>
                    </p>
                    <p className="font-mono text-[11px] text-muted-foreground tabular-nums">
                      {item.postsTracked} tracked · {item.engagementRatePct}% eng
                    </p>
                  </div>
                ))}
              </div>
            </>
          )}
        </section>
      </div>

      {/* 3. Top Performing Posts Leaderboard */}
      <section className="border-t border-border pt-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <IconTrophy className="size-4.5 text-violet-300" />
            <div>
              <h3 className="text-sm font-semibold text-foreground">Top Performing Posts</h3>
              <p className="text-xs text-muted-foreground">
                Ranked by cross-platform reach, hook performance, and retention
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
                  <TableHead className="text-xs">Mode</TableHead>
                  <TableHead className="text-xs">Preset</TableHead>
                  <TableHead className="text-right text-xs">Views</TableHead>
                  <TableHead className="text-right text-xs">Eng %</TableHead>
                  <TableHead className="text-right text-xs">Comp %</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {analytics.topPosts.map((post, idx) => (
                  <TableRow key={post.postId} className="border-border/60">
                    <TableCell className="font-mono text-xs text-muted-foreground">
                      {idx + 1}
                    </TableCell>
                    <TableCell className="max-w-[280px]">
                      <p className="truncate text-xs font-medium text-foreground">{post.title}</p>
                      {post.hookText ? (
                        <p className="truncate text-[0.7rem] text-muted-foreground">
                          Hook: {post.hookText}
                        </p>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className="text-[0.6875rem]">
                        {post.contentMode === "music" ? "Music" : "Creator"}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      {post.editPreset ? (
                        <Badge
                          variant="outline"
                          className="border-primary/35 bg-primary/10 text-[0.6875rem] text-violet-200 capitalize"
                        >
                          {post.editPreset}
                        </Badge>
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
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
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </section>

      {/* 4. Shareable Client / Label Approval Links & PLG Referrals */}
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
                            render={<a href={`/review/${link.token}`} target="_blank" rel="noreferrer" />}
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

      {/* Log Manual Metrics Dialog */}
      <Dialog open={logDialogOpen} onOpenChange={setLogDialogOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Log Performance Snapshot</DialogTitle>
            <DialogDescription>
              Record views and engagement from TikTok, Reels, or Shorts to train your AI Director loop.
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
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor={`${idPrefix}-log-comp`} className="text-xs text-muted-foreground">
                  Completion Rate (%)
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
