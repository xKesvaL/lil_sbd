import { IconAlertTriangle, IconArrowLeft, IconRefresh } from "@tabler/icons-react";
import { TanStackDevtools } from "@tanstack/react-devtools";
import type { QueryClient } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  HeadContent,
  Link,
  Scripts,
  useRouter,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { TanStackRouterDevtoolsPanel } from "@tanstack/react-router-devtools";
import { getPublicSiteOrigin } from "@lilsbd/catalog/urls";
import { Button, buttonVariants } from "@lilsbd/ui/components/button";
import { Toaster } from "@lilsbd/ui/components/sonner";
import { TooltipProvider } from "@lilsbd/ui/components/tooltip";
import { cn } from "@lilsbd/ui/lib/utils";
import TanStackQueryDevtools from "../integrations/tanstack-query/devtools";
import appCss from "../styles.css?url";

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
      { name: "theme-color", content: "#151124" },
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
    <div className="flex min-h-screen flex-col items-center justify-center p-6">
      <div className="w-full max-w-md space-y-4 border border-border/80 bg-card/85 p-6 backdrop-blur-xl">
        <p className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">
          404 · Studio Route Not Found
        </p>
        <h1 className="text-2xl font-bold tracking-tight">This studio page doesn&apos;t exist.</h1>
        <p className="text-sm text-muted-foreground">
          The studio link may be outdated or mistyped. Return to Social Autopilot Studio to continue.
        </p>
        <div className="flex flex-wrap gap-2 pt-2">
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
  const message =
    error instanceof Error && error.message
      ? error.message
      : "An unexpected studio error occurred while loading data.";

  return (
    <div className="flex min-h-screen flex-col items-center justify-center p-6">
      <div
        role="alert"
        className="w-full max-w-lg space-y-4 border border-destructive/50 bg-card/90 p-6 backdrop-blur-xl"
      >
        <div className="flex items-center gap-2.5 text-rose-300">
          <IconAlertTriangle className="size-5 shrink-0" />
          <h1 className="text-lg font-bold">Studio Failed to Load</h1>
        </div>
        <p className="text-sm text-muted-foreground">
          Your session may still be active, but the backend returned an error while loading studio
          data.
        </p>
        <pre className="max-h-36 overflow-auto border border-border/70 bg-background/80 p-3 font-mono text-xs whitespace-pre-wrap text-rose-200">
          {message}
        </pre>
        <div className="flex flex-wrap gap-2 pt-1">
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
          <Link to="/login" className={cn(buttonVariants({ size: "sm", variant: "outline" }))}>
            <span>Back to Sign In</span>
          </Link>
        </div>
      </div>
    </div>
  );
}

function RootDocument({ children }: { children: React.ReactNode }) {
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
          <TanStackDevtools
            config={{
              position: "bottom-right",
            }}
            plugins={[
              {
                name: "Tanstack Router",
                render: <TanStackRouterDevtoolsPanel />,
              },
              TanStackQueryDevtools,
            ]}
          />
        </TooltipProvider>
        <Scripts />
      </body>
    </html>
  );
}
