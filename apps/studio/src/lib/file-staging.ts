/**
 * Multi-file staging helper using the browser's Origin Private File System (OPFS).
 *
 * Why this exists:
 * When a user picks 2+ videos on Android Chrome or iOS Safari (`<input type="file" multiple>`),
 * mobile browsers hand back lazy OS photo-picker file handles (`content://` / temp sandbox URLs).
 * While Video #1 spends 30–120s optimizing and uploading, the OS frequently revokes or modifies
 * the timestamps on Videos #2..N, causing instant `ERR_UPLOAD_FILE_CHANGED` / `NotReadableError`
 * failures the millisecond Video #2 begins uploading.
 *
 * Staging queued files immediately into OPFS copies them into our origin's private disk storage
 * (streaming with tiny RAM footprint), guaranteeing stable, non-expiring `File` handles for the
 * entire batch. Falls back gracefully to the original `File` when OPFS is unavailable or full.
 */

const STAGING_DIR_NAME = "studio-upload-staging";
const COPY_CHUNK_BYTES = 4 * 1024 * 1024;

export interface StagedUploadFile {
  /** Stable File to upload (OPFS-backed when staged, otherwise original File). */
  file: File;
  /** Resolves the stable File (awaits background OPFS staging on mobile if still copying). */
  resolveFile: () => Promise<File>;
  /** Original display filename (preserved even if OPFS uses an internal UUID name). */
  originalName: string;
  /** True if backed by an OPFS temp file that should be cleaned up after upload. */
  isStaged: boolean;
  /** Deletes the temporary OPFS copy (safe to call multiple times). */
  cleanup: () => Promise<void>;
}

function isMobileBrowser(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  return /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
}

async function getOpfsStagingDir(): Promise<FileSystemDirectoryHandle | null> {
  if (typeof navigator === "undefined" || !navigator.storage?.getDirectory) {
    return null;
  }
  try {
    const root = await navigator.storage.getDirectory();
    return await root.getDirectoryHandle(STAGING_DIR_NAME, { create: true });
  } catch {
    return null;
  }
}

async function stageSingleFileInOpfs(
  dir: FileSystemDirectoryHandle,
  file: File,
): Promise<StagedUploadFile> {
  const token =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const tempName = `stage-${token}.bin`;

  let handle: FileSystemFileHandle | null = null;
  try {
    handle = await dir.getFileHandle(tempName, { create: true });
    const writable = await handle.createWritable();

    try {
      if (typeof file.stream === "function") {
        await file.stream().pipeTo(writable);
      } else {
        for (let offset = 0; offset < file.size; offset += COPY_CHUNK_BYTES) {
          const end = Math.min(file.size, offset + COPY_CHUNK_BYTES);
          const buf = await file.slice(offset, end).arrayBuffer();
          await writable.write(buf);
        }
        await writable.close();
      }
    } catch (writeErr) {
      await writable.abort().catch(() => {});
      throw writeErr;
    }

    const opfsFile = await handle.getFile();
    if (opfsFile.size !== file.size) {
      throw new Error("Staged file size mismatch");
    }

    // Wrap the OPFS-backed Blob slice in a File that preserves the user's exact fileName, MIME type, and lastModified.
    // Note: in Chromium/WebKit, `new File([opfsFile], ...)` keeps a disk-backed reference to the OPFS entry.
    const stableFile = new File([opfsFile], file.name, {
      type: file.type,
      lastModified: file.lastModified,
    });

    let cleaned = false;
    const cleanup = async () => {
      if (cleaned) return;
      cleaned = true;
      try {
        await dir.removeEntry(tempName);
      } catch {
        // Ignore already-removed entry
      }
    };

    return {
      file: stableFile,
      resolveFile: () => Promise.resolve(stableFile),
      originalName: file.name,
      isStaged: true,
      cleanup,
    };
  } catch {
    // Clean up partial temp file on quota error / unsupported createWritable (e.g., older Safari)
    if (handle) {
      await dir.removeEntry(tempName).catch(() => {});
    }
    return {
      file,
      resolveFile: () => Promise.resolve(file),
      originalName: file.name,
      isStaged: false,
      cleanup: async () => {},
    };
  }
}

/**
 * Stages files for a multi-file upload batch so queued files (#2..N) don't lose
 * their mobile OS photo-picker handles while File #1 is uploading.
 *
 * - On desktop browsers, OS file handles stay valid across multi-file batches, so OPFS
 *   duplication is bypassed completely (zero upfront disk I/O).
 * - On mobile browsers, File #1 starts immediately while Files #2..N stage concurrently
 *   in the background so the batch never stalls before File #1 begins.
 */
export async function stageFilesForBatchUpload(
  files: File[],
  options?: { stageFirst?: boolean; forceDesktopStaging?: boolean },
): Promise<StagedUploadFile[]> {
  if (files.length === 0) return [];

  const needsMobileStaging = options?.forceDesktopStaging || isMobileBrowser();
  const shouldStage = needsMobileStaging && (options?.stageFirst ? true : files.length > 1);
  const dir = shouldStage ? await getOpfsStagingDir() : null;
  if (!dir) {
    return files.map((file) => ({
      file,
      resolveFile: () => Promise.resolve(file),
      originalName: file.name,
      isStaged: false,
      cleanup: async () => {},
    }));
  }

  return files.map((file, i) => {
    if (i === 0 && !options?.stageFirst) {
      return {
        file,
        resolveFile: () => Promise.resolve(file),
        originalName: file.name,
        isStaged: false,
        cleanup: async () => {},
      };
    }

    // Kick off OPFS copy immediately in the background without blocking File #1!
    const stagingPromise = stageSingleFileInOpfs(dir, file);
    const entry: StagedUploadFile = {
      file,
      resolveFile: async () => {
        const done = await stagingPromise;
        entry.file = done.file;
        entry.isStaged = done.isStaged;
        return done.file;
      },
      originalName: file.name,
      isStaged: false,
      cleanup: async () => {
        const done = await stagingPromise.catch(() => null);
        if (done) await done.cleanup();
      },
    };
    return entry;
  });
}

/** Removes any orphaned OPFS staging files left behind by a previous crashed tab. */
export async function cleanupOrphanedStagedFiles(): Promise<void> {
  const dir = await getOpfsStagingDir();
  if (!dir) return;
  try {
    const entries = (
      dir as FileSystemDirectoryHandle & {
        keys?: () => AsyncIterable<string>;
      }
    ).keys?.();
    if (!entries) return;
    for await (const name of entries) {
      if (name.startsWith("stage-")) {
        await dir.removeEntry(name).catch(() => {});
      }
    }
  } catch {
    // Ignore cleanup errors
  }
}

/**
 * Safely reads a small Blob/File slice into a `Uint8Array` before network transmission.
 *
 * Sending raw `Uint8Array` bytes instead of a `File.slice()` Blob avoids Chromium's
 * `net::ERR_UPLOAD_FILE_CHANGED` error on mobile photo pickers AND explicitly distinguishes
 * unreadable local file handles (`NotReadableError`) from actual network errors.
 */
export class LocalFileReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LocalFileReadError";
  }
}

export async function readChunkBytesSafely(chunk: Blob): Promise<Uint8Array<ArrayBuffer>> {
  try {
    let buf: ArrayBuffer;
    if (typeof chunk.arrayBuffer === "function") {
      buf = await chunk.arrayBuffer();
    } else if (typeof FileReader !== "undefined") {
      buf = await new Promise<ArrayBuffer>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as ArrayBuffer);
        reader.onerror = () => reject(reader.error ?? new Error("FileReader failed"));
        reader.readAsArrayBuffer(chunk);
      });
    } else {
      buf = await new Response(chunk).arrayBuffer();
    }
    if (chunk.size > 0 && buf.byteLength === 0) {
      throw new LocalFileReadError(
        "Your device closed access to this video before it could be uploaded. Please re-select the clip.",
      );
    }
    return new Uint8Array(buf);
  } catch (err) {
    if (err instanceof LocalFileReadError) throw err;
    throw new LocalFileReadError(
      "Your device closed access to this video before it could be uploaded. Please re-select the clip.",
    );
  }
}

/**
 * Reads a File/Blob slice into a memory-backed Blob detached from any OS file handle.
 * Eliminates Chromium `net::ERR_UPLOAD_FILE_CHANGED` on mobile multi-file uploads while
 * keeping the standard `Blob` interface (`.size`) for XHR and fetch bodies.
 */
export async function readChunkBlobSafely(chunk: Blob): Promise<Blob> {
  const bytes = await readChunkBytesSafely(chunk);
  return new Blob([bytes], { type: "application/octet-stream" });
}
