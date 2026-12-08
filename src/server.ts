import handler from "@tanstack/react-start/server-entry";
import { paraglideMiddleware } from "@/paraglide/server.js";
import { ensureBackgroundWorkerRunning, stopBackgroundWorker } from "#/server/jobs.server";

const globalForShutdown = globalThis as unknown as {
  __lilSbdShutdownHooksInstalled?: boolean;
};

function installShutdownHooks(): void {
  if (process.env.VITEST || globalForShutdown.__lilSbdShutdownHooksInstalled) return;
  globalForShutdown.__lilSbdShutdownHooksInstalled = true;
  const cleanup = () => {
    stopBackgroundWorker();
  };
  process.once("SIGTERM", cleanup);
  process.once("SIGINT", cleanup);
}

// Boot the persistent Autopilot background worker on server startup so scheduled posts
// fire reliably after Coolify/VPS restarts even before anyone opens /admin/socials.
if (!process.env.VITEST) {
  installShutdownHooks();
  ensureBackgroundWorkerRunning();
}

export default {
  async fetch(req: Request): Promise<Response> {
    if (!process.env.VITEST) {
      installShutdownHooks();
      ensureBackgroundWorkerRunning();
    }
    const response = await paraglideMiddleware(req, () => handler.fetch(req));

    // Never let browsers or reverse proxies cache /admin HTML documents referencing
    // content-hashed JS chunks from a previous deployment.
    const url = new URL(req.url);
    const contentType = response.headers.get("content-type") ?? "";
    if (
      (url.pathname === "/admin" || url.pathname.startsWith("/admin/")) &&
      contentType.includes("text/html") &&
      !response.headers.has("cache-control")
    ) {
      const headers = new Headers(response.headers);
      headers.set("cache-control", "no-store, no-cache, must-revalidate");
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    }

    return response;
  },
};
