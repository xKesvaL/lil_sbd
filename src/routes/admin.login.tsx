import {
  IconArrowLeft,
  IconBrandDiscord,
  IconBrandGithub,
  IconEye,
  IconEyeOff,
  IconLoader2,
  IconLock,
} from "@tabler/icons-react";
import { createFileRoute, Link, redirect, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "#/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "#/components/ui/card";
import { signIn, signUp } from "#/lib/auth-client";
import { cn } from "#/lib/utils";
import { getAuthSessionServerFn } from "#/server/socials";

export const Route = createFileRoute("/admin/login")({
  loader: async () => {
    const status = await getAuthSessionServerFn();
    if (status.user) {
      throw redirect({ to: "/admin/socials" });
    }
    return status;
  },
  component: AdminLoginPage,
});

function AdminLoginPage() {
  const { authConfig, databaseMode } = Route.useLoaderData();
  const navigate = useNavigate();

  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [name, setName] = useState("LIL SBD");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const hasSocialOAuth = authConfig.githubEnabled || authConfig.discordEnabled;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);

    try {
      if (mode === "signup") {
        const res = await signUp.email({
          name: name.trim() || "LIL SBD",
          email: email.trim(),
          password,
        });
        if (res.error) {
          toast.error(res.error.message || "Could not create account");
          return;
        }
        toast.success("Account created. Entering studio...");
        await navigate({ to: "/admin/socials" });
      } else {
        const res = await signIn.email({
          email: email.trim(),
          password,
        });
        if (res.error) {
          toast.error(res.error.message || "Invalid email or password");
          return;
        }
        toast.success("Signed in to Social Autopilot Studio");
        await navigate({ to: "/admin/socials" });
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSocialLogin = async (provider: "github" | "discord") => {
    try {
      await signIn.social({
        provider,
        callbackURL: "/admin/socials",
      });
    } catch {
      toast.error(`Could not start ${provider} sign-in`);
    }
  };

  return (
    <div className="flex min-h-screen flex-col items-center justify-center p-4">
      <div className="mb-4 flex w-full max-w-md items-center justify-between">
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          <IconArrowLeft className="size-3.5" />
          <span>Back to lilsbd.com</span>
        </Link>
        <span className="text-[0.7rem] font-medium text-muted-foreground">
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

          <div
            role="tablist"
            aria-label="Authentication mode"
            className="grid grid-cols-2 border border-border/70 bg-background/70 p-0.5 text-xs"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === "signin"}
              onClick={() => setMode("signin")}
              className={cn(
                "cursor-pointer py-2 font-semibold transition-colors",
                mode === "signin"
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              Sign In
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "signup"}
              onClick={() => setMode("signup")}
              className={cn(
                "cursor-pointer py-2 font-semibold transition-colors",
                mode === "signup"
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              Create Account
            </button>
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          <form onSubmit={handleSubmit} className="space-y-3.5">
            {mode === "signup" ? (
              <div className="space-y-1.5">
                <label
                  htmlFor="login-stage-name"
                  className="block text-[0.7rem] font-semibold uppercase tracking-wider text-muted-foreground"
                >
                  Artist Stage Name
                </label>
                <input
                  id="login-stage-name"
                  type="text"
                  autoComplete="nickname"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="LIL SBD"
                  className="h-9 w-full border border-border/80 bg-background/85 px-3 text-sm text-foreground transition-colors focus-visible:border-violet-400 focus-visible:ring-2 focus-visible:ring-violet-400/30 focus-visible:outline-none"
                  required
                />
              </div>
            ) : null}

            <div className="space-y-1.5">
              <label
                htmlFor="login-email"
                className="block text-[0.7rem] font-semibold uppercase tracking-wider text-muted-foreground"
              >
                Email Address
              </label>
              <input
                id="login-email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@lilsbd.com"
                className="h-9 w-full border border-border/80 bg-background/85 px-3 text-sm text-foreground transition-colors focus-visible:border-violet-400 focus-visible:ring-2 focus-visible:ring-violet-400/30 focus-visible:outline-none"
                required
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="login-password"
                className="block text-[0.7rem] font-semibold uppercase tracking-wider text-muted-foreground"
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
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter password"
                  className="h-9 w-full border border-border/80 bg-background/85 pr-9 pl-3 text-sm text-foreground transition-colors focus-visible:border-violet-400 focus-visible:ring-2 focus-visible:ring-violet-400/30 focus-visible:outline-none"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer p-1 text-muted-foreground transition-colors hover:text-foreground"
                >
                  {showPassword ? (
                    <IconEyeOff className="size-4" />
                  ) : (
                    <IconEye className="size-4" />
                  )}
                </button>
              </div>
            </div>

            <Button type="submit" className="mt-1 w-full" size="lg" disabled={isSubmitting}>
              {isSubmitting ? (
                <IconLoader2 className="size-4 animate-spin" />
              ) : (
                <IconLock className="size-4" />
              )}
              <span>
                {isSubmitting
                  ? "Signing in..."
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
                    onClick={() => handleSocialLogin("github")}
                  >
                    <IconBrandGithub className="size-4" />
                    <span>GitHub</span>
                  </Button>
                ) : null}
                {authConfig.discordEnabled ? (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => handleSocialLogin("discord")}
                  >
                    <IconBrandDiscord className="size-4" />
                    <span>Discord</span>
                  </Button>
                ) : null}
              </div>
            </>
          ) : null}

          {authConfig.adminEmailRestricted ? (
            <p className="border-t border-border/60 pt-3 text-center text-[0.7rem] text-muted-foreground">
              Access is restricted to authorized studio accounts.
            </p>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
