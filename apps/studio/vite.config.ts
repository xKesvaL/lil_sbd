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

export default defineConfig(({ mode }) => {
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
      devtools(),
      nitro({
        preset: "bun",
        serverEntry: "./src/nitro-server.ts",
        rollupConfig: { external: [/^@sentry\//] },
      }),
      tailwindcss(),
      tanstackStart(),
      viteReact(),
      babel({ presets: [reactCompilerPreset()] }),
    ],
  };
});
