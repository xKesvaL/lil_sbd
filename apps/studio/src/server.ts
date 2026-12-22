import handler from "@tanstack/react-start/server-entry";
import {
  ensureBackgroundWorkerRunning,
  waitForWorkerDrain,
} from "#/server/jobs.server";

const globalForShutdown = globalThis as unknown as {
  __lilSbdShutdownHooksInstalled?: boolean;
};

function installShutdownHooks(): void {
  if (process.env.VITEST || globalForShutdown.__lilSbdShutdownHooksInstalled) return;
  globalForShutdown.__lilSbdShutdownHooksInstalled = true;
  const cleanup = () => {
    void waitForWorkerDrain(15_000);
  };
  process.once("SIGTERM", cleanup);
  process.once("SIGINT", cleanup);
}

// Boot the persistent Autopilot background worker on server startup so scheduled posts
// fire reliably after Coolify/VPS restarts even before anyone opens Studio.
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
    const response = await handler.fetch(req);

    // Never let browsers or reverse proxies cache Studio HTML documents referencing
    // content-hashed JS chunks from a previous deployment.
    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("text/html") && !response.headers.has("cache-control")) {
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
