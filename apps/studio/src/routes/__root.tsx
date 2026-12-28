import { IconAlertTriangle, IconArrowLeft, IconRefresh } from "@tabler/icons-react";
import type { QueryClient } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  HeadContent,
  Link,
  Scripts,
  useRouter,
  useRouterState,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { lazy, Suspense, useEffect } from "react";
import { getPublicSiteOrigin } from "@lilsbd/catalog/urls";
import { Button, buttonVariants } from "@lilsbd/ui/components/button";
import { Toaster } from "@lilsbd/ui/components/sonner";
import { TooltipProvider } from "@lilsbd/ui/components/tooltip";
import { cn } from "@lilsbd/ui/lib/utils";
import { registerStudioServiceWorker } from "#/lib/background-upload";
import {
  captureStudioError,
  initStudioPostHog,
  trackStudioPageview,
} from "#/lib/posthog";
import { isLikelyVersionSkewError, isStudioVersionMismatchError } from "#/lib/studio-version";
import appCss from "../styles.css?url";

const DevtoolsOverlay = import.meta.env.DEV
  ? lazy(() => import("../integrations/tanstack-query/devtools-overlay"))
  : null;

interface MyRouterContext {
  queryClient: QueryClient;
}

export const Route = createRootRouteWithContext<MyRouterContext>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1, viewport-fit=cover" },
      { name: "mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-status-bar-style", content: "black-translucent" },
      { name: "apple-mobile-web-app-title", content: "LIL SBD Studio" },
      { title: "LIL SBD Studio" },
      { name: "robots", content: "noindex, nofollow" },
      { name: "theme-color", content: "#100D16" },
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      { rel: "icon", href: "/favicon.ico", sizes: "any" },
      { rel: "apple-touch-icon", href: "/logo192.png" },
      { rel: "manifest", href: "/manifest.json" },
    ],
  }),
  notFoundComponent: StudioNotFound,
  errorComponent: StudioErrorBoundary,
  shellComponent: RootDocument,
});

function StudioNotFound() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-background p-6">
      <div className="w-full max-w-md space-y-4 rounded-md border border-border bg-card p-6 studio-elevated">
        <div className="flex items-center justify-between gap-2 border-b border-border pb-3">
          <h1 className="text-lg font-semibold tracking-tight text-foreground">
            This studio page doesn&apos;t exist.
          </h1>
          <span className="rounded-[3px] border border-border bg-well px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
            404
          </span>
        </div>
        <p className="text-sm leading-relaxed text-muted-foreground">
          The studio link may be outdated or mistyped. Return to your workspace to continue.
        </p>
        <div className="flex flex-wrap gap-2 border-t border-border pt-3">
          <Link to="/socials" className={cn(buttonVariants({ size: "sm" }))}>
            <IconArrowLeft className="size-4" />
            <span>Back to Studio</span>
          </Link>
          <a
            href={getPublicSiteOrigin()}
            className={cn(buttonVariants({ size: "sm", variant: "outline" }))}
          >
            <span>Public Site</span>
          </a>
        </div>
      </div>
    </div>
  );
}

function StudioErrorBoundary({ error, reset }: ErrorComponentProps) {
  const router = useRouter();
  const isVersionSkew =
    isStudioVersionMismatchError(error) || isLikelyVersionSkewError(error);
  const rawMessage =
    error instanceof Error && error.message
      ? error.message
      : "An unexpected studio error occurred while loading data.";
  const isDev = import.meta.env.DEV;

  useEffect(() => {
    captureStudioError(error, { source: "studio_root_error_boundary" });
  }, [error]);

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-background p-6">
      <div
        role="alert"
        className="w-full max-w-lg space-y-4 rounded-md border border-destructive/40 bg-card p-6 studio-elevated"
      >
        <div className="flex items-center gap-2.5 text-rose-300">
          <IconAlertTriangle className="size-5 shrink-0" />
          <h1 className="text-lg font-semibold">
            {isVersionSkew ? "Studio Was Updated" : "Studio Failed to Load"}
          </h1>
        </div>
        <p className="text-sm text-muted-foreground">
          {isVersionSkew
            ? "A newer version of Studio was deployed while this tab was open. Reload to load the latest version."
            : "Your session may still be active, but the backend returned an error while loading studio data. Please retry or sign in again."}
        </p>
        {isDev ? (
          <pre className="max-h-36 overflow-auto rounded-md border border-border bg-background/80 p-3 font-mono text-xs whitespace-pre-wrap text-rose-200">
            {rawMessage}
          </pre>
        ) : null}
        <div className="flex flex-wrap gap-2 pt-1">
          {isVersionSkew ? (
            <Button
              size="sm"
              onClick={() => typeof window !== "undefined" && window.location.reload()}
            >
              <IconRefresh className="size-4" />
              <span>Reload Studio</span>
            </Button>
          ) : (
            <Button
              size="sm"
              onClick={() => {
                reset();
                void router.invalidate();
              }}
            >
              <IconRefresh className="size-4" />
              <span>Retry</span>
            </Button>
          )}
          <Link to="/login" className={cn(buttonVariants({ size: "sm", variant: "outline" }))}>
            <span>Back to Sign In</span>
          </Link>
        </div>
      </div>
    </div>
  );
}

function RootDocument({ children }: { children: React.ReactNode }) {
  const location = useRouterState({ select: (s) => s.location });

  useEffect(() => {
    void registerStudioServiceWorker();
    initStudioPostHog();
  }, []);

  useEffect(() => {
    initStudioPostHog();
    trackStudioPageview(location.pathname, location.searchStr);
  }, [location.pathname, location.searchStr]);

  return (
    <html lang="en" className="dark">
      <head>
        <HeadContent />
      </head>
      <body>
        <TooltipProvider>
          <main id="top" className="relative min-h-screen">
            {children}
          </main>
          <Toaster theme="dark" richColors position="top-right" mobileOffset={{ top: "4.5rem" }} />
          {DevtoolsOverlay ? (
            <Suspense fallback={null}>
              <DevtoolsOverlay />
            </Suspense>
          ) : null}
        </TooltipProvider>
        <Scripts />
      </body>
    </html>
  );
}
