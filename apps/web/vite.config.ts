import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import contentCollections from "@content-collections/vite";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import { devtools } from "@tanstack/devtools-vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact, { reactCompilerPreset } from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { defineConfig, loadEnv } from "vite-plus";
import { presskitManifestPlugin } from "./src/vite/presskit-manifest";

const currentDir = dirname(fileURLToPath(import.meta.url));
const monorepoRoot = resolve(currentDir, "../..");

export default defineConfig(({ mode }) => {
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
      ignorePatterns: [
        "src/routes/course*.tsx",
        "src/containers/course/**",
        "src/containers/home/home-course.tsx",
      ],
      jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
      rules: { "vite-plus/prefer-vite-plus-imports": "error" },
      options: { typeAware: true, typeCheck: true },
    },
    resolve: { tsconfigPaths: true },
    plugins: [
      devtools(),
      nitro({
        preset: "bun",
        rollupConfig: { external: [/^@sentry\//] },
      }),
      tailwindcss(),
      tanstackStart({
        router: {
          // Keep course route files on disk while hiding /course* routes until the course launches.
          routeFileIgnorePattern: "^course",
        },
      }),
      viteReact(),
      babel({ presets: [reactCompilerPreset()] }),
      contentCollections(),
      presskitManifestPlugin(),
    ],
  };
});
