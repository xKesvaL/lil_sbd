import {
  IconAlertCircle,
  IconArrowLeft,
  IconBrandDiscord,
  IconBrandGithub,
  IconEye,
  IconEyeOff,
  IconInfoCircle,
  IconLoader2,
  IconLock,
} from "@tabler/icons-react";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { getPublicSiteOrigin } from "@lilsbd/catalog/urls";
import { useId, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { Button } from "@lilsbd/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@lilsbd/ui/components/card";
import { signIn, signUp } from "@lilsbd/auth/client";
import { cn } from "@lilsbd/ui/lib/utils";
import { getAuthSessionServerFn } from "#/server/socials";

const loginSearchSchema = z.object({
  reason: z.enum(["session_expired", "signed_out"]).optional().catch(undefined),
  redirectTo: z.string().optional().catch(undefined),
});

function sanitizeStudioRedirect(raw?: string): string {
  if (!raw) return "/socials";
  const trimmed = raw.trim();
  if (
    trimmed.startsWith("/") &&
    !trimmed.startsWith("/login") &&
    !trimmed.startsWith("//")
  ) {
    return trimmed;
  }
  return "/socials";
}

export const Route = createFileRoute("/login")({
  validateSearch: loginSearchSchema,
  head: () => ({
    meta: [
      { title: "Sign In · LIL SBD Studio" },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
  loaderDeps: ({ search }) => ({ redirectTo: search.redirectTo }),
  loader: async ({ deps }) => {
    const status = await getAuthSessionServerFn();
    if (status.user) {
      const target = sanitizeStudioRedirect(deps.redirectTo);
      throw redirect({ href: target });
    }
    return status;
  },
  component: AdminLoginPage,
});

function AdminLoginPage() {
  const { authConfig, databaseMode } = Route.useLoaderData();
  const { reason, redirectTo } = Route.useSearch();
  const navigate = useNavigate();
  const idPrefix = useId();

  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [name, setName] = useState("LIL SBD");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [oauthProviderPending, setOauthProviderPending] = useState<"github" | "discord" | null>(
    null,
  );
  const [formError, setFormError] = useState<string | null>(null);

  const safeRedirect = sanitizeStudioRedirect(redirectTo);
  const hasSocialOAuth = authConfig.githubEnabled || authConfig.discordEnabled;
  const anyPending = isSubmitting || oauthProviderPending !== null;

  const handleModeChange = (nextMode: "signin" | "signup") => {
    setMode(nextMode);
    setFormError(null);
  };

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") {
      e.preventDefault();
      const next =
        e.key === "Home"
          ? "signin"
          : e.key === "End"
            ? "signup"
            : mode === "signin"
              ? "signup"
              : "signin";
      handleModeChange(next);
      document.getElementById(`${idPrefix}-tab-${next}`)?.focus();
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setIsSubmitting(true);

    try {
      if (mode === "signup") {
        const res = await signUp.email({
          name: name.trim() || "LIL SBD",
          email: email.trim(),
          password,
        });
        if (res.error) {
          const msg = res.error.message || "Could not create account";
          setFormError(msg);
          toast.error(msg);
          return;
        }
        toast.success("Account created. Entering studio...");
        await navigate({ href: safeRedirect });
      } else {
        const res = await signIn.email({
          email: email.trim(),
          password,
        });
        if (res.error) {
          const msg = res.error.message || "Invalid email or password";
          setFormError(msg);
          toast.error(msg);
          return;
        }
        toast.success("Signed in to Social Autopilot Studio");
        await navigate({ href: safeRedirect });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Authentication failed";
      setFormError(msg);
      toast.error(msg);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSocialLogin = async (provider: "github" | "discord") => {
    if (anyPending) return;
    setFormError(null);
    setOauthProviderPending(provider);
    try {
      await signIn.social({
        provider,
        callbackURL: safeRedirect,
      });
    } catch {
      const msg = `Could not start ${provider} sign-in`;
      setFormError(msg);
      toast.error(msg);
      setOauthProviderPending(null);
    }
  };

  const signinTabId = `${idPrefix}-tab-signin`;
  const signupTabId = `${idPrefix}-tab-signup`;
  const authPanelId = `${idPrefix}-auth-panel`;

  return (
    <div className="flex min-h-screen flex-col items-center justify-center p-4">
      <div className="mb-4 flex w-full max-w-md items-center justify-between">
        <a
          href={getPublicSiteOrigin()}
          className="inline-flex items-center gap-1.5 px-1 py-0.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-violet-400/70 focus-visible:outline-none"
        >
          <IconArrowLeft className="size-3.5" />
          <span>Back to lilsbd.com</span>
        </a>
        <span className="text-xs font-medium text-muted-foreground">
          {databaseMode === "remote_postgres" ? "Live Workspace" : "Local Workspace"}
        </span>
      </div>

      <Card className="w-full max-w-md border border-border/70 bg-card/80 backdrop-blur-2xl">
        <CardHeader className="space-y-4">
          <div className="flex items-center gap-3">
            <img
              src="/logo192.png"
              alt="LIL SBD"
              className="size-10 shrink-0 border border-white/15 object-cover"
            />
            <div className="min-w-0">
              <CardTitle className="text-lg font-bold tracking-tight">
                Social Autopilot Studio
              </CardTitle>
              <CardDescription className="text-xs">
                Auto-sync clips, review edits, and schedule releases across channels.
              </CardDescription>
            </div>
          </div>

          {reason === "session_expired" ? (
            <div
              role="status"
              className="flex items-start gap-2 border border-amber-500/45 bg-amber-500/12 px-3 py-2 text-xs text-amber-200"
            >
              <IconInfoCircle className="mt-0.5 size-4 shrink-0 text-amber-300" />
              <span>Your studio session expired. Sign in to continue.</span>
            </div>
          ) : null}

          {!authConfig.adminEmailRestricted ? (
            <div
              role="tablist"
              aria-label="Authentication mode"
              className="grid grid-cols-2 border border-border/70 bg-background/70 p-0.5 text-xs"
            >
              <button
                id={signinTabId}
                type="button"
                role="tab"
                tabIndex={mode === "signin" ? 0 : -1}
                aria-selected={mode === "signin"}
                aria-controls={authPanelId}
                onKeyDown={handleTabKeyDown}
                onClick={() => handleModeChange("signin")}
                className={cn(
                  "min-h-9 cursor-pointer py-2 font-semibold transition-colors focus-visible:ring-2 focus-visible:ring-violet-400/70 focus-visible:outline-none",
                  mode === "signin"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                Sign In
              </button>
              <button
                id={signupTabId}
                type="button"
                role="tab"
                tabIndex={mode === "signup" ? 0 : -1}
                aria-selected={mode === "signup"}
                aria-controls={authPanelId}
                onKeyDown={handleTabKeyDown}
                onClick={() => handleModeChange("signup")}
                className={cn(
                  "min-h-9 cursor-pointer py-2 font-semibold transition-colors focus-visible:ring-2 focus-visible:ring-violet-400/70 focus-visible:outline-none",
                  mode === "signup"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                Create Account
              </button>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-2 border border-border/60 bg-background/60 px-3 py-2 text-xs">
              <span className="font-semibold text-foreground">
                {mode === "signin" ? "Owner Sign In" : "First-Time Owner Setup"}
              </span>
              <button
                type="button"
                onClick={() => handleModeChange(mode === "signin" ? "signup" : "signin")}
                className="cursor-pointer text-xs font-medium text-violet-300 transition-colors hover:text-violet-200 hover:underline focus-visible:ring-2 focus-visible:ring-violet-400/70 focus-visible:outline-none"
              >
                {mode === "signin" ? "First-time owner setup?" : "Back to Sign In"}
              </button>
            </div>
          )}
        </CardHeader>

        <CardContent
          id={authPanelId}
          role={!authConfig.adminEmailRestricted ? "tabpanel" : undefined}
          aria-labelledby={
            !authConfig.adminEmailRestricted
              ? mode === "signin"
                ? signinTabId
                : signupTabId
              : undefined
          }
          className="space-y-4"
        >
          {authConfig.adminEmailRestricted && mode === "signup" ? (
            <div className="flex items-start gap-2 border border-violet-400/40 bg-primary/10 px-3 py-2 text-xs text-violet-200">
              <IconInfoCircle className="mt-0.5 size-4 shrink-0 text-violet-300" />
              <span>
                Studio signup is restricted to authorized owner emails configured on the server.
              </span>
            </div>
          ) : null}

          <form onSubmit={handleSubmit} className="space-y-3.5" noValidate={false}>
            {mode === "signup" ? (
              <div className="space-y-1.5">
                <label
                  htmlFor="login-stage-name"
                  className="block text-xs font-semibold uppercase tracking-wider text-muted-foreground"
                >
                  Artist Stage Name
                </label>
                <input
                  id="login-stage-name"
                  type="text"
                  autoComplete="nickname"
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    setFormError(null);
                  }}
                  placeholder="LIL SBD"
                  aria-invalid={formError ? true : undefined}
                  className="h-9 w-full border border-border/80 bg-background/85 px-3 text-sm text-foreground transition-colors focus-visible:border-violet-400 focus-visible:ring-2 focus-visible:ring-violet-400/30 focus-visible:outline-none"
                  required
                />
              </div>
            ) : null}

            <div className="space-y-1.5">
              <label
                htmlFor="login-email"
                className="block text-xs font-semibold uppercase tracking-wider text-muted-foreground"
              >
                Email Address
              </label>
              <input
                id="login-email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  setFormError(null);
                }}
                placeholder="you@lilsbd.com"
                aria-invalid={formError ? true : undefined}
                className="h-9 w-full border border-border/80 bg-background/85 px-3 text-sm text-foreground transition-colors focus-visible:border-violet-400 focus-visible:ring-2 focus-visible:ring-violet-400/30 focus-visible:outline-none"
                required
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="login-password"
                className="block text-xs font-semibold uppercase tracking-wider text-muted-foreground"
              >
                Password {mode === "signup" ? "(min. 6 characters)" : ""}
              </label>
              <div className="relative">
                <input
                  id="login-password"
                  type={showPassword ? "text" : "password"}
                  autoComplete={mode === "signup" ? "new-password" : "current-password"}
                  minLength={6}
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    setFormError(null);
                  }}
                  placeholder="Enter password"
                  aria-invalid={formError ? true : undefined}
                  className="h-9 w-full border border-border/80 bg-background/85 pr-10 pl-3 text-sm text-foreground transition-colors focus-visible:border-violet-400 focus-visible:ring-2 focus-visible:ring-violet-400/30 focus-visible:outline-none"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  className="absolute top-1/2 right-1 -translate-y-1/2 cursor-pointer p-1.5 text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-violet-400/70 focus-visible:outline-none"
                >
                  {showPassword ? (
                    <IconEyeOff className="size-4" />
                  ) : (
                    <IconEye className="size-4" />
                  )}
                </button>
              </div>
            </div>

            {formError ? (
              <div
                role="alert"
                className="flex items-start gap-2 border border-destructive/50 bg-destructive/12 px-3 py-2 text-xs text-rose-200"
              >
                <IconAlertCircle className="mt-0.5 size-4 shrink-0 text-rose-300" />
                <span>{formError}</span>
              </div>
            ) : null}

            <Button type="submit" className="mt-1 w-full" size="lg" disabled={anyPending}>
              {isSubmitting ? (
                <IconLoader2 className="size-4 animate-spin" />
              ) : (
                <IconLock className="size-4" />
              )}
              <span>
                {isSubmitting
                  ? mode === "signup"
                    ? "Creating account..."
                    : "Signing in..."
                  : mode === "signup"
                    ? "Create Studio Account"
                    : "Sign In"}
              </span>
            </Button>
          </form>

          {hasSocialOAuth ? (
            <>
              <div className="flex items-center gap-3 text-xs text-muted-foreground">
                <span className="h-px flex-1 bg-border/70" />
                <span>Or continue with</span>
                <span className="h-px flex-1 bg-border/70" />
              </div>

              <div
                className={cn(
                  "grid gap-2",
                  authConfig.githubEnabled && authConfig.discordEnabled
                    ? "grid-cols-2"
                    : "grid-cols-1",
                )}
              >
                {authConfig.githubEnabled ? (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={anyPending}
                    onClick={() => void handleSocialLogin("github")}
                  >
                    {oauthProviderPending === "github" ? (
                      <IconLoader2 className="size-4 animate-spin" />
                    ) : (
                      <IconBrandGithub className="size-4" />
                    )}
                    <span>
                      {oauthProviderPending === "github" ? "Redirecting..." : "GitHub"}
                    </span>
                  </Button>
                ) : null}
                {authConfig.discordEnabled ? (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={anyPending}
                    onClick={() => void handleSocialLogin("discord")}
                  >
                    {oauthProviderPending === "discord" ? (
                      <IconLoader2 className="size-4 animate-spin" />
                    ) : (
                      <IconBrandDiscord className="size-4" />
                    )}
                    <span>
                      {oauthProviderPending === "discord" ? "Redirecting..." : "Discord"}
                    </span>
                  </Button>
                ) : null}
              </div>
            </>
          ) : null}

          {authConfig.adminEmailRestricted && mode === "signin" ? (
            <p className="border-t border-border/60 pt-3 text-center text-xs text-muted-foreground">
              Access is restricted to authorized studio accounts.
            </p>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
