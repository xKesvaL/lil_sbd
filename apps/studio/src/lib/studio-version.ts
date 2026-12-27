declare const __STUDIO_BUILD_ID__: string | undefined;

export const STUDIO_BUILD_HEADER = "x-studio-build-id";
export const STUDIO_VERSION_MISMATCH_CODE = "STUDIO_VERSION_MISMATCH";
export const STUDIO_VERSION_MISMATCH_MESSAGE =
  "A new version of Studio is live. Reload to continue.";
export const AUTO_UPDATE_RELOAD_STORAGE_KEY = "lilsbd:studio-auto-update-reload-at";
export const AUTO_UPDATE_RELOAD_COOLDOWN_MS = 30_000;

export type StudioUpdateSource = "service_worker" | "app_build" | "sse" | "server_fn";

export interface StudioUpdateSignal {
  source: StudioUpdateSource;
  serverBuildId: string | null;
  detectedAt: number;
}

type StudioUpdateListener = (signal: StudioUpdateSignal) => void;

let latestUpdateSignal: StudioUpdateSignal | null = null;
const updateListeners = new Set<StudioUpdateListener>();

export function getStudioBuildId(): string {
  return typeof __STUDIO_BUILD_ID__ === "string" ? __STUDIO_BUILD_ID__ : "dev";
}

export function isVersionSkewBuild(
  clientBuildId: string | null | undefined,
  serverBuildId: string | null | undefined,
): boolean {
  const client = clientBuildId?.trim();
  const server = serverBuildId?.trim();
  if (!client || !server) return false;
  if (client === "dev" || server === "dev") return false;
  return client !== server;
}

export function createStudioVersionMismatchError(serverBuildId?: string | null): Error {
  const err = new Error(STUDIO_VERSION_MISMATCH_MESSAGE);
  err.name = STUDIO_VERSION_MISMATCH_CODE;
  if (serverBuildId) {
    (err as Error & { serverBuildId?: string }).serverBuildId = serverBuildId;
  }
  return err;
}

export function isStudioVersionMismatchError(error: unknown): boolean {
  if (!error) return false;
  if (error instanceof Error) {
    return (
      error.name === STUDIO_VERSION_MISMATCH_CODE ||
      error.message.includes(STUDIO_VERSION_MISMATCH_MESSAGE) ||
      error.message.includes(STUDIO_VERSION_MISMATCH_CODE)
    );
  }
  if (typeof error === "string") {
    return (
      error.includes(STUDIO_VERSION_MISMATCH_MESSAGE) ||
      error.includes(STUDIO_VERSION_MISMATCH_CODE)
    );
  }
  return false;
}

export function isLikelyVersionSkewError(error: unknown): boolean {
  if (isStudioVersionMismatchError(error)) return true;
  const msg =
    error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if (!msg) return false;
  return (
    msg === "Invariant failed" ||
    msg.startsWith("Invariant failed:") ||
    msg.includes("Server function info not found") ||
    msg.includes("Server function module") ||
    msg.includes("Failed to fetch dynamically imported module") ||
    msg.includes("Importing a module script failed") ||
    msg.includes("ChunkLoadError")
  );
}

export async function fetchServerStudioBuildId(
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  try {
    const res = await fetchImpl("/api/healthz", {
      method: "GET",
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { buildId?: unknown };
    return typeof json.buildId === "string" && json.buildId.trim() ? json.buildId.trim() : null;
  } catch {
    return null;
  }
}

export function notifyStudioUpdateAvailable(
  source: StudioUpdateSource,
  serverBuildId: string | null = null,
): StudioUpdateSignal {
  const signal: StudioUpdateSignal = {
    source,
    serverBuildId,
    detectedAt: Date.now(),
  };
  // Preserve "server_fn" urgency if an RPC skew error happens after passive detection
  if (!latestUpdateSignal || source === "server_fn") {
    latestUpdateSignal = signal;
  }
  for (const listener of updateListeners) {
    try {
      listener(signal);
    } catch {
      // Ignore subscriber errors
    }
  }
  return signal;
}

export function getStudioUpdateSignal(): StudioUpdateSignal | null {
  return latestUpdateSignal;
}

export function subscribeStudioUpdateSignal(listener: StudioUpdateListener): () => void {
  updateListeners.add(listener);
  return () => {
    updateListeners.delete(listener);
  };
}

export function canAttemptAutoUpdateReload(
  now: number = Date.now(),
  storage?: Pick<Storage, "getItem"> | null,
): boolean {
  const store =
    storage !== undefined
      ? storage
      : typeof window !== "undefined"
        ? window.sessionStorage
        : null;
  if (!store) return true;
  try {
    const raw = store.getItem(AUTO_UPDATE_RELOAD_STORAGE_KEY);
    const last = Number(raw || "0");
    if (!Number.isFinite(last) || last <= 0) return true;
    return now - last >= AUTO_UPDATE_RELOAD_COOLDOWN_MS;
  } catch {
    return true;
  }
}

export function markAutoUpdateReloadAttempted(
  now: number = Date.now(),
  storage?: Pick<Storage, "setItem"> | null,
): void {
  const store =
    storage !== undefined
      ? storage
      : typeof window !== "undefined"
        ? window.sessionStorage
        : null;
  if (!store) return;
  try {
    store.setItem(AUTO_UPDATE_RELOAD_STORAGE_KEY, String(now));
  } catch {
    // Ignore storage restrictions
  }
}

export function __resetStudioUpdateSignalForTest(): void {
  latestUpdateSignal = null;
  updateListeners.clear();
}
