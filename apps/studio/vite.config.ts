import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import { devtools } from "@tanstack/devtools-vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact, { reactCompilerPreset } from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { defineConfig, loadEnv } from "vite-plus";

const currentDir = dirname(fileURLToPath(import.meta.url));
const monorepoRoot = resolve(currentDir, "../..");
const fallbackBuildStamp = `build-${Date.now().toString(36)}`;

export default defineConfig(({ command, mode }) => {
  const isBuild = command === "build";
  const studioBuildId =
    mode === "development" || mode === "test"
      ? "dev"
      : process.env.SOURCE_COMMIT?.slice(0, 12) ||
        process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 12) ||
        process.env.GITHUB_SHA?.slice(0, 12) ||
        process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) ||
        fallbackBuildStamp;
  // Load all root .env keys (including non-VITE server secrets like META_APP_ID,
  // TIKTOK_CLIENT_KEY, GOOGLE_CLIENT_ID, DATABASE_URL) into process.env for dev/preview
  // without leaking real credentials into Vitest or overwriting host env vars.
  if (mode !== "test") {
    const loaded = loadEnv(mode, monorepoRoot, "");
    for (const [key, value] of Object.entries(loaded)) {
      if (process.env[key] === undefined) {
        process.env[key] = value;
      }
    }
  }

  return {
    envDir: "../..",
    define: {
      __STUDIO_BUILD_ID__: JSON.stringify(studioBuildId),
    },
    test: {
      clearMocks: false,
    },
    fmt: {},
    lint: {
      jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
      rules: { "vite-plus/prefer-vite-plus-imports": "error" },
      options: { typeAware: true, typeCheck: true },
    },
    resolve: { tsconfigPaths: true },
    plugins: [
      ...(isBuild ? [] : [devtools()]),
      nitro({
        preset: "bun",
        serverEntry: "./src/nitro-server.ts",
        rollupConfig: {
          external: [/^@sentry\//, /^@electric-sql\/pglite/, /^drizzle-orm\/pglite/],
        },
      }),
      tailwindcss(),
      tanstackStart(),
      viteReact(),
      babel({
        presets: [reactCompilerPreset()],
        sourceMap: !isBuild,
        exclude: [/[\\/]node_modules[\\/]/, /\.server\.ts$/],
      }),
    ],
  };
});
