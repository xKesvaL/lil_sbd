import {
  IconArrowsShuffle,
  IconCamera,
  IconChevronDown,
  IconChevronUp,
  IconClock,
  IconMusic,
  IconWaveSine,
} from "@tabler/icons-react";
import { useState } from "react";
import { Button } from "@lilsbd/ui/components/button";
import type { DailyShootBrief } from "#/server/shoot-brief.server";
import { formatDurationSec } from "./social-constants";
import { StudioStamp } from "./studio-ui";

interface DailyShootBriefCardProps {
  briefs: DailyShootBrief[];
  onShootBrief: (brief: DailyShootBrief) => void;
  onGenerateVisualizer: (brief: DailyShootBrief) => void;
}

const formatCueTime = (sec: number) => formatDurationSec(sec);

export function DailyShootBriefCard({
  briefs,
  onShootBrief,
  onGenerateVisualizer,
}: DailyShootBriefCardProps) {
  const [index, setIndex] = useState(0);
  const [collapsed, setCollapsed] = useState(false);

  if (!briefs || briefs.length === 0) return null;

  const safeIndex = index % briefs.length;
  const active = briefs[safeIndex]!;

  return (
    <section
      aria-label="Today's Guided Shoot Plan"
      className="rounded-md border border-border bg-card"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="text-[13px] font-semibold text-foreground">
            Today&apos;s Shoot Brief
          </span>
          <StudioStamp tone={active.priorityTone}>{active.priorityReason}</StudioStamp>
          <StudioStamp tone="neutral">
            <IconClock className="size-3" />
            <span>~{active.estimatedMinutes} min</span>
          </StudioStamp>
          {active.trackTitle ? (
            <StudioStamp tone="neutral">
              <IconMusic className="size-3" />
              <span>
                {active.trackTitle}
                {active.dropLabel ? ` · ${formatCueTime(active.startSec)}` : ""}
              </span>
            </StudioStamp>
          ) : null}
        </div>

        <div className="flex items-center gap-1.5">
          {briefs.length > 1 ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => setIndex((prev) => (prev + 1) % briefs.length)}
            >
              <IconArrowsShuffle className="size-3.5" />
              <span>
                Next Idea ({safeIndex + 1}/{briefs.length})
              </span>
            </Button>
          ) : null}
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={collapsed ? "Expand shoot brief" : "Collapse shoot brief"}
            onClick={() => setCollapsed((c) => !c)}
          >
            {collapsed ? (
              <IconChevronDown className="size-3.5" />
            ) : (
              <IconChevronUp className="size-3.5" />
            )}
          </Button>
        </div>
      </div>

      {!collapsed ? (
        <div className="grid gap-4 border-t border-border px-4 py-3.5 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center">
          <div className="min-w-0 space-y-2">
            <div>
              <p className="text-sm font-semibold text-foreground">{active.title}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Hook: <span className="text-foreground">&ldquo;{active.hookText}&rdquo;</span>
              </p>
            </div>
            <ul className="space-y-1 text-xs text-muted-foreground">
              {active.shotSteps.map((step, idx) => (
                <li key={idx} className="flex items-start gap-2">
                  <span className="mt-0.5 font-mono text-[10px] text-violet-300 tabular-nums">
                    {idx + 1}.
                  </span>
                  <span>{step}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="flex flex-wrap items-center gap-2 lg:flex-col lg:items-stretch">
            <Button type="button" size="sm" onClick={() => onShootBrief(active)}>
              <IconCamera className="size-3.5" />
              <span>Shoot This Now</span>
            </Button>
            {active.hasTrackAudio && active.catalogItemId ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onGenerateVisualizer(active)}
              >
                <IconWaveSine className="size-3.5 text-violet-300" />
                <span>Audio Reel Instead</span>
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </section>
  );
}
