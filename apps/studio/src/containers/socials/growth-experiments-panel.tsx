import {
  IconAlertTriangle,
  IconArchive,
  IconCheck,
  IconFlask,
  IconLoader2,
  IconPlayerPlay,
  IconPlus,
  IconSparkles,
  IconTrophy,
} from "@tabler/icons-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { Button } from "@lilsbd/ui/components/button";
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
import { Textarea } from "@lilsbd/ui/components/textarea";
import type { ExperimentStatus, ExperimentVariable, SocialPlatform } from "@lilsbd/db/schema";
import { EXPERIMENT_VARIABLE_LABELS } from "#/lib/weekly-ai-sync";
import type {
  AutoSuggestedExperiment,
  GrowthExperimentView,
} from "#/server/analytics.server";
import {
  createGrowthExperimentServerFn,
  updateGrowthExperimentStatusServerFn,
} from "#/server/socials";
import { PLATFORM_META } from "./social-constants";
import { StudioSelect, StudioStamp } from "./studio-ui";

interface GrowthExperimentsPanelProps {
  experiments: GrowthExperimentView[];
  autoSuggested: AutoSuggestedExperiment | null;
  exploreRatioPct: number;
  onRefresh: () => Promise<void>;
}

function formatCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

const STATUS_BADGE: Record<
  ExperimentStatus,
  { label: string; tone: "brand" | "success" | "warning" | "danger" | "info" | "neutral" }
> = {
  active: { label: "Testing Live", tone: "brand" },
  queued: { label: "Queued Next", tone: "info" },
  completed_winner: { label: "Winner Locked", tone: "success" },
  completed_inconclusive: { label: "Inconclusive", tone: "neutral" },
  retired_guardrail: { label: "Guardrail Retired", tone: "danger" },
  archived: { label: "Archived", tone: "neutral" },
};

export function GrowthExperimentsPanel({
  experiments,
  autoSuggested,
  exploreRatioPct,
  onRefresh,
}: GrowthExperimentsPanelProps) {
  const idPrefix = useId();
  const [createOpen, setCreateOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);

  // Manual experiment form state
  const [title, setTitle] = useState("");
  const [hypothesis, setHypothesis] = useState("");
  const [variable, setVariable] = useState<ExperimentVariable>("content_mode");
  const [controlValue, setControlValue] = useState("music");
  const [challengerValue, setChallengerValue] = useState("creator_brand");
  const [targetPlatform, setTargetPlatform] = useState<string>("");
  const [targetSamplePosts, setTargetSamplePosts] = useState("5");
  const [targetMinViews, setTargetMinViews] = useState("2500");

  const activeExp = experiments.find((e) => e.status === "active") ?? null;
  const queuedExps = experiments.filter((e) => e.status === "queued");
  const completedExps = experiments.filter(
    (e) =>
      e.status === "completed_winner" ||
      e.status === "completed_inconclusive" ||
      e.status === "retired_guardrail",
  );

  const handleStatusChange = async (
    experimentId: string,
    status: ExperimentStatus,
    resultSummary?: string,
  ) => {
    setBusyId(experimentId);
    try {
      await updateGrowthExperimentStatusServerFn({
        data: { experimentId, status, resultSummary },
      });
      await onRefresh();
      if (status === "active") toast.success("Experiment activated for 20% Explore slots.");
      else if (status === "completed_winner") {
        toast.success("Experiment called as winner — Director bias updated.");
      } else if (status === "archived") toast.success("Experiment archived.");
      else toast.success("Experiment status updated.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update experiment");
    } finally {
      setBusyId(null);
    }
  };

  const handleStartSuggested = async () => {
    if (!autoSuggested) return;
    setBusyId("suggested");
    try {
      await createGrowthExperimentServerFn({
        data: {
          title: autoSuggested.title,
          hypothesis: autoSuggested.hypothesis,
          variable: autoSuggested.variable,
          controlValue: autoSuggested.controlValue,
          challengerValue: autoSuggested.challengerValue,
          targetPlatform: autoSuggested.targetPlatform,
          targetSamplePosts: autoSuggested.targetSamplePosts,
          targetMinViews: autoSuggested.targetMinViews,
          activateImmediately: true,
          source: "auto_director",
        },
      });
      await onRefresh();
      toast.success("Auto-suggested challenger experiment activated.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not activate experiment");
    } finally {
      setBusyId(null);
    }
  };

  const handleCreateManual = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsCreating(true);
    try {
      await createGrowthExperimentServerFn({
        data: {
          title: title.trim(),
          hypothesis: hypothesis.trim(),
          variable,
          controlValue: controlValue.trim(),
          challengerValue: challengerValue.trim(),
          targetPlatform: targetPlatform ? (targetPlatform as SocialPlatform) : null,
          targetSamplePosts: Math.max(3, Number.parseInt(targetSamplePosts, 10) || 5),
          targetMinViews: Math.max(100, Number.parseInt(targetMinViews, 10) || 2500),
          activateImmediately: !activeExp,
          source: "manual",
        },
      });
      setTitle("");
      setHypothesis("");
      setCreateOpen(false);
      await onRefresh();
      toast.success(
        activeExp
          ? "Experiment added to queue."
          : "Experiment activated for Explore slots.",
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create experiment");
    } finally {
      setIsCreating(false);
    }
  };

  return (
    <section className="space-y-4 border-t border-border pt-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <IconFlask className="size-4.5 text-violet-300" />
          <div>
            <h3 className="text-sm font-semibold text-foreground">
              Active Experiments &amp; Explore Queue
            </h3>
            <p className="text-xs text-muted-foreground">
              Single-variable challenger tests fed into {exploreRatioPct}% of upcoming videos until sample thresholds are met.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <StudioStamp tone="neutral">
            {activeExp ? "1 live" : "0 live"} · {queuedExps.length} queued
          </StudioStamp>
          <Button size="sm" variant="outline" onClick={() => setCreateOpen(true)}>
            <IconPlus className="size-3.5" />
            <span>New Experiment</span>
          </Button>
        </div>
      </div>

      {/* Live Active Experiment */}
      {activeExp ? (
        <div className="rounded-[4px] border border-primary/40 bg-well p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <StudioStamp tone="brand" dot pulse>
                  Testing Live
                </StudioStamp>
                <StudioStamp tone="neutral">
                  {EXPERIMENT_VARIABLE_LABELS[activeExp.variable]}: {activeExp.controlValue} -&gt;{" "}
                  {activeExp.challengerValue}
                </StudioStamp>
                {activeExp.targetPlatform ? (
                  <StudioStamp tone="info">
                    {PLATFORM_META[activeExp.targetPlatform]?.label ?? activeExp.targetPlatform}
                  </StudioStamp>
                ) : null}
                {activeExp.isReadyToCall ? (
                  <StudioStamp tone="success">Sample Gate Met — Ready to Call</StudioStamp>
                ) : null}
              </div>
              <h4 className="text-sm font-semibold text-foreground">{activeExp.title}</h4>
              <p className="max-w-[75ch] text-xs leading-relaxed text-muted-foreground">
                {activeExp.hypothesis}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                size="sm"
                variant={activeExp.isReadyToCall ? "default" : "outline"}
                disabled={busyId === activeExp.id}
                onClick={() =>
                  void handleStatusChange(
                    activeExp.id,
                    "completed_winner",
                    `Promoted "${activeExp.challengerValue}" after ${activeExp.currentPosts} posts (${formatCompact(activeExp.currentViews)} views).`,
                  )
                }
              >
                {busyId === activeExp.id ? (
                  <IconLoader2 className="size-3.5 animate-spin" />
                ) : (
                  <IconTrophy className="size-3.5" />
                )}
                <span>Call Winner</span>
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busyId === activeExp.id}
                onClick={() =>
                  void handleStatusChange(
                    activeExp.id,
                    "completed_inconclusive",
                    `Ended without conclusive lift after ${activeExp.currentPosts} posts.`,
                  )
                }
              >
                <span>Inconclusive</span>
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Archive experiment"
                title="Archive experiment"
                disabled={busyId === activeExp.id}
                onClick={() => void handleStatusChange(activeExp.id, "archived")}
              >
                <IconArchive className="size-3.5 text-muted-foreground" />
              </Button>
            </div>
          </div>

          {/* Progress Bars + Telemetry */}
          <div className="mt-4 grid gap-4 border-t border-border pt-3.5 sm:grid-cols-3">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-muted-foreground">Sample Posts Gate</span>
                <span className="font-mono font-medium text-foreground tabular-nums">
                  {activeExp.currentPosts} / {activeExp.targetSamplePosts} posts
                </span>
              </div>
              <Progress value={activeExp.postsProgressPct} className="h-1.5" />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-muted-foreground">Minimum View Threshold</span>
                <span className="font-mono font-medium text-foreground tabular-nums">
                  {formatCompact(activeExp.currentViews)} / {formatCompact(activeExp.targetMinViews)}
                </span>
              </div>
              <Progress value={activeExp.viewsProgressPct} className="h-1.5" />
            </div>

            <div className="flex items-center justify-between rounded-[4px] border border-border bg-card/45 px-3 py-2 text-xs">
              <div>
                <p className="text-[11px] text-muted-foreground">Challenger Signal</p>
                <p className="font-mono text-sm font-semibold text-foreground tabular-nums">
                  {activeExp.currentPosts > 0
                    ? `${formatCompact(activeExp.avgViews)} avg · ${activeExp.engagementRatePct}% eng`
                    : "Awaiting first clip"}
                </p>
              </div>
              {activeExp.baselineDeltaPct !== null ? (
                <StudioStamp
                  tone={
                    activeExp.baselineDeltaPct >= 10
                      ? "success"
                      : activeExp.baselineDeltaPct <= -30
                        ? "danger"
                        : "neutral"
                  }
                >
                  {activeExp.baselineDeltaPct > 0 ? "+" : ""}
                  {activeExp.baselineDeltaPct}% vs base
                </StudioStamp>
              ) : null}
            </div>
          </div>
        </div>
      ) : autoSuggested ? (
        <div className="rounded-[4px] border border-dashed border-primary/45 bg-well/80 p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <StudioStamp tone="brand">
                  <IconSparkles className="size-3" />
                  Auto-Director Challenger Suggestion
                </StudioStamp>
                <StudioStamp tone="neutral">
                  {EXPERIMENT_VARIABLE_LABELS[autoSuggested.variable]}: {autoSuggested.controlValue}{" "}
                  -&gt; {autoSuggested.challengerValue}
                </StudioStamp>
              </div>
              <h4 className="text-sm font-semibold text-foreground">{autoSuggested.title}</h4>
              <p className="max-w-[75ch] text-xs leading-relaxed text-muted-foreground">
                {autoSuggested.hypothesis}
              </p>
            </div>
            <Button
              size="sm"
              variant="outline"
              disabled={busyId === "suggested"}
              onClick={() => void handleStartSuggested()}
            >
              {busyId === "suggested" ? (
                <IconLoader2 className="size-3.5 animate-spin" />
              ) : (
                <IconPlayerPlay className="size-3.5" />
              )}
              <span>Activate {exploreRatioPct}% Test</span>
            </Button>
          </div>
        </div>
      ) : queuedExps.length === 0 ? (
        <Empty className="rounded-[4px] border border-dashed border-border bg-well/60 py-7">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <IconFlask />
            </EmptyMedia>
            <EmptyTitle>No active experiments running</EmptyTitle>
            <EmptyDescription>
              Run a Weekly AI Sync or queue a manual single-variable test so AI Director dedicates {exploreRatioPct}% of slots to controlled learning.
            </EmptyDescription>
          </EmptyHeader>
          <Button size="sm" variant="outline" onClick={() => setCreateOpen(true)}>
            <IconPlus className="size-3.5" />
            <span>Queue First Experiment</span>
          </Button>
        </Empty>
      ) : null}

      {/* Queued Next + Recent Completed */}
      {queuedExps.length > 0 ? (
        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">
            Queued Next ({queuedExps.length})
          </p>
          <div className="divide-y divide-border rounded-[4px] border border-border bg-card/45">
            {queuedExps.map((exp) => (
              <div
                key={exp.id}
                className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-foreground">{exp.title}</span>
                    <StudioStamp tone="info">
                      {EXPERIMENT_VARIABLE_LABELS[exp.variable]}: {exp.controlValue} -&gt;{" "}
                      {exp.challengerValue}
                    </StudioStamp>
                    <StudioStamp tone="neutral">
                      Goal: {exp.targetSamplePosts} posts · {formatCompact(exp.targetMinViews)} views
                    </StudioStamp>
                  </div>
                  <p className="truncate text-[11px] text-muted-foreground">{exp.hypothesis}</p>
                </div>
                <div className="flex items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busyId === exp.id}
                    onClick={() => void handleStatusChange(exp.id, "active")}
                  >
                    {busyId === exp.id ? (
                      <IconLoader2 className="size-3.5 animate-spin" />
                    ) : (
                      <IconPlayerPlay className="size-3.5" />
                    )}
                    <span>{activeExp ? "Swap to Live" : "Start Test"}</span>
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label="Archive queued experiment"
                    disabled={busyId === exp.id}
                    onClick={() => void handleStatusChange(exp.id, "archived")}
                  >
                    <IconArchive className="size-3.5 text-muted-foreground" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {completedExps.length > 0 ? (
        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">
            Recent Outcomes &amp; Guardrail Retirements
          </p>
          <div className="divide-y divide-border rounded-[4px] border border-border bg-well/50">
            {completedExps.slice(0, 4).map((exp) => {
              const badge = STATUS_BADGE[exp.status];
              return (
                <div
                  key={exp.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-xs"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <StudioStamp tone={badge.tone}>
                        {exp.status === "retired_guardrail" ? (
                          <IconAlertTriangle className="size-3" />
                        ) : null}
                        {badge.label}
                      </StudioStamp>
                      <span className="font-medium text-foreground">{exp.title}</span>
                    </div>
                    {exp.resultSummary ? (
                      <p className="text-[11px] text-muted-foreground">{exp.resultSummary}</p>
                    ) : null}
                  </div>
                  <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                    {exp.currentPosts} posts · {formatCompact(exp.currentViews)} views
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* New Experiment Dialog */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Queue Single-Variable Experiment</DialogTitle>
            <DialogDescription>
              Isolate one building block at a time so AI Director can verify real lift before changing your default formula.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => void handleCreateManual(e)} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-exp-title`} className="text-xs text-muted-foreground">
                Experiment Title *
              </Label>
              <Input
                id={`${idPrefix}-exp-title`}
                required
                minLength={3}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Test Creator Brand Mode talking-head opener"
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor={`${idPrefix}-exp-var`} className="text-xs text-muted-foreground">
                  Variable Isolated
                </Label>
                <StudioSelect
                  id={`${idPrefix}-exp-var`}
                  value={variable}
                  onChange={(e) => {
                    const next = e.target.value as ExperimentVariable;
                    setVariable(next);
                    if (next === "pacing_preset") {
                      setControlValue("punchy");
                      setChallengerValue("hard");
                    } else if (next === "content_mode") {
                      setControlValue("music");
                      setChallengerValue("creator_brand");
                    } else if (next === "hook_style") {
                      setControlValue("showcase");
                      setChallengerValue("curiosity");
                    } else if (next === "cta_type") {
                      setControlValue("stream_now");
                      setChallengerValue("comment_prompt");
                    }
                  }}
                >
                  <option value="content_mode">Content Mode</option>
                  <option value="pacing_preset">Pacing Preset</option>
                  <option value="hook_style">Hook Style</option>
                  <option value="cta_type">CTA Type</option>
                  <option value="platform_focus">Platform Focus</option>
                </StudioSelect>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${idPrefix}-exp-plat`} className="text-xs text-muted-foreground">
                  Platform Scope (optional)
                </Label>
                <StudioSelect
                  id={`${idPrefix}-exp-plat`}
                  value={targetPlatform}
                  onChange={(e) => setTargetPlatform(e.target.value)}
                >
                  <option value="">All Platforms</option>
                  <option value="instagram_reels">Instagram Reels</option>
                  <option value="tiktok">TikTok</option>
                  <option value="youtube_shorts">YouTube Shorts</option>
                </StudioSelect>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor={`${idPrefix}-exp-ctrl`} className="text-xs text-muted-foreground">
                  Control Value (80%) *
                </Label>
                <Input
                  id={`${idPrefix}-exp-ctrl`}
                  required
                  value={controlValue}
                  onChange={(e) => setControlValue(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${idPrefix}-exp-chal`} className="text-xs text-muted-foreground">
                  Challenger Value (20%) *
                </Label>
                <Input
                  id={`${idPrefix}-exp-chal`}
                  required
                  value={challengerValue}
                  onChange={(e) => setChallengerValue(e.target.value)}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-exp-hyp`} className="text-xs text-muted-foreground">
                Hypothesis *
              </Label>
              <Textarea
                id={`${idPrefix}-exp-hyp`}
                rows={3}
                required
                minLength={5}
                value={hypothesis}
                onChange={(e) => setHypothesis(e.target.value)}
                placeholder="Explain what metric should move and why..."
                className="bg-well text-xs"
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor={`${idPrefix}-exp-posts`} className="text-xs text-muted-foreground">
                  Min Sample Posts
                </Label>
                <Input
                  id={`${idPrefix}-exp-posts`}
                  type="number"
                  min={3}
                  max={30}
                  value={targetSamplePosts}
                  onChange={(e) => setTargetSamplePosts(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${idPrefix}-exp-views`} className="text-xs text-muted-foreground">
                  Min View Threshold
                </Label>
                <Input
                  id={`${idPrefix}-exp-views`}
                  type="number"
                  min={100}
                  max={1000000}
                  value={targetMinViews}
                  onChange={(e) => setTargetMinViews(e.target.value)}
                />
              </div>
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setCreateOpen(false)}
                disabled={isCreating}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={isCreating}>
                {isCreating ? (
                  <IconLoader2 className="size-3.5 animate-spin" />
                ) : (
                  <IconCheck className="size-3.5" />
                )}
                <span>{activeExp ? "Add to Queue" : "Activate Experiment"}</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </section>
  );
}
