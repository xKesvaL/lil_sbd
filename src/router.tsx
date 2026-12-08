import { createRouter as createTanStackRouter } from "@tanstack/react-router";
import { setupRouterSsrQueryIntegration } from "@tanstack/react-router-ssr-query";

import { deLocalizeUrl, localizeUrl } from "@/paraglide/runtime";
import { getContext } from "./integrations/tanstack-query/root-provider";
import { routeTree } from "./routeTree.gen";

const PRELOAD_RELOAD_KEY = "lilsbd:vite-preload-reload-at";
let preloadRecoveryInstalled = false;

function installChunkPreloadRecovery() {
  if (typeof window === "undefined" || preloadRecoveryInstalled) return;
  preloadRecoveryInstalled = true;

  window.addEventListener("vite:preloadError", (event) => {
    try {
      const last = Number(window.sessionStorage.getItem(PRELOAD_RELOAD_KEY) || "0");
      if (Date.now() - last < 30_000) return;
      window.sessionStorage.setItem(PRELOAD_RELOAD_KEY, String(Date.now()));
    } catch {
      // ignore storage restrictions
    }
    event.preventDefault();
    window.location.reload();
  });
}

export function getRouter() {
  installChunkPreloadRecovery();
  const context = getContext();

  const router = createTanStackRouter({
    routeTree,
    context,
    scrollRestoration: true,
    defaultPreload: "intent",
    defaultPreloadStaleTime: 0,
    rewrite: {
      input: ({ url }) => deLocalizeUrl(url),
      output: ({ url }) => localizeUrl(url),
    },
  });

  setupRouterSsrQueryIntegration({ router, queryClient: context.queryClient });

  return router;
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
