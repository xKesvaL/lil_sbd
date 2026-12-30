import {
  IconAlertTriangle,
  IconArrowLeft,
  IconBell,
  IconBuilding,
  IconCalendarClock,
  IconChartBar,
  IconCheck,
  IconChevronDown,
  IconCrown,
  IconDeviceMobileDown,
  IconDisc,
  IconFolder,
  IconKeyboard,
  IconLayoutSidebarLeftCollapse,
  IconLayoutSidebarLeftExpand,
  IconLoader2,
  IconLogout,
  IconPlugConnected,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconSettings,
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
  useRouter,
  useRouterState,
} from "@tanstack/react-router";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { getPublicSiteOrigin } from "@lilsbd/catalog/urls";
import { signOut } from "@lilsbd/auth/client";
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@lilsbd/ui/components/dropdown-menu";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@lilsbd/ui/components/empty";
import { Input } from "@lilsbd/ui/components/input";
import { Kbd } from "@lilsbd/ui/components/kbd";
import { Label } from "@lilsbd/ui/components/label";
import { Popover, PopoverContent, PopoverTrigger } from "@lilsbd/ui/components/popover";
import { Progress } from "@lilsbd/ui/components/progress";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@lilsbd/ui/components/sheet";
import { Textarea } from "@lilsbd/ui/components/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@lilsbd/ui/components/tooltip";
import { cn } from "@lilsbd/ui/lib/utils";
import { BackgroundUploadTray } from "#/containers/socials/background-upload-tray";
import {
  formatRelativeTime,
  PLATFORM_META,
  PUBLISHABLE_PLATFORMS,
} from "#/containers/socials/social-constants";
import { StudioCommandPalette } from "#/containers/socials/studio-command-palette";
import { StudioWalkthroughModal } from "#/containers/socials/studio-walkthrough-modal";
import {
  ConfirmActionDialog,
  StudioDirtyGuardProvider,
  StudioPageSkeleton,
  StudioRouteErrorFallback,
  StudioSelect,
  StudioStamp,
  useStudioDirtyGuard,
  WorkspaceAvatar,
} from "#/containers/socials/studio-ui";
import { listBackgroundUploadJobs } from "#/lib/background-upload";
import {
  captureStudioError,
  identifyStudioUser,
  resetStudioPostHogUser,
  trackStudioEvent,
} from "#/lib/posthog";
import { primeUploadStrategyHint } from "#/lib/chunked-uploader";
import { usePwaUpdate } from "#/lib/pwa-update";
import { listForegroundBatches } from "#/lib/studio-upload-store";
import { StudioEventsProvider, useStudioEvents } from "#/lib/use-studio-events";
import {
  createWorkspaceServerFn,
  getStudioDashboardServerFn,
  markNotificationReadServerFn,
  switchWorkspaceServerFn,
} from "#/server/socials";

function isUnauthorizedError(err: unknown): boolean {
  if (!err) return false;
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes("UNAUTHORIZED") || /\b401\b/.test(msg);
}

async function hasActiveStudioUploads(): Promise<boolean> {
  if (
    listForegroundBatches().some((b) => b.snapshot.activeCount > 0 && !b.snapshot.allDone)
  ) {
    return true;
  }
  try {
    const bgJobs = await listBackgroundUploadJobs();
    return bgJobs.some(
      (j) =>
        j.stage === "uploading" ||
        j.stage === "paused_background" ||
        j.stage === "finalizing" ||
        j.stage === "optimizing_server",
    );
  } catch {
    return false;
  }
}

function sanitizeStudioRedirect(href?: string): string {
  if (!href) return "/socials";
  if (href.startsWith("/") && !href.startsWith("/login") && !href.startsWith("//")) {
    return href;
  }
  return "/socials";
}

export const Route = createFileRoute("/socials")({
  loader: async ({ location }) => {
    try {
      return await getStudioDashboardServerFn();
    } catch (err) {
      if (isUnauthorizedError(err)) {
        throw redirect({
          to: "/login",
          search: {
            reason: "session_expired",
            redirectTo: sanitizeStudioRedirect(location.href),
          },
        });
      }
      throw err;
    }
  },
  pendingComponent: StudioPageSkeleton,
  errorComponent: ({ error, reset }) => {
    captureStudioError(error, { source: "socials_route_error_boundary" });
    return <StudioRouteErrorFallback error={error} reset={reset} />;
  },
  component: SocialAutopilotStudioShell,
});

type StudioRoutePath =
  | "/socials"
  | "/socials/queue"
  | "/socials/vault"
  | "/socials/releases"
  | "/socials/analytics"
  | "/socials/settings";

function resolveActivePath(pathname: string): StudioRoutePath {
  if (pathname.startsWith("/socials/queue")) return "/socials/queue";
  if (pathname.startsWith("/socials/vault")) return "/socials/vault";
  if (pathname.startsWith("/socials/releases")) return "/socials/releases";
  if (pathname.startsWith("/socials/analytics")) return "/socials/analytics";
  if (pathname.startsWith("/socials/settings")) return "/socials/settings";
  return "/socials";
}

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

const INSTALL_DISMISSED_KEY = "studio-pwa-install-dismissed";
const SIDEBAR_COLLAPSED_KEY = "studio-sidebar-collapsed";

function getOnboardingDismissedKey(workspaceId?: string | null) {
  return workspaceId ? `studio-onboarding-dismissed:${workspaceId}` : "studio-onboarding-dismissed";
}

function SocialAutopilotStudioShell() {
  return (
    <StudioDirtyGuardProvider>
      <SocialAutopilotStudioLayout />
    </StudioDirtyGuardProvider>
  );
}

function SocialAutopilotStudioLayout() {
  const data = Route.useLoaderData();
  const router = useRouter();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const isRoutePending = useRouterState({ select: (s) => s.status === "pending" });
  const activePath = resolveActivePath(pathname);
  const dirtyGuard = useStudioDirtyGuard();
  const formId = useId();

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [mobileWorkspaceSheetOpen, setMobileWorkspaceSheetOpen] = useState(false);
  const [workspaceSearch, setWorkspaceSearch] = useState("");
  const [notifFilter, setNotifFilter] = useState<"all" | "unread">("all");
  const [notificationsOpen, setNotificationsOpen] = useState(false);

  const [isSigningOut, setIsSigningOut] = useState(false);
  const [confirmSignOutOpen, setConfirmSignOutOpen] = useState(false);
  const [pendingWorkspaceSwitchId, setPendingWorkspaceSwitchId] = useState<string | null>(null);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalonePwa, setIsStandalonePwa] = useState(false);
  const [isIosSafari, setIsIosSafari] = useState(false);
  const [installDismissed, setInstallDismissed] = useState(false);
  const [onboardingDismissed, setOnboardingDismissed] = useState(false);
  const pwaUpdate = usePwaUpdate();

  // Identify authenticated user + active workspace group in PostHog
  useEffect(() => {
    if (!data.user?.id) return;
    identifyStudioUser({
      userId: data.user.id,
      email: data.user.email,
      name: data.user.name,
      workspaceId: data.activeWorkspace?.id ?? null,
      workspaceName: data.activeWorkspace?.name ?? data.profile.stageName ?? null,
      workspaceKind: data.activeWorkspace?.kind ?? null,
      planTier: data.organization?.planTier ?? null,
    });
  }, [
    data.user?.id,
    data.user?.email,
    data.user?.name,
    data.activeWorkspace?.id,
    data.activeWorkspace?.name,
    data.activeWorkspace?.kind,
    data.profile.stageName,
    data.organization?.planTier,
  ]);

  useEffect(() => {
    if (data.storageStats?.storageMode === "local_nvme") {
      primeUploadStrategyHint("proxy_chunked");
    }
  }, [data.storageStats?.storageMode]);

  const dirtyGuardRef = useRef(dirtyGuard);
  dirtyGuardRef.current = dirtyGuard;
  const pwaUpdateRef = useRef(pwaUpdate);
  pwaUpdateRef.current = pwaUpdate;
  const prevPathnameRef = useRef(pathname);
  const trackedUpdateSourceRef = useRef<string | null>(null);

  const showUpdateAvailableToast = useCallback(async () => {
    const busy =
      Boolean(dirtyGuardRef.current?.hasDirtyChanges) || (await hasActiveStudioUploads());
    toast.info("New version of Studio is live", {
      id: "studio-update-available",
      duration: Infinity,
      description: busy
        ? "Finish your unsaved edits or active uploads, then reload to apply."
        : "Reload now so Studio actions stay in sync with the latest server.",
      action: {
        label: "Reload",
        onClick: () => {
          trackStudioEvent("studio_pwa_update_applied", {
            source: pwaUpdateRef.current.updateSource,
            automatic: false,
          });
          dirtyGuardRef.current?.clearAllDirty();
          void pwaUpdateRef.current.applyUpdate();
        },
      },
    });
  }, []);

  const trySafeAutoReload = useCallback(async (): Promise<boolean> => {
    if (dirtyGuardRef.current?.hasDirtyChanges) return false;
    if (await hasActiveStudioUploads()) return false;

    const started = await pwaUpdateRef.current.applyUpdate({ automatic: true });
    if (started) {
      trackStudioEvent("studio_pwa_update_applied", {
        source: pwaUpdateRef.current.updateSource,
        automatic: true,
      });
      toast.info("Studio updated — reloading...", {
        id: "studio-update-available",
        duration: 3000,
      });
    }
    return started;
  }, []);

  useEffect(() => {
    if (!pwaUpdate.updateAvailable || !pwaUpdate.updateSource) return;
    if (trackedUpdateSourceRef.current !== pwaUpdate.updateSource) {
      trackedUpdateSourceRef.current = pwaUpdate.updateSource;
      trackStudioEvent("studio_pwa_update_available", { source: pwaUpdate.updateSource });
    }

    let cancelled = false;
    if (pwaUpdate.updateSource === "server_fn") {
      // User just hit a version-skew error while clicking an action: reload immediately
      // when safe, or show a prominent prompt if they have unsaved edits/uploads.
      void trySafeAutoReload().then((reloaded) => {
        if (!cancelled && !reloaded) {
          void showUpdateAvailableToast();
        }
      });
    } else {
      void showUpdateAvailableToast();
    }

    return () => {
      cancelled = true;
    };
  }, [pwaUpdate.updateAvailable, pwaUpdate.updateSource, showUpdateAvailableToast, trySafeAutoReload]);

  // Apply pending updates automatically on route switch when no edits/uploads are active
  useEffect(() => {
    if (pathname === prevPathnameRef.current) return;
    prevPathnameRef.current = pathname;
    if (pwaUpdate.updateAvailable) {
      void trySafeAutoReload();
    }
  }, [pathname, pwaUpdate.updateAvailable, trySafeAutoReload]);

  // Apply pending updates automatically when returning to an idle backgrounded tab
  useEffect(() => {
    if (!pwaUpdate.updateAvailable || typeof document === "undefined") return;
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void trySafeAutoReload();
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [pwaUpdate.updateAvailable, trySafeAutoReload]);

  // Workspace creation modal state
  const [isSwitchingWorkspace, setIsSwitchingWorkspace] = useState(false);
  const [createWorkspaceOpen, setCreateWorkspaceOpen] = useState(false);
  const [newWsName, setNewWsName] = useState("");
  const [newWsGenre, setNewWsGenre] = useState("Electronic / Pop");
  const [newWsKind, setNewWsKind] = useState<"artist" | "creator" | "label_roster">("artist");
  const [newWsMode, setNewWsMode] = useState<"music" | "creator_brand">("music");
  const [newWsVoice, setNewWsVoice] = useState("");
  const [isCreatingWorkspace, setIsCreatingWorkspace] = useState(false);

  // Interactive skippable first-video walkthrough state
  const isFreshWorkspace =
    !data.profile.onboardingCompletedAt && data.posts.length === 0;
  const [walkthroughOpen, setWalkthroughOpen] = useState(false);

  // Realtime SSE push for background jobs, review approvals & notifications
  const {
    connected: sseConnected,
    reconnecting: sseReconnecting,
    liveJobProgress,
  } = useStudioEvents({
    workspaceId: data.activeWorkspace?.id,
    onRefresh: () => {
      void router.invalidate();
    },
    onNotification: (payload) => {
      if (payload.title) {
        toast.info(payload.title, { description: payload.body || undefined });
      }
    },
  });
  const activeLiveJobs = Object.values(liveJobProgress);
  const leadLiveJob = activeLiveJobs[0] ?? null;
  const leadLiveJobTo: StudioRoutePath =
    leadLiveJob?.jobType === "publish_post" ? "/socials/queue" : "/socials";
  const navigateToStudioHref = useCallback(
    (href: string) => {
      if (!href.startsWith("/")) return;
      try {
        const parsed = new URL(href, "https://studio.local");
        const pathnameTarget = resolveActivePath(parsed.pathname);
        const searchObj: Record<string, string> = {};
        parsed.searchParams.forEach((v, k) => {
          searchObj[k] = v;
        });
        void navigate({
          to: pathnameTarget,
          search: Object.keys(searchObj).length > 0 ? searchObj : undefined,
        });
      } catch {
        void navigate({ to: href as StudioRoutePath });
      }
    },
    [navigate],
  );
  const unreadNotificationsCount = data.unreadNotificationsCount ?? 0;
  const notificationItems = data.notifications ?? [];
  const visibleNotifications = useMemo(
    () =>
      notifFilter === "unread" ? notificationItems.filter((n) => !n.readAt) : notificationItems,
    [notifFilter, notificationItems],
  );

  const filteredWorkspaces = useMemo(() => {
    const all = data.workspaces ?? [];
    const q = workspaceSearch.trim().toLowerCase();
    if (!q) return all;
    return all.filter((w) => w.name.toLowerCase().includes(q));
  }, [data.workspaces, workspaceSearch]);

  useEffect(() => {
    try {
      const dismissed =
        window.localStorage.getItem(getOnboardingDismissedKey(data.activeWorkspace?.id)) === "1";
      setOnboardingDismissed(dismissed);
      if (isFreshWorkspace && !dismissed) {
        setWalkthroughOpen(true);
      }
    } catch {
      // ignore storage errors
    }
  }, [data.activeWorkspace?.id, isFreshWorkspace]);

  const handleMarkNotificationRead = async (notificationId?: string, markAll = false) => {
    try {
      await markNotificationReadServerFn({ data: { notificationId, markAll } });
      await router.invalidate();
    } catch {
      toast.error("Could not update notification status");
    }
  };

  const executeSwitchWorkspace = async (workspaceId: string) => {
    if (workspaceId === data.activeWorkspace?.id || isSwitchingWorkspace) return;
    setIsSwitchingWorkspace(true);
    setMobileWorkspaceSheetOpen(false);
    setPendingWorkspaceSwitchId(null);
    try {
      dirtyGuard?.clearAllDirty();
      await switchWorkspaceServerFn({ data: { workspaceId } });
      trackStudioEvent("studio_workspace_switched", { workspace_id: workspaceId });
      await router.invalidate();
      toast.success("Switched workspace");
    } catch (err) {
      captureStudioError(err, { source: "workspace", action: "switch" });
      toast.error(err instanceof Error ? err.message : "Could not switch workspace");
    } finally {
      setIsSwitchingWorkspace(false);
    }
  };

  const requestSwitchWorkspace = (workspaceId: string) => {
    if (workspaceId === data.activeWorkspace?.id || isSwitchingWorkspace) return;
    if (dirtyGuard?.hasDirtyChanges) {
      setPendingWorkspaceSwitchId(workspaceId);
      return;
    }
    void executeSwitchWorkspace(workspaceId);
  };

  const handleCreateWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newWsName.trim() || isCreatingWorkspace) return;
    setIsCreatingWorkspace(true);
    try {
      const res = await createWorkspaceServerFn({
        data: {
          name: newWsName.trim(),
          kind: newWsKind,
          primaryGenre: newWsGenre.trim() || "Electronic / Pop",
          brandVoice: newWsVoice.trim(),
          defaultContentMode: newWsMode,
        },
      });
      setCreateWorkspaceOpen(false);
      setNewWsName("");
      setNewWsVoice("");
      trackStudioEvent("studio_workspace_created", { kind: newWsKind, default_mode: newWsMode });
      await router.invalidate();
      toast.success(`Created workspace "${res.workspace.name}"`);
    } catch (err) {
      captureStudioError(err, { source: "workspace", action: "create" });
      toast.error(err instanceof Error ? err.message : "Could not create workspace");
    } finally {
      setIsCreatingWorkspace(false);
    }
  };

  const hasDirtyChanges = Boolean(dirtyGuard?.hasDirtyChanges);
  const blocker = useBlocker({
    shouldBlockFn: () => hasDirtyChanges,
    enableBeforeUnload: false,
    disabled: !hasDirtyChanges,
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
      setSidebarCollapsed(window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "1");
    } catch {
      // ignore storage errors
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

  const toggleSidebarCollapsed = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, next ? "1" : "0");
      } catch {
        // ignore
      }
      return next;
    });
  };

  const handleInstallStudioApp = async () => {
    if (!installPrompt) return;
    try {
      await installPrompt.prompt();
      const choice = await installPrompt.userChoice;
      trackStudioEvent("studio_pwa_installed", { outcome: choice.outcome });
      if (choice.outcome === "accepted") {
        toast.success("Studio installed to your home screen!");
      }
      setInstallPrompt(null);
    } catch {
      // ignore cancelled prompt
    }
  };

  const handleDismissInstall = () => {
    setInstallDismissed(true);
    try {
      window.localStorage.setItem(INSTALL_DISMISSED_KEY, "1");
    } catch {
      // ignore
    }
  };

  const handleDismissOnboarding = () => {
    setOnboardingDismissed(true);
    try {
      window.localStorage.setItem(getOnboardingDismissedKey(data.activeWorkspace?.id), "1");
    } catch {
      // ignore
    }
  };

  const handleBackgroundUploadCompleted = useCallback(() => {
    void router.invalidate();
  }, [router]);

  const handleSignOut = async () => {
    setIsSigningOut(true);
    try {
      dirtyGuard?.clearAllDirty();
      trackStudioEvent("studio_auth_signout", {});
      await signOut();
      resetStudioPostHogUser();
      toast.success("Signed out of studio");
      setConfirmSignOutOpen(false);
      await navigate({ to: "/login", search: { reason: "signed_out" } });
    } catch (err) {
      captureStudioError(err, { source: "auth", action: "signout" });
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
    expiringConnections.length > 0 || data.connections.length === 0 || hasActionReminders;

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
    showInMobileTabBar: boolean;
    Icon: typeof IconSparkles;
  }> = [
    {
      to: "/socials",
      label: "Create & Review",
      shortLabel: "Create",
      subtitle: "Drop clips, sync to your master audio, and approve edits for publishing.",
      badge: reviewCount > 0 ? reviewCount : undefined,
      badgeSrText: reviewCount > 0 ? `${reviewCount} items needing review` : undefined,
      showInMobileTabBar: true,
      Icon: IconSparkles,
    },
    {
      to: "/socials/queue",
      label: "Autopilot Queue",
      shortLabel: "Queue",
      subtitle: "Scheduled releases, cadence calendar, Visual Grid Planner, and live delivery.",
      badge: queuedCount > 0 ? queuedCount : undefined,
      badgeSrText: queuedCount > 0 ? `${queuedCount} queued posts` : undefined,
      showInMobileTabBar: true,
      Icon: IconCalendarClock,
    },
    {
      to: "/socials/vault",
      label: "B-Roll Vault",
      shortLabel: "Vault",
      subtitle: "Reusable footage library, 1-click Fill Next 2 Weeks, and Evergreen Recycle.",
      badge: vaultCount > 0 ? vaultCount : undefined,
      badgeSrText: vaultCount > 0 ? `${vaultCount} vault clips` : undefined,
      showInMobileTabBar: true,
      Icon: IconFolder,
    },
    {
      to: "/socials/releases",
      label: "Music & Releases",
      shortLabel: "Music",
      subtitle: "Track catalog & Audio Brain, release rollouts, promo Story cards, and smart links.",
      badge: !hasTrackWithAudio ? "!" : undefined,
      badgeSrText: !hasTrackWithAudio ? "attention needed: add or sync track audio" : undefined,
      badgeTone: !hasTrackWithAudio ? "warning" : "default",
      showInMobileTabBar: true,
      Icon: IconDisc,
    },
    {
      to: "/socials/analytics",
      label: "Analytics & Growth",
      shortLabel: "Analytics",
      subtitle: "Cross-platform performance, closed-loop AI insights, approval links, and referrals.",
      showInMobileTabBar: true,
      Icon: IconChartBar,
    },
    {
      to: "/socials/settings",
      label: "Settings",
      shortLabel: "Settings",
      subtitle: "Connected channels, cadence defaults, billing, developer API, and system health.",
      badge: settingsAttention ? "!" : undefined,
      badgeSrText: settingsAttention ? "attention needed in settings" : undefined,
      badgeTone: settingsAttention ? "warning" : "default",
      showInMobileTabBar: false,
      Icon: IconPlugConnected,
    },
  ];

  const mobileTabItems = navItems.filter((item) => item.showInMobileTabBar);
  const activeItem = navItems.find((n) => n.to === activePath) ?? navItems[0]!;
  const workspaceDisplayName = data.activeWorkspace?.name || data.profile.stageName || "Artist Studio";
  const channelHeaderLabel =
    expiredCount > 0
      ? `Channels (${activeChannelCount}/${PUBLISHABLE_PLATFORMS.length} · ${expiredCount} exp)`
      : `Channels (${activeChannelCount}/${PUBLISHABLE_PLATFORMS.length} active)`;
  const renderQuotaPct =
    data.entitlements && data.usage
      ? Math.min(
          100,
          Math.round((data.usage.rendersUsed / Math.max(1, data.entitlements.monthlyRenders)) * 100),
        )
      : 0;

  return (
    <div className="flex min-h-screen bg-background pb-[calc(4.5rem+env(safe-area-inset-bottom))] lg:pb-0">
      {/* Global Route Transition Progress Hairline */}
      {isRoutePending || isSwitchingWorkspace ? (
        <div
          aria-hidden="true"
          className="fixed inset-x-0 top-0 z-50 h-[2px] bg-primary animate-pulse"
        />
      ) : null}

      {/* Desktop Collapsible Aubergine Left Rail */}
      <aside
        className={cn(
          "sticky top-0 hidden h-screen shrink-0 flex-col justify-between overflow-y-auto border-r border-sidebar-border bg-sidebar transition-[width] duration-200 lg:flex",
          sidebarCollapsed ? "w-16 px-2 py-3" : "w-60 px-3 py-3.5",
        )}
      >
        <div className="space-y-4">
          {/* Multi-Artist Workspace Switcher */}
          <div className="flex items-center gap-1.5 border-b border-sidebar-border pb-3">
            <DropdownMenu>
              <DropdownMenuTrigger
                disabled={isSwitchingWorkspace}
                className={cn(
                  "flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-[4px] border border-sidebar-border bg-well/75 p-1.5 text-left transition-colors hover:border-rule-strong hover:bg-card/70 focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none",
                  sidebarCollapsed && "justify-center p-1",
                )}
              >
                <WorkspaceAvatar name={workspaceDisplayName} size="md" />
                {!sidebarCollapsed ? (
                  <>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] font-semibold tracking-tight text-foreground">
                        {workspaceDisplayName}
                      </p>
                      <p className="truncate font-mono text-[10px] text-muted-foreground">
                        {data.organization?.kind === "label" ? "Label" : "Artist"} ·{" "}
                        {data.entitlements?.label ?? "Studio"}
                      </p>
                    </div>
                    {isSwitchingWorkspace ? (
                      <IconLoader2 className="size-3.5 shrink-0 animate-spin text-violet-300" />
                    ) : (
                      <IconChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                    )}
                  </>
                ) : null}
              </DropdownMenuTrigger>
              <DropdownMenuContent side="bottom" align="start" className="w-64 rounded-md border-border bg-popover studio-elevated">
                <DropdownMenuGroup>
                  <DropdownMenuLabel className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
                    <span className="font-mono tabular-nums">
                      Workspaces ({data.workspaces?.length ?? 1}/
                      {data.entitlements?.maxWorkspaces ?? 1})
                    </span>
                    <StudioStamp tone="brand">{data.entitlements?.label ?? "Free"}</StudioStamp>
                  </DropdownMenuLabel>
                </DropdownMenuGroup>
                {(data.workspaces?.length ?? 0) > 4 ? (
                  <div className="px-2 pb-1.5">
                    <Input
                      type="search"
                      value={workspaceSearch}
                      onChange={(e) => setWorkspaceSearch(e.target.value)}
                      placeholder="Filter workspaces..."
                      className="h-7 rounded-[4px] bg-well text-xs"
                    />
                  </div>
                ) : null}
                <DropdownMenuSeparator />
                {filteredWorkspaces.map((ws) => {
                  const isCurrent = ws.id === data.activeWorkspace?.id;
                  return (
                    <DropdownMenuItem
                      key={ws.id}
                      onClick={() => requestSwitchWorkspace(ws.id)}
                      className="justify-between"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <WorkspaceAvatar name={ws.name} size="sm" />
                        <span className="truncate">{ws.name}</span>
                      </span>
                      {isCurrent ? <IconCheck className="size-3.5 text-violet-300" /> : null}
                    </DropdownMenuItem>
                  );
                })}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onClick={() => setCreateWorkspaceOpen(true)}
                  className="text-violet-300 focus:text-violet-200"
                >
                  <IconPlus className="size-4" />
                  <span>Add Artist / Brand Workspace</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            {!sidebarCollapsed ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label="Collapse sidebar"
                      onClick={toggleSidebarCollapsed}
                      className="size-7 shrink-0 text-muted-foreground hover:text-foreground"
                    />
                  }
                >
                  <IconLayoutSidebarLeftCollapse className="size-4" />
                </TooltipTrigger>
                <TooltipContent side="right">Collapse sidebar</TooltipContent>
              </Tooltip>
            ) : null}
          </div>

          {/* Primary Navigation — Daily Loop & Operations separated by a hairline rule */}
          <nav aria-label="Studio navigation" className="space-y-0.5">
            {navItems.map((item, idx) => {
              const active = activePath === item.to;
              const showGroupRule = idx === 4;
              const linkEl = (
                <div key={item.to} className={cn(showGroupRule && "mt-3 border-t border-sidebar-border pt-3")}>
                  <Link
                    to={item.to}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "group relative flex w-full items-center rounded-[4px] border px-2.5 py-2 text-[13px] font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none",
                      sidebarCollapsed ? "justify-center px-0" : "justify-between",
                      active
                        ? "border-primary/45 bg-primary/16 font-semibold text-foreground"
                        : "border-transparent text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
                    )}
                  >
                    <span className="flex items-center gap-2.5">
                      <item.Icon
                        className={cn(
                          "size-4 shrink-0 transition-colors",
                          active ? "text-violet-300" : "text-muted-foreground group-hover:text-foreground",
                        )}
                      />
                      {!sidebarCollapsed ? <span>{item.label}</span> : null}
                    </span>
                    {!sidebarCollapsed && item.badge !== undefined ? (
                      <>
                        <span
                          aria-hidden="true"
                          className={cn(
                            "min-w-5 rounded-[3px] border px-1.5 py-0.5 text-center font-mono text-[10px] font-medium tabular-nums",
                            item.badgeTone === "warning"
                              ? "border-amber-500/40 bg-amber-500/14 text-amber-200"
                              : active
                                ? "border-primary/50 bg-primary text-primary-foreground"
                                : "border-border bg-well text-muted-foreground",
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
                </div>
              );

              if (sidebarCollapsed) {
                return (
                  <Tooltip key={item.to}>
                    <TooltipTrigger render={linkEl} />
                    <TooltipContent side="right">
                      {item.label}
                      {item.badge !== undefined ? ` (${item.badge})` : ""}
                    </TooltipContent>
                  </Tooltip>
                );
              }
              return linkEl;
            })}
          </nav>

          {/* Connected Channels Ledger */}
          {!sidebarCollapsed ? (
            <div className="space-y-1.5 border-t border-sidebar-border pt-3.5">
              <div className="flex items-center justify-between gap-2 px-1">
                <span className="font-mono text-[10px] font-medium text-muted-foreground tabular-nums">
                  {channelHeaderLabel}
                </span>
                <Link
                  to="/socials/settings"
                  search={{ section: "channels" }}
                  className="shrink-0 text-[11px] font-medium text-violet-300 transition-colors hover:text-violet-200 hover:underline focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
                >
                  Manage
                </Link>
              </div>
              <div className="divide-y divide-sidebar-border/60 rounded-[4px] border border-sidebar-border bg-well/55">
                {PUBLISHABLE_PLATFORMS.map((p) => {
                  const m = PLATFORM_META[p];
                  const conn = data.connections.find((c) => c.platform === p);
                  const dotClass = !conn
                    ? "bg-muted-foreground/40"
                    : conn.tokenHealth === "expired"
                      ? "bg-rose-400"
                      : conn.tokenHealth === "expiring_soon"
                        ? "bg-amber-400"
                        : "bg-emerald-400";

                  return (
                    <Link
                      key={p}
                      to="/socials/settings"
                      search={{ section: "channels" }}
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-foreground/[0.04] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none focus-visible:ring-inset"
                    >
                      <span className="inline-flex shrink-0 items-center gap-2">
                        <m.Icon className="size-3.5" />
                        <span>{m.shortLabel}</span>
                      </span>
                      <span
                        className={cn(
                          "inline-flex min-w-0 items-center gap-1.5 font-mono text-[10px]",
                          conn?.tokenHealth === "expired"
                            ? "text-rose-300"
                            : conn?.tokenHealth === "expiring_soon"
                              ? "text-amber-200"
                              : conn
                                ? "text-emerald-300"
                                : "text-muted-foreground/75",
                        )}
                      >
                        <span
                          aria-hidden="true"
                          className={cn("size-1.5 shrink-0 rounded-full", dotClass)}
                        />
                        <span className="truncate">
                          {conn
                            ? conn.tokenHealth === "expired"
                              ? "Expired"
                              : conn.accountName
                            : "Unlinked"}
                        </span>
                      </span>
                    </Link>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>

        {/* Sidebar Footer: Render Quota + Account Menu */}
        <div className="mt-4 space-y-2 border-t border-sidebar-border pt-3">
          {sidebarCollapsed ? (
            <div className="flex flex-col items-center gap-2">
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label="Expand sidebar"
                      onClick={toggleSidebarCollapsed}
                      className="text-muted-foreground hover:text-foreground"
                    />
                  }
                >
                  <IconLayoutSidebarLeftExpand className="size-4" />
                </TooltipTrigger>
                <TooltipContent side="right">Expand sidebar</TooltipContent>
              </Tooltip>
            </div>
          ) : data.entitlements && data.usage ? (
            <Link
              to="/socials/settings"
              search={{ section: "system" }}
              className="block space-y-1.5 rounded-[4px] border border-sidebar-border bg-well/70 px-2.5 py-2 text-xs transition-colors hover:border-primary/45"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                  <IconCrown className="size-3.5 text-violet-300" />
                  <span>{data.entitlements.label}</span>
                </span>
                <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                  {data.usage.rendersUsed}/{data.entitlements.monthlyRenders}
                </span>
              </div>
              <Progress value={renderQuotaPct} className="h-1" />
            </Link>
          ) : null}

          <DropdownMenu>
            <DropdownMenuTrigger
              className={cn(
                "flex w-full cursor-pointer items-center gap-2.5 rounded-[4px] p-1.5 text-left transition-colors hover:bg-foreground/[0.05] focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none",
                sidebarCollapsed && "justify-center px-0",
              )}
            >
              <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-[4px] border border-sidebar-border bg-card font-mono text-[10px] font-semibold text-foreground">
                {(data.user.name || data.user.email || "U").slice(0, 2).toUpperCase()}
              </span>
              {!sidebarCollapsed ? (
                <>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-medium text-foreground">
                      {data.user.name || "Producer"}
                    </p>
                    <p className="truncate text-[11px] text-muted-foreground">{data.user.email}</p>
                  </div>
                  <IconChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                </>
              ) : null}
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="start" className="w-56 rounded-md border-border bg-popover studio-elevated">
              <DropdownMenuGroup>
                <DropdownMenuLabel className="truncate text-xs font-normal text-muted-foreground">
                  {data.user.email}
                </DropdownMenuLabel>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onClick={() => void navigate({ to: "/socials/settings", search: { section: "channels" } })}
              >
                <IconSettings className="size-4" />
                <span>Studio Settings</span>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setShortcutsOpen(true)}>
                <IconKeyboard className="size-4" />
                <span>Keyboard Shortcuts</span>
                <Kbd className="ml-auto">?</Kbd>
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => {
                  window.location.href = getPublicSiteOrigin();
                }}
              >
                <IconArrowLeft className="size-4" />
                <span>Public Site</span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={() => setConfirmSignOutOpen(true)}>
                <IconLogout className="size-4" />
                <span>Sign Out</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </aside>

      {/* Main Studio Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Utility Strip */}
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-border bg-background/92 px-4 backdrop-blur-md sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-2.5">
            {/* Mobile Workspace Switcher Trigger */}
            <button
              type="button"
              onClick={() => setMobileWorkspaceSheetOpen(true)}
              aria-label={`Switch workspace (${workspaceDisplayName})`}
              className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-[4px] border border-border bg-card px-2 py-1 text-left transition-colors hover:border-primary/50 focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none lg:hidden"
            >
              <WorkspaceAvatar name={workspaceDisplayName} size="sm" />
              <IconChevronDown className="size-3.5 text-muted-foreground" />
            </button>

            <div className="min-w-0">
              <h1 className="truncate text-[15px] font-semibold tracking-tight text-foreground sm:text-base">
                {activeItem.label}
              </h1>
              <p className="hidden truncate text-xs text-muted-foreground md:block">
                {activeItem.subtitle}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            {/* Desktop Cmd+K Search Trigger */}
            <button
              type="button"
              onClick={() => setCommandOpen(true)}
              className="hidden h-8 w-52 cursor-pointer items-center justify-between gap-2 rounded-[4px] border border-border bg-well px-2.5 text-xs text-muted-foreground transition-colors hover:border-rule-strong hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none md:inline-flex"
            >
              <span className="inline-flex items-center gap-1.5">
                <IconSearch className="size-3.5" />
                <span>Jump to...</span>
              </span>
              <span className="inline-flex items-center gap-0.5">
                <Kbd>⌘</Kbd>
                <Kbd>K</Kbd>
              </span>
            </button>

            {/* Live SSE Job Progress Stamp */}
            {leadLiveJob ? (
              <Link
                to={leadLiveJobTo}
                search={leadLiveJob.postId ? { postId: leadLiveJob.postId } : undefined}
                className="hidden items-center gap-1.5 rounded-[3px] border border-primary/45 bg-primary/14 px-2 py-1 font-mono text-[11px] font-medium text-violet-200 transition-colors hover:bg-primary/20 sm:inline-flex"
              >
                <IconLoader2 className="size-3 animate-spin" />
                <span className="max-w-44 truncate tabular-nums">
                  {leadLiveJob.stageLabel} · {leadLiveJob.progress}%
                </span>
              </Link>
            ) : null}

            {/* PWA Install Prompts */}
            {installPrompt && !isStandalonePwa && !installDismissed ? (
              <div className="inline-flex items-center overflow-hidden rounded-[4px] border border-primary/40 bg-primary/14">
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-8 rounded-none px-2.5 text-xs text-violet-200 hover:bg-primary/22"
                  onClick={() => void handleInstallStudioApp()}
                >
                  <IconDeviceMobileDown className="size-3.5" />
                  <span className="hidden sm:inline">Install App</span>
                </Button>
                <button
                  type="button"
                  onClick={handleDismissInstall}
                  aria-label="Dismiss install prompt"
                  className="inline-flex size-8 cursor-pointer items-center justify-center border-l border-primary/30 text-violet-300 hover:bg-primary/22 focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
                >
                  <IconX className="size-3.5" />
                </button>
              </div>
            ) : null}

            {pwaUpdate.updateAvailable ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={pwaUpdate.isApplyingUpdate}
                onClick={() => {
                  trackStudioEvent("studio_pwa_update_applied", {
                    source: pwaUpdate.updateSource,
                  });
                  dirtyGuard?.clearAllDirty();
                  void pwaUpdate.applyUpdate();
                }}
                className="h-8 rounded-[4px] border-emerald-500/45 bg-emerald-500/14 px-2.5 text-xs font-medium text-emerald-200 hover:bg-emerald-500/22"
                aria-label="Update Studio to latest version"
                title="A new version of Studio is available — click to reload and apply"
              >
                <IconRefresh
                  className={cn(
                    "size-3.5 shrink-0",
                    pwaUpdate.isApplyingUpdate && "animate-spin",
                  )}
                />
                <span>{pwaUpdate.isApplyingUpdate ? "Updating..." : "Update"}</span>
              </Button>
            ) : null}

            {!installPrompt && isIosSafari && !installDismissed ? (
              <Popover>
                <PopoverTrigger
                  render={
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-8 rounded-[4px] border-primary/40 bg-primary/14 text-xs text-violet-200 hover:bg-primary/22"
                    />
                  }
                >
                  <IconShare2 className="size-3.5" />
                  <span>Install</span>
                </PopoverTrigger>
                <PopoverContent align="end" className="w-64 space-y-2 rounded-md border-border bg-popover text-xs studio-elevated">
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
                    Tap Safari&apos;s <strong>Share</strong> icon, then choose{" "}
                    <strong>Add to Home Screen</strong> for full-screen camera &amp; quick-drop
                    shortcuts.
                  </p>
                </PopoverContent>
              </Popover>
            ) : null}

            {expiringConnections.length > 0 ? (
              <Button
                size="sm"
                variant="outline"
                className="h-8 rounded-[4px] border-amber-500/45 bg-amber-500/14 px-2.5 text-amber-200 hover:bg-amber-500/22"
                nativeButton={false}
                aria-label={`${expiringConnections.length} channel token${expiringConnections.length > 1 ? "s" : ""} need attention`}
                render={<Link to="/socials/settings" search={{ section: "channels" }} />}
              >
                <IconAlertTriangle className="size-3.5 shrink-0" />
                <span className="hidden font-mono text-[11px] sm:inline">
                  {expiringConnections.length} Token{expiringConnections.length > 1 ? "s" : ""}
                </span>
              </Button>
            ) : null}

            {data.posts.length === 0 ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setWalkthroughOpen(true)}
                className="hidden h-8 rounded-[4px] border-primary/40 bg-primary/14 px-2.5 text-xs text-violet-200 hover:bg-primary/22 sm:inline-flex"
              >
                <IconSparkles className="size-3.5" />
                <span>Walkthrough</span>
              </Button>
            ) : null}

            {/* In-App Notification Center */}
            <Popover open={notificationsOpen} onOpenChange={setNotificationsOpen}>
              <PopoverTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    className="relative size-9 rounded-[4px]"
                    aria-label={`Notifications${unreadNotificationsCount > 0 ? ` (${unreadNotificationsCount} unread)` : ""}`}
                  />
                }
              >
                <IconBell className="size-4" />
                {unreadNotificationsCount > 0 ? (
                  <span className="absolute top-1 right-1 flex size-4 items-center justify-center rounded-[3px] bg-primary font-mono text-[10px] font-bold text-primary-foreground tabular-nums">
                    {unreadNotificationsCount > 9 ? "9+" : unreadNotificationsCount}
                  </span>
                ) : sseReconnecting ? (
                  <span
                    aria-hidden="true"
                    className="absolute right-2 bottom-2 size-1.5 animate-pulse rounded-full bg-amber-400"
                  />
                ) : sseConnected ? (
                  <span
                    aria-hidden="true"
                    className="absolute right-2 bottom-2 size-1.5 rounded-full bg-emerald-400"
                  />
                ) : null}
              </PopoverTrigger>
              <PopoverContent align="end" className="w-[min(22rem,calc(100vw-1.5rem))] rounded-md border-border bg-popover p-0 studio-elevated">
                <div className="flex items-center justify-between border-b border-border px-3.5 py-2.5">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-foreground">Notifications</span>
                    {sseReconnecting ? (
                      <StudioStamp tone="warning" dot pulse>
                        Reconnecting
                      </StudioStamp>
                    ) : sseConnected ? (
                      <StudioStamp tone="success" dot>
                        Live
                      </StudioStamp>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="inline-flex rounded-[4px] border border-border bg-well p-0.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setNotifFilter("all")}
                        className={cn(
                          "cursor-pointer rounded-[3px] px-2 py-0.5 transition-colors",
                          notifFilter === "all"
                            ? "bg-card font-medium text-foreground"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        All
                      </button>
                      <button
                        type="button"
                        onClick={() => setNotifFilter("unread")}
                        className={cn(
                          "cursor-pointer rounded-[3px] px-2 py-0.5 transition-colors tabular-nums",
                          notifFilter === "unread"
                            ? "bg-card font-medium text-foreground"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        Unread ({unreadNotificationsCount})
                      </button>
                    </div>
                    {unreadNotificationsCount > 0 ? (
                      <button
                        type="button"
                        onClick={() => void handleMarkNotificationRead(undefined, true)}
                        className="cursor-pointer text-[11px] font-medium text-violet-300 hover:underline"
                      >
                        Read all
                      </button>
                    ) : null}
                  </div>
                </div>

                {visibleNotifications.length === 0 ? (
                  <Empty className="border-0 py-8">
                    <EmptyHeader>
                      <EmptyMedia variant="icon">
                        <IconBell className="size-4" />
                      </EmptyMedia>
                      <EmptyTitle className="text-sm">All caught up</EmptyTitle>
                      <EmptyDescription className="text-xs">
                        Render completions, approvals, and publish alerts appear here in real time.
                      </EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                ) : (
                  <div className="max-h-80 divide-y divide-border/70 overflow-y-auto">
                    {visibleNotifications.map((n) => (
                      <button
                        key={n.id}
                        type="button"
                        onClick={() => {
                          if (!n.readAt) void handleMarkNotificationRead(n.id, false);
                          setNotificationsOpen(false);
                          if (n.href && n.href.startsWith("/")) {
                            navigateToStudioHref(n.href);
                          }
                        }}
                        className={cn(
                          "block w-full cursor-pointer px-3.5 py-2.5 text-left transition-colors hover:bg-foreground/[0.04] focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none focus-visible:ring-inset",
                          !n.readAt && "bg-primary/[0.08]",
                        )}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span
                            className={cn(
                              "text-xs",
                              n.readAt ? "text-muted-foreground" : "font-medium text-foreground",
                            )}
                          >
                            {n.title}
                          </span>
                          <span className="shrink-0 font-mono text-[10px] text-muted-foreground tabular-nums">
                            {formatRelativeTime(n.createdAt)}
                          </span>
                        </div>
                        {n.body ? (
                          <p className="mt-0.5 line-clamp-2 text-[11px] text-muted-foreground">
                            {n.body}
                          </p>
                        ) : null}
                      </button>
                    ))}
                  </div>
                )}
              </PopoverContent>
            </Popover>

            {/* Mobile Account & Settings Menu */}
            <div className="lg:hidden">
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      className="relative size-9 rounded-[4px]"
                      aria-label="Account & Settings menu"
                    />
                  }
                >
                  <IconSettings className="size-4" />
                  {settingsAttention ? (
                    <span
                      aria-hidden="true"
                      className="absolute top-1.5 right-1.5 size-2 rounded-full bg-amber-400"
                    />
                  ) : null}
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56 rounded-md border-border bg-popover studio-elevated">
                  <DropdownMenuGroup>
                    <DropdownMenuLabel className="truncate text-xs font-normal text-muted-foreground">
                      {data.user.email}
                    </DropdownMenuLabel>
                  </DropdownMenuGroup>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={() =>
                      void navigate({ to: "/socials/settings", search: { section: "channels" } })
                    }
                  >
                    <IconPlugConnected className="size-4" />
                    <span>Settings &amp; Channels</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setCommandOpen(true)}>
                    <IconSearch className="size-4" />
                    <span>Quick Jump</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => {
                      window.location.href = getPublicSiteOrigin();
                    }}
                  >
                    <IconArrowLeft className="size-4" />
                    <span>Public Site</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    variant="destructive"
                    onClick={() => setConfirmSignOutOpen(true)}
                  >
                    <IconLogout className="size-4" />
                    <span>Sign Out</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        </header>

        {/* Active Child Route Workspace */}
        <div className="mx-auto w-full max-w-[1360px] flex-1 space-y-6 px-4 py-5 sm:px-6 sm:py-6 lg:px-8">
          {showOnboardingBanner ? (
            <section
              aria-label="Workspace setup checklist"
              className="border-y border-rule-strong bg-card/55 py-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3">
                <div className="space-y-0.5">
                  <h2 className="text-sm font-semibold tracking-tight text-foreground">
                    Finish setting up your workspace
                  </h2>
                  <p className="text-xs text-muted-foreground">
                    Complete these three steps to run Music Drops or Creator Brand posts on autopilot.
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => setWalkthroughOpen(true)}
                  >
                    <IconSparkles className="size-3.5" />
                    <span>First-Video Walkthrough</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={handleDismissOnboarding}
                    className="text-muted-foreground hover:text-foreground"
                  >
                    <IconX className="size-3.5" />
                    <span>Dismiss</span>
                  </Button>
                </div>
              </div>
              <div className="grid divide-y divide-border border-t border-border sm:grid-cols-3 sm:divide-x sm:divide-y-0">
                {[
                  {
                    index: "01",
                    done: hasTrackWithAudio,
                    label: "Sync or Add Track Audio",
                    to: "/socials/releases" as const,
                    search: { section: "tracks" as const },
                  },
                  {
                    index: "02",
                    done: hasConnectedChannel,
                    label: "Connect IG / TikTok / YT",
                    to: "/socials/settings" as const,
                    search: { section: "channels" as const },
                  },
                  {
                    index: "03",
                    done: hasCadenceConfigured,
                    label: "Confirm Posting Cadence",
                    to: "/socials/settings" as const,
                    search: { section: "cadence" as const },
                  },
                ].map((step) => (
                  <Link
                    key={step.index}
                    to={step.to}
                    search={step.search}
                    className={cn(
                      "flex items-center justify-between gap-2 px-3 py-2.5 text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none focus-visible:ring-inset",
                      step.done
                        ? "bg-emerald-500/[0.06] text-emerald-200"
                        : "text-foreground hover:bg-foreground/[0.03]",
                    )}
                  >
                    <span className="flex items-center gap-2.5 font-medium">
                      <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                        {step.index}
                      </span>
                      <span>{step.label}</span>
                    </span>
                    {step.done ? (
                      <IconCheck className="size-4 shrink-0 text-emerald-300" />
                    ) : (
                      <span className="font-mono text-[11px] text-violet-300">Open →</span>
                    )}
                  </Link>
                ))}
              </div>
            </section>
          ) : null}

          <StudioEventsProvider
            value={{
              connected: sseConnected,
              reconnecting: sseReconnecting,
              liveJobProgress,
            }}
          >
            <Outlet />
          </StudioEventsProvider>
        </div>
      </div>

      {/* Mobile Bottom 5-Tab Bar */}
      <nav
        aria-label="Mobile studio navigation"
        className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t border-sidebar-border bg-sidebar/96 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl lg:hidden"
      >
        {mobileTabItems.map((item) => {
          const active = activePath === item.to;
          return (
            <Link
              key={item.to}
              to={item.to}
              aria-current={active ? "page" : undefined}
              className={cn(
                "relative flex min-h-[56px] flex-col items-center justify-center gap-1 py-1.5 text-[11px] font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none focus-visible:ring-inset",
                active
                  ? "bg-primary/14 font-semibold text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {active ? (
                <span
                  aria-hidden="true"
                  className="absolute inset-x-3 top-0 h-[2px] bg-primary"
                />
              ) : null}
              <span className="relative">
                <item.Icon className={cn("size-4.5", active && "text-violet-300")} />
                {item.badge !== undefined ? (
                  <span
                    aria-hidden="true"
                    className={cn(
                      "absolute -top-1.5 -right-2.5 flex min-w-4 items-center justify-center rounded-[3px] px-1 font-mono text-[10px] font-bold leading-tight tabular-nums",
                      item.badgeTone === "warning"
                        ? "bg-amber-400 text-black"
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

      {/* Mobile Workspace Switcher Sheet */}
      <Sheet open={mobileWorkspaceSheetOpen} onOpenChange={setMobileWorkspaceSheetOpen}>
        <SheetContent side="left" className="w-[86vw] max-w-sm border-r border-border bg-sidebar p-0">
          <SheetHeader className="border-b border-sidebar-border px-4 py-4">
            <SheetTitle className="text-base font-semibold">Workspaces</SheetTitle>
            <SheetDescription className="font-mono text-xs tabular-nums">
              {data.workspaces?.length ?? 1}/{data.entitlements?.maxWorkspaces ?? 1} used on{" "}
              {data.entitlements?.label ?? "Free"}
            </SheetDescription>
          </SheetHeader>
          <div className="space-y-1 p-3">
            {(data.workspaces ?? []).map((ws) => {
              const isCurrent = ws.id === data.activeWorkspace?.id;
              return (
                <button
                  key={ws.id}
                  type="button"
                  onClick={() => requestSwitchWorkspace(ws.id)}
                  className={cn(
                    "flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-[4px] border px-3 py-2.5 text-left text-sm transition-colors focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none",
                    isCurrent
                      ? "border-primary/45 bg-primary/16 font-semibold text-foreground"
                      : "border-transparent text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <WorkspaceAvatar name={ws.name} size="sm" />
                    <span className="truncate">{ws.name}</span>
                  </span>
                  {isCurrent ? <IconCheck className="size-4 text-violet-300" /> : null}
                </button>
              );
            })}
            <div className="border-t border-sidebar-border pt-3">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="w-full"
                onClick={() => {
                  setMobileWorkspaceSheetOpen(false);
                  setCreateWorkspaceOpen(true);
                }}
              >
                <IconPlus className="size-4" />
                <span>Add Artist / Brand Workspace</span>
              </Button>
            </div>
          </div>
        </SheetContent>
      </Sheet>

      {/* Global Cmd+K Command Palette & "?" Shortcuts Dialog */}
      <StudioCommandPalette
        open={commandOpen}
        onOpenChange={setCommandOpen}
        shortcutsOpen={shortcutsOpen}
        onShortcutsOpenChange={setShortcutsOpen}
        activeWorkspaceId={data.activeWorkspace?.id}
        workspaces={data.workspaces ?? []}
        catalog={data.catalog}
        posts={data.posts}
        onNavigate={(to, search) => void navigate({ to, search })}
        onSwitchWorkspace={requestSwitchWorkspace}
        onOpenCreateWorkspace={() => setCreateWorkspaceOpen(true)}
      />

      {/* Create Artist / Brand Workspace Dialog */}
      <Dialog open={createWorkspaceOpen} onOpenChange={setCreateWorkspaceOpen}>
        <DialogContent className="rounded-lg border border-border bg-popover studio-elevated sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base font-semibold">
              <IconBuilding className="size-4.5 text-violet-300" />
              <span>New Artist / Brand Workspace</span>
            </DialogTitle>
            <DialogDescription className="text-xs">
              Manage another artist on your label roster, a side alias, or a creator brand ({data.workspaces?.length ?? 1}/
              {data.entitlements?.maxWorkspaces ?? 1} used on {data.entitlements?.label ?? "Free"}).
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateWorkspace} className="space-y-3.5">
            <div className="space-y-1.5">
              <Label htmlFor={`${formId}-ws-name`} className="text-xs text-muted-foreground">
                Artist or Brand Name *
              </Label>
              <Input
                id={`${formId}-ws-name`}
                type="text"
                required
                value={newWsName}
                onChange={(e) => setNewWsName(e.target.value)}
                placeholder="e.g. NOVA, Midnight Records, or Side Project"
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor={`${formId}-ws-kind`} className="text-xs text-muted-foreground">
                  Workspace Type
                </Label>
                <StudioSelect
                  id={`${formId}-ws-kind`}
                  value={newWsKind}
                  onChange={(e) =>
                    setNewWsKind(e.target.value as "artist" | "creator" | "label_roster")
                  }
                >
                  <option value="artist">Music Artist</option>
                  <option value="label_roster">Label Roster Artist</option>
                  <option value="creator">Creator Brand / Podcast</option>
                </StudioSelect>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${formId}-ws-mode`} className="text-xs text-muted-foreground">
                  Default Content Mode
                </Label>
                <StudioSelect
                  id={`${formId}-ws-mode`}
                  value={newWsMode}
                  onChange={(e) => setNewWsMode(e.target.value as "music" | "creator_brand")}
                >
                  <option value="music">Music Mode (Track Beat-Sync)</option>
                  <option value="creator_brand">Creator Brand (Talking Head / Vlog)</option>
                </StudioSelect>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${formId}-ws-genre`} className="text-xs text-muted-foreground">
                Primary Genre (for Audio Brain BPM &amp; AI Copy)
              </Label>
              <Input
                id={`${formId}-ws-genre`}
                type="text"
                value={newWsGenre}
                onChange={(e) => setNewWsGenre(e.target.value)}
                placeholder="e.g. Melodic Techno, Hip-Hop / Trap, Pop, Hardcore"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${formId}-ws-voice`} className="text-xs text-muted-foreground">
                Brand Voice (optional)
              </Label>
              <Textarea
                id={`${formId}-ws-voice`}
                rows={2}
                value={newWsVoice}
                onChange={(e) => setNewWsVoice(e.target.value)}
                placeholder="e.g. Direct, underground, minimal emojis, focus on live energy & synth design"
              />
            </div>
            <DialogFooter>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setCreateWorkspaceOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={isCreatingWorkspace || !newWsName.trim()}>
                {isCreatingWorkspace ? (
                  <IconLoader2 className="size-3.5 animate-spin" />
                ) : (
                  <IconPlus className="size-3.5" />
                )}
                <span>Create Workspace</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Interactive Skippable First-Video Walkthrough (Zero Social Connections Required) */}
      <StudioWalkthroughModal
        open={walkthroughOpen}
        onOpenChange={setWalkthroughOpen}
        profile={data.profile}
        organizationKind={data.organization?.kind}
        onSkip={handleDismissOnboarding}
        onRefresh={async () => {
          await router.invalidate();
        }}
        onNavigateCreate={(quick) => {
          void navigate({ to: "/socials", search: quick ? { quick } : {} });
        }}
        onNavigateTracks={() => {
          void navigate({ to: "/socials/releases", search: { section: "tracks" } });
        }}
        onNavigateQueue={() => {
          void navigate({ to: "/socials/queue" });
        }}
        onNavigateChannels={() => {
          void navigate({ to: "/socials/settings", search: { section: "channels" } });
        }}
      />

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

      {/* Unsaved-Changes Workspace Switch Blocker */}
      <ConfirmActionDialog
        open={Boolean(pendingWorkspaceSwitchId)}
        onOpenChange={(open) => {
          if (!open) setPendingWorkspaceSwitchId(null);
        }}
        title="Discard unsaved changes and switch workspace?"
        description={`You have unsaved edits in ${dirtyGuard?.dirtySummary || "this view"}. Switching workspaces now will discard them.`}
        confirmLabel="Discard & Switch"
        cancelLabel="Keep Editing"
        variant="destructive"
        isPending={isSwitchingWorkspace}
        onConfirm={() => {
          if (pendingWorkspaceSwitchId) {
            void executeSwitchWorkspace(pendingWorkspaceSwitchId);
          }
        }}
      />

      {/* Persistent Service Worker / Background Fetch Upload Tray */}
      <BackgroundUploadTray onUploadCompleted={handleBackgroundUploadCompleted} />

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
