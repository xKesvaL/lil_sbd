import {
  IconCalendarClock,
  IconCreditCard,
  IconDatabase,
  IconKey,
  IconPlugConnected,
  IconServer,
  IconShieldCheck,
} from "@tabler/icons-react";
import {
  createFileRoute,
  getRouteApi,
  redirect,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import type { PublishablePlatform } from "@lilsbd/db/schema";
import { cn } from "@lilsbd/ui/lib/utils";
import {
  PLATFORM_META,
  PUBLISHABLE_PLATFORMS,
  type ReleasesSection,
  type SettingsSection,
} from "#/containers/socials/social-constants";
import { DeveloperBillingPanel } from "#/containers/socials/developer-billing-panel";
import { StudioPageSkeleton } from "#/containers/socials/studio-ui";
import { TracksSettingsTab } from "#/containers/socials/tracks-settings-tab";
import { getDeveloperBillingPanelServerFn } from "#/server/socials";

const studioRouteApi = getRouteApi("/socials");

const VALID_SECTIONS: SettingsSection[] = [
  "catalog",
  "channels",
  "cadence",
  "storage",
  "billing",
  "developers",
  "compliance",
  "system",
];

export const Route = createFileRoute("/socials/settings")({
  pendingComponent: StudioPageSkeleton,
  validateSearch: (
    search: Record<string, unknown>,
  ): {
    section?: SettingsSection;
    connected?: string;
    oauth_error?: string;
    setup?: string;
  } => {
    const raw = typeof search.section === "string" ? search.section : undefined;
    const section =
      raw && VALID_SECTIONS.includes(raw as SettingsSection)
        ? (raw as SettingsSection)
        : undefined;
    return {
      ...(section ? { section } : {}),
      ...(typeof search.connected === "string" ? { connected: search.connected } : {}),
      ...(typeof search.oauth_error === "string" ? { oauth_error: search.oauth_error } : {}),
      ...(typeof search.setup === "string" ? { setup: search.setup } : {}),
    };
  },
  head: () => ({
    meta: [
      { title: "Settings · Social Autopilot Studio" },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
  beforeLoad: ({ search }) => {
    if (search.section === "catalog") {
      throw redirect({
        to: "/socials/releases",
        search: { section: "tracks" },
        replace: true,
      });
    }
  },
  loader: async () => {
    try {
      const billingPanel = await getDeveloperBillingPanelServerFn();
      return { billingPanel };
    } catch {
      return { billingPanel: null };
    }
  },
  component: AdminSocialsSettingsPage,
});

function AdminSocialsSettingsPage() {
  const data = studioRouteApi.useLoaderData();
  const { billingPanel } = Route.useLoaderData();
  const { section, connected, oauth_error: oauthErr, setup } = Route.useSearch();
  const router = useRouter();
  const navigate = useNavigate();

  const [oauthErrorBanner, setOauthErrorBanner] = useState<string | null>(null);
  const [setupPlatform, setSetupPlatform] = useState<PublishablePlatform | null>(null);

  useEffect(() => {
    if (connected) {
      const label =
        PLATFORM_META[connected as keyof typeof PLATFORM_META]?.label ??
        connected.replaceAll("_", " ");
      toast.success(`Connected ${label} account!`);
      setOauthErrorBanner(null);
      void navigate({
        to: "/socials/settings",
        search: { section: "channels" },
        replace: true,
      });
    } else if (oauthErr) {
      setOauthErrorBanner(oauthErr);
      toast.error(`OAuth error: ${oauthErr}`);
      void navigate({
        to: "/socials/settings",
        search: { section: "channels" },
        replace: true,
      });
    } else if (setup) {
      if (PUBLISHABLE_PLATFORMS.includes(setup as PublishablePlatform)) {
        setSetupPlatform(setup as PublishablePlatform);
      }
      void navigate({
        to: "/socials/settings",
        search: { section: "channels" },
        replace: true,
      });
    }
  }, [connected, oauthErr, setup, navigate]);

  const refreshStudioData = async () => {
    await router.invalidate();
  };

  const activeSection: SettingsSection = section && section !== "catalog" ? section : "channels";

  const goSection = (nextSection: SettingsSection) => {
    if (nextSection === "catalog") {
      void navigate({
        to: "/socials/releases",
        search: { section: "tracks" },
        replace: true,
      });
      return;
    }
    void navigate({
      to: "/socials/settings",
      search: { section: nextSection },
      replace: true,
    });
  };

  const expiringCount = data.connections.filter(
    (c) => c.tokenHealth === "expired" || c.tokenHealth === "expiring_soon",
  ).length;
  const actionReminderCount = (data.setupReminders ?? []).filter(
    (r) => r.severity === "action",
  ).length;

  const navGroups: Array<{
    group: string;
    items: Array<{
      id: SettingsSection;
      label: string;
      Icon: typeof IconPlugConnected;
      badge?: string;
      warning?: boolean;
    }>;
  }> = [
    {
      group: "Workspace",
      items: [
        {
          id: "channels",
          label: "Social Channels",
          Icon: IconPlugConnected,
          badge:
            expiringCount > 0
              ? `${expiringCount}!`
              : `${data.connections.length}/${PUBLISHABLE_PLATFORMS.length}`,
          warning: expiringCount > 0,
        },
        {
          id: "cadence",
          label: "Autopilot & Defaults",
          Icon: IconCalendarClock,
          badge: `${(data.profile.cadenceDays ?? []).length}x/wk`,
        },
        {
          id: "storage",
          label: "Storage & Media",
          Icon: IconDatabase,
        },
      ],
    },
    {
      group: "Organization",
      items: [
        {
          id: "billing",
          label: "Billing & Plan",
          Icon: IconCreditCard,
          badge: data.entitlements?.tier === "free" ? "Free" : "Pro",
        },
        {
          id: "developers",
          label: "Developers",
          Icon: IconKey,
          badge: billingPanel ? String(billingPanel.apiKeys.length) : undefined,
        },
        {
          id: "compliance",
          label: "Compliance & Audit",
          Icon: IconShieldCheck,
        },
        {
          id: "system",
          label: "System Health",
          Icon: IconServer,
          badge: actionReminderCount > 0 ? String(actionReminderCount) : undefined,
          warning: actionReminderCount > 0,
        },
      ],
    },
  ];

  const isDevBillingView =
    activeSection === "billing" ||
    activeSection === "developers" ||
    activeSection === "compliance";

  return (
    <div className="grid gap-6 lg:grid-cols-[224px_minmax(0,1fr)]">
      {/* Left Rail Navigation (Desktop) / Scrollable Pills (Mobile) */}
      <aside className="lg:sticky lg:top-20 lg:self-start">
        <div className="hidden space-y-5 lg:block">
          {navGroups.map((group) => (
            <div key={group.group} className="space-y-1">
              <p className="px-2.5 pb-1 text-[0.6875rem] font-semibold uppercase tracking-wider text-muted-foreground">
                {group.group}
              </p>
              <nav aria-label={`${group.group} settings`} className="space-y-0.5">
                {group.items.map((item) => {
                  const active = activeSection === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-current={active ? "page" : undefined}
                      onClick={() => goSection(item.id)}
                      className={cn(
                        "flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                        active
                          ? "bg-primary/16 text-foreground ring-1 ring-primary/35"
                          : "text-muted-foreground hover:bg-foreground/6 hover:text-foreground",
                      )}
                    >
                      <span className="inline-flex min-w-0 items-center gap-2.5">
                        <item.Icon
                          className={cn("size-4 shrink-0", active ? "text-violet-300" : "")}
                        />
                        <span className="truncate">{item.label}</span>
                      </span>
                      {item.badge ? (
                        <span
                          className={cn(
                            "shrink-0 rounded px-1.5 py-0.5 font-mono text-[0.65rem] font-semibold tabular-nums",
                            item.warning
                              ? "bg-amber-500/20 text-amber-200"
                              : active
                                ? "bg-primary/25 text-violet-200"
                                : "bg-muted/80 text-muted-foreground",
                          )}
                        >
                          {item.badge}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </nav>
            </div>
          ))}
        </div>

        {/* Mobile Horizontal Pill Bar */}
        <div className="flex gap-1.5 overflow-x-auto pb-1 lg:hidden">
          {navGroups.flatMap((g) => g.items).map((item) => {
            const active = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => goSection(item.id)}
                className={cn(
                  "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors",
                  active
                    ? "border-primary/45 bg-primary/16 text-foreground"
                    : "border-border/70 bg-card/65 text-muted-foreground hover:text-foreground",
                )}
              >
                <item.Icon className="size-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </aside>

      {/* Main Settings Content Column */}
      <div className="min-w-0 space-y-6">
        {isDevBillingView ? (
          <DeveloperBillingPanel
            initialPanel={billingPanel}
            entitlements={data.entitlements}
            usage={data.usage}
            workspaceCount={data.workspaces?.length ?? 1}
            isPlatformAdmin={data.isPlatformAdmin}
            view={activeSection}
          />
        ) : (
          <TracksSettingsTab
            profile={data.profile}
            catalog={data.catalog}
            hashtagPresets={data.hashtagPresets}
            connections={data.connections}
            oauthEnvConfigured={data.oauthEnvConfigured}
            storageStats={data.storageStats}
            diagnostics={data.diagnostics}
            entitlements={data.entitlements}
            usage={data.usage}
            workspaceCount={data.workspaces?.length ?? 1}
            isPlatformAdmin={data.isPlatformAdmin}
            setupReminders={data.setupReminders}
            recentJobs={data.recentJobs}
            activeSection={activeSection}
            hideCatalogTab
            hideSubNav
            hideStorageInSystem
            oauthErrorBanner={oauthErrorBanner}
            onDismissOAuthError={() => setOauthErrorBanner(null)}
            initialSetupPlatform={setupPlatform}
            onConsumeSetupPlatform={() => setSetupPlatform(null)}
            onChangeSection={goSection}
            onNavigateTab={(tab, targetSection?: SettingsSection | ReleasesSection) => {
              if (tab === "create") void navigate({ to: "/socials" });
              else if (tab === "queue") void navigate({ to: "/socials/queue" });
              else if (tab === "vault") void navigate({ to: "/socials/vault" });
              else if (tab === "releases") {
                void navigate({
                  to: "/socials/releases",
                  search: targetSection ? { section: targetSection as ReleasesSection } : {},
                });
              }
            }}
            onRefresh={refreshStudioData}
          />
        )}
      </div>
    </div>
  );
}
