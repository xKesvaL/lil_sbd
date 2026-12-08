import {
  IconAlertTriangle,
  IconArrowLeft,
  IconCalendarClock,
  IconCheck,
  IconDatabase,
  IconDeviceMobileDown,
  IconDisc,
  IconFolder,
  IconLoader2,
  IconLogout,
  IconPlugConnected,
  IconShare2,
  IconSparkles,
  IconX,
} from "@tabler/icons-react";
import {
  createFileRoute,
  Link,
  Outlet,
  redirect,
  useBlocker,
  useNavigate,
  useRouterState,
} from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "#/components/ui/button";
import {
  PLATFORM_META,
  PUBLISHABLE_PLATFORMS,
} from "#/containers/admin/socials/social-constants";
import {
  ConfirmActionDialog,
  StudioDirtyGuardProvider,
  useStudioDirtyGuard,
} from "#/containers/admin/socials/studio-ui";
import { signOut } from "#/lib/auth-client";
import { cn } from "#/lib/utils";
import { getStudioDashboardServerFn } from "#/server/socials";

function isUnauthorizedError(err: unknown): boolean {
  if (!err) return false;
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes("UNAUTHORIZED") || /\b401\b/.test(msg);
}

function sanitizeStudioRedirect(href?: string): string {
  if (!href) return "/admin/socials";
  if (href.startsWith("/admin") && !href.startsWith("/admin/login") && !href.startsWith("//")) {
    return href;
  }
  return "/admin/socials";
}

export const Route = createFileRoute("/admin/socials")({
  loader: async ({ location }) => {
    try {
      return await getStudioDashboardServerFn();
    } catch (err) {
      if (isUnauthorizedError(err)) {
        throw redirect({
          to: "/admin/login",
          search: {
            reason: "session_expired",
            redirectTo: sanitizeStudioRedirect(location.href),
          },
        });
      }
      throw err;
    }
  },
  component: SocialAutopilotStudioShell,
});

type StudioRoutePath =
  | "/admin/socials"
  | "/admin/socials/queue"
  | "/admin/socials/vault"
  | "/admin/socials/releases"
  | "/admin/socials/settings";

function resolveActivePath(pathname: string): StudioRoutePath {
  if (pathname.startsWith("/admin/socials/queue")) return "/admin/socials/queue";
  if (pathname.startsWith("/admin/socials/vault")) return "/admin/socials/vault";
  if (pathname.startsWith("/admin/socials/releases")) return "/admin/socials/releases";
  if (pathname.startsWith("/admin/socials/settings")) return "/admin/socials/settings";
  return "/admin/socials";
}

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

const INSTALL_DISMISSED_KEY = "studio-pwa-install-dismissed";
const ONBOARDING_DISMISSED_KEY = "studio-onboarding-dismissed";

function SocialAutopilotStudioShell() {
  return (
    <StudioDirtyGuardProvider>
      <SocialAutopilotStudioLayout />
    </StudioDirtyGuardProvider>
  );
}

function SocialAutopilotStudioLayout() {
  const data = Route.useLoaderData();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const activePath = resolveActivePath(pathname);
  const dirtyGuard = useStudioDirtyGuard();

  const [isSigningOut, setIsSigningOut] = useState(false);
  const [confirmSignOutOpen, setConfirmSignOutOpen] = useState(false);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalonePwa, setIsStandalonePwa] = useState(false);
  const [isIosSafari, setIsIosSafari] = useState(false);
  const [installDismissed, setInstallDismissed] = useState(false);
  const [iosHelpOpen, setIosHelpOpen] = useState(false);
  const [onboardingDismissed, setOnboardingDismissed] = useState(false);

  const blocker = useBlocker({
    shouldBlockFn: () => Boolean(dirtyGuard?.hasDirtyChanges),
    withResolver: true,
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    const standalone =
      window.matchMedia?.("(display-mode: standalone)").matches ||
      (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
    setIsStandalonePwa(standalone);

    const ua = window.navigator.userAgent || "";
    const ios = /iPad|iPhone|iPod/.test(ua) && !("MSStream" in window);
    setIsIosSafari(ios && !standalone);

    try {
      setInstallDismissed(window.localStorage.getItem(INSTALL_DISMISSED_KEY) === "1");
      setOnboardingDismissed(window.localStorage.getItem(ONBOARDING_DISMISSED_KEY) === "1");
    } catch {
      // ignore storage access errors
    }

    const handleBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    const handleInstalled = () => {
      setInstallPrompt(null);
      setIsStandalonePwa(true);
    };
    window.addEventListener("beforeinstallprompt", handleBeforeInstall);
    window.addEventListener("appinstalled", handleInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstall);
      window.removeEventListener("appinstalled", handleInstalled);
    };
  }, []);

  const handleInstallStudioApp = async () => {
    if (!installPrompt) return;
    try {
      await installPrompt.prompt();
      const choice = await installPrompt.userChoice;
      if (choice.outcome === "accepted") {
        toast.success("Lil SBD Studio installed to your home screen!");
      }
      setInstallPrompt(null);
    } catch {
      // ignore cancelled prompt
    }
  };

  const handleDismissInstall = () => {
    setInstallDismissed(true);
    setIosHelpOpen(false);
    try {
      window.localStorage.setItem(INSTALL_DISMISSED_KEY, "1");
    } catch {
      // ignore
    }
  };

  const handleDismissOnboarding = () => {
    setOnboardingDismissed(true);
    try {
      window.localStorage.setItem(ONBOARDING_DISMISSED_KEY, "1");
    } catch {
      // ignore
    }
  };

  const handleSignOut = async () => {
    setIsSigningOut(true);
    try {
      dirtyGuard?.clearAllDirty();
      await signOut();
      toast.success("Signed out of studio");
      setConfirmSignOutOpen(false);
      await navigate({ to: "/admin/login", search: { reason: "signed_out" } });
    } catch {
      toast.error("Could not sign out");
      setIsSigningOut(false);
    }
  };

  const reviewCount = data.posts.filter(
    (p) =>
      p.status !== "posted" &&
      (p.reviewStatus === "needs_review" ||
        p.reviewStatus === "processing" ||
        p.reviewStatus === "failed"),
  ).length;
  const queuedCount = data.posts.filter(
    (p) => p.status !== "posted" && (p.reviewStatus === "approved" || p.autoPublish),
  ).length;
  const vaultCount = data.brollClips?.length ?? 0;
  const expiringConnections = data.connections.filter(
    (c) => c.tokenHealth === "expired" || c.tokenHealth === "expiring_soon",
  );
  const expiredCount = data.connections.filter((c) => c.tokenHealth === "expired").length;
  const activeChannelCount = data.connections.filter((c) => c.tokenHealth !== "expired").length;
  const hasActionReminders = (data.setupReminders ?? []).some((r) => r.severity === "action");
  const settingsAttention =
    expiringConnections.length > 0 ||
    data.connections.length === 0 ||
    hasActionReminders;

  const hasTrackWithAudio = data.catalog.some((t) => Boolean(t.masterAudioPath));
  const hasConnectedChannel = activeChannelCount > 0;
  const hasCadenceConfigured = (data.profile.cadenceDays?.length ?? 0) > 0;
  const showOnboardingBanner =
    !onboardingDismissed && (!hasTrackWithAudio || !hasConnectedChannel || !hasCadenceConfigured);

  const navItems: Array<{
    to: StudioRoutePath;
    label: string;
    shortLabel: string;
    subtitle: string;
    badge?: number | string;
    badgeSrText?: string;
    badgeTone?: "default" | "warning";
    Icon: typeof IconSparkles;
  }> = [
    {
      to: "/admin/socials",
      label: "Create & Review",
      shortLabel: "Create",
      subtitle: "Drop clips, sync to your master audio, and approve edits for publishing.",
      badge: reviewCount > 0 ? reviewCount : undefined,
      badgeSrText: reviewCount > 0 ? `${reviewCount} items needing review` : undefined,
      Icon: IconSparkles,
    },
    {
      to: "/admin/socials/queue",
      label: "Autopilot Queue",
      shortLabel: "Queue",
      subtitle: "Scheduled releases, monthly cadence calendar, and live delivery history.",
      badge: queuedCount > 0 ? queuedCount : undefined,
      badgeSrText: queuedCount > 0 ? `${queuedCount} queued posts` : undefined,
      Icon: IconCalendarClock,
    },
    {
      to: "/admin/socials/vault",
      label: "B-Roll Vault",
      shortLabel: "Vault",
      subtitle: "Reusable footage library, 1-click Fill Next 2 Weeks, and Evergreen Recycle.",
      badge: vaultCount > 0 ? vaultCount : undefined,
      badgeSrText: vaultCount > 0 ? `${vaultCount} vault clips` : undefined,
      Icon: IconFolder,
    },
    {
      to: "/admin/socials/releases",
      label: "Music & Releases",
      shortLabel: "Music",
      subtitle: "Track catalog & Audio Brain v2, release rollouts, promo Story cards, and smart links.",
      badge: !hasTrackWithAudio ? "!" : undefined,
      badgeSrText: !hasTrackWithAudio ? "attention needed: add or sync track audio" : undefined,
      badgeTone: !hasTrackWithAudio ? "warning" : "default",
      Icon: IconDisc,
    },
    {
      to: "/admin/socials/settings",
      label: "Settings",
      shortLabel: "Settings",
      subtitle: "Connected channels, posting cadence defaults, and system readiness diagnostics.",
      badge: settingsAttention ? "!" : undefined,
      badgeSrText: settingsAttention
        ? expiringConnections.length > 0
          ? "attention needed: expiring or expired channel token"
          : "attention needed: studio setup incomplete"
        : undefined,
      badgeTone: settingsAttention ? "warning" : "default",
      Icon: IconPlugConnected,
    },
  ];

  const activeItem = navItems.find((n) => n.to === activePath) ?? navItems[0]!;
  const channelHeaderLabel =
    expiredCount > 0
      ? `Channels (${activeChannelCount}/3 active · ${expiredCount} expired)`
      : `Channels (${activeChannelCount}/3 active)`;

  return (
    <div className="flex min-h-screen bg-background/50 pb-[calc(5rem+env(safe-area-inset-bottom))] lg:pb-0">
      {/* Desktop Left Sidebar */}
      <aside className="sticky top-0 hidden h-screen w-64 shrink-0 flex-col justify-between overflow-y-auto border-r border-border/70 bg-sidebar/95 p-5 backdrop-blur-2xl lg:flex">
        <div className="space-y-6">
          {/* Brand Header */}
          <div className="flex items-center gap-3 border-b border-border/60 pb-4">
            <img
              src="/logo192.png"
              alt={data.profile.stageName}
              className="size-9 shrink-0 border border-white/15 object-cover"
            />
            <div className="min-w-0">
              <p className="truncate text-base font-bold tracking-tight">
                {data.profile.stageName}
              </p>
              <p className="truncate text-xs text-muted-foreground">Social Autopilot Studio</p>
            </div>
          </div>

          {/* 5-Route Navigation */}
          <nav aria-label="Studio navigation" className="space-y-1">
            {navItems.map((item) => {
              const active = activePath === item.to;
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "flex w-full items-center justify-between border-l-2 px-3 py-2.5 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:ring-violet-400/70 focus-visible:outline-none focus-visible:ring-inset",
                    active
                      ? "border-violet-400 bg-primary/18 font-semibold text-foreground"
                      : "border-transparent text-muted-foreground hover:bg-card/60 hover:text-foreground",
                  )}
                >
                  <span className="flex items-center gap-2.5">
                    <item.Icon
                      className={cn("size-4.5 shrink-0", active && "text-violet-300")}
                    />
                    <span>{item.label}</span>
                  </span>
                  {item.badge !== undefined ? (
                    <>
                      <span
                        aria-hidden="true"
                        className={cn(
                          "min-w-5 px-1.5 py-0.5 text-center text-[0.68rem] font-semibold tabular-nums",
                          item.badgeTone === "warning"
                            ? "border border-amber-500/50 bg-amber-500/20 text-amber-200"
                            : active
                              ? "bg-primary text-primary-foreground"
                              : "bg-card/90 text-muted-foreground",
                        )}
                      >
                        {item.badge}
                      </span>
                      {item.badgeSrText ? (
                        <span className="sr-only">({item.badgeSrText})</span>
                      ) : null}
                    </>
                  ) : null}
                </Link>
              );
            })}
          </nav>

          {/* Connected Channels Mini Status */}
          <div className="space-y-2 border-t border-border/60 pt-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[0.68rem] font-semibold uppercase tracking-wider text-muted-foreground">
                {channelHeaderLabel}
              </span>
              <Link
                to="/admin/socials/settings"
                search={{ section: "channels" }}
                className="shrink-0 text-[0.7rem] font-medium text-violet-300 transition-colors hover:text-violet-200 hover:underline focus-visible:ring-2 focus-visible:ring-violet-400/70 focus-visible:outline-none"
              >
                Manage
              </Link>
            </div>
            <div className="space-y-1">
              {PUBLISHABLE_PLATFORMS.map((p) => {
                const m = PLATFORM_META[p];
                const conn = data.connections.find((c) => c.platform === p);
                const statusLabel = !conn
                  ? "Unlinked"
                  : conn.tokenHealth === "expired"
                    ? "Expired"
                    : conn.tokenHealth === "expiring_soon"
                      ? "Expiring"
                      : "Active";
                const dotClass = !conn
                  ? "bg-slate-500"
                  : conn.tokenHealth === "expired"
                    ? "bg-rose-400"
                    : conn.tokenHealth === "expiring_soon"
                      ? "bg-amber-400"
                      : "bg-emerald-400";

                return (
                  <Link
                    key={p}
                    to="/admin/socials/settings"
                    search={{ section: "channels" }}
                    className="-mx-1.5 flex items-center justify-between gap-2 px-1.5 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-card/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-violet-400/70 focus-visible:outline-none"
                    title={
                      conn
                        ? `${m.label}: ${conn.accountName} (${statusLabel})`
                        : `${m.label}: Not connected — click to configure`
                    }
                  >
                    <span className="inline-flex shrink-0 items-center gap-1.5">
                      <m.Icon className="size-3.5" />
                      <span>{m.shortLabel}</span>
                    </span>
                    <span
                      className={cn(
                        "inline-flex min-w-0 items-center gap-1.5 text-[0.7rem]",
                        conn?.tokenHealth === "expired"
                          ? "text-rose-300"
                          : conn?.tokenHealth === "expiring_soon"
                            ? "text-amber-200"
                            : conn
                              ? "text-emerald-300"
                              : "text-muted-foreground/70",
                      )}
                    >
                      <span
                        aria-hidden="true"
                        className={cn("size-1.5 shrink-0 rounded-full", dotClass)}
                      />
                      <span className="truncate">
                        {conn
                          ? conn.tokenHealth === "expired"
                            ? `${conn.accountName} (Expired)`
                            : conn.tokenHealth === "expiring_soon"
                              ? `${conn.accountName} (Expiring)`
                              : conn.accountName
                          : "Unlinked"}
                      </span>
                    </span>
                  </Link>
                );
              })}
            </div>
          </div>
        </div>

        {/* Sidebar Footer */}
        <div className="mt-6 space-y-3 border-t border-border/60 pt-4">
          <div className="space-y-1 text-xs">
            <p className="truncate font-medium text-foreground/90" title={data.user.email}>
              {data.user.email}
            </p>
            <p className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <IconDatabase className="size-3.5 text-emerald-400" />
              <span>
                {data.databaseMode === "remote_postgres" ? "Postgres Live" : "Local Postgres"}
              </span>
            </p>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <Button
              variant="outline"
              size="sm"
              className="px-2.5 text-xs"
              nativeButton={false}
              render={<Link to="/" />}
            >
              <IconArrowLeft className="size-3.5" />
              <span>Site</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="px-2.5 text-xs hover:border-destructive/50 hover:text-rose-200"
              disabled={isSigningOut}
              onClick={() => setConfirmSignOutOpen(true)}
            >
              {isSigningOut ? (
                <IconLoader2 className="size-3.5 animate-spin" />
              ) : (
                <IconLogout className="size-3.5" />
              )}
              <span>Sign Out</span>
            </Button>
          </div>
        </div>
      </aside>

      {/* Main Studio Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Header Bar */}
        <header className="sticky top-0 z-30 flex items-center justify-between gap-3 border-b border-border/70 bg-background/90 px-4 py-2.5 backdrop-blur-xl sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <img
              src="/logo192.png"
              alt={data.profile.stageName}
              className="size-8 shrink-0 border border-white/10 lg:hidden"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="truncate text-base font-bold sm:text-xl">{activeItem.label}</h1>
                <span
                  title={`${data.user.email} · ${data.databaseMode === "remote_postgres" ? "Postgres Live" : "Local Postgres"}`}
                  className="inline-flex shrink-0 items-center gap-1 border border-border/60 bg-card/70 px-1.5 py-0.5 text-[0.68rem] font-medium text-muted-foreground lg:hidden"
                >
                  <IconDatabase className="size-3 text-emerald-400" />
                  <span>{data.databaseMode === "remote_postgres" ? "Live" : "Local"}</span>
                </span>
              </div>
              <p className="hidden truncate text-xs text-muted-foreground sm:block">
                {activeItem.subtitle}
              </p>
            </div>
          </div>

          <div className="relative flex shrink-0 items-center gap-1.5 sm:gap-2">
            {installPrompt && !isStandalonePwa && !installDismissed ? (
              <div className="inline-flex items-center border border-violet-400/50 bg-primary/15">
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-8 px-2.5 text-xs text-violet-200 hover:bg-primary/25"
                  onClick={() => void handleInstallStudioApp()}
                >
                  <IconDeviceMobileDown className="size-3.5" />
                  <span className="hidden sm:inline">Install Studio App</span>
                  <span className="sm:hidden">Install</span>
                </Button>
                <button
                  type="button"
                  onClick={handleDismissInstall}
                  aria-label="Dismiss install prompt"
                  className="inline-flex size-8 cursor-pointer items-center justify-center border-l border-violet-400/30 text-violet-300 hover:bg-primary/25 hover:text-violet-100 focus-visible:ring-2 focus-visible:ring-violet-400/70 focus-visible:outline-none"
                >
                  <IconX className="size-3.5" />
                </button>
              </div>
            ) : null}

            {!installPrompt && isIosSafari && !installDismissed ? (
              <div className="relative">
                <Button
                  size="sm"
                  variant="outline"
                  className="h-9 border-violet-400/50 bg-primary/15 text-xs text-violet-200 hover:bg-primary/25"
                  onClick={() => setIosHelpOpen((v) => !v)}
                  aria-expanded={iosHelpOpen}
                >
                  <IconShare2 className="size-3.5" />
                  <span>Install</span>
                </Button>
                {iosHelpOpen ? (
                  <div className="absolute top-11 right-0 z-50 w-64 space-y-2 border border-border/80 bg-popover p-3 text-xs shadow-2xl">
                    <div className="flex items-start justify-between gap-2">
                      <p className="font-semibold text-foreground">Install on iOS Safari</p>
                      <button
                        type="button"
                        onClick={handleDismissInstall}
                        aria-label="Dismiss iOS install tip"
                        className="cursor-pointer p-0.5 text-muted-foreground hover:text-foreground"
                      >
                        <IconX className="size-3.5" />
                      </button>
                    </div>
                    <p className="text-muted-foreground">
                      Tap the Safari <strong>Share</strong> icon, then choose{" "}
                      <strong>Add to Home Screen</strong> for full-screen camera &amp; quick-drop
                      shortcuts.
                    </p>
                  </div>
                ) : null}
              </div>
            ) : null}

            {expiringConnections.length > 0 ? (
              <Button
                size="sm"
                variant="outline"
                className="min-h-10 min-w-10 border-amber-500/50 bg-amber-500/15 px-2.5 text-amber-200 hover:bg-amber-500/25 lg:min-h-8 lg:min-w-0"
                nativeButton={false}
                aria-label={`${expiringConnections.length} channel token${expiringConnections.length > 1 ? "s" : ""} need attention`}
                render={<Link to="/admin/socials/settings" search={{ section: "channels" }} />}
              >
                <IconAlertTriangle className="size-4 shrink-0" />
                <span className="hidden sm:inline">
                  {expiringConnections.length} Token{expiringConnections.length > 1 ? "s" : ""} Need
                  Attention
                </span>
              </Button>
            ) : null}

            <Button
              size="icon"
              variant="ghost"
              className="min-h-10 min-w-10 lg:hidden"
              nativeButton={false}
              render={<Link to="/" />}
              aria-label="Back to Public Site"
              title="Back to Public Site"
            >
              <IconArrowLeft className="size-4" />
            </Button>
            <span aria-hidden="true" className="h-5 w-px bg-border/60 lg:hidden" />
            <Button
              size="icon"
              variant="ghost"
              className="min-h-10 min-w-10 text-muted-foreground hover:text-rose-200 lg:hidden"
              disabled={isSigningOut}
              onClick={() => setConfirmSignOutOpen(true)}
              aria-label={`Sign Out (${data.user.email})`}
              title={`Sign Out (${data.user.email})`}
            >
              {isSigningOut ? (
                <IconLoader2 className="size-4 animate-spin" />
              ) : (
                <IconLogout className="size-4" />
              )}
            </Button>
          </div>
        </header>

        {/* Active Child Route Workspace */}
        <div className="mx-auto w-full max-w-[1280px] flex-1 space-y-5 p-4 sm:p-6 lg:p-8">
          {showOnboardingBanner ? (
            <div className="border border-violet-400/40 bg-primary/10 p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <p className="text-xs font-bold uppercase tracking-wider text-violet-200">
                    Studio Quick-Start Checklist
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Complete these 3 steps so Auto-Edit, Camera Studio, and Autopilot scheduling run
                    smoothly.
                  </p>
                </div>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={handleDismissOnboarding}
                  className="text-muted-foreground hover:text-foreground"
                >
                  <IconX className="size-3.5" />
                  <span>Dismiss</span>
                </Button>
              </div>
              <div className="mt-3 grid gap-2 sm:grid-cols-3">
                <Link
                  to="/admin/socials/releases"
                  search={{ section: "tracks" }}
                  className={cn(
                    "flex items-center justify-between gap-2 border px-3 py-2 text-xs transition-colors focus-visible:ring-2 focus-visible:ring-violet-400/70 focus-visible:outline-none",
                    hasTrackWithAudio
                      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
                      : "border-border/80 bg-background/70 text-foreground hover:border-violet-400/60",
                  )}
                >
                  <span className="font-medium">1. Sync or Add Track Audio</span>
                  {hasTrackWithAudio ? (
                    <IconCheck className="size-4 shrink-0 text-emerald-300" />
                  ) : (
                    <span className="text-violet-300">Open →</span>
                  )}
                </Link>
                <Link
                  to="/admin/socials/settings"
                  search={{ section: "channels" }}
                  className={cn(
                    "flex items-center justify-between gap-2 border px-3 py-2 text-xs transition-colors focus-visible:ring-2 focus-visible:ring-violet-400/70 focus-visible:outline-none",
                    hasConnectedChannel
                      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
                      : "border-border/80 bg-background/70 text-foreground hover:border-violet-400/60",
                  )}
                >
                  <span className="font-medium">2. Connect IG / TikTok / YT</span>
                  {hasConnectedChannel ? (
                    <IconCheck className="size-4 shrink-0 text-emerald-300" />
                  ) : (
                    <span className="text-violet-300">Open →</span>
                  )}
                </Link>
                <Link
                  to="/admin/socials/settings"
                  search={{ section: "cadence" }}
                  className={cn(
                    "flex items-center justify-between gap-2 border px-3 py-2 text-xs transition-colors focus-visible:ring-2 focus-visible:ring-violet-400/70 focus-visible:outline-none",
                    hasCadenceConfigured
                      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
                      : "border-border/80 bg-background/70 text-foreground hover:border-violet-400/60",
                  )}
                >
                  <span className="font-medium">3. Confirm Posting Cadence</span>
                  {hasCadenceConfigured ? (
                    <IconCheck className="size-4 shrink-0 text-emerald-300" />
                  ) : (
                    <span className="text-violet-300">Open →</span>
                  )}
                </Link>
              </div>
            </div>
          ) : null}

          <Outlet />
        </div>
      </div>

      {/* Mobile Bottom 5-Route Bar (standalone PWA safe-area aware) */}
      <nav
        aria-label="Mobile studio navigation"
        className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t border-border/80 bg-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-2xl lg:hidden"
      >
        {navItems.map((item) => {
          const active = activePath === item.to;
          return (
            <Link
              key={item.to}
              to={item.to}
              aria-current={active ? "page" : undefined}
              className={cn(
                "relative flex min-h-12 flex-col items-center justify-center gap-1 border-t-2 py-2 text-[0.7rem] font-medium transition-colors focus-visible:ring-2 focus-visible:ring-violet-400/70 focus-visible:outline-none focus-visible:ring-inset",
                active
                  ? "border-violet-400 bg-primary/14 font-semibold text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              <span className="relative">
                <item.Icon className={cn("size-4.5", active && "text-violet-300")} />
                {item.badge !== undefined ? (
                  <span
                    aria-hidden="true"
                    className={cn(
                      "absolute -top-1.5 -right-2.5 flex min-w-4 items-center justify-center px-1 text-[0.58rem] font-bold leading-tight",
                      item.badgeTone === "warning"
                        ? "bg-amber-500 text-black"
                        : "bg-primary text-primary-foreground",
                    )}
                  >
                    {item.badge}
                  </span>
                ) : null}
              </span>
              <span className="truncate">{item.shortLabel}</span>
              {item.badgeSrText ? <span className="sr-only">({item.badgeSrText})</span> : null}
            </Link>
          );
        })}
      </nav>

      {/* Sign Out Confirmation Dialog */}
      <ConfirmActionDialog
        open={confirmSignOutOpen}
        onOpenChange={setConfirmSignOutOpen}
        title="Sign out of studio?"
        description={
          dirtyGuard?.hasDirtyChanges
            ? `You have unsaved changes in ${dirtyGuard.dirtySummary}. Signing out will discard them and end your session for ${data.user.email}.`
            : `End your studio session for ${data.user.email}? You can sign back in at any time.`
        }
        confirmLabel="Sign Out"
        cancelLabel="Stay Signed In"
        variant="destructive"
        isPending={isSigningOut}
        onConfirm={handleSignOut}
      />

      {/* Unsaved-Changes Route Navigation Blocker */}
      <ConfirmActionDialog
        open={blocker.status === "blocked"}
        onOpenChange={(open) => {
          if (!open && blocker.status === "blocked") {
            blocker.reset();
          }
        }}
        title="Discard unsaved changes?"
        description={`You have unsaved edits in ${dirtyGuard?.dirtySummary || "this view"}. Leaving now will discard them.`}
        confirmLabel="Discard & Leave"
        cancelLabel="Keep Editing"
        variant="destructive"
        onConfirm={() => {
          dirtyGuard?.clearAllDirty();
          if (blocker.status === "blocked") {
            blocker.proceed();
          }
        }}
      />
    </div>
  );
}
