import {
  IconAlertTriangle,
  IconArrowRight,
  IconCheck,
  IconClipboardCheck,
  IconCopy,
  IconFlask,
  IconLoader2,
  IconSparkles,
} from "@tabler/icons-react";
import { useMemo, useState } from "react";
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
import { Label } from "@lilsbd/ui/components/label";
import { Switch } from "@lilsbd/ui/components/switch";
import { Textarea } from "@lilsbd/ui/components/textarea";
import {
  buildWeeklyAiSyncPrompt,
  EXPERIMENT_VARIABLE_LABELS,
  parseWeeklyAiSyncResponse,
  type WeeklyTelemetryExport,
} from "#/lib/weekly-ai-sync";
import { applyWeeklyAiSyncServerFn } from "#/server/socials";
import { StudioStamp } from "./studio-ui";

interface WeeklyAiSyncDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  telemetry: WeeklyTelemetryExport;
  onApplied: () => Promise<void>;
}

export function WeeklyAiSyncDialog({
  open,
  onOpenChange,
  telemetry,
  onApplied,
}: WeeklyAiSyncDialogProps) {
  const [step, setStep] = useState<1 | 2>(1);
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [rawReply, setRawReply] = useState("");
  const [activateFirstExperiment, setActivateFirstExperiment] = useState(true);
  const [isApplying, setIsApplying] = useState(false);

  const generatedPrompt = useMemo(() => buildWeeklyAiSyncPrompt(telemetry), [telemetry]);

  const parseResult = useMemo(() => {
    if (!rawReply.trim()) return null;
    return parseWeeklyAiSyncResponse(rawReply);
  }, [rawReply]);

  const handleCopyPrompt = async () => {
    try {
      await navigator.clipboard?.writeText(generatedPrompt);
      setCopiedPrompt(true);
      setTimeout(() => setCopiedPrompt(false), 2200);
      toast.success("Weekly AI Sync prompt copied — paste it into your AI tool.");
    } catch {
      toast.error("Clipboard unavailable — select and copy the prompt manually.");
    }
  };

  const handleConfirmApply = async () => {
    if (!parseResult || !parseResult.ok) return;
    setIsApplying(true);
    try {
      const res = await applyWeeklyAiSyncServerFn({
        data: {
          rawAiResponse: rawReply,
          payload: parseResult.payload,
          activateFirstExperiment,
        },
      });
      await onApplied();
      toast.success("Weekly AI Sync applied", {
        description: `Updated Director bias, queued ${res.experimentsQueued} experiment${res.experimentsQueued === 1 ? "" : "s"}, and logged ${res.ideasLogged} SaaS feature idea${res.ideasLogged === 1 ? "" : "s"}.`,
      });
      setRawReply("");
      setStep(1);
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not apply Weekly AI Sync");
    } finally {
      setIsApplying(false);
    }
  };

  const handleOpenChange = (next: boolean) => {
    if (isApplying) return;
    onOpenChange(next);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="flex max-h-[90vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
        <DialogHeader className="border-b border-border px-6 pt-5 pb-4">
          <div className="flex flex-wrap items-center gap-2">
            <DialogTitle className="flex items-center gap-2 text-base">
              <IconSparkles className="size-4 text-violet-300" />
              <span>Weekly AI Sync (BYO-AI Loop)</span>
            </DialogTitle>
            <StudioStamp tone="neutral">No API calls</StudioStamp>
          </div>
          <DialogDescription className="text-xs leading-relaxed">
            Export your last 7 days of telemetry, run it in your own AI subscription, and paste the reply back to update AI Director, queue experiments, and grow your SaaS roadmap.
          </DialogDescription>

          {/* 2-Step Indicator */}
          <div className="mt-3 grid grid-cols-2 gap-2 pt-1">
            <button
              type="button"
              onClick={() => setStep(1)}
              className={`flex cursor-pointer items-center justify-between rounded-[4px] border px-3 py-2 text-left text-xs transition-colors ${
                step === 1
                  ? "border-primary/50 bg-primary/14 text-foreground"
                  : "border-border bg-well text-muted-foreground hover:text-foreground"
              }`}
            >
              <span className="font-medium">1. Export Telemetry Prompt</span>
              {copiedPrompt ? (
                <StudioStamp tone="success">Copied</StudioStamp>
              ) : (
                <StudioStamp tone={step === 1 ? "brand" : "neutral"}>Step 1</StudioStamp>
              )}
            </button>
            <button
              type="button"
              onClick={() => setStep(2)}
              className={`flex cursor-pointer items-center justify-between rounded-[4px] border px-3 py-2 text-left text-xs transition-colors ${
                step === 2
                  ? "border-primary/50 bg-primary/14 text-foreground"
                  : "border-border bg-well text-muted-foreground hover:text-foreground"
              }`}
            >
              <span className="font-medium">2. Paste &amp; Apply AI Reply</span>
              {parseResult?.ok ? (
                <StudioStamp tone="success">Valid JSON</StudioStamp>
              ) : (
                <StudioStamp tone={step === 2 ? "brand" : "neutral"}>Step 2</StudioStamp>
              )}
            </button>
          </div>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto px-6 py-4">
          {step === 1 ? (
            <div className="space-y-4">
              {/* Snapshot Ledger */}
              <div className="grid grid-cols-2 divide-y divide-border border-y border-border bg-card/45 sm:grid-cols-4 sm:divide-x sm:divide-y-0">
                <div className="px-3 py-2.5">
                  <p className="text-[11px] text-muted-foreground">7d Tracked Posts</p>
                  <p className="mt-0.5 font-mono text-base font-semibold text-foreground tabular-nums">
                    {telemetry.sampleGate.trackedPosts7d}
                    <span className="ml-1 text-[11px] font-normal text-muted-foreground">
                      ({telemetry.sampleGate.trackedPostsTotal} total)
                    </span>
                  </p>
                </div>
                <div className="px-3 py-2.5">
                  <p className="text-[11px] text-muted-foreground">7d Views</p>
                  <p className="mt-0.5 font-mono text-base font-semibold text-foreground tabular-nums">
                    {telemetry.window7dTotals.views.toLocaleString()}
                  </p>
                </div>
                <div className="px-3 py-2.5">
                  <p className="text-[11px] text-muted-foreground">Sample Gate</p>
                  <p className="mt-1">
                    <StudioStamp
                      tone={telemetry.sampleGate.isSampleSufficient ? "success" : "warning"}
                    >
                      {telemetry.sampleGate.isSampleSufficient
                        ? "Ready"
                        : `${telemetry.sampleGate.trackedPostsTotal}/${telemetry.sampleGate.minTrackedPosts} baseline`}
                    </StudioStamp>
                  </p>
                </div>
                <div className="px-3 py-2.5">
                  <p className="text-[11px] text-muted-foreground">Active / Queued Tests</p>
                  <p className="mt-0.5 font-mono text-base font-semibold text-foreground tabular-nums">
                    {telemetry.activeExperiments.length}
                  </p>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Label className="text-xs text-muted-foreground">
                    Ready-to-paste prompt ({generatedPrompt.length.toLocaleString()} chars)
                  </Label>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void handleCopyPrompt()}
                  >
                    {copiedPrompt ? (
                      <IconCheck className="size-3.5 text-emerald-300" />
                    ) : (
                      <IconCopy className="size-3.5" />
                    )}
                    <span>{copiedPrompt ? "Copied Prompt" : "Copy Prompt"}</span>
                  </Button>
                </div>
                <pre className="max-h-[290px] overflow-auto rounded-[4px] border border-border bg-well p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-muted-foreground">
                  {generatedPrompt}
                </pre>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="weekly-ai-sync-reply" className="text-xs text-muted-foreground">
                  Paste your AI&apos;s full response (markdown prose + final JSON block)
                </Label>
                <Textarea
                  id="weekly-ai-sync-reply"
                  rows={8}
                  value={rawReply}
                  onChange={(e) => setRawReply(e.target.value)}
                  placeholder={'Paste the entire AI response here — we automatically extract the final ```json { "schemaVersion": 1, ... } ``` block.'}
                  className="bg-well font-mono text-xs leading-relaxed"
                />
              </div>

              {/* Validation Error Callout */}
              {parseResult && !parseResult.ok ? (
                <div
                  role="alert"
                  className="rounded-[4px] border border-rose-500/40 bg-rose-500/10 p-3.5 text-xs text-rose-100"
                >
                  <div className="flex items-start gap-2.5">
                    <IconAlertTriangle className="mt-0.5 size-4 shrink-0 text-rose-300" />
                    <div className="space-y-1.5">
                      <p className="font-semibold text-rose-100">{parseResult.error}</p>
                      <ul className="list-disc space-y-0.5 pl-4 text-rose-200/90">
                        {parseResult.details.map((detail) => (
                          <li key={detail}>{detail}</li>
                        ))}
                      </ul>
                    </div>
                  </div>
                </div>
              ) : null}

              {/* Valid Preview */}
              {parseResult && parseResult.ok ? (
                <div className="space-y-4 rounded-[4px] border border-emerald-500/35 bg-well p-4 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
                    <div className="flex items-center gap-2 font-semibold text-emerald-200">
                      <IconClipboardCheck className="size-4" />
                      <span>Preview of Changes Ready to Apply</span>
                    </div>
                    <StudioStamp tone="success">Schema v1 Valid</StudioStamp>
                  </div>

                  {parseResult.warnings.length > 0 ? (
                    <div className="rounded-[4px] border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                      {parseResult.warnings.join(" ")}
                    </div>
                  ) : null}

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <p className="text-[11px] font-medium text-muted-foreground">
                        Weekly Bottleneck Diagnosis
                      </p>
                      <p className="leading-relaxed text-foreground">
                        {parseResult.payload.bottleneckDiagnosis}
                      </p>
                      {parseResult.payload.sampleSizeWarning ? (
                        <p className="text-[11px] text-amber-200">
                          Sample note: {parseResult.payload.sampleSizeWarning}
                        </p>
                      ) : null}
                    </div>
                    <div className="space-y-1">
                      <p className="text-[11px] font-medium text-muted-foreground">
                        80% Keep Formula &amp; Director Bias
                      </p>
                      <p className="leading-relaxed text-foreground">
                        {parseResult.payload.keepFormulaSummary}
                      </p>
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {parseResult.payload.directorBias.preferredPreset ? (
                          <StudioStamp tone="brand">
                            Preset: {parseResult.payload.directorBias.preferredPreset}
                          </StudioStamp>
                        ) : null}
                        {parseResult.payload.directorBias.preferredContentMode ? (
                          <StudioStamp tone="info">
                            Mode:{" "}
                            {parseResult.payload.directorBias.preferredContentMode === "creator_brand"
                              ? "Creator Brand"
                              : "Music"}
                          </StudioStamp>
                        ) : null}
                        {parseResult.payload.directorBias.exploreRatioPct !== undefined ? (
                          <StudioStamp tone="neutral">
                            {100 - parseResult.payload.directorBias.exploreRatioPct}/
                            {parseResult.payload.directorBias.exploreRatioPct} Split
                          </StudioStamp>
                        ) : null}
                      </div>
                    </div>
                  </div>

                  {parseResult.payload.experiments.length > 0 ? (
                    <div className="space-y-2 border-t border-border pt-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="flex items-center gap-1.5 font-medium text-foreground">
                          <IconFlask className="size-3.5 text-violet-300" />
                          <span>
                            Experiments to Queue ({parseResult.payload.experiments.length})
                          </span>
                        </p>
                        <label className="flex items-center gap-2 text-[11px] text-muted-foreground">
                          <Switch
                            checked={activateFirstExperiment}
                            onCheckedChange={setActivateFirstExperiment}
                          />
                          <span>Activate first experiment if slot is open</span>
                        </label>
                      </div>
                      <div className="divide-y divide-border rounded-[4px] border border-border bg-card/50">
                        {parseResult.payload.experiments.map((exp, idx) => (
                          <div key={`${exp.title}-${idx}`} className="p-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-1.5">
                              <span className="font-medium text-foreground">{exp.title}</span>
                              <StudioStamp tone="brand">
                                {EXPERIMENT_VARIABLE_LABELS[exp.variable]}: {exp.controlValue} -&gt;{" "}
                                {exp.challengerValue}
                              </StudioStamp>
                            </div>
                            <p className="mt-1 text-[11px] text-muted-foreground">
                              {exp.hypothesis}
                            </p>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {parseResult.payload.featureIdeas.length > 0 ? (
                    <div className="space-y-2 border-t border-border pt-3">
                      <p className="font-medium text-foreground">
                        SaaS Feature Ideas to Log ({parseResult.payload.featureIdeas.length})
                      </p>
                      <div className="divide-y divide-border rounded-[4px] border border-border bg-card/50">
                        {parseResult.payload.featureIdeas.map((idea, idx) => (
                          <div key={`${idea.title}-${idx}`} className="p-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-1.5">
                              <span className="font-medium text-foreground">{idea.title}</span>
                              <div className="flex items-center gap-1">
                                <StudioStamp
                                  tone={idea.category === "editing" ? "brand" : "info"}
                                >
                                  {idea.category === "editing" ? "Editing" : "Marketing / Growth"}
                                </StudioStamp>
                                <StudioStamp
                                  tone={idea.impact === "high" ? "success" : "neutral"}
                                >
                                  {idea.impact} impact / {idea.effort} effort
                                </StudioStamp>
                              </div>
                            </div>
                            <p className="mt-1 text-[11px] text-muted-foreground">
                              {idea.rationale}
                            </p>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          )}
        </div>

        <DialogFooter className="border-t border-border bg-card/40 px-6 py-3.5">
          {step === 1 ? (
            <>
              <Button type="button" variant="outline" onClick={() => handleOpenChange(false)}>
                Close
              </Button>
              <Button type="button" variant="outline" onClick={() => void handleCopyPrompt()}>
                {copiedPrompt ? (
                  <IconCheck className="size-3.5 text-emerald-300" />
                ) : (
                  <IconCopy className="size-3.5" />
                )}
                <span>{copiedPrompt ? "Copied!" : "Copy Prompt"}</span>
              </Button>
              <Button type="button" onClick={() => setStep(2)}>
                <span>Next: Paste Reply</span>
                <IconArrowRight className="size-3.5" />
              </Button>
            </>
          ) : (
            <>
              <Button
                type="button"
                variant="outline"
                onClick={() => setStep(1)}
                disabled={isApplying}
              >
                Back to Prompt
              </Button>
              <Button
                type="button"
                disabled={!parseResult?.ok || isApplying}
                onClick={() => void handleConfirmApply()}
              >
                {isApplying ? (
                  <IconLoader2 className="size-3.5 animate-spin" />
                ) : (
                  <IconCheck className="size-3.5" />
                )}
                <span>Confirm &amp; Apply Sync</span>
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
