import {
  IconCopy,
  IconDatabase,
  IconEye,
  IconFile,
  IconLoader2,
  IconMusic,
  IconPhoto,
  IconPlayerPlay,
  IconRefresh,
  IconSearch,
  IconTrash,
  IconVideo,
  IconX,
} from "@tabler/icons-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@lilsbd/ui/components/badge";
import { Button } from "@lilsbd/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@lilsbd/ui/components/card";
import { Checkbox } from "@lilsbd/ui/components/checkbox";
import { Input } from "@lilsbd/ui/components/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@lilsbd/ui/components/dialog";
import { cn } from "@lilsbd/ui/lib/utils";
import type { StorageMediaInventoryItem } from "#/server/media-browser.server";
import type { StorageNamespace } from "#/server/media-storage.server";
import {
  deleteStoredMediaServerFn,
  listStoredMediaServerFn,
  runMediaCleanupNowServerFn,
} from "#/server/socials";
import {
  formatRelativeTime,
  formatStudioDateTime,
  type StorageStatsSummary,
} from "./social-constants";
import { ConfirmActionDialog, StudioSelect } from "./studio-ui";
import { captureStudioError, trackStudioEvent } from "#/lib/posthog";

interface MediaStoragePanelProps {
  storageStats: StorageStatsSummary;
  savedCapGb: number;
  rawRetentionDays: number;
  renderedRetentionDays: number;
  timeZone?: string | null;
  onRefreshDashboard: () => Promise<void>;
}

const NAMESPACE_CARDS: ReadonlyArray<{
  ns: StorageNamespace;
  label: string;
  shortLabel: string;
  barClass: string;
  alwaysVisible?: boolean;
}> = [
  { ns: "raw", label: "Raw Takes", shortLabel: "Raw Take", barClass: "bg-violet-400", alwaysVisible: true },
  { ns: "vault", label: "B-Roll Vault", shortLabel: "B-Roll Vault", barClass: "bg-sky-400", alwaysVisible: true },
  { ns: "rendered", label: "Final Renders", shortLabel: "Final Render", barClass: "bg-primary", alwaysVisible: true },
  { ns: "masters", label: "Demo Masters", shortLabel: "Demo Master", barClass: "bg-emerald-400", alwaysVisible: true },
  { ns: "thumbs", label: "Thumbnails", shortLabel: "Thumbnail", barClass: "bg-amber-400", alwaysVisible: true },
  { ns: "stories", label: "Promo Stories", shortLabel: "Promo Story", barClass: "bg-pink-400", alwaysVisible: true },
  { ns: "socials", label: "Legacy Media", shortLabel: "Legacy", barClass: "bg-muted-foreground", alwaysVisible: false },
];

const NAMESPACE_SHORT_LABELS: Record<StorageNamespace, string> = {
  raw: "Raw Take",
  vault: "B-Roll Vault",
  rendered: "Final Render",
  masters: "Demo Master",
  thumbs: "Thumbnail",
  stories: "Promo Story",
  socials: "Legacy",
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

type UsageFilter = "all" | "unused" | "linked";
type SortBy = "newest" | "largest" | "oldest" | "name";

export function MediaStoragePanel({
  storageStats,
  savedCapGb,
  rawRetentionDays,
  renderedRetentionDays,
  timeZone,
  onRefreshDashboard,
}: MediaStoragePanelProps) {
  const [items, setItems] = useState<StorageMediaInventoryItem[]>([]);
  const [liveStats, setLiveStats] = useState<StorageStatsSummary | null>(null);
  const [isLoadingFiles, setIsLoadingFiles] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [namespaceFilter, setNamespaceFilter] = useState<StorageNamespace | "all">("all");
  const [usageFilter, setUsageFilter] = useState<UsageFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [sortBy, setSortBy] = useState<SortBy>("newest");

  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  const [previewItem, setPreviewItem] = useState<StorageMediaInventoryItem | null>(null);
  const [pendingDeleteItems, setPendingDeleteItems] = useState<StorageMediaInventoryItem[]>([]);
  const [isDeleting, setIsDeleting] = useState(false);

  const [confirmCleanupOpen, setConfirmCleanupOpen] = useState(false);
  const [isRunningCleanup, setIsRunningCleanup] = useState(false);

  const loadInventory = useCallback(async () => {
    setIsLoadingFiles(true);
    setLoadError(null);
    try {
      const res = await listStoredMediaServerFn();
      if (res && Array.isArray(res.items)) {
        setItems(res.items);
        if (res.stats) {
          setLiveStats(res.stats);
        }
        setSelectedKeys((prev) => {
          const valid = new Set(res.items.map((item) => item.key));
          const next = new Set<string>();
          for (const key of prev) {
            if (valid.has(key)) next.add(key);
          }
          return next;
        });
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Could not load stored media files");
    } finally {
      setIsLoadingFiles(false);
    }
  }, []);

  useEffect(() => {
    void loadInventory();
  }, [loadInventory]);

  const effectiveStats = liveStats ?? storageStats;
  const storagePct = Math.min(
    100,
    Math.round((effectiveStats.totalBytes / (savedCapGb * 1024 * 1024 * 1024)) * 100),
  );

  const { orphanedCount, orphanedBytes, linkedCount } = useMemo(() => {
    let oCount = 0;
    let oBytes = 0;
    for (const item of items) {
      if (item.isOrphaned) {
        oCount++;
        oBytes += item.sizeBytes;
      }
    }
    return {
      orphanedCount: oCount,
      orphanedBytes: oBytes,
      linkedCount: items.length - oCount,
    };
  }, [items]);

  const visibleNamespaceCards = useMemo(
    () =>
      NAMESPACE_CARDS.filter(
        (card) => card.alwaysVisible || (effectiveStats.byNamespace[card.ns]?.files ?? 0) > 0,
      ),
    [effectiveStats.byNamespace],
  );

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = items.filter((item) => {
      if (namespaceFilter !== "all" && item.namespace !== namespaceFilter) return false;
      if (usageFilter === "unused" && !item.isOrphaned) return false;
      if (usageFilter === "linked" && item.isOrphaned) return false;
      if (q) {
        const matchesName = item.displayName.toLowerCase().includes(q);
        const matchesKey = item.key.toLowerCase().includes(q);
        const matchesRef = item.references.some(
          (ref) => ref.label.toLowerCase().includes(q) || ref.detail.toLowerCase().includes(q),
        );
        if (!matchesName && !matchesKey && !matchesRef) return false;
      }
      return true;
    });

    const sorted = [...list];
    if (sortBy === "newest") {
      sorted.sort((a, b) => b.lastModifiedAt.localeCompare(a.lastModifiedAt));
    } else if (sortBy === "oldest") {
      sorted.sort((a, b) => a.lastModifiedAt.localeCompare(b.lastModifiedAt));
    } else if (sortBy === "largest") {
      sorted.sort((a, b) => b.sizeBytes - a.sizeBytes);
    } else if (sortBy === "name") {
      sorted.sort((a, b) => a.displayName.localeCompare(b.displayName));
    }
    return sorted;
  }, [items, namespaceFilter, usageFilter, searchQuery, sortBy]);

  const selectedItems = useMemo(
    () => items.filter((item) => selectedKeys.has(item.key)),
    [items, selectedKeys],
  );
  const selectedBytes = useMemo(
    () => selectedItems.reduce((sum, item) => sum + item.sizeBytes, 0),
    [selectedItems],
  );

  const allVisibleSelected =
    filteredItems.length > 0 && filteredItems.every((item) => selectedKeys.has(item.key));

  const toggleSelectKey = (key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleSelectAllVisible = () => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        for (const item of filteredItems) next.delete(item.key);
      } else {
        for (const item of filteredItems) next.add(item.key);
      }
      return next;
    });
  };

  const selectAllUnused = () => {
    const unusedKeys = items.filter((item) => item.isOrphaned).map((item) => item.key);
    setSelectedKeys(new Set(unusedKeys));
  };

  const handleRunCleanupNow = async () => {
    setIsRunningCleanup(true);
    try {
      const res = await runMediaCleanupNowServerFn();
      setConfirmCleanupOpen(false);
      await Promise.all([loadInventory(), onRefreshDashboard()]);
      const s = res.summary;
      const totalDeleted = s.scratchFilesDeleted + s.rawClipsDeleted + s.renderedVideosDeleted;
      toast.success(
        totalDeleted > 0
          ? `Cleaned ${totalDeleted} file(s) — freed ${formatBytes(s.bytesFreed)}.`
          : "Storage is already clean — nothing expired yet.",
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Cleanup failed");
    } finally {
      setIsRunningCleanup(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (pendingDeleteItems.length === 0) return;
    const keysToDelete = pendingDeleteItems.map((item) => item.key);
    const singleName = pendingDeleteItems.length === 1 ? pendingDeleteItems[0]?.displayName : null;

    setIsDeleting(true);
    try {
      const res = await deleteStoredMediaServerFn({ data: { storageKeys: keysToDelete } });
      const deletedSet = new Set(res.deletedKeys);
      setItems((prev) => prev.filter((item) => !deletedSet.has(item.key)));
      if (res.stats) {
        setLiveStats(res.stats);
      }
      setSelectedKeys((prev) => {
        const next = new Set(prev);
        for (const key of deletedSet) next.delete(key);
        return next;
      });
      if (previewItem && deletedSet.has(previewItem.key)) {
        setPreviewItem(null);
      }
      setPendingDeleteItems([]);
      await onRefreshDashboard();

      trackStudioEvent("studio_storage_files_deleted", {
        deleted_count: res.deletedKeys.length,
        bytes_freed: res.bytesFreed,
      });
      toast.success(
        singleName
          ? `Deleted "${singleName}" — freed ${formatBytes(res.bytesFreed)}.`
          : `Deleted ${res.deletedKeys.length} file(s) — freed ${formatBytes(res.bytesFreed)}.`,
      );
    } catch (err) {
      captureStudioError(err, { source: "storage_panel", action: "delete_files" });
      toast.error(err instanceof Error ? err.message : "Could not delete media file");
    } finally {
      setIsDeleting(false);
    }
  };

  const deleteDialogContent = useMemo(() => {
    if (pendingDeleteItems.length === 0) {
      return { title: "Delete media file?", description: "" };
    }
    const totalBytes = pendingDeleteItems.reduce((sum, item) => sum + item.sizeBytes, 0);
    const linkedItems = pendingDeleteItems.filter((item) => !item.isOrphaned);

    if (pendingDeleteItems.length === 1) {
      const item = pendingDeleteItems[0]!;
      if (item.isOrphaned) {
        return {
          title: `Delete "${item.displayName}"?`,
          description: `This file (${formatBytes(item.sizeBytes)}) is not linked to any post, track, B-Roll Vault clip, or story. It will be permanently removed from storage immediately.`,
        };
      }
      const refSummary = item.references
        .map((r) => `${r.detail}: "${r.label}"`)
        .slice(0, 4)
        .join(", ");
      const extraRefs =
        item.references.length > 4 ? ` (+${item.references.length - 4} more)` : "";
      return {
        title: `Delete linked file "${item.displayName}"?`,
        description: `Warning: This file (${formatBytes(item.sizeBytes)}) is currently used by ${refSummary}${extraRefs}. Deleting it removes the file permanently and unlinks those references right away.`,
      };
    }

    const base = `Permanently delete ${pendingDeleteItems.length} files (${formatBytes(totalBytes)}) from storage right now.`;
    if (linkedItems.length === 0) {
      return {
        title: `Delete ${pendingDeleteItems.length} unused files?`,
        description: `${base} None of these files are linked to any post, track, vault clip, or story.`,
      };
    }
    const linkedPreview = linkedItems
      .slice(0, 3)
      .map((i) => `"${i.displayName}"`)
      .join(", ");
    const extraLinked = linkedItems.length > 3 ? ` and ${linkedItems.length - 3} more` : "";
    return {
      title: `Delete ${pendingDeleteItems.length} files (${linkedItems.length} in use)?`,
      description: `${base} Warning: ${linkedItems.length} selected file(s) (${linkedPreview}${extraLinked}) are currently linked to active studio items and will be unlinked immediately.`,
    };
  }, [pendingDeleteItems]);

  const hasActiveFilters =
    namespaceFilter !== "all" || usageFilter !== "all" || searchQuery.trim().length > 0;

  return (
    <>
      <Card className="rounded-xl border border-border/80 bg-card/75 lg:col-span-2">
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <IconDatabase className="size-4.5 text-violet-300" />
                <span>Media Storage &amp; Cleanup</span>
              </CardTitle>
              <CardDescription className="text-xs">
                Adapter:{" "}
                <strong className="text-foreground">
                  {effectiveStats.storageMode === "s3_r2" ? "Cloudflare R2 / S3" : "Local NVMe"}
                </strong>{" "}
                • Auto-cleans every 12h • Inspect and delete individual files anytime
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={isLoadingFiles}
                onClick={() => void loadInventory()}
              >
                <IconRefresh className={cn("size-3.5", isLoadingFiles && "animate-spin")} />
                <span>Refresh</span>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={isRunningCleanup}
                onClick={() => setConfirmCleanupOpen(true)}
              >
                {isRunningCleanup ? (
                  <IconLoader2 className="size-3.5 animate-spin" />
                ) : (
                  <IconTrash className="size-3.5" />
                )}
                <span>{isRunningCleanup ? "Cleaning..." : "Run Cleanup Now"}</span>
              </Button>
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          {/* Stacked Multi-Category Usage Meter */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono font-semibold text-foreground">
                  {formatBytes(effectiveStats.totalBytes)} used
                </span>
                {!isLoadingFiles && orphanedCount > 0 ? (
                  <button
                    type="button"
                    onClick={() =>
                      setUsageFilter((prev) => (prev === "unused" ? "all" : "unused"))
                    }
                    className="cursor-pointer rounded-md border border-amber-500/40 bg-amber-500/12 px-2 py-0.5 text-[0.7rem] font-medium text-amber-200 transition-colors hover:bg-amber-500/20"
                  >
                    {orphanedCount} unused ({formatBytes(orphanedBytes)})
                  </button>
                ) : null}
              </div>
              <span className="font-mono text-muted-foreground">
                Cap: {savedCapGb} GB ({storagePct}%)
              </span>
            </div>
            <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-muted">
              {effectiveStats.totalBytes > 0 ? (
                visibleNamespaceCards.map(({ ns, label, barClass }) => {
                  const bytes = effectiveStats.byNamespace[ns]?.bytes ?? 0;
                  if (bytes <= 0) return null;
                  const capBytes = Math.max(1, savedCapGb * 1024 * 1024 * 1024);
                  const pctOfCap = Math.min(100, (bytes / capBytes) * 100);
                  const widthPct = Math.max(1.5, pctOfCap);
                  return (
                    <div
                      key={ns}
                      title={`${label}: ${formatBytes(bytes)}`}
                      className={cn("h-full transition-all", barClass)}
                      style={{ width: `${widthPct}%` }}
                    />
                  );
                })
              ) : (
                <div className="h-full w-0 bg-primary" />
              )}
            </div>
          </div>

          {/* Interactive Namespace Breakdown Tiles */}
          <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-3 lg:grid-cols-6">
            {visibleNamespaceCards.map(({ ns, label, barClass }) => {
              const info = effectiveStats.byNamespace[ns] ?? { files: 0, bytes: 0 };
              const isSelected = namespaceFilter === ns;
              return (
                <button
                  key={ns}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => setNamespaceFilter((prev) => (prev === ns ? "all" : ns))}
                  className={cn(
                    "cursor-pointer rounded-lg border p-2.5 text-left transition-colors",
                    isSelected
                      ? "border-primary/65 bg-primary/14"
                      : "border-border/70 bg-background/55 hover:border-border hover:bg-background/85",
                  )}
                >
                  <div className="flex items-center gap-1.5">
                    <span className={cn("size-2 shrink-0 rounded-full", barClass)} />
                    <p className="truncate text-[0.7rem] text-muted-foreground">{label}</p>
                  </div>
                  <p className="mt-1 font-mono text-sm font-semibold text-foreground">
                    {formatBytes(info.bytes)}
                  </p>
                  <p className="text-[0.6875rem] text-muted-foreground">
                    {info.files} file{info.files === 1 ? "" : "s"}
                  </p>
                </button>
              );
            })}
          </div>

          {/* Stored Files Browser */}
          <div className="space-y-2.5 border-t border-border/60 pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: "all", label: `All (${items.length})` },
                    { id: "unused", label: `Unused (${orphanedCount})` },
                    { id: "linked", label: `In Use (${linkedCount})` },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    aria-pressed={usageFilter === tab.id}
                    onClick={() => setUsageFilter(tab.id)}
                    className={cn(
                      "cursor-pointer border px-2.5 py-1 text-xs font-medium transition-colors",
                      usageFilter === tab.id
                        ? "border-violet-400/75 bg-violet-500/20 text-foreground"
                        : "border-border/65 bg-background/65 text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {tab.label}
                  </button>
                ))}

                {namespaceFilter !== "all" ? (
                  <button
                    type="button"
                    onClick={() => setNamespaceFilter("all")}
                    className="inline-flex cursor-pointer items-center gap-1 border border-violet-400/50 bg-violet-500/15 px-2 py-1 text-xs font-medium text-violet-200 hover:bg-violet-500/25"
                  >
                    <span>Category: {NAMESPACE_SHORT_LABELS[namespaceFilter]}</span>
                    <IconX className="size-3" />
                  </button>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <IconSearch className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    type="search"
                    aria-label="Search stored media files"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search file, post, track..."
                    className="h-8 w-52 pl-8 text-xs"
                  />
                </div>
                <StudioSelect
                  aria-label="Sort stored media files"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as SortBy)}
                  wrapperClassName="w-36"
                  className="h-8 text-xs"
                >
                  <option value="newest">Newest first</option>
                  <option value="largest">Largest first</option>
                  <option value="oldest">Oldest first</option>
                  <option value="name">Name (A–Z)</option>
                </StudioSelect>
              </div>
            </div>

            {/* Bulk Selection Bar */}
            {filteredItems.length > 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-2 border border-border/60 bg-background/60 px-3 py-2 text-xs">
                <div className="flex items-center gap-2.5">
                  <Checkbox
                    checked={allVisibleSelected}
                    onCheckedChange={() => toggleSelectAllVisible()}
                    aria-label="Select all visible media files"
                  />
                  <span className="text-muted-foreground">
                    {selectedItems.length > 0 ? (
                      <>
                        <strong className="text-foreground">{selectedItems.length}</strong> selected
                        ({formatBytes(selectedBytes)})
                      </>
                    ) : (
                      <>
                        Showing <strong className="text-foreground">{filteredItems.length}</strong>{" "}
                        of {items.length} file{items.length === 1 ? "" : "s"}
                      </>
                    )}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {orphanedCount > 0 && selectedItems.length === 0 ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={selectAllUnused}
                    >
                      Select {orphanedCount} unused
                    </Button>
                  ) : null}
                  {selectedItems.length > 0 ? (
                    <>
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        onClick={() => setSelectedKeys(new Set())}
                      >
                        Clear
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="destructive"
                        disabled={isDeleting}
                        onClick={() => setPendingDeleteItems(selectedItems)}
                      >
                        <IconTrash className="size-3.5" />
                        <span>Delete Selected ({selectedItems.length})</span>
                      </Button>
                    </>
                  ) : null}
                </div>
              </div>
            ) : null}

            {/* File List */}
            {isLoadingFiles ? (
              <div className="flex items-center justify-center gap-2 border border-border/60 bg-background/45 py-10 text-xs text-muted-foreground">
                <IconLoader2 className="size-4 animate-spin text-violet-300" />
                <span>Scanning stored media files...</span>
              </div>
            ) : loadError ? (
              <div className="flex flex-wrap items-center justify-between gap-2 border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
                <span>{loadError}</span>
                <Button type="button" size="xs" variant="outline" onClick={() => void loadInventory()}>
                  Retry
                </Button>
              </div>
            ) : filteredItems.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 border border-border/60 bg-background/45 py-8 text-center text-xs text-muted-foreground">
                <p>
                  {items.length === 0
                    ? "No media files stored yet."
                    : "No stored files match the current filter."}
                </p>
                {hasActiveFilters ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      setNamespaceFilter("all");
                      setUsageFilter("all");
                      setSearchQuery("");
                    }}
                  >
                    Reset Filters
                  </Button>
                ) : null}
              </div>
            ) : (
              <div className="max-h-[460px] divide-y divide-border/55 overflow-y-auto border border-border/65 bg-background/55">
                {filteredItems.map((item) => {
                  const isChecked = selectedKeys.has(item.key);
                  return (
                    <div
                      key={item.key}
                      className={cn(
                        "flex flex-col gap-2.5 p-3 text-xs transition-colors sm:flex-row sm:items-center sm:justify-between",
                        isChecked ? "bg-violet-500/10" : "hover:bg-background/80",
                      )}
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        <Checkbox
                          checked={isChecked}
                          onCheckedChange={() => toggleSelectKey(item.key)}
                          aria-label={`Select ${item.displayName}`}
                        />

                        {/* Media Thumbnail / Preview Trigger */}
                        <button
                          type="button"
                          onClick={() => setPreviewItem(item)}
                          aria-label={`Preview ${item.displayName}`}
                          title="Click to preview"
                          className="group relative flex size-12 shrink-0 cursor-pointer items-center justify-center overflow-hidden border border-border/75 bg-card/80 transition-colors hover:border-violet-400/75"
                        >
                          {item.thumbnailUrl ? (
                            <>
                              <img
                                src={item.thumbnailUrl}
                                alt={item.displayName}
                                loading="lazy"
                                className="size-full object-cover"
                              />
                              {item.mediaKind === "video" ? (
                                <span className="absolute inset-0 flex items-center justify-center bg-black/35 text-white transition-colors group-hover:bg-black/50">
                                  <IconPlayerPlay className="size-4" />
                                </span>
                              ) : null}
                            </>
                          ) : item.mediaKind === "video" ? (
                            <IconVideo className="size-5 text-violet-300" />
                          ) : item.mediaKind === "audio" ? (
                            <IconMusic className="size-5 text-sky-300" />
                          ) : item.mediaKind === "image" ? (
                            <IconPhoto className="size-5 text-emerald-300" />
                          ) : (
                            <IconFile className="size-5 text-muted-foreground" />
                          )}
                        </button>

                        {/* Details */}
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <p
                              className="max-w-full truncate font-semibold text-foreground"
                              title={item.displayName}
                            >
                              {item.displayName}
                            </p>
                            <Badge variant="outline" className="text-[0.68rem]">
                              {NAMESPACE_SHORT_LABELS[item.namespace]}
                            </Badge>
                            {item.isOrphaned ? (
                              <Badge
                                variant="outline"
                                className="border-amber-500/45 bg-amber-500/12 text-[0.68rem] text-amber-200"
                                title="Not linked to any post, track, B-Roll Vault clip, or release story"
                              >
                                Unused
                              </Badge>
                            ) : (
                              <>
                                {item.references.slice(0, 2).map((ref) => (
                                  <Badge
                                    key={`${ref.kind}-${ref.entityId}`}
                                    variant="outline"
                                    className="max-w-[240px] truncate border-violet-400/40 bg-violet-500/12 text-[0.68rem] text-violet-200"
                                    title={`${ref.detail}: ${ref.label}`}
                                  >
                                    {ref.detail}: {ref.label}
                                  </Badge>
                                ))}
                                {item.references.length > 2 ? (
                                  <Badge variant="outline" className="text-[0.68rem]">
                                    +{item.references.length - 2} more
                                  </Badge>
                                ) : null}
                              </>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[0.72rem] text-muted-foreground">
                            <span className="font-medium text-foreground/90">
                              {formatBytes(item.sizeBytes)}
                            </span>
                            <span>•</span>
                            <span
                              title={formatStudioDateTime(item.lastModifiedAt, timeZone)}
                              suppressHydrationWarning
                            >
                              {formatRelativeTime(item.lastModifiedAt) || "Recently"}
                            </span>
                            <span>•</span>
                            <code className="max-w-[260px] truncate font-mono text-[0.68rem] text-muted-foreground/85">
                              {item.key}
                            </code>
                          </div>
                        </div>
                      </div>

                      {/* Row Actions */}
                      <div className="flex shrink-0 items-center justify-end gap-1">
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          onClick={() => setPreviewItem(item)}
                        >
                          <IconEye className="size-3.5" />
                          <span>Inspect</span>
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          aria-label={`Delete ${item.displayName}`}
                          className="text-rose-300 hover:bg-rose-500/15 hover:text-rose-200"
                          onClick={() => setPendingDeleteItems([item])}
                        >
                          <IconTrash className="size-3.5" />
                          <span>Delete</span>
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Media Preview / Inspect Dialog */}
      <Dialog
        open={Boolean(previewItem)}
        onOpenChange={(open) => {
          if (!open) setPreviewItem(null);
        }}
      >
        <DialogContent className="border border-border/80 bg-popover/98 sm:max-w-xl">
          {previewItem ? (
            <>
              <DialogHeader>
                <DialogTitle className="truncate pr-6 text-base font-bold">
                  {previewItem.displayName}
                </DialogTitle>
                <DialogDescription className="text-xs">
                  {NAMESPACE_SHORT_LABELS[previewItem.namespace]} •{" "}
                  {formatBytes(previewItem.sizeBytes)} • Modified{" "}
                  {formatStudioDateTime(previewItem.lastModifiedAt, timeZone)}
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-3">
                {previewItem.mediaKind === "video" ? (
                  <video
                    key={previewItem.key}
                    src={previewItem.publicUrl}
                    poster={previewItem.thumbnailUrl ?? undefined}
                    controls
                    playsInline
                    className="max-h-[50vh] w-full border border-border/70 bg-black object-contain"
                  />
                ) : previewItem.mediaKind === "audio" ? (
                  <div className="border border-border/70 bg-background/70 p-4">
                    <audio
                      key={previewItem.key}
                      src={previewItem.publicUrl}
                      controls
                      className="w-full"
                    />
                  </div>
                ) : previewItem.mediaKind === "image" ? (
                  <img
                    src={previewItem.publicUrl}
                    alt={previewItem.displayName}
                    className="max-h-[50vh] w-full border border-border/70 bg-black/40 object-contain"
                  />
                ) : (
                  <div className="border border-border/70 bg-background/60 p-4 text-xs text-muted-foreground">
                    Preview is not available for <code>{previewItem.contentType}</code>.
                  </div>
                )}

                <div className="space-y-2 border border-border/65 bg-background/60 p-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-muted-foreground">Storage Key</span>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => {
                        void navigator.clipboard.writeText(previewItem.key);
                        toast.success("Copied storage key");
                      }}
                    >
                      <IconCopy className="size-3.5" />
                      <span>Copy</span>
                    </Button>
                  </div>
                  <code className="block break-all font-mono text-[0.72rem] text-foreground">
                    {previewItem.key}
                  </code>

                  <div className="border-t border-border/50 pt-2">
                    <p className="mb-1 font-semibold text-muted-foreground">Used By</p>
                    {previewItem.isOrphaned ? (
                      <p className="text-amber-200">
                        Unused — not linked to any post, track, B-Roll Vault clip, or story. Safe to
                        delete anytime.
                      </p>
                    ) : (
                      <ul className="space-y-1">
                        {previewItem.references.map((ref) => (
                          <li
                            key={`${ref.kind}-${ref.entityId}`}
                            className="flex flex-wrap items-center gap-1.5 text-foreground"
                          >
                            <Badge variant="outline" className="text-[0.68rem]">
                              {ref.detail}
                            </Badge>
                            <span>{ref.label}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              </div>

              <DialogFooter>
                <Button type="button" size="sm" variant="outline" onClick={() => setPreviewItem(null)}>
                  Close
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  onClick={() => setPendingDeleteItems([previewItem])}
                >
                  <IconTrash className="size-4" />
                  <span>Delete File</span>
                </Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* Individual / Bulk Immediate Delete Confirmation */}
      <ConfirmActionDialog
        open={pendingDeleteItems.length > 0}
        onOpenChange={(open) => {
          if (!open) setPendingDeleteItems([]);
        }}
        title={deleteDialogContent.title}
        description={deleteDialogContent.description}
        confirmLabel={
          pendingDeleteItems.length > 1
            ? `Delete ${pendingDeleteItems.length} Files`
            : "Delete Permanently"
        }
        variant="destructive"
        isPending={isDeleting}
        onConfirm={handleConfirmDelete}
      />

      {/* Scheduled Retention Cleanup Confirmation */}
      <ConfirmActionDialog
        open={confirmCleanupOpen}
        onOpenChange={setConfirmCleanupOpen}
        title="Run media storage cleanup now?"
        description={`Deletes expired raw takes older than ${rawRetentionDays} day(s) and expired final renders older than ${renderedRetentionDays} day(s). B-Roll Vault clips and Demo Masters are exempt and will never be removed.`}
        confirmLabel="Run Cleanup"
        variant="destructive"
        isPending={isRunningCleanup}
        onConfirm={handleRunCleanupNow}
      />
    </>
  );
}
