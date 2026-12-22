import { useEffect, useRef, useState } from "react";

export interface LiveJobProgress {
  jobId: string;
  jobType: string;
  postId?: string | null;
  progress: number;
  stageLabel: string;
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
}): {
  connected: boolean;
  liveJobProgress: Record<string, LiveJobProgress>;
} {
  const [connected, setConnected] = useState(false);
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

    source.addEventListener("connected", () => {
      if (!closed) setConnected(true);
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
      if (!closed) setConnected(false);
    };

    return () => {
      closed = true;
      if (refreshTimer) clearTimeout(refreshTimer);
      source?.close();
    };
  }, [options.workspaceId]);

  return { connected, liveJobProgress };
}
