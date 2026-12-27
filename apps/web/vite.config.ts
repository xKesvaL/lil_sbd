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

export default defineConfig(({ command, mode }) => {
  const isBuild = command === "build";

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
        "src/lib/course.ts",
      ],
      jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
      rules: { "vite-plus/prefer-vite-plus-imports": "error" },
      options: { typeAware: true, typeCheck: true },
    },
    resolve: { tsconfigPaths: true },
    plugins: [
      ...(isBuild ? [] : [devtools()]),
      nitro({
        preset: "bun",
        rollupConfig: {
          external: [/^@sentry\//, /^@electric-sql\/pglite/, /^drizzle-orm\/pglite/],
        },
      }),
      tailwindcss(),
      tanstackStart({
        router: {
          // Keep course route files on disk while hiding /course* routes until the course launches.
          routeFileIgnorePattern: "^course",
        },
      }),
      viteReact(),
      babel({
        presets: [reactCompilerPreset()],
        sourceMap: !isBuild,
        exclude: [/[\\/]node_modules[\\/]/, /\.server\.ts$/],
      }),
      ...(isBuild ? [] : [contentCollections()]),
      presskitManifestPlugin(),
    ],
  };
});
