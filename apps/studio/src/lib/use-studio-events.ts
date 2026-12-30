import {
  createContext,
  createElement,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type * as React from "react";
import {
  getStudioBuildId,
  isVersionSkewBuild,
  notifyStudioUpdateAvailable,
} from "#/lib/studio-version";

export interface LiveUploadEvent {
  type: "upload.progress" | "upload.completed" | "upload.failed";
  uploadId: string;
  progressPct?: number;
  result?: unknown;
  error?: string;
}

type UploadEventListener = (event: LiveUploadEvent) => void;
const uploadEventListeners = new Set<UploadEventListener>();

/**
 * Allows `chunked-uploader.ts` to receive real-time server FFmpeg completion
 * notifications pushed over the existing `/api/socials/events` SSE connection
 * without opening a duplicate EventSource.
 */
export function subscribeLiveUploadEvents(listener: UploadEventListener): () => void {
  uploadEventListeners.add(listener);
  return () => {
    uploadEventListeners.delete(listener);
  };
}

function dispatchLiveUploadEvent(event: LiveUploadEvent): void {
  for (const listener of uploadEventListeners) {
    try {
      listener(event);
    } catch {
      // Ignore listener errors
    }
  }
}

export interface LiveJobProgress {
  jobId: string;
  jobType: string;
  postId?: string | null;
  progress: number;
  stageLabel: string;
}

export interface StudioEventsState {
  connected: boolean;
  reconnecting: boolean;
  liveJobProgress: Record<string, LiveJobProgress>;
}

const DEFAULT_STUDIO_EVENTS_STATE: StudioEventsState = {
  connected: false,
  reconnecting: false,
  liveJobProgress: {},
};

const StudioEventsContext = createContext<StudioEventsState>(DEFAULT_STUDIO_EVENTS_STATE);

export function StudioEventsProvider({
  value,
  children,
}: {
  value: StudioEventsState;
  children: React.ReactNode;
}) {
  const memoized = useMemo(
    () => ({
      connected: value.connected,
      reconnecting: value.reconnecting,
      liveJobProgress: value.liveJobProgress,
    }),
    [value.connected, value.reconnecting, value.liveJobProgress],
  );
  return createElement(StudioEventsContext.Provider, { value: memoized }, children);
}

export function useStudioEventsContext(): StudioEventsState {
  return useContext(StudioEventsContext);
}

/**
 * Subscribes to `/api/socials/events` via Server-Sent Events (SSE) for instant
 * push updates on background renders, publishes, external review comments, and
 * in-app notifications without aggressive HTTP polling.
 */
export function useStudioEvents(options: {
  workspaceId?: string | null;
  onRefresh: () => void;
  onNotification?: (payload: { title?: string; body?: string; category?: string }) => void;
}): StudioEventsState {
  const [connected, setConnected] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [liveJobProgress, setLiveJobProgress] = useState<Record<string, LiveJobProgress>>({});
  const onRefreshRef = useRef(options.onRefresh);
  const onNotificationRef = useRef(options.onNotification);
  onRefreshRef.current = options.onRefresh;
  onNotificationRef.current = options.onNotification;

  useEffect(() => {
    if (typeof window === "undefined" || typeof EventSource === "undefined") {
      return;
    }

    let source: EventSource | null = null;
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    let closed = false;
    let hasConnectedOnce = false;
    let hadDisconnect = false;

    setLiveJobProgress({});
    setReconnecting(false);

    const scheduleRefresh = () => {
      if (refreshTimer) return;
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        if (!closed) {
          onRefreshRef.current();
        }
      }, 350);
    };

    try {
      source = new EventSource("/api/socials/events");
    } catch {
      return;
    }

    source.addEventListener("connected", (evt) => {
      if (!closed) {
        setConnected(true);
        setReconnecting(false);
        if (hadDisconnect) {
          hadDisconnect = false;
          // Reconcile any jobs/posts that finished while the SSE stream was offline
          setLiveJobProgress({});
          scheduleRefresh();
        }
        hasConnectedOnce = true;
      }
      try {
        const rawData = (evt as MessageEvent).data;
        if (typeof rawData === "string" && rawData) {
          const parsed = JSON.parse(rawData) as { buildId?: unknown };
          const serverBuildId =
            typeof parsed.buildId === "string" && parsed.buildId.trim()
              ? parsed.buildId.trim()
              : null;
          if (isVersionSkewBuild(getStudioBuildId(), serverBuildId)) {
            notifyStudioUpdateAvailable("sse", serverBuildId);
          }
        }
      } catch {
        // Ignore malformed connected frames
      }
    });

    source.addEventListener("job.progress", (evt) => {
      try {
        const parsed = JSON.parse((evt as MessageEvent).data) as {
          payload?: LiveJobProgress;
        };
        const p = parsed.payload;
        if (p?.jobId) {
          setLiveJobProgress((prev) => ({
            ...prev,
            [p.jobId]: p,
          }));
        }
      } catch {
        // Ignore malformed frames
      }
    });

    source.addEventListener("job.completed", (evt) => {
      try {
        const parsed = JSON.parse((evt as MessageEvent).data) as {
          payload?: { jobId?: string };
        };
        const jobId = parsed.payload?.jobId;
        if (jobId) {
          setLiveJobProgress((prev) => {
            const next = { ...prev };
            delete next[jobId];
            return next;
          });
        }
      } catch {
        // Ignore
      }
      scheduleRefresh();
    });

    source.addEventListener("job.failed", (evt) => {
      try {
        const parsed = JSON.parse((evt as MessageEvent).data) as {
          payload?: { jobId?: string };
        };
        const jobId = parsed.payload?.jobId;
        if (jobId) {
          setLiveJobProgress((prev) => {
            const next = { ...prev };
            delete next[jobId];
            return next;
          });
        }
      } catch {
        // Ignore
      }
      scheduleRefresh();
    });

    source.addEventListener("post.updated", () => {
      scheduleRefresh();
    });

    const handleUploadSse =
      (type: LiveUploadEvent["type"]) =>
      (evt: Event) => {
        try {
          const parsed = JSON.parse((evt as MessageEvent).data) as {
            payload?: {
              uploadId?: string;
              progressPct?: number;
              result?: unknown;
              error?: string;
            };
          };
          const p = parsed.payload;
          if (p?.uploadId) {
            dispatchLiveUploadEvent({
              type,
              uploadId: p.uploadId,
              progressPct: p.progressPct,
              result: p.result,
              error: p.error,
            });
          }
        } catch {
          // Ignore malformed SSE frame
        }
      };

    source.addEventListener("upload.progress", handleUploadSse("upload.progress"));
    source.addEventListener("upload.completed", handleUploadSse("upload.completed"));
    source.addEventListener("upload.failed", handleUploadSse("upload.failed"));

    source.addEventListener("notification.new", (evt) => {
      try {
        const parsed = JSON.parse((evt as MessageEvent).data) as {
          payload?: { title?: string; body?: string; category?: string };
        };
        if (parsed.payload) {
          onNotificationRef.current?.(parsed.payload);
        }
      } catch {
        // Ignore
      }
      scheduleRefresh();
    });

    source.onerror = () => {
      if (!closed) {
        setConnected(false);
        if (hasConnectedOnce) {
          hadDisconnect = true;
          setReconnecting(true);
        }
      }
    };

    return () => {
      closed = true;
      if (refreshTimer) clearTimeout(refreshTimer);
      source?.close();
    };
  }, [options.workspaceId]);

  return { connected, reconnecting, liveJobProgress };
}
