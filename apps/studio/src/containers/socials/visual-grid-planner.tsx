import {
  IconBrandInstagram,
  IconCalendarClock,
  IconEdit,
  IconEye,
  IconEyeOff,
  IconGridDots,
  IconGripVertical,
  IconMovie,
  IconShare,
  IconVideo,
} from "@tabler/icons-react";
import { useMemo, useState } from "react";
import { Badge } from "@lilsbd/ui/components/badge";
import { Button } from "@lilsbd/ui/components/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@lilsbd/ui/components/empty";
import type { SocialPostRecord } from "@lilsbd/db/schema";
import { cn } from "@lilsbd/ui/lib/utils";
import { formatStudioDateTime } from "./social-constants";
import { WorkspaceAvatar } from "./studio-ui";

interface VisualGridPlannerProps {
  queuedPosts: SocialPostRecord[];
  publishedPosts: SocialPostRecord[];
  studioTz: string;
  artistName?: string;
  accountHandle?: string;
  bio?: string;
  onSwapScheduledSlots: (sourcePostId: string, targetPostId: string) => Promise<void>;
  onQuickEdit: (post: SocialPostRecord) => void;
  onShareReviewLink: (post: SocialPostRecord) => Promise<void>;
}

function isInstagramFeedPost(post: SocialPostRecord): boolean {
  const platforms = post.platforms ?? [];
  return platforms.includes("instagram_reels");
}

/**
 * Later / Planoly-grade Phone-Frame Instagram Visual Grid Planner.
 * Filters strictly to Instagram Feed/Reels posts, renders a realistic 390px phone bezel
 * with hairline gap-0.5 mosaic, Clean Preview toggle, drag-and-drop slot swapping, and
 * a synchronized Side Inspector.
 */
export function VisualGridPlanner({
  queuedPosts,
  publishedPosts,
  studioTz,
  artistName = "Artist Studio",
  accountHandle,
  bio,
  onSwapScheduledSlots,
  onQuickEdit,
  onShareReviewLink,
}: VisualGridPlannerProps) {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const [cleanPreview, setCleanPreview] = useState(false);
  const [feedMode, setFeedMode] = useState<"grid" | "reels">("grid");
  const [selectedPostId, setSelectedPostId] = useState<string | null>(null);

  const igQueued = useMemo(() => queuedPosts.filter(isInstagramFeedPost), [queuedPosts]);
  const igPublished = useMemo(() => publishedPosts.filter(isInstagramFeedPost), [publishedPosts]);
  const hiddenNonIgCount =
    queuedPosts.length - igQueued.length + (publishedPosts.length - igPublished.length);

  // On IG profile grids, newest post appears top-left. Upcoming posts appear above published ones
  // in reverse scheduled order (furthest upcoming = top-left once all publish).
  const gridItems = useMemo(
    () => [
      ...[...igQueued].reverse().map((post) => ({ post, kind: "queued" as const })),
      ...igPublished.slice(0, 15).map((post) => ({ post, kind: "published" as const })),
    ],
    [igQueued, igPublished],
  );

  const selectedEntry = useMemo(() => {
    if (selectedPostId) {
      const found = gridItems.find((item) => item.post.id === selectedPostId);
      if (found) return found;
    }
    return gridItems[0] ?? null;
  }, [gridItems, selectedPostId]);

  const displayHandle = accountHandle
    ? accountHandle.startsWith("@")
      ? accountHandle
      : `@${accountHandle}`
    : `@${artistName.toLowerCase().replace(/[^a-z0-9_]+/g, "") || "studio"}`;

  if (gridItems.length === 0) {
    return (
      <Empty className="rounded-md border border-dashed border-border bg-well/60 py-12">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <IconBrandInstagram />
          </EmptyMedia>
          <EmptyTitle>No Instagram Feed or Reels posts yet</EmptyTitle>
          <EmptyDescription>
            Approve or publish posts targeting Instagram Reels to preview your 3-column visual feed
            grid here.
            {hiddenNonIgCount > 0
              ? ` (${hiddenNonIgCount} TikTok/YouTube/Story-only post${hiddenNonIgCount === 1 ? "" : "s"} hidden from IG grid.)`
              : ""}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <div className="space-y-4">
      {/* Top Controls Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <div className="flex flex-wrap items-center gap-2">
          <p>
            Drag any <strong className="text-violet-200">Queued</strong> tile onto another queued
            tile to swap scheduled slots.
          </p>
          {hiddenNonIgCount > 0 ? (
            <Badge variant="outline" className="text-[0.6875rem] text-muted-foreground">
              {hiddenNonIgCount} non-IG hidden
            </Badge>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline" className="border-primary/40 bg-primary/10 text-violet-200">
            {igQueued.length} Queued
          </Badge>
          <Badge variant="outline" className="border-emerald-500/35 bg-emerald-500/10 text-emerald-300">
            {igPublished.length} Live
          </Badge>
          <Button
            type="button"
            size="xs"
            variant={cleanPreview ? "default" : "outline"}
            onClick={() => setCleanPreview((v) => !v)}
          >
            {cleanPreview ? <IconEyeOff className="size-3.5" /> : <IconEye className="size-3.5" />}
            <span>{cleanPreview ? "Clean Preview On" : "Clean Preview"}</span>
          </Button>
        </div>
      </div>

      {/* Phone Preview + Side Inspector */}
      <div className="grid items-start gap-6 lg:grid-cols-[400px_minmax(0,1fr)]">
        {/* Realistic Instagram Phone Frame */}
        <div className="mx-auto w-full max-w-[400px] overflow-hidden rounded-[28px] border border-white/12 bg-[#0c0b10] shadow-2xl shadow-black/60">
          {/* Status bar & Handle header */}
          <div className="flex items-center justify-between border-b border-white/8 px-5 py-3">
            <span className="font-mono text-[0.6875rem] font-semibold text-white/75">9:41</span>
            <span className="truncate text-xs font-semibold text-white">{displayHandle}</span>
            <IconBrandInstagram className="size-4 text-white/75" />
          </div>

          {/* Profile Header */}
          <div className="space-y-3 px-4 py-3.5">
            <div className="flex items-center gap-4">
              <WorkspaceAvatar name={artistName} size="lg" className="size-14 rounded-full text-sm" />
              <div className="grid flex-1 grid-cols-3 text-center">
                <div>
                  <p className="font-mono text-sm font-bold text-white">{gridItems.length}</p>
                  <p className="text-[0.6875rem] text-white/60">Posts</p>
                </div>
                <div>
                  <p className="font-mono text-sm font-bold text-white">{igQueued.length}</p>
                  <p className="text-[0.6875rem] text-violet-300">Queued</p>
                </div>
                <div>
                  <p className="font-mono text-sm font-bold text-white">{igPublished.length}</p>
                  <p className="text-[0.6875rem] text-emerald-300">Live</p>
                </div>
              </div>
            </div>
            <div className="space-y-0.5 text-xs">
              <p className="font-semibold text-white">{artistName}</p>
              {bio ? (
                <p className="line-clamp-2 text-[0.7rem] text-white/65">{bio}</p>
              ) : (
                <p className="text-[0.7rem] text-white/50">Visual Feed &amp; Reels Preview</p>
              )}
            </div>
          </div>

          {/* Grid | Reels Tabs */}
          <div className="grid grid-cols-2 border-y border-white/10">
            <button
              type="button"
              onClick={() => setFeedMode("grid")}
              className={cn(
                "flex cursor-pointer items-center justify-center gap-1.5 py-2.5 text-xs font-medium transition-colors",
                feedMode === "grid"
                  ? "border-b-2 border-white text-white"
                  : "text-white/45 hover:text-white/80",
              )}
            >
              <IconGridDots className="size-4" />
              <span>Grid</span>
            </button>
            <button
              type="button"
              onClick={() => setFeedMode("reels")}
              className={cn(
                "flex cursor-pointer items-center justify-center gap-1.5 py-2.5 text-xs font-medium transition-colors",
                feedMode === "reels"
                  ? "border-b-2 border-white text-white"
                  : "text-white/45 hover:text-white/80",
              )}
            >
              <IconMovie className="size-4" />
              <span>Reels</span>
            </button>
          </div>

          {/* 3-Column Hairline Mosaic */}
          <div className="grid grid-cols-3 gap-0.5 bg-black">
            {gridItems.map(({ post, kind }) => {
              const isQueued = kind === "queued";
              const isDragging = draggingId === post.id;
              const isOver = dragOverId === post.id && draggingId && draggingId !== post.id;
              const isSelected = selectedEntry?.post.id === post.id;

              return (
                <div
                  key={post.id}
                  draggable={isQueued}
                  onClick={() => setSelectedPostId(post.id)}
                  onDragStart={() => {
                    if (isQueued) setDraggingId(post.id);
                  }}
                  onDragEnd={() => {
                    setDraggingId(null);
                    setDragOverId(null);
                  }}
                  onDragOver={(e) => {
                    if (isQueued && draggingId && draggingId !== post.id) {
                      e.preventDefault();
                      setDragOverId(post.id);
                    }
                  }}
                  onDragLeave={() => {
                    if (dragOverId === post.id) setDragOverId(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (isQueued && draggingId && draggingId !== post.id) {
                      void onSwapScheduledSlots(draggingId, post.id);
                    }
                    setDraggingId(null);
                    setDragOverId(null);
                  }}
                  className={cn(
                    "group relative overflow-hidden bg-zinc-950 transition-all",
                    feedMode === "reels" ? "aspect-[9/16]" : "aspect-[4/5]",
                    isQueued ? "cursor-grab active:cursor-grabbing" : "cursor-pointer",
                    isDragging && "scale-95 opacity-45",
                    isOver && "z-10 ring-2 ring-primary",
                    isSelected && !cleanPreview && "z-10 ring-2 ring-white/85",
                  )}
                >
                  {post.thumbnailUrl ? (
                    <img
                      src={post.thumbnailUrl}
                      alt={post.title}
                      loading="lazy"
                      className="size-full object-cover"
                    />
                  ) : (
                    <div className="flex size-full flex-col items-center justify-center gap-1 bg-card/90 p-2 text-center">
                      <IconVideo className="size-5 text-muted-foreground" />
                      <span className="line-clamp-2 text-[0.65rem] font-medium text-foreground/85">
                        {post.title}
                      </span>
                    </div>
                  )}

                  {/* Minimal Corner Dot (hidden in Clean Preview) */}
                  {!cleanPreview ? (
                    <>
                      <span
                        title={isQueued ? "Queued slot (drag to swap)" : "Published"}
                        className={cn(
                          "pointer-events-none absolute top-1.5 left-1.5 inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[0.6rem] font-semibold shadow-sm backdrop-blur-sm",
                          isQueued
                            ? "bg-primary/90 text-primary-foreground"
                            : "bg-emerald-600/90 text-white",
                        )}
                      >
                        {isQueued ? <IconGripVertical className="size-2.5" /> : null}
                        <span>{isQueued ? "Q" : "Live"}</span>
                      </span>
                      <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 to-transparent px-1.5 pt-4 pb-1 opacity-0 transition-opacity group-hover:opacity-100">
                        <p className="truncate text-[0.65rem] font-medium text-white">
                          {post.title}
                        </p>
                      </div>
                    </>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>

        {/* Synchronized Side Inspector */}
        {selectedEntry ? (
          <aside className="space-y-4 rounded-md border border-border bg-card p-4 sm:p-5 lg:sticky lg:top-20">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <Badge
                    variant="outline"
                    className={cn(
                      "text-[0.6875rem]",
                      selectedEntry.kind === "queued"
                        ? "border-primary/45 bg-primary/15 text-violet-200"
                        : "border-emerald-500/35 bg-emerald-500/12 text-emerald-200",
                    )}
                  >
                    {selectedEntry.kind === "queued" ? "Queued Slot" : "Published"}
                  </Badge>
                  {selectedEntry.post.contentMode === "creator_brand" ? (
                    <Badge variant="outline" className="text-[0.6875rem] text-amber-200">
                      Creator Brand
                    </Badge>
                  ) : null}
                </div>
                <h3 className="mt-2 truncate text-base font-semibold text-foreground">
                  {selectedEntry.post.title}
                </h3>
                <p className="mt-0.5 flex items-center gap-1.5 font-mono text-xs text-muted-foreground">
                  <IconCalendarClock className="size-3.5 text-violet-300" />
                  <span>
                    {formatStudioDateTime(
                      selectedEntry.kind === "queued"
                        ? selectedEntry.post.scheduledFor
                        : selectedEntry.post.postedAt || selectedEntry.post.scheduledFor,
                      studioTz,
                    )}
                  </span>
                </p>
              </div>
            </div>

            {selectedEntry.post.videoUrl ? (
              <div className="overflow-hidden rounded-[4px] border border-rule-strong bg-black">
                <video
                  key={selectedEntry.post.id}
                  src={selectedEntry.post.videoUrl}
                  poster={selectedEntry.post.thumbnailUrl ?? undefined}
                  controls
                  playsInline
                  className="mx-auto max-h-[300px] w-auto object-contain"
                />
              </div>
            ) : selectedEntry.post.thumbnailUrl ? (
              <div className="overflow-hidden rounded-[4px] border border-rule-strong bg-black">
                <img
                  src={selectedEntry.post.thumbnailUrl}
                  alt={selectedEntry.post.title}
                  className="mx-auto max-h-[300px] w-auto object-contain"
                />
              </div>
            ) : null}

            {selectedEntry.post.captionEn ? (
              <div className="space-y-1 rounded-lg border border-border/65 bg-background/55 p-3 text-xs">
                <p className="text-[0.6875rem] font-medium uppercase tracking-wider text-muted-foreground">
                  Caption Preview
                </p>
                <p className="line-clamp-4 whitespace-pre-wrap text-foreground/90">
                  {selectedEntry.post.captionEn}
                </p>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              {selectedEntry.kind === "queued" ? (
                <Button
                  type="button"
                  size="sm"
                  className="flex-1"
                  onClick={() => onQuickEdit(selectedEntry.post)}
                >
                  <IconEdit className="size-3.5" />
                  <span>Inspect &amp; Edit Post</span>
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void onShareReviewLink(selectedEntry.post)}
              >
                <IconShare className="size-3.5" />
                <span>Share Review Link</span>
              </Button>
            </div>
          </aside>
        ) : null}
      </div>
    </div>
  );
}
