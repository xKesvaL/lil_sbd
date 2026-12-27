import { EventEmitter } from "node:events";
import { getStudioBuildId, STUDIO_BUILD_HEADER } from "#/lib/studio-version";

export type StudioRealtimeEventType =
  | "connected"
  | "heartbeat"
  | "job.progress"
  | "job.completed"
  | "job.failed"
  | "upload.progress"
  | "upload.completed"
  | "upload.failed"
  | "post.updated"
  | "notification.new";

export interface StudioRealtimeEvent {
  type: StudioRealtimeEventType;
  userId: string;
  workspaceId?: string | null;
  timestamp: string;
  payload: Record<string, unknown>;
}

type Listener = (event: StudioRealtimeEvent) => void;

const globalForRealtime = globalThis as unknown as {
  __lilSbdStudioRealtimeBus?: EventEmitter;
};

function getBus(): EventEmitter {
  if (!globalForRealtime.__lilSbdStudioRealtimeBus) {
    const emitter = new EventEmitter();
    emitter.setMaxListeners(500);
    globalForRealtime.__lilSbdStudioRealtimeBus = emitter;
  }
  return globalForRealtime.__lilSbdStudioRealtimeBus;
}

export function emitWorkspaceEvent(
  event: Omit<StudioRealtimeEvent, "timestamp">,
): StudioRealtimeEvent {
  const fullEvent: StudioRealtimeEvent = {
    ...event,
    timestamp: new Date().toISOString(),
  };
  getBus().emit(`user:${event.userId}`, fullEvent);
  return fullEvent;
}

export function subscribeUserEvents(
  userId: string,
  workspaceId: string | null | undefined,
  listener: Listener,
): () => void {
  const channel = `user:${userId}`;
  const wrapped: Listener = (evt) => {
    if (workspaceId && evt.workspaceId && evt.workspaceId !== workspaceId) {
      return;
    }
    listener(evt);
  };
  const bus = getBus();
  bus.on(channel, wrapped);
  return () => {
    bus.off(channel, wrapped);
  };
}

export function formatSseFrame(eventName: string, data: unknown): string {
  return `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
}

export function createWorkspaceEventStreamResponse(params: {
  userId: string;
  workspaceId?: string | null;
  signal?: AbortSignal;
  heartbeatIntervalMs?: number;
}): Response {
  const encoder = new TextEncoder();
  const heartbeatMs = params.heartbeatIntervalMs ?? 20_000;
  let unsubscribe: (() => void) | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let closed = false;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (heartbeatTimer) {
          clearInterval(heartbeatTimer);
          heartbeatTimer = null;
        }
        if (unsubscribe) {
          unsubscribe();
          unsubscribe = null;
        }
        try {
          controller.close();
        } catch {
          // Stream already closed
        }
      };

      const send = (eventName: string, data: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(formatSseFrame(eventName, data)));
        } catch {
          cleanup();
        }
      };

      const serverBuildId = getStudioBuildId();
      send("connected", {
        type: "connected",
        workspaceId: params.workspaceId ?? null,
        buildId: serverBuildId,
        timestamp: new Date().toISOString(),
      });

      unsubscribe = subscribeUserEvents(params.userId, params.workspaceId, (evt) => {
        send(evt.type, evt);
      });

      if (heartbeatMs > 0) {
        heartbeatTimer = setInterval(() => {
          send("heartbeat", { timestamp: new Date().toISOString() });
        }, heartbeatMs);
        if (typeof heartbeatTimer.unref === "function") {
          heartbeatTimer.unref();
        }
      }

      if (params.signal) {
        if (params.signal.aborted) {
          cleanup();
        } else {
          params.signal.addEventListener("abort", cleanup, { once: true });
        }
      }
    },
    cancel() {
      closed = true;
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      if (unsubscribe) {
        unsubscribe();
        unsubscribe = null;
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      [STUDIO_BUILD_HEADER]: getStudioBuildId(),
    },
  });
}
