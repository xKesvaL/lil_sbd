import {
  IconAlertCircle,
  IconCheck,
  IconCopy,
  IconCreditCard,
  IconDownload,
  IconExternalLink,
  IconKey,
  IconLoader2,
  IconPlus,
  IconRefresh,
  IconShieldCheck,
  IconSparkles,
  IconTrash,
  IconWebhook,
} from "@tabler/icons-react";
import { useCallback, useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@lilsbd/ui/components/alert";
import { Badge } from "@lilsbd/ui/components/badge";
import { Button } from "@lilsbd/ui/components/button";
import { Checkbox } from "@lilsbd/ui/components/checkbox";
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
import type { ApiKeyScope, OutboundWebhookEvent, PlanTier } from "@lilsbd/db/schema";
import { cn } from "@lilsbd/ui/lib/utils";
import type { MonthlyUsageSummary, PlanEntitlements } from "#/server/entitlements.server";
import {
  createApiKeyServerFn,
  createOutboundWebhookServerFn,
  createStripeCheckoutServerFn,
  createStripePortalServerFn,
  deleteOutboundWebhookServerFn,
  exportComplianceBundleServerFn,
  getDeveloperBillingPanelServerFn,
  revokeApiKeyServerFn,
} from "#/server/socials";
import { formatRelativeTime } from "./social-constants";
import { ConfirmActionDialog } from "./studio-ui";

export type DeveloperBillingPanelData = Awaited<
  ReturnType<typeof getDeveloperBillingPanelServerFn>
>;

interface DeveloperBillingPanelProps {
  initialPanel?: DeveloperBillingPanelData | null;
  entitlements?: PlanEntitlements;
  usage?: MonthlyUsageSummary;
  workspaceCount?: number;
  isPlatformAdmin?: boolean;
  view?: "billing" | "developers" | "compliance" | "all";
}

const SCOPE_OPTIONS: Array<{ value: ApiKeyScope; label: string; desc: string }> = [
  { value: "posts:read", label: "posts:read", desc: "Read scheduled & published posts" },
  { value: "posts:write", label: "posts:write", desc: "Create or update posts & approvals" },
  { value: "analytics:read", label: "analytics:read", desc: "Read cross-platform telemetry" },
  { value: "vault:read", label: "vault:read", desc: "List B-Roll Vault assets" },
];

const EVENT_OPTIONS: Array<{ value: OutboundWebhookEvent; label: string }> = [
  { value: "render.completed", label: "render.completed" },
  { value: "render.failed", label: "render.failed" },
  { value: "post.published", label: "post.published" },
  { value: "post.approved", label: "post.approved" },
  { value: "review.commented", label: "review.commented" },
];

const TIER_ORDER: Record<PlanTier, number> = {
  free: 0,
  creator_pro: 1,
  label_studio: 2,
  enterprise: 3,
};

const DISPLAY_PLANS: Array<{
  tier: "free" | "creator_pro" | "label_studio";
  name: string;
  price: string;
  period: string;
  badge?: string;
  description: string;
  features: string[];
}> = [
  {
    tier: "free",
    name: "Starter Free",
    price: "$0",
    period: "/mo",
    description: "Solo artists testing automated short-form releases.",
    features: [
      "1 artist workspace",
      "2 connected social channels",
      "10 cloud renders / month",
      "25 AI Director passes / month",
      "2 GB media storage cap",
    ],
  },
  {
    tier: "creator_pro",
    name: "Creator Pro",
    price: "$29",
    period: "/mo",
    badge: "Most Popular",
    description: "Active artists & creators publishing weekly across every platform.",
    features: [
      "2 artist workspaces",
      "6 connected social channels",
      "100 cloud renders / month",
      "Full Autopilot + Watermark-Free exports",
      "50 GB media storage + Gemini Pro",
    ],
  },
  {
    tier: "label_studio",
    name: "Label & Roster",
    price: "$99",
    period: "/mo",
    description: "Record labels, managers & multi-artist teams running full rosters.",
    features: [
      "15 artist workspaces + team roles",
      "50 connected social channels",
      "1,000 cloud renders / month",
      "2,500 AI Director passes / month",
      "500 GB storage + Public API & Webhooks",
    ],
  },
];

export function DeveloperBillingPanel({
  initialPanel = null,
  entitlements,
  usage,
  workspaceCount = 1,
  isPlatformAdmin = false,
  view = "all",
}: DeveloperBillingPanelProps) {
  const idPrefix = useId();
  const [panel, setPanel] = useState<DeveloperBillingPanelData | null>(initialPanel);
  const [loading, setLoading] = useState(initialPanel === null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [billingBusy, setBillingBusy] = useState(false);

  // API Key modal + reveal modal + revoke confirm
  const [createKeyOpen, setCreateKeyOpen] = useState(false);
  const [keyName, setKeyName] = useState("");
  const [keyScopes, setKeyScopes] = useState<ApiKeyScope[]>(["posts:read", "analytics:read"]);
  const [creatingKey, setCreatingKey] = useState(false);
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [revokeKeyTarget, setRevokeKeyTarget] = useState<{ id: string; name: string } | null>(null);
  const [revokingKey, setRevokingKey] = useState(false);

  // Webhook modal + reveal modal + delete confirm
  const [createWhOpen, setCreateWhOpen] = useState(false);
  const [whLabel, setWhLabel] = useState("");
  const [whUrl, setWhUrl] = useState("");
  const [whEvents, setWhEvents] = useState<OutboundWebhookEvent[]>([
    "post.published",
    "render.completed",
  ]);
  const [creatingWh, setCreatingWh] = useState(false);
  const [revealedWhSecret, setRevealedWhSecret] = useState<string | null>(null);
  const [deleteWhTarget, setDeleteWhTarget] = useState<{ id: string; label: string } | null>(null);
  const [deletingWh, setDeletingWh] = useState(false);

  const [exportingCompliance, setExportingCompliance] = useState(false);

  const refreshPanel = useCallback(async () => {
    setLoadError(null);
    try {
      const next = await getDeveloperBillingPanelServerFn();
      setPanel(next);
    } catch (err) {
      setLoadError(
        err instanceof Error
          ? err.message
          : "Could not load billing, developer, and compliance data.",
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (initialPanel !== null) {
      setPanel(initialPanel);
      setLoading(false);
      return;
    }
    void refreshPanel();
  }, [initialPanel, refreshPanel]);

  const handleCheckout = async (planTier: "creator_pro" | "label_studio") => {
    setBillingBusy(true);
    try {
      const res = await createStripeCheckoutServerFn({ data: { planTier } });
      window.location.href = res.checkoutUrl;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not start Stripe Checkout");
      setBillingBusy(false);
    }
  };

  const handlePortal = async () => {
    setBillingBusy(true);
    try {
      const res = await createStripePortalServerFn();
      window.location.href = res.portalUrl;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not open Stripe Billing Portal");
      setBillingBusy(false);
    }
  };

  const handleCreateKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!keyName.trim() || keyScopes.length === 0) return;
    setCreatingKey(true);
    try {
      const res = await createApiKeyServerFn({
        data: { name: keyName.trim(), scopes: keyScopes },
      });
      setCreateKeyOpen(false);
      setRevealedKey(res.rawKey);
      setKeyName("");
      await refreshPanel();
      toast.success("API key created");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create API key");
    } finally {
      setCreatingKey(false);
    }
  };

  const handleConfirmRevokeKey = async () => {
    if (!revokeKeyTarget) return;
    setRevokingKey(true);
    try {
      await revokeApiKeyServerFn({ data: { keyId: revokeKeyTarget.id } });
      await refreshPanel();
      setRevokeKeyTarget(null);
      toast.success("API key revoked");
    } catch {
      toast.error("Could not revoke API key");
    } finally {
      setRevokingKey(false);
    }
  };

  const handleCreateWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!whLabel.trim() || !whUrl.trim() || whEvents.length === 0) return;
    setCreatingWh(true);
    try {
      const res = await createOutboundWebhookServerFn({
        data: { label: whLabel.trim(), url: whUrl.trim(), events: whEvents },
      });
      setCreateWhOpen(false);
      setRevealedWhSecret(res.signingSecret);
      setWhLabel("");
      setWhUrl("");
      await refreshPanel();
      toast.success("Outbound webhook registered");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not register webhook");
    } finally {
      setCreatingWh(false);
    }
  };

  const handleConfirmDeleteWebhook = async () => {
    if (!deleteWhTarget) return;
    setDeletingWh(true);
    try {
      await deleteOutboundWebhookServerFn({ data: { webhookId: deleteWhTarget.id } });
      await refreshPanel();
      setDeleteWhTarget(null);
      toast.success("Webhook deleted");
    } catch {
      toast.error("Could not delete webhook");
    } finally {
      setDeletingWh(false);
    }
  };

  const handleExportCompliance = async () => {
    setExportingCompliance(true);
    try {
      const bundle = await exportComplianceBundleServerFn();
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `workspace-compliance-export-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      await refreshPanel();
      toast.success("Workspace GDPR/SOC 2 compliance bundle downloaded");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not export compliance bundle");
    } finally {
      setExportingCompliance(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-border/80 bg-card/75 p-5 text-xs text-muted-foreground">
        <IconLoader2 className="size-4 animate-spin text-violet-300" />
        <span>Loading workspace billing and developer settings...</span>
      </div>
    );
  }

  if (loadError || !panel) {
    return (
      <Alert
        variant="destructive"
        className="border-destructive/45 bg-destructive/12 text-rose-200 [&>svg]:text-rose-300"
      >
        <IconAlertCircle className="size-4" />
        <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs text-rose-200">
          <span>{loadError ?? "Could not load billing & developer settings."}</span>
          <Button size="xs" variant="outline" onClick={() => void refreshPanel()}>
            <IconRefresh className="size-3.5" />
            <span>Retry</span>
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  const currentTier = panel.planTier as PlanTier;
  const currentRank = TIER_ORDER[currentTier] ?? 0;

  const renderUsed = usage?.rendersUsed ?? 0;
  const renderCap = entitlements?.monthlyRenders ?? 10;
  const renderPct = Math.min(100, Math.round((renderUsed / Math.max(1, renderCap)) * 100));

  const aiUsed = usage?.aiDirectionsUsed ?? 0;
  const aiCap = entitlements?.monthlyAiDirections ?? 25;
  const aiPct = Math.min(100, Math.round((aiUsed / Math.max(1, aiCap)) * 100));

  const maxWorkspaces = entitlements?.maxWorkspaces ?? 1;
  const wsPct = Math.min(100, Math.round((workspaceCount / Math.max(1, maxWorkspaces)) * 100));

  const showBilling = view === "all" || view === "billing";
  const showDevelopers = view === "all" || view === "developers";
  const showCompliance = view === "all" || view === "compliance";

  return (
    <div className="space-y-6">
      {/* 1. Billing & 3-Tier Plan Comparison */}
      {showBilling ? (
        <section className="space-y-5 rounded-xl border border-border/80 bg-card/75 p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <div className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg border border-primary/30 bg-primary/15 text-violet-300">
                <IconCreditCard className="size-4.5" />
              </div>
              <div>
                <h3 className="text-base font-semibold tracking-tight text-foreground">
                  Billing &amp; Plan
                </h3>
                <p className="text-xs text-muted-foreground">
                  Manage your subscription tier, monthly render quotas, and invoices.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge
                variant="outline"
                className="border-primary/40 bg-primary/12 text-xs text-violet-200 uppercase"
              >
                {currentTier.replace("_", " ")} · {panel.subscriptionStatus}
              </Badge>
              {panel.hasStripeCustomer ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={billingBusy}
                  onClick={() => void handlePortal()}
                >
                  <IconExternalLink className="size-3.5" />
                  <span>Manage in Stripe</span>
                </Button>
              ) : null}
            </div>
          </div>

          {/* Monthly Quota Strip */}
          {entitlements ? (
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1.5 rounded-lg border border-border/70 bg-background/55 p-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Cloud Renders</span>
                  <span className="font-mono font-medium text-foreground">
                    {renderUsed} / {renderCap}
                  </span>
                </div>
                <Progress value={renderPct} className="h-1.5" />
              </div>
              <div className="space-y-1.5 rounded-lg border border-border/70 bg-background/55 p-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">AI Director Passes</span>
                  <span className="font-mono font-medium text-foreground">
                    {aiUsed} / {aiCap}
                  </span>
                </div>
                <Progress value={aiPct} className="h-1.5" />
              </div>
              <div className="space-y-1.5 rounded-lg border border-border/70 bg-background/55 p-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Artist Workspaces</span>
                  <span className="font-mono font-medium text-foreground">
                    {workspaceCount} / {maxWorkspaces}
                  </span>
                </div>
                <Progress value={wsPct} className="h-1.5" />
              </div>
            </div>
          ) : null}

          {/* 3-Tier Plan Comparison Cards */}
          <div className="grid gap-4 lg:grid-cols-3">
            {DISPLAY_PLANS.map((plan) => {
              const planRank = TIER_ORDER[plan.tier];
              const isCurrent = currentTier === plan.tier;
              const isIncludedLower = currentRank > planRank;
              const isUpgrade = planRank > currentRank;

              return (
                <div
                  key={plan.tier}
                  className={cn(
                    "flex flex-col justify-between rounded-xl border p-4 transition-colors",
                    isCurrent
                      ? "border-primary/65 bg-primary/8 shadow-sm shadow-primary/10"
                      : plan.badge
                        ? "border-border/85 bg-background/65"
                        : "border-border/70 bg-background/50",
                  )}
                >
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-foreground">{plan.name}</span>
                      {isCurrent ? (
                        <Badge className="bg-primary text-[0.6875rem] text-primary-foreground">
                          Current Plan
                        </Badge>
                      ) : plan.badge ? (
                        <Badge
                          variant="outline"
                          className="border-primary/40 bg-primary/12 text-[0.6875rem] text-violet-200"
                        >
                          <IconSparkles className="mr-1 size-3" />
                          {plan.badge}
                        </Badge>
                      ) : null}
                    </div>

                    <div className="flex items-baseline gap-1">
                      <span className="font-mono text-3xl font-semibold tracking-tight text-foreground">
                        {plan.price}
                      </span>
                      <span className="text-xs text-muted-foreground">{plan.period}</span>
                    </div>

                    <p className="text-xs leading-relaxed text-muted-foreground">
                      {plan.description}
                    </p>

                    <ul className="space-y-1.5 border-t border-border/60 pt-3 text-xs">
                      {plan.features.map((feat) => (
                        <li key={feat} className="flex items-start gap-2 text-foreground/90">
                          <IconCheck className="mt-0.5 size-3.5 shrink-0 text-violet-300" />
                          <span>{feat}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="mt-5">
                    {isCurrent ? (
                      <Button
                        size="sm"
                        variant="outline"
                        className="w-full"
                        disabled={!panel.hasStripeCustomer || billingBusy}
                        onClick={() => void handlePortal()}
                      >
                        {panel.hasStripeCustomer ? "Manage Subscription" : "Active Plan"}
                      </Button>
                    ) : isUpgrade && (plan.tier === "creator_pro" || plan.tier === "label_studio") ? (
                      <Button
                        size="sm"
                        variant={plan.tier === "creator_pro" ? "default" : "outline"}
                        className="w-full"
                        disabled={billingBusy || !panel.stripeConfigured}
                        onClick={() =>
                          void handleCheckout(plan.tier as "creator_pro" | "label_studio")
                        }
                      >
                        {billingBusy ? <IconLoader2 className="size-3.5 animate-spin" /> : null}
                        <span>Upgrade to {plan.name}</span>
                      </Button>
                    ) : isIncludedLower ? (
                      <Button size="sm" variant="ghost" className="w-full" disabled>
                        Included in your plan
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>

          {!panel.stripeConfigured ? (
            <p className="text-xs text-muted-foreground">
              {isPlatformAdmin ? (
                <>
                  Admin note: Configure{" "}
                  <code className="rounded bg-muted px-1 py-0.5 font-mono text-[0.7rem]">
                    STRIPE_SECRET_KEY
                  </code>{" "}
                  and Stripe price IDs in server env to enable live self-serve checkout.
                </>
              ) : (
                "Online upgrades are currently managed by your workspace owner or platform administrator."
              )}
            </p>
          ) : null}
        </section>
      ) : null}

      {/* 2. Developer API Keys & Outbound Webhooks */}
      {showDevelopers ? (
        <>
          <section className="space-y-4 rounded-xl border border-border/80 bg-card/75 p-4 sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <div className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg border border-primary/30 bg-primary/15 text-violet-300">
                  <IconKey className="size-4.5" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-foreground">
                    API Keys (Public REST API v1)
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    Scoped bearer tokens for Zapier, Make, n8n, and custom label pipelines.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  nativeButton={false}
                  render={<a href="/api/v1/openapi" target="_blank" rel="noreferrer" />}
                >
                  <IconExternalLink className="size-3.5" />
                  <span>OpenAPI 3.1</span>
                </Button>
                <Button size="sm" onClick={() => setCreateKeyOpen(true)}>
                  <IconPlus className="size-3.5" />
                  <span>Create API Key</span>
                </Button>
              </div>
            </div>

            {panel.apiKeys.length === 0 ? (
              <Empty className="border border-dashed border-border/70 bg-background/40 py-7">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <IconKey />
                  </EmptyMedia>
                  <EmptyTitle>No API keys yet</EmptyTitle>
                  <EmptyDescription>
                    Generate a scoped bearer key to connect automated release pipelines or external dashboards.
                  </EmptyDescription>
                </EmptyHeader>
                <Button size="sm" variant="outline" onClick={() => setCreateKeyOpen(true)}>
                  <IconPlus className="size-3.5" />
                  <span>Create First Key</span>
                </Button>
              </Empty>
            ) : (
              <div className="rounded-lg border border-border/70 bg-background/45">
                <Table>
                  <TableHeader>
                    <TableRow className="border-border/70 hover:bg-transparent">
                      <TableHead className="text-xs">Name</TableHead>
                      <TableHead className="text-xs">Prefix</TableHead>
                      <TableHead className="text-xs">Scopes</TableHead>
                      <TableHead className="text-xs">Last Used</TableHead>
                      <TableHead className="text-right text-xs">Action</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {panel.apiKeys.map((k) => (
                      <TableRow key={k.id} className="border-border/60">
                        <TableCell className="text-xs font-medium text-foreground">
                          {k.name}
                        </TableCell>
                        <TableCell className="font-mono text-xs text-muted-foreground">
                          {k.keyPrefix}••••
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-wrap gap-1">
                            {(k.scopes ?? []).map((scope) => (
                              <Badge
                                key={scope}
                                variant="outline"
                                className="font-mono text-[0.65rem]"
                              >
                                {scope}
                              </Badge>
                            ))}
                          </div>
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {k.lastUsedAt ? formatRelativeTime(k.lastUsedAt) || "Recently" : "Never"}
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={`Revoke ${k.name}`}
                            title="Revoke API key"
                            onClick={() => setRevokeKeyTarget({ id: k.id, name: k.name })}
                          >
                            <IconTrash className="size-3.5 text-destructive" />
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </section>

          <section className="space-y-4 rounded-xl border border-border/80 bg-card/75 p-4 sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <div className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg border border-primary/30 bg-primary/15 text-violet-300">
                  <IconWebhook className="size-4.5" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-foreground">
                    Signed Outbound Webhooks
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    Receive HMAC-SHA256 signed POST notifications via{" "}
                    <code className="rounded bg-muted px-1 py-0.5 font-mono text-[0.7rem] text-foreground">
                      X-Studio-Signature
                    </code>{" "}
                    when renders complete, posts publish, or collaborators approve cuts.
                  </p>
                </div>
              </div>
              <Button size="sm" onClick={() => setCreateWhOpen(true)}>
                <IconPlus className="size-3.5" />
                <span>Add Webhook</span>
              </Button>
            </div>

            {panel.webhooks.length === 0 ? (
              <Empty className="border border-dashed border-border/70 bg-background/40 py-7">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <IconWebhook />
                  </EmptyMedia>
                  <EmptyTitle>No webhooks configured</EmptyTitle>
                  <EmptyDescription>
                    Subscribe external automation tools to real-time render and publish events.
                  </EmptyDescription>
                </EmptyHeader>
                <Button size="sm" variant="outline" onClick={() => setCreateWhOpen(true)}>
                  <IconPlus className="size-3.5" />
                  <span>Add First Webhook</span>
                </Button>
              </Empty>
            ) : (
              <div className="rounded-lg border border-border/70 bg-background/45">
                <Table>
                  <TableHeader>
                    <TableRow className="border-border/70 hover:bg-transparent">
                      <TableHead className="text-xs">Endpoint</TableHead>
                      <TableHead className="text-xs">Events</TableHead>
                      <TableHead className="text-xs">Status</TableHead>
                      <TableHead className="text-right text-xs">Action</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {panel.webhooks.map((w) => (
                      <TableRow key={w.id} className="border-border/60">
                        <TableCell className="max-w-[240px]">
                          <p className="truncate text-xs font-medium text-foreground">{w.label}</p>
                          <p className="truncate font-mono text-[0.7rem] text-muted-foreground">
                            {w.url}
                          </p>
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-wrap gap-1">
                            {(w.events ?? []).slice(0, 3).map((ev) => (
                              <Badge
                                key={ev}
                                variant="outline"
                                className="font-mono text-[0.65rem]"
                              >
                                {ev}
                              </Badge>
                            ))}
                            {(w.events ?? []).length > 3 ? (
                              <Badge variant="outline" className="text-[0.65rem]">
                                +{(w.events ?? []).length - 3}
                              </Badge>
                            ) : null}
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant="outline"
                            className={cn(
                              "text-[0.6875rem]",
                              w.active
                                ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-200"
                                : "border-rose-500/40 bg-rose-500/12 text-rose-200",
                            )}
                          >
                            {w.active ? "Active" : "Paused"}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={`Delete ${w.label}`}
                            title="Delete webhook"
                            onClick={() => setDeleteWhTarget({ id: w.id, label: w.label })}
                          >
                            <IconTrash className="size-3.5 text-destructive" />
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </section>
        </>
      ) : null}

      {/* 3. GDPR / SOC 2 Compliance & Audit Export */}
      {showCompliance ? (
        <section className="space-y-4 rounded-xl border border-border/80 bg-card/75 p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <div className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/12 text-emerald-300">
                <IconShieldCheck className="size-4.5" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-foreground">
                  Compliance, Data Portability &amp; Audit Trail
                </h3>
                <p className="text-xs text-muted-foreground">
                  Download a GDPR/SOC 2 workspace JSON export with OAuth tokens and signing secrets automatically redacted.
                </p>
              </div>
            </div>
            <Button
              size="sm"
              variant="outline"
              disabled={exportingCompliance}
              onClick={() => void handleExportCompliance()}
            >
              {exportingCompliance ? (
                <IconLoader2 className="size-3.5 animate-spin" />
              ) : (
                <IconDownload className="size-3.5" />
              )}
              <span>Export Compliance Bundle (.json)</span>
            </Button>
          </div>

          {panel.auditTrail.length === 0 ? (
            <Empty className="border border-dashed border-border/70 bg-background/40 py-7">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <IconShieldCheck />
                </EmptyMedia>
                <EmptyTitle>No audit events recorded yet</EmptyTitle>
                <EmptyDescription>
                  Security-sensitive actions such as key creation, exports, and billing updates will appear here.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <div className="rounded-lg border border-border/70 bg-background/45">
              <Table>
                <TableHeader>
                  <TableRow className="border-border/70 hover:bg-transparent">
                    <TableHead className="text-xs">Event</TableHead>
                    <TableHead className="text-right text-xs">Timestamp</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {panel.auditTrail.slice(0, 20).map((log) => (
                    <TableRow key={log.id} className="border-border/60">
                      <TableCell className="font-mono text-xs text-violet-200">
                        {log.action}
                      </TableCell>
                      <TableCell className="text-right font-mono text-xs text-muted-foreground">
                        {new Date(log.createdAt).toLocaleString()}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </section>
      ) : null}

      {/* Create API Key Dialog */}
      <Dialog open={createKeyOpen} onOpenChange={setCreateKeyOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Create API Key</DialogTitle>
            <DialogDescription>
              Select the minimum scopes required for this integration.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => void handleCreateKey(e)} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-key-name`} className="text-xs text-muted-foreground">
                Key Name
              </Label>
              <Input
                id={`${idPrefix}-key-name`}
                required
                value={keyName}
                onChange={(e) => setKeyName(e.target.value)}
                placeholder="e.g. Zapier Release Sync"
              />
            </div>
            <div className="space-y-2">
              <Label className="text-xs text-muted-foreground">Scopes</Label>
              <div className="space-y-2">
                {SCOPE_OPTIONS.map((opt) => {
                  const checked = keyScopes.includes(opt.value);
                  return (
                    <label
                      key={opt.value}
                      className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border/70 bg-background/50 p-2.5 text-xs transition-colors hover:border-border"
                    >
                      <Checkbox
                        checked={checked}
                        onCheckedChange={() =>
                          setKeyScopes((prev) =>
                            checked
                              ? prev.length > 1
                                ? prev.filter((s) => s !== opt.value)
                                : prev
                              : [...prev, opt.value],
                          )
                        }
                      />
                      <div className="min-w-0">
                        <p className="font-mono font-medium text-foreground">{opt.label}</p>
                        <p className="text-[0.7rem] text-muted-foreground">{opt.desc}</p>
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setCreateKeyOpen(false)}
                disabled={creatingKey}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={creatingKey || !keyName.trim()}>
                {creatingKey ? (
                  <IconLoader2 className="size-3.5 animate-spin" />
                ) : (
                  <IconKey className="size-3.5" />
                )}
                <span>Generate Key</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* One-Time API Key Reveal Dialog */}
      <Dialog
        open={Boolean(revealedKey)}
        onOpenChange={(open) => {
          if (!open) setRevealedKey(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Save your new API key</DialogTitle>
            <DialogDescription>
              Copy this secret now — for security, it will never be shown again once you close this dialog.
            </DialogDescription>
          </DialogHeader>
          <div className="flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3">
            <code className="flex-1 break-all font-mono text-xs text-emerald-200">
              {revealedKey}
            </code>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                if (!revealedKey) return;
                void navigator.clipboard?.writeText(revealedKey);
                toast.success("API key copied");
              }}
            >
              <IconCopy className="size-3.5" />
              <span>Copy</span>
            </Button>
          </div>
          <DialogFooter>
            <Button type="button" onClick={() => setRevealedKey(null)}>
              I&apos;ve saved this key
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Add Webhook Dialog */}
      <Dialog open={createWhOpen} onOpenChange={setCreateWhOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Register Outbound Webhook</DialogTitle>
            <DialogDescription>
              We&apos;ll send signed JSON payloads to your HTTPS endpoint for selected events.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => void handleCreateWebhook(e)} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-wh-label`} className="text-xs text-muted-foreground">
                Label
              </Label>
              <Input
                id={`${idPrefix}-wh-label`}
                required
                value={whLabel}
                onChange={(e) => setWhLabel(e.target.value)}
                placeholder="e.g. Make.com Release Trigger"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-wh-url`} className="text-xs text-muted-foreground">
                Endpoint URL (HTTPS)
              </Label>
              <Input
                id={`${idPrefix}-wh-url`}
                type="url"
                required
                value={whUrl}
                onChange={(e) => setWhUrl(e.target.value)}
                placeholder="https://hooks.example.com/studio"
              />
            </div>
            <div className="space-y-2">
              <Label className="text-xs text-muted-foreground">Subscribed Events</Label>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {EVENT_OPTIONS.map((ev) => {
                  const checked = whEvents.includes(ev.value);
                  return (
                    <label
                      key={ev.value}
                      className="flex cursor-pointer items-center gap-2 rounded-lg border border-border/70 bg-background/50 px-2.5 py-2 text-xs hover:border-border"
                    >
                      <Checkbox
                        checked={checked}
                        onCheckedChange={() =>
                          setWhEvents((prev) =>
                            checked
                              ? prev.length > 1
                                ? prev.filter((x) => x !== ev.value)
                                : prev
                              : [...prev, ev.value],
                          )
                        }
                      />
                      <span className="font-mono">{ev.label}</span>
                    </label>
                  );
                })}
              </div>
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setCreateWhOpen(false)}
                disabled={creatingWh}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={creatingWh || !whLabel.trim() || !whUrl.trim()}>
                {creatingWh ? (
                  <IconLoader2 className="size-3.5 animate-spin" />
                ) : (
                  <IconWebhook className="size-3.5" />
                )}
                <span>Register Webhook</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* One-Time Webhook Signing Secret Dialog */}
      <Dialog
        open={Boolean(revealedWhSecret)}
        onOpenChange={(open) => {
          if (!open) setRevealedWhSecret(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Save your webhook signing secret</DialogTitle>
            <DialogDescription>
              Use this secret to verify the{" "}
              <code className="rounded bg-muted px-1 py-0.5 font-mono text-[0.7rem]">
                X-Studio-Signature
              </code>{" "}
              HMAC-SHA256 header on incoming requests.
            </DialogDescription>
          </DialogHeader>
          <div className="flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3">
            <code className="flex-1 break-all font-mono text-xs text-emerald-200">
              {revealedWhSecret}
            </code>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                if (!revealedWhSecret) return;
                void navigator.clipboard?.writeText(revealedWhSecret);
                toast.success("Signing secret copied");
              }}
            >
              <IconCopy className="size-3.5" />
              <span>Copy</span>
            </Button>
          </div>
          <DialogFooter>
            <Button type="button" onClick={() => setRevealedWhSecret(null)}>
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Confirm Revoke API Key */}
      <ConfirmActionDialog
        open={Boolean(revokeKeyTarget)}
        onOpenChange={(open) => {
          if (!open) setRevokeKeyTarget(null);
        }}
        title="Revoke API key?"
        description={
          revokeKeyTarget
            ? `Any integrations authenticating with "${revokeKeyTarget.name}" will immediately receive 401 Unauthorized.`
            : ""
        }
        confirmLabel="Revoke Key"
        variant="destructive"
        isPending={revokingKey}
        onConfirm={() => void handleConfirmRevokeKey()}
      />

      {/* Confirm Delete Webhook */}
      <ConfirmActionDialog
        open={Boolean(deleteWhTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteWhTarget(null);
        }}
        title="Delete outbound webhook?"
        description={
          deleteWhTarget
            ? `Studio will stop delivering signed events to "${deleteWhTarget.label}".`
            : ""
        }
        confirmLabel="Delete Webhook"
        variant="destructive"
        isPending={deletingWh}
        onConfirm={() => void handleConfirmDeleteWebhook()}
      />
    </div>
  );
}
