import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

const runId = process.env.PLAYWRIGHT_RUN_ID || `run-${process.pid}`;
process.env.PLAYWRIGHT_RUN_ID = runId;
const e2eRoot = join(tmpdir(), "lilsbd-playwright-e2e", runId);
const studioDataDir = join(e2eRoot, "studio-data");
const webDataDir = join(e2eRoot, "web-data");

mkdirSync(studioDataDir, { recursive: true });
mkdirSync(webDataDir, { recursive: true });

const STUDIO_PORT = 3101;
const WEB_PORT = 3100;
const STUDIO_URL = `http://127.0.0.1:${STUDIO_PORT}`;
const WEB_URL = `http://127.0.0.1:${WEB_PORT}`;

const isolatedBaseEnv: Record<string, string> = {
  // Explicitly clear remote/external service credentials so E2E never touches prod/dev services
  DATABASE_URL: "",
  ALLOW_LOCAL_PGLITE: "true",
  PGLITE_IN_MEMORY: "true",
  S3_ENDPOINT: "",
  S3_BUCKET: "",
  S3_REGION: "",
  S3_ACCESS_KEY_ID: "",
  S3_SECRET_ACCESS_KEY: "",
  S3_PUBLIC_URL: "",
  STUDIO_DIRECT_S3_UPLOADS: "false",
  GEMINI_API_KEY: "",
  DISCORD_WEBHOOK_URL: "",
  GOOGLE_CLIENT_ID: "",
  GOOGLE_CLIENT_SECRET: "",
  GITHUB_CLIENT_ID: "",
  GITHUB_CLIENT_SECRET: "",
  DISCORD_CLIENT_ID: "",
  DISCORD_CLIENT_SECRET: "",
  AUTH_COOKIE_DOMAIN: "",
  VITE_POSTHOG_KEY: "",
  POSTHOG_API_KEY: "",
};

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : [["list"], ["html", { open: "never" }]],
  use: {
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  projects: [
    {
      name: "studio",
      testMatch: /studio-.*\.spec\.ts/,
      use: {
        ...devices["Desktop Chrome"],
        baseURL: STUDIO_URL,
      },
    },
    {
      name: "web",
      testMatch: /web-.*\.spec\.ts/,
      use: {
        ...devices["Desktop Chrome"],
        baseURL: WEB_URL,
      },
    },
  ],
  webServer: [
    {
      command: `bun run --cwd apps/studio dev --port ${STUDIO_PORT} --host 127.0.0.1`,
      url: `${STUDIO_URL}/api/healthz`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        ...isolatedBaseEnv,
        SOCIAL_DATA_DIR: studioDataDir,
        PORT: String(STUDIO_PORT),
        HOST: "127.0.0.1",
        BETTER_AUTH_URL: STUDIO_URL,
        BETTER_AUTH_SECRET: "e2e-local-only-better-auth-secret-32chars",
        PUBLIC_APP_URL: STUDIO_URL,
        PUBLIC_SITE_URL: WEB_URL,
        VITE_PUBLIC_SITE_URL: WEB_URL,
        ADMIN_EMAIL: "e2e-owner@lilsbd.com",
        PUBLIC_SIGNUP_ENABLED: "true",
        STUDIO_WORKER_MODE: "inline",
      },
    },
    {
      command: `bun run --cwd apps/web dev --port ${WEB_PORT} --host 127.0.0.1`,
      url: WEB_URL,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        ...isolatedBaseEnv,
        SOCIAL_DATA_DIR: webDataDir,
        PORT: String(WEB_PORT),
        HOST: "127.0.0.1",
        PUBLIC_SITE_URL: WEB_URL,
        VITE_PUBLIC_SITE_URL: WEB_URL,
      },
    },
  ],
});
