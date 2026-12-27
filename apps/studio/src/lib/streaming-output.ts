/**
 * Byte sources for the parallel chunk uploader, including one that hands out an
 * MP4 while the encoder is still writing it (no DOM or network code).
 */

export interface ByteRange {
  start: number;
  end: number;
}

export interface ChunkSource {
  /** Final size once sealed, otherwise the bytes written so far. */
  size(): number;
  /** True once the size is final and every remaining byte can be claimed. */
  isSealed(): boolean;
  /** Takes the next unsent range, or `null` when nothing is ready. */
  claim(maxBytes: number): ByteRange | null;
  slice(start: number, end: number): Blob;
  /** Resolves when there may be something to claim, or on abort. */
  waitForData(signal: AbortSignal): Promise<void>;
}

export function fileChunkSource(file: Blob): ChunkSource {
  let offset = 0;
  return {
    size: () => file.size,
    isSealed: () => true,
    claim: (maxBytes) => {
      if (offset >= file.size) return null;
      const start = offset;
      offset = Math.min(file.size, start + maxBytes);
      return { start, end: offset };
    },
    slice: (start, end) => file.slice(start, end),
    waitForData: () => Promise.resolve(),
  };
}

const PAGE_BYTES = 2 * 1024 * 1024;
const RELEASE_BLOCK_BYTES = 2 * 1024 * 1024;

/**
 * Collects the muxer's positioned writes. The muxer only rewrites the start of
 * the file (the `mdat` header and, for `direct`, a reserved `moov`), so the first
 * `headBytes` are held back until the end and everything after is released as
 * soon as a full block exists.
 */
export class StreamingOutput implements ChunkSource {
  private pages: Array<Uint8Array<ArrayBuffer> | undefined> = [];
  private file: File | null = null;
  private writtenEnd = 0;
  private releasedEnd: number;
  private sealedSize: number | null = null;
  private rewroteReleasedBytes = false;
  private readonly queue: ByteRange[] = [];
  private readonly waiters = new Set<() => void>();
  private readonly headBytes: number;
  private readonly blockBytes: number;

  constructor(headBytes: number, blockBytes = RELEASE_BLOCK_BYTES) {
    this.headBytes = headBytes;
    this.blockBytes = blockBytes;
    this.releasedEnd = headBytes;
  }

  write(position: number, data: Uint8Array): void {
    const end = position + data.byteLength;
    if (Math.max(position, this.headBytes) < Math.min(end, this.releasedEnd)) {
      this.rewroteReleasedBytes = true;
    }
    for (let offset = 0; offset < data.byteLength; ) {
      const at = position + offset;
      const index = Math.floor(at / PAGE_BYTES);
      const inPage = at - index * PAGE_BYTES;
      const length = Math.min(PAGE_BYTES - inPage, data.byteLength - offset);
      const page = (this.pages[index] ??= new Uint8Array(PAGE_BYTES));
      page.set(data.subarray(offset, offset + length), inPage);
      offset += length;
    }
    this.writtenEnd = Math.max(this.writtenEnd, end);
    if (this.rewroteReleasedBytes) return;
    while (this.releasedEnd + this.blockBytes <= this.writtenEnd) {
      this.release(this.releasedEnd, this.releasedEnd + this.blockBytes);
      this.releasedEnd += this.blockBytes;
    }
  }

  size(): number {
    return this.sealedSize ?? this.writtenEnd;
  }

  isSealed(): boolean {
    return this.sealedSize !== null;
  }

  /** False if anything already released was rewritten, or bytes are missing. */
  canFinish(totalSize: number): boolean {
    return !this.rewroteReleasedBytes && totalSize > 0 && totalSize === this.writtenEnd;
  }

  /** Releases the tail and then the held-back head. */
  finish(totalSize: number): void {
    if (!this.canFinish(totalSize)) throw new Error("Compressed stream is incomplete");
    this.sealedSize = totalSize;
    this.release(this.releasedEnd, totalSize);
    this.release(0, Math.min(this.headBytes, totalSize));
    this.wake();
  }

  /** The complete output as a file; later slices read from it and the buffers are freed. */
  toFile(totalSize: number, name: string, lastModified: number): File | null {
    if (totalSize <= 0 || totalSize !== this.writtenEnd) return null;
    const file = new File([this.slice(0, totalSize)], name, { type: "video/mp4", lastModified });
    this.file = file;
    this.pages = [];
    return file;
  }

  claim(maxBytes: number): ByteRange | null {
    const next = this.queue[0];
    if (!next) return null;
    const range = { start: next.start, end: Math.min(next.end, next.start + maxBytes) };
    if (range.end === next.end) this.queue.shift();
    else next.start = range.end;
    return range;
  }

  slice(start: number, end: number): Blob {
    if (this.file) return this.file.slice(start, end);
    const parts: Uint8Array<ArrayBuffer>[] = [];
    for (let at = start; at < end; ) {
      const index = Math.floor(at / PAGE_BYTES);
      const inPage = at - index * PAGE_BYTES;
      const length = Math.min(PAGE_BYTES - inPage, end - at);
      parts.push(this.pages[index]!.subarray(inPage, inPage + length));
      at += length;
    }
    return new Blob(parts);
  }

  waitForData(signal: AbortSignal): Promise<void> {
    if (this.queue.length > 0 || this.isSealed() || signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        this.waiters.delete(done);
        signal.removeEventListener("abort", done);
        resolve();
      };
      this.waiters.add(done);
      signal.addEventListener("abort", done, { once: true });
    });
  }

  private release(start: number, end: number): void {
    if (end <= start) return;
    const last = this.queue.at(-1);
    if (last && last.end === start) last.end = end;
    else this.queue.push({ start, end });
    this.wake();
  }

  private wake(): void {
    for (const waiter of this.waiters) waiter();
  }
}
