/**
 * Lightweight Studio-wide foreground batch upload store.
 *
 * Allows active foreground parallel XHR uploads to remain visible in the persistent
 * `BackgroundUploadTray` (mounted in `socials.tsx`) whenever the user navigates to
 * another Studio tab (`/socials/queue`, `/socials/vault`, `/socials/settings`) while
 * an upload is running — without interrupting or copying bytes into IndexedDB.
 */

import type {
  BatchUploadController,
  BatchUploadSnapshot,
} from "#/lib/batch-upload-pipeline";
import type { UploadPurpose } from "#/lib/upload-policy";

export interface ActiveForegroundBatch {
  id: string;
  purpose: UploadPurpose;
  snapshot: BatchUploadSnapshot;
  controller: BatchUploadController | null;
  updatedAt: number;
}

const activeBatches = new Map<string, ActiveForegroundBatch>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function publishForegroundBatch(batch: ActiveForegroundBatch): void {
  activeBatches.set(batch.id, batch);
  notify();
}

export function clearForegroundBatch(batchId: string): void {
  if (activeBatches.delete(batchId)) {
    notify();
  }
}

export function listForegroundBatches(): ActiveForegroundBatch[] {
  return Array.from(activeBatches.values()).sort((a, b) => b.updatedAt - a.updatedAt);
}

export function subscribeForegroundBatches(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
