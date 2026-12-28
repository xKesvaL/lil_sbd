import {
  IconBulb,
  IconCalendarStats,
  IconSparkles,
} from "@tabler/icons-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@lilsbd/ui/components/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@lilsbd/ui/components/empty";
import type { FeatureIdeaStatus } from "@lilsbd/db/schema";
import type {
  SaasFeatureIdeaView,
  WeeklyAiDigestView,
} from "#/server/analytics.server";
import { updateFeatureIdeaStatusServerFn } from "#/server/socials";
import { StudioSelect, StudioStamp, StudioSubNav } from "./studio-ui";

interface WeeklySyncBacklogPanelProps {
  latestDigest: WeeklyAiDigestView | null;
  weeklyDigestsCount: number;
  featureIdeas: SaasFeatureIdeaView[];
  onOpenWeeklySync: () => void;
  onRefresh: () => Promise<void>;
}

type CategoryFilter = "all" | "editing" | "marketing_growth";

export function WeeklySyncBacklogPanel({
  latestDigest,
  weeklyDigestsCount,
  featureIdeas,
  onOpenWeeklySync,
  onRefresh,
}: WeeklySyncBacklogPanelProps) {
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>("all");
  const [updatingIdeaId, setUpdatingIdeaId] = useState<string | null>(null);

  const visibleIdeas = useMemo(() => {
    return featureIdeas.filter((idea) => {
      if (categoryFilter === "all") return true;
      return idea.category === categoryFilter;
    });
  }, [featureIdeas, categoryFilter]);

  const editingCount = featureIdeas.filter((i) => i.category === "editing").length;
  const growthCount = featureIdeas.filter((i) => i.category === "marketing_growth").length;

  const handleUpdateIdeaStatus = async (ideaId: string, status: FeatureIdeaStatus) => {
    setUpdatingIdeaId(ideaId);
    try {
      await updateFeatureIdeaStatusServerFn({
        data: { ideaId, status },
      });
      await onRefresh();
      toast.success("Feature idea status updated.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update feature idea");
    } finally {
      setUpdatingIdeaId(null);
    }
  };

  return (
    <div className="grid gap-8 border-t border-border pt-6 lg:grid-cols-2">
      {/* Left: Latest Weekly AI Digest */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <IconCalendarStats className="size-4.5 text-violet-300" />
            <div>
              <h3 className="text-sm font-semibold text-foreground">Weekly AI Digest</h3>
              <p className="text-xs text-muted-foreground">
                Saved bottlenecks, sample-size checks, and 80/20 operating directives
              </p>
            </div>
          </div>
          {weeklyDigestsCount > 0 ? (
            <StudioStamp tone="neutral">
              {weeklyDigestsCount} sync{weeklyDigestsCount === 1 ? "" : "s"} logged
            </StudioStamp>
          ) : null}
        </div>

        {!latestDigest ? (
          <Empty className="rounded-[4px] border border-dashed border-border bg-well/60 py-8">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <IconSparkles />
              </EmptyMedia>
              <EmptyTitle>No Weekly AI Sync imported yet</EmptyTitle>
              <EmptyDescription>
                Export your 7-day telemetry prompt, run it in your own AI subscription, and paste the reply to log your weekly diagnosis and SaaS roadmap ideas.
              </EmptyDescription>
            </EmptyHeader>
            <Button size="sm" variant="outline" onClick={onOpenWeeklySync}>
              <IconSparkles className="size-3.5" />
              <span>Run First Weekly AI Sync</span>
            </Button>
          </Empty>
        ) : (
          <div className="space-y-3.5 rounded-[4px] border border-border bg-well p-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
              <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                {latestDigest.weekStartDate.slice(0, 10)} -&gt;{" "}
                {latestDigest.weekEndDate.slice(0, 10)}
              </span>
              <StudioStamp tone="brand">Latest Sync</StudioStamp>
            </div>

            <div className="space-y-1">
              <p className="text-[11px] font-medium text-muted-foreground">
                Biggest Bottleneck Diagnosed
              </p>
              <p className="leading-relaxed text-foreground">
                {latestDigest.bottleneckDiagnosis}
              </p>
            </div>

            {latestDigest.sampleSizeWarning ? (
              <div className="rounded-[4px] border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                <strong className="font-semibold">Sample-Size Note:</strong>{" "}
                {latestDigest.sampleSizeWarning}
              </div>
            ) : null}

            <div className="space-y-1 border-t border-border pt-3">
              <p className="text-[11px] font-medium text-muted-foreground">
                Keep Formula (80% Exploit)
              </p>
              <p className="leading-relaxed text-foreground">
                {latestDigest.keepFormulaSummary}
              </p>
            </div>

            {latestDigest.appliedBias.directorNotes ? (
              <div className="space-y-1 border-t border-border pt-3">
                <p className="text-[11px] font-medium text-muted-foreground">
                  Applied Director Note
                </p>
                <p className="text-muted-foreground">
                  {latestDigest.appliedBias.directorNotes}
                </p>
              </div>
            ) : null}
          </div>
        )}
      </section>

      {/* Right: SaaS Product Feature Backlog */}
      <section className="space-y-4 lg:border-l lg:border-border lg:pl-8">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <IconBulb className="size-4.5 text-violet-300" />
            <div>
              <h3 className="text-sm font-semibold text-foreground">
                SaaS Feature Ideas Backlog
              </h3>
              <p className="text-xs text-muted-foreground">
                Editing &amp; growth upgrades surfaced from underperforming video patterns, ranked by impact vs. effort
              </p>
            </div>
          </div>
          <StudioStamp tone="neutral">{featureIdeas.length} total</StudioStamp>
        </div>

        <StudioSubNav<CategoryFilter>
          ariaLabel="Filter SaaS feature ideas"
          value={categoryFilter}
          onChange={setCategoryFilter}
          items={[
            { id: "all", label: "All Ideas", count: featureIdeas.length },
            { id: "editing", label: "Editing", count: editingCount },
            { id: "marketing_growth", label: "Marketing & Growth", count: growthCount },
          ]}
        />

        {visibleIdeas.length === 0 ? (
          <Empty className="rounded-[4px] border border-dashed border-border bg-well/60 py-7">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <IconBulb />
              </EmptyMedia>
              <EmptyTitle>No feature ideas in this bucket yet</EmptyTitle>
              <EmptyDescription>
                Import a Weekly AI Sync reply to automatically capture ranked editing and growth features for the SaaS.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="divide-y divide-border rounded-[4px] border border-border bg-card/45">
            {visibleIdeas.map((idea) => (
              <div key={idea.id} className="space-y-2 p-3 text-xs">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <StudioStamp tone={idea.category === "editing" ? "brand" : "info"}>
                        {idea.category === "editing" ? "Editing" : "Marketing / Growth"}
                      </StudioStamp>
                      <StudioStamp
                        tone={
                          idea.impact === "high" && idea.effort === "low"
                            ? "success"
                            : idea.impact === "high"
                              ? "warning"
                              : "neutral"
                        }
                      >
                        {idea.impact} impact · {idea.effort} effort
                      </StudioStamp>
                      <StudioStamp tone="neutral">P{idea.priorityScore}</StudioStamp>
                    </div>
                    <p
                      className={`font-medium ${
                        idea.status === "dismissed"
                          ? "text-muted-foreground line-through"
                          : "text-foreground"
                      }`}
                    >
                      {idea.title}
                    </p>
                    <p className="leading-relaxed text-[11px] text-muted-foreground">
                      {idea.rationale}
                    </p>
                  </div>

                  <div className="w-[126px] shrink-0">
                    <StudioSelect
                      aria-label={`Status for ${idea.title}`}
                      value={idea.status}
                      disabled={updatingIdeaId === idea.id}
                      onChange={(e) =>
                        void handleUpdateIdeaStatus(
                          idea.id,
                          e.target.value as FeatureIdeaStatus,
                        )
                      }
                      className="h-8 text-xs"
                    >
                      <option value="backlog">Backlog</option>
                      <option value="planned">Planned</option>
                      <option value="shipped">Shipped</option>
                      <option value="dismissed">Dismissed</option>
                    </StudioSelect>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
