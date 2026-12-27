/**
 * Standalone Studio Background Worker Runtime
 *
 * Run dedicated media/IO workers decoupled from the stateless HTTP web tier:
 *   STUDIO_WORKER_MODE=worker_media bun run worker   # FFmpeg renders & Audio Brain
 *   STUDIO_WORKER_MODE=worker_io    bun run worker   # Social publishing, AI & autopilot scans
 *   STUDIO_WORKER_MODE=worker_all   bun run worker   # Combined standalone worker
 *
 * On the web server container, set STUDIO_WORKER_MODE=web_only so HTTP pods never run FFmpeg.
 */
import { ensureSchemaInitialized } from "@lilsbd/db";
import { shutdownAiTelemetry } from "#/server/ai-telemetry.server";
import {
  ensureDefaultJobHandlersRegistered,
  resolveAllowedJobTypesForMode,
  resolveWorkerMode,
  runWorkerTickNow,
  waitForWorkerDrain,
} from "#/server/jobs.server";

async function main() {
  const mode = resolveWorkerMode();
  const effectiveMode = mode === "web_only" || mode === "embedded" ? "worker_all" : mode;
  process.env.STUDIO_WORKER_MODE = effectiveMode;

  await ensureSchemaInitialized();
  ensureDefaultJobHandlersRegistered();

  const pollIntervalMs = Math.max(
    500,
    Number(process.env.STUDIO_WORKER_POLL_MS ?? "2000") || 2000,
  );
  const maxJobsPerTick = Math.max(
    1,
    Math.min(10, Number(process.env.STUDIO_WORKER_MAX_JOBS ?? "4") || 4),
  );
  const allowedTypes = resolveAllowedJobTypesForMode(effectiveMode);

  console.log(
    JSON.stringify({
      event: "studio.worker.started",
      mode: effectiveMode,
      allowedJobTypes: allowedTypes ?? "all",
      pollIntervalMs,
      maxJobsPerTick,
      timestamp: new Date().toISOString(),
    }),
  );

  let stopping = false;
  const handleSignal = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(
      JSON.stringify({
        event: "studio.worker.draining",
        signal,
        timestamp: new Date().toISOString(),
      }),
    );
    await waitForWorkerDrain(25_000);
    await shutdownAiTelemetry();
    console.log(
      JSON.stringify({
        event: "studio.worker.stopped",
        signal,
        timestamp: new Date().toISOString(),
      }),
    );
    process.exit(0);
  };

  process.once("SIGTERM", () => void handleSignal("SIGTERM"));
  process.once("SIGINT", () => void handleSignal("SIGINT"));

  while (!stopping) {
    try {
      const summary = await runWorkerTickNow({ maxJobs: maxJobsPerTick });
      if (summary.jobsProcessed > 0 || summary.enqueuedAutopilotPosts > 0) {
        console.log(
          JSON.stringify({
            event: "studio.worker.tick",
            mode: effectiveMode,
            ...summary,
            timestamp: new Date().toISOString(),
          }),
        );
      }
    } catch (err) {
      console.error(
        JSON.stringify({
          event: "studio.worker.tick_error",
          error: err instanceof Error ? err.message : String(err),
          timestamp: new Date().toISOString(),
        }),
      );
    }

    if (!stopping) {
      await new Promise((r) => setTimeout(r, pollIntervalMs));
    }
  }
}

void main();
