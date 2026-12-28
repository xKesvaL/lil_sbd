import {
  IconAlertCircle,
  IconArrowLeft,
  IconBrandDiscord,
  IconBrandGithub,
  IconBrandGoogle,
  IconCheck,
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
import { Alert, AlertDescription, AlertTitle } from "@lilsbd/ui/components/alert";
import { Button } from "@lilsbd/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@lilsbd/ui/components/dialog";
import { Input } from "@lilsbd/ui/components/input";
import { Label } from "@lilsbd/ui/components/label";
import { signIn, signUp } from "@lilsbd/auth/client";
import { cn } from "@lilsbd/ui/lib/utils";
import { StudioStamp, WorkspaceAvatar } from "#/containers/socials/studio-ui";
import { captureStudioError, trackStudioEvent } from "#/lib/posthog";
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

type FieldErrors = {
  name?: string;
  email?: string;
  password?: string;
};

export const Route = createFileRoute("/login")({
  validateSearch: loginSearchSchema,
  head: () => ({
    meta: [
      { title: "Sign In · Social Autopilot Studio" },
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
  const { authConfig } = Route.useLoaderData();
  const { reason, redirectTo } = Route.useSearch();
  const navigate = useNavigate();
  const idPrefix = useId();

  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [oauthProviderPending, setOauthProviderPending] = useState<
    "google" | "github" | "discord" | null
  >(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [forgotPasswordOpen, setForgotPasswordOpen] = useState(false);

  const safeRedirect = sanitizeStudioRedirect(redirectTo);
  const enabledSocialProviders = [
    authConfig.googleEnabled ? "google" : null,
    authConfig.githubEnabled ? "github" : null,
    authConfig.discordEnabled ? "discord" : null,
  ].filter((p): p is "google" | "github" | "discord" => p !== null);
  const hasSocialOAuth = enabledSocialProviders.length > 0;
  const anyPending = isSubmitting || oauthProviderPending !== null;

  const handleModeChange = (nextMode: "signin" | "signup") => {
    setMode(nextMode);
    setFormError(null);
    setFieldErrors({});
  };

  const validateFields = (): boolean => {
    const nextErrors: FieldErrors = {};
    const trimmedEmail = email.trim();
    if (mode === "signup" && name.trim().length < 2) {
      nextErrors.name = "Enter your artist, project, or label name.";
    }
    if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      nextErrors.email = "Enter a valid email address.";
    }
    if (!password) {
      nextErrors.password = "Enter your password.";
    } else if (mode === "signup" && password.length < 8) {
      nextErrors.password = "Use at least 8 characters for your password.";
    }
    setFieldErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!validateFields()) return;
    setIsSubmitting(true);

    try {
      if (mode === "signup") {
        const res = await signUp.email({
          name: name.trim(),
          email: email.trim(),
          password,
        });
        if (res.error) {
          const msg = res.error.message || "Could not create account.";
          trackStudioEvent("studio_auth_failed", { mode: "signup", error: msg });
          setFormError(msg);
          return;
        }
        trackStudioEvent("studio_auth_signup", { method: "email" });
        toast.success("Account created. Entering studio...");
        await navigate({ href: safeRedirect });
      } else {
        const res = await signIn.email({
          email: email.trim(),
          password,
        });
        if (res.error) {
          const msg = res.error.message || "Invalid email or password.";
          trackStudioEvent("studio_auth_failed", { mode: "signin", error: msg });
          setFormError(msg);
          return;
        }
        trackStudioEvent("studio_auth_signin", { method: "email" });
        toast.success("Signed in to Social Autopilot Studio");
        await navigate({ href: safeRedirect });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Authentication failed.";
      trackStudioEvent("studio_auth_failed", { mode, error: msg });
      captureStudioError(err, { source: "login_form", action: mode });
      setFormError(msg);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSocialLogin = async (provider: "google" | "github" | "discord") => {
    if (anyPending) return;
    setFormError(null);
    setFieldErrors({});
    setOauthProviderPending(provider);
    trackStudioEvent("studio_auth_oauth_started", { provider });
    try {
      const res = await signIn.social({
        provider,
        callbackURL: safeRedirect,
      });
      if (res && "error" in res && res.error) {
        const msg = res.error.message || `Could not sign in with ${provider}.`;
        trackStudioEvent("studio_auth_failed", { mode: "oauth", provider, error: msg });
        setFormError(msg);
        setOauthProviderPending(null);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : `Could not start ${provider} sign-in.`;
      trackStudioEvent("studio_auth_failed", { mode: "oauth", provider, error: msg });
      captureStudioError(err, { source: "login_oauth", action: provider });
      setFormError(msg);
      setOauthProviderPending(null);
    }
  };

  const stageNameId = `${idPrefix}-stage-name`;
  const emailId = `${idPrefix}-email`;
  const passwordId = `${idPrefix}-password`;

  const workflowSpecs = [
    {
      id: "audio-brain",
      title: "Audio Brain & Beat-Sync",
      detail: "65–270 BPM detection, drop markers, clean master swap, and beat-cut FFmpeg rendering.",
    },
    {
      id: "creator-brand",
      title: "Creator Brand & Teleprompter",
      detail: "In-app camera studio with scrolling script and brand-voice AI copy without requiring a track.",
    },
    {
      id: "autopilot",
      title: "Multi-Channel Autopilot",
      detail: "Drag-and-drop cadence calendar, 3-column IG grid planner, and direct IG, TikTok & YouTube delivery.",
    },
    {
      id: "client-review",
      title: "Frame-Accurate Client Review",
      detail: "No-login approval links with SMPTE transport, safe-zone overlays, and pinned timestamps.",
    },
  ];

  return (
    <div className="grid min-h-screen bg-background lg:grid-cols-[minmax(360px,460px)_minmax(0,1fr)]">
      {/* Left Architectural Ledger (Desktop) */}
      <aside className="hidden flex-col justify-between border-r border-sidebar-border bg-sidebar p-8 lg:flex xl:p-10">
        <div className="space-y-8">
          <div className="flex items-center justify-between gap-3 border-b border-sidebar-border pb-5">
            <div className="flex items-center gap-3">
              <WorkspaceAvatar name="LIL SBD Studio" size="lg" />
              <div className="min-w-0">
                <p className="text-sm font-semibold tracking-tight text-foreground">
                  Social Autopilot Studio
                </p>
                <p className="font-mono text-[11px] text-muted-foreground">
                  LIL SBD Studio · Multi-Tenant
                </p>
              </div>
            </div>
          </div>

          <div className="space-y-2.5">
            <h1 className="text-2xl font-semibold tracking-tight text-balance text-foreground">
              Raw clips to scheduled drops in one workspace.
            </h1>
            <p className="max-w-[42ch] text-sm leading-relaxed text-muted-foreground">
              Built for independent music artists and small labels running short-form release
              promotion across Instagram Reels, TikTok, and YouTube Shorts.
            </p>
          </div>

          <div className="divide-y divide-sidebar-border border-y border-sidebar-border">
            {workflowSpecs.map((item) => (
              <div key={item.id} className="flex items-start gap-3 py-3.5">
                <span
                  aria-hidden="true"
                  className="mt-1.5 size-1.5 shrink-0 rounded-full bg-violet-400"
                />
                <div className="min-w-0 space-y-0.5">
                  <p className="text-[13px] font-medium text-foreground">{item.title}</p>
                  <p className="text-xs leading-relaxed text-muted-foreground">{item.detail}</p>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between border-t border-sidebar-border pt-5 text-xs text-muted-foreground">
          <a
            href={getPublicSiteOrigin()}
            className="inline-flex items-center gap-1.5 rounded-[4px] py-1 font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <IconArrowLeft className="size-3.5" />
            <span>Back to lilsbd.com</span>
          </a>
          <span className="font-mono text-[11px]">studio.lilsbd.com</span>
        </div>
      </aside>

      {/* Right Authentication Sheet */}
      <div className="flex flex-col justify-between px-4 py-8 sm:px-8 lg:px-14">
        <div className="mx-auto flex w-full max-w-[420px] items-center justify-between lg:hidden">
          <a
            href={getPublicSiteOrigin()}
            className="inline-flex items-center gap-1.5 rounded-[4px] py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <IconArrowLeft className="size-3.5" />
            <span>Back to site</span>
          </a>
          <StudioStamp tone="brand">Artist &amp; Label Studio</StudioStamp>
        </div>

        <div className="mx-auto my-auto w-full max-w-[420px] py-8">
          <div className="space-y-6">
            {/* Sheet Title */}
            <div className="flex items-center gap-3 lg:hidden">
              <WorkspaceAvatar name="Social Studio" size="lg" />
              <div className="min-w-0">
                <h1 className="text-lg font-semibold tracking-tight text-foreground">
                  Social Autopilot Studio
                </h1>
                <p className="text-xs text-muted-foreground">
                  Sync clips, direct beat-cut edits, and publish across channels.
                </p>
              </div>
            </div>

            <div className="hidden space-y-1 lg:block">
              <h2 className="text-xl font-semibold tracking-tight text-foreground">
                {mode === "signin" ? "Sign in to your studio" : "Create your studio workspace"}
              </h2>
              <p className="text-xs text-muted-foreground">
                {mode === "signin"
                  ? "Enter your workspace credentials or continue with a connected provider."
                  : "Start managing tracks, raw clips, and multi-channel release schedules."}
              </p>
            </div>

            {reason === "session_expired" ? (
              <Alert className="rounded-[4px] border-amber-500/40 bg-amber-500/10 text-amber-200 [&>svg]:text-amber-300">
                <IconInfoCircle className="size-4" />
                <AlertTitle className="text-xs font-semibold text-amber-100">
                  Session expired
                </AlertTitle>
                <AlertDescription className="text-xs text-amber-200/90">
                  Sign in again to pick up where you left off.
                </AlertDescription>
              </Alert>
            ) : null}

            {reason === "signed_out" ? (
              <Alert className="rounded-[4px] border-emerald-500/35 bg-emerald-500/10 text-emerald-200 [&>svg]:text-emerald-300">
                <IconCheck className="size-4" />
                <AlertTitle className="text-xs font-semibold text-emerald-100">
                  Signed out
                </AlertTitle>
                <AlertDescription className="text-xs text-emerald-200/90">
                  You have been signed out of your studio session.
                </AlertDescription>
              </Alert>
            ) : null}

            {/* Mode Switcher */}
            {!authConfig.adminEmailRestricted ? (
              <div
                role="tablist"
                aria-label="Authentication mode"
                className="grid grid-cols-2 border-b border-border"
              >
                {(
                  [
                    { id: "signin", label: "Sign In" },
                    { id: "signup", label: "Create Account" },
                  ] as const
                ).map((tab) => {
                  const active = mode === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => handleModeChange(tab.id)}
                      className={cn(
                        "-mb-px cursor-pointer border-b-2 py-2.5 text-[13px] font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none",
                        active
                          ? "border-primary text-foreground"
                          : "border-transparent text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="flex items-center justify-between gap-2 border-y border-border py-2.5 text-xs">
                <span className="font-medium text-foreground">
                  {mode === "signin" ? "Owner Sign In" : "First-Time Owner Setup"}
                </span>
                <button
                  type="button"
                  onClick={() => handleModeChange(mode === "signin" ? "signup" : "signin")}
                  className="cursor-pointer rounded text-xs font-medium text-violet-300 transition-colors hover:text-violet-200 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  {mode === "signin" ? "First-time setup?" : "Back to Sign In"}
                </button>
              </div>
            )}

            {authConfig.adminEmailRestricted && mode === "signup" ? (
              <Alert className="rounded-[4px] border-primary/40 bg-primary/12 text-violet-200 [&>svg]:text-violet-300">
                <IconInfoCircle className="size-4" />
                <AlertDescription className="text-xs text-violet-200/90">
                  Studio signup is restricted to authorized owner emails configured on this server.
                </AlertDescription>
              </Alert>
            ) : null}

            {hasSocialOAuth ? (
              <div className="space-y-4">
                <div
                  className={cn(
                    "grid gap-2",
                    enabledSocialProviders.length === 2 ? "grid-cols-2" : "grid-cols-1",
                  )}
                >
                  {authConfig.googleEnabled ? (
                    <Button
                      type="button"
                      variant="outline"
                      className="h-10 w-full justify-center rounded-[4px] border-border bg-card hover:bg-muted"
                      disabled={anyPending}
                      onClick={() => void handleSocialLogin("google")}
                    >
                      {oauthProviderPending === "google" ? (
                        <IconLoader2 className="size-4 animate-spin" />
                      ) : (
                        <IconBrandGoogle className="size-4" />
                      )}
                      <span>
                        {oauthProviderPending === "google"
                          ? "Redirecting..."
                          : "Continue with Google"}
                      </span>
                    </Button>
                  ) : null}
                  {authConfig.githubEnabled ? (
                    <Button
                      type="button"
                      variant="outline"
                      className="h-10 w-full justify-center rounded-[4px] border-border bg-card hover:bg-muted"
                      disabled={anyPending}
                      onClick={() => void handleSocialLogin("github")}
                    >
                      {oauthProviderPending === "github" ? (
                        <IconLoader2 className="size-4 animate-spin" />
                      ) : (
                        <IconBrandGithub className="size-4" />
                      )}
                      <span>
                        {oauthProviderPending === "github"
                          ? "Redirecting..."
                          : "Continue with GitHub"}
                      </span>
                    </Button>
                  ) : null}
                  {authConfig.discordEnabled ? (
                    <Button
                      type="button"
                      variant="outline"
                      className="h-10 w-full justify-center rounded-[4px] border-border bg-card hover:bg-muted"
                      disabled={anyPending}
                      onClick={() => void handleSocialLogin("discord")}
                    >
                      {oauthProviderPending === "discord" ? (
                        <IconLoader2 className="size-4 animate-spin" />
                      ) : (
                        <IconBrandDiscord className="size-4" />
                      )}
                      <span>
                        {oauthProviderPending === "discord"
                          ? "Redirecting..."
                          : "Continue with Discord"}
                      </span>
                    </Button>
                  ) : null}
                </div>

                <div className="flex items-center gap-3 text-xs text-muted-foreground">
                  <span className="h-px flex-1 bg-border" />
                  <span>Or continue with email</span>
                  <span className="h-px flex-1 bg-border" />
                </div>
              </div>
            ) : null}

            <form onSubmit={handleSubmit} className="space-y-4" noValidate>
              {mode === "signup" ? (
                <div className="space-y-1.5">
                  <Label htmlFor={stageNameId} className="text-xs font-medium text-muted-foreground">
                    Artist, Project, or Label Name
                  </Label>
                  <Input
                    id={stageNameId}
                    type="text"
                    autoComplete="nickname"
                    value={name}
                    onChange={(e) => {
                      setName(e.target.value);
                      setFormError(null);
                      setFieldErrors((prev) => ({ ...prev, name: undefined }));
                    }}
                    placeholder="e.g. Midnight Records"
                    className="h-10 rounded-[4px] bg-well"
                    aria-invalid={fieldErrors.name ? true : undefined}
                    aria-describedby={fieldErrors.name ? `${stageNameId}-error` : undefined}
                  />
                  {fieldErrors.name ? (
                    <p id={`${stageNameId}-error`} className="text-xs text-rose-300">
                      {fieldErrors.name}
                    </p>
                  ) : null}
                </div>
              ) : null}

              <div className="space-y-1.5">
                <Label htmlFor={emailId} className="text-xs font-medium text-muted-foreground">
                  Email Address
                </Label>
                <Input
                  id={emailId}
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    setFormError(null);
                    setFieldErrors((prev) => ({ ...prev, email: undefined }));
                  }}
                  placeholder="you@studio.com"
                  className="h-10 rounded-[4px] bg-well"
                  aria-invalid={fieldErrors.email ? true : undefined}
                  aria-describedby={fieldErrors.email ? `${emailId}-error` : undefined}
                />
                {fieldErrors.email ? (
                  <p id={`${emailId}-error`} className="text-xs text-rose-300">
                    {fieldErrors.email}
                  </p>
                ) : null}
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor={passwordId} className="text-xs font-medium text-muted-foreground">
                    Password {mode === "signup" ? "(min. 8 characters)" : ""}
                  </Label>
                  {mode === "signin" ? (
                    <button
                      type="button"
                      onClick={() => setForgotPasswordOpen(true)}
                      className="cursor-pointer rounded text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    >
                      Forgot password?
                    </button>
                  ) : null}
                </div>
                <div className="relative">
                  <Input
                    id={passwordId}
                    type={showPassword ? "text" : "password"}
                    autoComplete={mode === "signup" ? "new-password" : "current-password"}
                    minLength={mode === "signup" ? 8 : undefined}
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      setFormError(null);
                      setFieldErrors((prev) => ({ ...prev, password: undefined }));
                    }}
                    placeholder="Enter password"
                    aria-invalid={fieldErrors.password ? true : undefined}
                    aria-describedby={fieldErrors.password ? `${passwordId}-error` : undefined}
                    className="h-10 rounded-[4px] bg-well pr-10"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    className="absolute top-1/2 right-1.5 -translate-y-1/2 cursor-pointer rounded-[4px] p-1.5 text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  >
                    {showPassword ? (
                      <IconEyeOff className="size-4" />
                    ) : (
                      <IconEye className="size-4" />
                    )}
                  </button>
                </div>
                {fieldErrors.password ? (
                  <p id={`${passwordId}-error`} className="text-xs text-rose-300">
                    {fieldErrors.password}
                  </p>
                ) : null}
              </div>

              {formError ? (
                <Alert
                  variant="destructive"
                  className="rounded-[4px] border-destructive/45 bg-destructive/12 text-rose-200 [&>svg]:text-rose-300"
                >
                  <IconAlertCircle className="size-4" />
                  <AlertDescription className="text-xs text-rose-200">
                    {formError}
                  </AlertDescription>
                </Alert>
              ) : null}

              <Button type="submit" className="mt-1 h-10 w-full rounded-[4px]" disabled={anyPending}>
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

            {authConfig.adminEmailRestricted && mode === "signin" ? (
              <p className="border-t border-border pt-3 text-center text-xs text-muted-foreground">
                Access is restricted to authorized studio accounts.
              </p>
            ) : null}
          </div>
        </div>

        <div className="mx-auto hidden w-full max-w-[420px] border-t border-border pt-4 text-[11px] text-muted-foreground lg:flex lg:items-center lg:justify-between">
          <span>Encrypted OAuth &amp; workspace isolation</span>
          <span className="font-mono">Better Auth</span>
        </div>
      </div>

      <Dialog open={forgotPasswordOpen} onOpenChange={setForgotPasswordOpen}>
        <DialogContent className="rounded-lg border-border bg-popover studio-elevated sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Reset your password</DialogTitle>
            <DialogDescription>
              {hasSocialOAuth
                ? "If you originally signed up with Google, GitHub, or Discord, use that provider button to sign back in instantly."
                : "Self-serve email resets require an SMTP provider configured on the studio server."}
            </DialogDescription>
          </DialogHeader>
          <p className="text-xs leading-relaxed text-muted-foreground">
            For email/password accounts, contact your workspace administrator or update credentials
            directly through your studio server owner CLI.
          </p>
          <DialogFooter>
            <Button type="button" onClick={() => setForgotPasswordOpen(false)}>
              Got it
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
