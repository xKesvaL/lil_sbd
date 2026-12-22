import { db, ensureSchemaInitialized } from "@lilsbd/db";
import * as schema from "@lilsbd/db/schema";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";

const socialProviders: Record<string, { clientId: string; clientSecret: string }> = {};

if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
  socialProviders.google = {
    clientId: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
  };
}

if (process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET) {
  socialProviders.github = {
    clientId: process.env.GITHUB_CLIENT_ID,
    clientSecret: process.env.GITHUB_CLIENT_SECRET,
  };
}

if (process.env.DISCORD_CLIENT_ID && process.env.DISCORD_CLIENT_SECRET) {
  socialProviders.discord = {
    clientId: process.env.DISCORD_CLIENT_ID,
    clientSecret: process.env.DISCORD_CLIENT_SECRET,
  };
}

function normalizeOrigin(raw?: string | null): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed.startsWith("http") ? trimmed : `https://${trimmed}`);
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return null;
  }
}

function buildTrustedOrigins(): string[] {
  const origins = new Set<string>();
  const candidates = [
    process.env.BETTER_AUTH_URL,
    process.env.PUBLIC_APP_URL,
    process.env.PUBLIC_SITE_URL,
    ...(process.env.AUTH_TRUSTED_ORIGINS?.split(",") ?? []),
  ];

  for (const item of candidates) {
    const origin = normalizeOrigin(item);
    if (origin) origins.add(origin);
  }

  if (process.env.NODE_ENV !== "production") {
    origins.add("http://localhost:3000");
    origins.add("http://localhost:3001");
    origins.add("http://127.0.0.1:3000");
    origins.add("http://127.0.0.1:3001");
  }

  return Array.from(origins);
}

function resolveCrossSubdomainCookieDomain(): string | null {
  const raw = process.env.AUTH_COOKIE_DOMAIN?.trim();
  if (!raw) return null;
  const baseUrl = process.env.BETTER_AUTH_URL?.trim() ?? "";
  if (
    baseUrl.includes("localhost") ||
    baseUrl.includes("127.0.0.1") ||
    baseUrl.includes("0.0.0.0")
  ) {
    return null;
  }
  return raw;
}

function resolveAuthSecret(): string {
  const configured = process.env.BETTER_AUTH_SECRET?.trim();
  if (configured) return configured;
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "BETTER_AUTH_SECRET is required in production. Refusing to start with a default dev secret.",
    );
  }
  return "lil-sbd-social-growth-studio-default-dev-secret-key-2026";
}

const cookieDomain = resolveCrossSubdomainCookieDomain();
const trustedOrigins = buildTrustedOrigins();

export const auth = betterAuth({
  secret: resolveAuthSecret(),
  baseURL: process.env.BETTER_AUTH_URL ?? "http://localhost:3001",
  trustedOrigins,
  ...(cookieDomain
    ? {
        advanced: {
          crossSubDomainCookies: {
            enabled: true,
            domain: cookieDomain,
          },
        },
      }
    : {}),
  database: drizzleAdapter(db, {
    provider: "pg",
    schema: {
      user: schema.user,
      session: schema.session,
      account: schema.account,
      verification: schema.verification,
    },
  }),
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 8,
  },
  socialProviders,
  databaseHooks: {
    user: {
      create: {
        before: async (newUser) => {
          await ensureSchemaInitialized();
          const adminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
          const publicSignupEnabled =
            (process.env.PUBLIC_SIGNUP_ENABLED ?? "true").toLowerCase() === "true";

          if (adminEmail && !publicSignupEnabled) {
            if (newUser.email.trim().toLowerCase() !== adminEmail) {
              throw new APIError("FORBIDDEN", {
                message:
                  "Registration is currently restricted to the studio owner (ADMIN_EMAIL). Set PUBLIC_SIGNUP_ENABLED=true to allow multi-producer signups.",
              });
            }
          }
          return { data: newUser };
        },
      },
    },
  },
});

export function getConfiguredAuthInfo() {
  return {
    googleEnabled: Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET),
    githubEnabled: Boolean(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET),
    discordEnabled: Boolean(process.env.DISCORD_CLIENT_ID && process.env.DISCORD_CLIENT_SECRET),
    adminEmailRestricted: Boolean(
      process.env.ADMIN_EMAIL?.trim() &&
        (process.env.PUBLIC_SIGNUP_ENABLED ?? "true").toLowerCase() !== "true",
    ),
  };
}
