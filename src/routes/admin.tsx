import { IconAlertTriangle, IconArrowLeft, IconRefresh } from "@tabler/icons-react";
import {
  createFileRoute,
  Link,
  Outlet,
  useRouter,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { Button, buttonVariants } from "#/components/ui/button";
import { cn } from "#/lib/utils";

export const Route = createFileRoute("/admin")({
  head: () => ({
    meta: [
      { title: "LIL SBD Studio" },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
  notFoundComponent: AdminNotFound,
  errorComponent: AdminErrorBoundary,
  component: AdminLayout,
});

function AdminLayout() {
  return <Outlet />;
}

function AdminNotFound() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center p-6">
      <div className="w-full max-w-md space-y-4 border border-border/80 bg-card/85 p-6 backdrop-blur-xl">
        <p className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">
          404 · Studio Route Not Found
        </p>
        <h1 className="text-2xl font-bold tracking-tight">This admin page doesn&apos;t exist.</h1>
        <p className="text-sm text-muted-foreground">
          The studio link may be outdated or mistyped. Return to Social Autopilot Studio to continue.
        </p>
        <div className="flex flex-wrap gap-2 pt-2">
          <Link to="/admin/socials" className={cn(buttonVariants({ size: "sm" }))}>
            <IconArrowLeft className="size-4" />
            <span>Back to Studio</span>
          </Link>
          <Link to="/" className={cn(buttonVariants({ size: "sm", variant: "outline" }))}>
            <span>Public Site</span>
          </Link>
        </div>
      </div>
    </div>
  );
}

function AdminErrorBoundary({ error, reset }: ErrorComponentProps) {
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
          <Link
            to="/admin/login"
            className={cn(buttonVariants({ size: "sm", variant: "outline" }))}
          >
            <span>Back to Sign In</span>
          </Link>
        </div>
      </div>
    </div>
  );
}
