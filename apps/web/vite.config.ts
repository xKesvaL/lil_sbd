import contentCollections from "@content-collections/vite";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import { devtools } from "@tanstack/devtools-vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact, { reactCompilerPreset } from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { defineConfig } from "vite-plus";
import { presskitManifestPlugin } from "./src/vite/presskit-manifest";

const config = defineConfig({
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
});

export default config;
