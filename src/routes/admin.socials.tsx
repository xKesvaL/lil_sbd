import {
  IconAlertTriangle,
  IconArrowLeft,
  IconCalendarClock,
  IconDatabase,
  IconDeviceMobileDown,
  IconDisc,
  IconFolder,
  IconLoader2,
  IconLogout,
  IconPlugConnected,
  IconSparkles,
} from "@tabler/icons-react";
import {
  createFileRoute,
  Link,
  Outlet,
  redirect,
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
import { signOut } from "#/lib/auth-client";
import { cn } from "#/lib/utils";
import { getStudioDashboardServerFn } from "#/server/socials";

export const Route = createFileRoute("/admin/socials")({
  loader: async () => {
    try {
      return await getStudioDashboardServerFn();
    } catch {
      throw redirect({ to: "/admin/login" });
    }
  },
  component: SocialAutopilotStudioLayout,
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

function SocialAutopilotStudioLayout() {
  const data = Route.useLoaderData();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const activePath = resolveActivePath(pathname);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalonePwa, setIsStandalonePwa] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const standalone =
      window.matchMedia?.("(display-mode: standalone)").matches ||
      (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
    setIsStandalonePwa(standalone);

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

  // Backward-compatible redirect for legacy ?tab=... or OAuth links hitting /admin/socials
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (pathname !== "/admin/socials" && pathname !== "/admin/socials/") return;
    const params = new URLSearchParams(window.location.search);
    const tabParam = params.get("tab");
    const connected = params.get("connected");
    const oauthErr = params.get("oauth_error");
    const setup = params.get("setup");

    if (tabParam === "settings" || connected || oauthErr || setup) {
      const nextSearch = new URLSearchParams();
      if (connected) nextSearch.set("connected", connected);
      if (oauthErr) nextSearch.set("oauth_error", oauthErr);
      if (setup) nextSearch.set("setup", setup);
      if (connected || oauthErr || setup) nextSearch.set("section", "channels");
      const qs = nextSearch.toString();
      void navigate({
        href: qs ? `/admin/socials/settings?${qs}` : "/admin/socials/settings",
        replace: true,
      });
    } else if (tabParam === "queue") {
      void navigate({ to: "/admin/socials/queue", replace: true });
    } else if (tabParam === "vault") {
      void navigate({ to: "/admin/socials/vault", replace: true });
    } else if (tabParam === "releases") {
      void navigate({ to: "/admin/socials/releases", replace: true });
    }
  }, [navigate, pathname]);

  const handleSignOut = async () => {
    setIsSigningOut(true);
    try {
      await signOut();
      toast.success("Signed out of studio");
      await navigate({ to: "/admin/login" });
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
  const settingsAttention = expiringConnections.length > 0;

  const navItems: Array<{
    to: StudioRoutePath;
    label: string;
    shortLabel: string;
    subtitle: string;
    badge?: number | string;
    badgeTone?: "default" | "warning";
    Icon: typeof IconSparkles;
  }> = [
    {
      to: "/admin/socials",
      label: "Create & Review",
      shortLabel: "Create",
      subtitle: "Drop clips, sync to your master audio, and approve edits for publishing.",
      badge: reviewCount > 0 ? reviewCount : undefined,
      Icon: IconSparkles,
    },
    {
      to: "/admin/socials/queue",
      label: "Autopilot Queue",
      shortLabel: "Queue",
      subtitle: "Scheduled releases, monthly cadence calendar, and live delivery history.",
      badge: queuedCount > 0 ? queuedCount : undefined,
      Icon: IconCalendarClock,
    },
    {
      to: "/admin/socials/vault",
      label: "B-Roll Vault",
      shortLabel: "Vault",
      subtitle: "Reusable footage library, 1-click Fill Next 2 Weeks, and Evergreen Recycle.",
      badge: vaultCount > 0 ? vaultCount : undefined,
      Icon: IconFolder,
    },
    {
      to: "/admin/socials/releases",
      label: "Releases",
      shortLabel: "Releases",
      subtitle: "Release rollout planning, catalog smart links, and promo Story cards.",
      Icon: IconDisc,
    },
    {
      to: "/admin/socials/settings",
      label: "Tracks & Settings",
      shortLabel: "Settings",
      subtitle: "Audio catalog, connected accounts, posting schedule, and system diagnostics.",
      badge: settingsAttention ? "!" : undefined,
      badgeTone: settingsAttention ? "warning" : "default",
      Icon: IconPlugConnected,
    },
  ];

  const activeItem = navItems.find((n) => n.to === activePath) ?? navItems[0]!;

  return (
    <div className="flex min-h-screen bg-background/50 pb-[calc(5rem+env(safe-area-inset-bottom))] lg:pb-0">
      {/* Desktop Left Sidebar */}
      <aside className="sticky top-0 hidden h-screen w-64 shrink-0 flex-col justify-between border-r border-border/70 bg-sidebar/95 p-5 backdrop-blur-2xl lg:flex">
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

          {/* 3-Route Navigation */}
          <nav aria-label="Studio navigation" className="space-y-1">
            {navItems.map((item) => {
              const active = activePath === item.to;
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "flex w-full items-center justify-between border-l-2 px-3 py-2.5 text-sm font-medium transition-colors",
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
                    <span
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
                  ) : null}
                </Link>
              );
            })}
          </nav>

          {/* Connected Channels Mini Status */}
          <div className="space-y-2 border-t border-border/60 pt-4">
            <div className="flex items-center justify-between">
              <span className="text-[0.68rem] font-semibold uppercase tracking-wider text-muted-foreground">
                Channels ({data.connections.length}/3)
              </span>
              <Link
                to="/admin/socials/settings"
                search={{ section: "channels" }}
                className="text-[0.7rem] font-medium text-violet-300 transition-colors hover:text-violet-200 hover:underline"
              >
                Manage
              </Link>
            </div>
            <div className="space-y-1">
              {PUBLISHABLE_PLATFORMS.map((p) => {
                const m = PLATFORM_META[p];
                const conn = data.connections.find((c) => c.platform === p);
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
                    className="-mx-1.5 flex items-center justify-between gap-2 px-1.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-card/50 hover:text-foreground"
                    title={
                      conn
                        ? `${m.label}: ${conn.accountName} (${conn.tokenHealth.replace("_", " ")})`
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
                              : "text-muted-foreground/60",
                      )}
                    >
                      <span className={cn("size-1.5 shrink-0 rounded-full", dotClass)} />
                      <span className="truncate">{conn ? conn.accountName : "Unlinked"}</span>
                    </span>
                  </Link>
                );
              })}
            </div>
          </div>
        </div>

        {/* Sidebar Footer */}
        <div className="space-y-3 border-t border-border/60 pt-4">
          <div className="space-y-1 text-[0.72rem]">
            <p className="truncate font-medium text-foreground/90" title={data.user.email}>
              {data.user.email}
            </p>
            <p className="inline-flex items-center gap-1.5 text-[0.68rem] text-muted-foreground">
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
              onClick={handleSignOut}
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
        <header className="sticky top-0 z-30 flex items-center justify-between gap-3 border-b border-border/70 bg-background/90 px-4 py-3 backdrop-blur-xl sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <img
              src="/logo192.png"
              alt={data.profile.stageName}
              className="size-7 shrink-0 border border-white/10 lg:hidden"
            />
            <div className="min-w-0">
              <h1 className="truncate text-base font-bold sm:text-xl">{activeItem.label}</h1>
              <p className="hidden truncate text-xs text-muted-foreground sm:block">
                {activeItem.subtitle}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            {installPrompt && !isStandalonePwa ? (
              <Button
                size="xs"
                variant="outline"
                className="border-violet-400/50 bg-primary/15 text-violet-200 hover:bg-primary/25"
                onClick={() => void handleInstallStudioApp()}
              >
                <IconDeviceMobileDown className="size-3.5" />
                <span className="hidden sm:inline">Install Studio App</span>
                <span className="sm:hidden">Install</span>
              </Button>
            ) : null}

            {expiringConnections.length > 0 ? (
              <Button
                size="xs"
                variant="outline"
                className="border-amber-500/50 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25"
                nativeButton={false}
                render={<Link to="/admin/socials/settings" search={{ section: "channels" }} />}
              >
                <IconAlertTriangle className="size-3.5" />
                <span className="hidden sm:inline">
                  {expiringConnections.length} Token{expiringConnections.length > 1 ? "s" : ""} Need
                  Attention
                </span>
              </Button>
            ) : null}

            <Button
              size="icon-sm"
              variant="ghost"
              className="lg:hidden"
              nativeButton={false}
              render={<Link to="/" />}
              aria-label="Back to Public Site"
              title="Back to Public Site"
            >
              <IconArrowLeft className="size-4" />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              className="lg:hidden"
              disabled={isSigningOut}
              onClick={handleSignOut}
              aria-label="Sign Out"
              title="Sign Out"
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
        <div className="mx-auto w-full max-w-[1280px] flex-1 p-4 sm:p-6 lg:p-8">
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
                "relative flex flex-col items-center justify-center gap-1 border-t-2 py-2.5 text-[0.7rem] font-medium transition-colors",
                active
                  ? "border-violet-400 bg-primary/14 font-semibold text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              <span className="relative">
                <item.Icon className={cn("size-4.5", active && "text-violet-300")} />
                {item.badge !== undefined ? (
                  <span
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
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
