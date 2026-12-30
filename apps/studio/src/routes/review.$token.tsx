import {
  IconCheck,
  IconClock,
  IconEye,
  IconLoader2,
  IconMessageCircle,
  IconPlayerPause,
  IconPlayerPlay,
  IconPlayerTrackNext,
  IconPlayerTrackPrev,
  IconVolume,
  IconVolumeOff,
  IconX,
} from "@tabler/icons-react";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@lilsbd/ui/components/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@lilsbd/ui/components/empty";
import { Input } from "@lilsbd/ui/components/input";
import { Label } from "@lilsbd/ui/components/label";
import { Textarea } from "@lilsbd/ui/components/textarea";
import { cn } from "@lilsbd/ui/lib/utils";
import {
  SafeZoneOverlay,
  type SafeZonePlatform,
} from "#/containers/socials/review-visual-tools";
import { StudioPageSkeleton, StudioStamp, WorkspaceAvatar } from "#/containers/socials/studio-ui";
import {
  getPublicReviewLinkServerFn,
  submitPublicReviewCommentServerFn,
} from "#/server/socials";

const REVIEWER_NAME_STORAGE_KEY = "studio:reviewer-name:v1";
const FRAME_STEP_SEC = 1 / 30;
const PLAYBACK_RATES = [0.5, 1, 1.5] as const;

export const Route = createFileRoute("/review/$token")({
  pendingComponent: StudioPageSkeleton,
  loader: async ({ params }) => {
    return getPublicReviewLinkServerFn({ data: { token: params.token } });
  },
  component: PublicClientReviewPage,
});

function formatSmpteTimecode(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const frames = Math.floor((safe % 1) * 30);
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}:${String(frames).padStart(2, "0")}`;
}

function formatShortTimecode(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const tenths = Math.floor((safe % 1) * 10);
  return `${mins}:${String(secs).padStart(2, "0")}.${tenths}`;
}

function PublicClientReviewPage() {
  const payload = Route.useLoaderData();
  const { token } = Route.useParams();
  const router = useRouter();
  const idPrefix = useId();
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const [authorName, setAuthorName] = useState("");
  const [body, setBody] = useState("");
  const [pinnedSec, setPinnedSec] = useState<number | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{ authorName?: string; body?: string }>({});
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Frame.io transport state
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentSec, setCurrentSec] = useState(0);
  const [durationSec, setDurationSec] = useState(0);
  const [isMuted, setIsMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState<(typeof PLAYBACK_RATES)[number]>(1);
  const [safeZoneMode, setSafeZoneMode] = useState<SafeZonePlatform>("off");
  const [activeCommentId, setActiveCommentId] = useState<string | null>(null);

  // Load persisted reviewer name
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(REVIEWER_NAME_STORAGE_KEY);
      if (saved) setAuthorName(saved);
    } catch {
      // Ignore storage errors
    }
  }, []);

  const togglePlayPause = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      void v.play().catch(() => {});
    } else {
      v.pause();
    }
  }, []);

  const seekTo = useCallback(
    (nextSec: number, autoPlay = false) => {
      const v = videoRef.current;
      if (!v) return;
      const clamped = Math.max(0, Math.min(durationSec || v.duration || 3600, nextSec));
      v.currentTime = clamped;
      setCurrentSec(clamped);
      if (autoPlay) {
        void v.play().catch(() => {});
      }
    },
    [durationSec],
  );

  const stepFrame = useCallback(
    (deltaFrames: number) => {
      const v = videoRef.current;
      if (!v) return;
      if (!v.paused) v.pause();
      seekTo(v.currentTime + deltaFrames * FRAME_STEP_SEC, false);
    },
    [seekTo],
  );

  // Keyboard shortcuts (Space/K play-pause, J/L skip ±2s, ,/. frame step, M mute)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.code === "Space" || e.key.toLowerCase() === "k") {
        e.preventDefault();
        togglePlayPause();
      } else if (e.key.toLowerCase() === "j") {
        e.preventDefault();
        seekTo((videoRef.current?.currentTime ?? 0) - 2);
      } else if (e.key.toLowerCase() === "l") {
        e.preventDefault();
        seekTo((videoRef.current?.currentTime ?? 0) + 2);
      } else if (e.key === ",") {
        e.preventDefault();
        stepFrame(-1);
      } else if (e.key === ".") {
        e.preventDefault();
        stepFrame(1);
      } else if (e.key.toLowerCase() === "m") {
        e.preventDefault();
        const v = videoRef.current;
        if (v) {
          v.muted = !v.muted;
          setIsMuted(v.muted);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [seekTo, stepFrame, togglePlayPause]);

  const timelinePins = useMemo(() => {
    if (!payload) return [];
    return payload.comments.filter((c) => typeof c.timestampSec === "number");
  }, [payload]);

  if (!payload) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-background px-4 text-foreground">
        <div className="max-w-md space-y-2 rounded-md border border-border bg-card p-8 text-center studio-elevated">
          <p className="text-base font-semibold text-foreground">Review link unavailable</p>
          <p className="text-xs leading-relaxed text-muted-foreground">
            This shareable review link has expired or been revoked by the workspace owner.
          </p>
        </div>
      </main>
    );
  }

  const captureCurrentTimestamp = () => {
    const current = videoRef.current?.currentTime;
    if (typeof current === "number" && Number.isFinite(current)) {
      setPinnedSec(Number(current.toFixed(2)));
    } else {
      setPinnedSec(0);
    }
  };

  // Core Frame.io flow: typing a note while video plays auto-pauses and pins the frame
  const handleBodyChange = (nextVal: string) => {
    if (fieldErrors.body) {
      setFieldErrors((prev) => ({ ...prev, body: undefined }));
    }
    if (body.length === 0 && nextVal.length > 0 && videoRef.current) {
      if (!videoRef.current.paused) {
        videoRef.current.pause();
      }
      if (pinnedSec === null && videoRef.current.currentTime > 0) {
        setPinnedSec(Number(videoRef.current.currentTime.toFixed(2)));
      }
    }
    setBody(nextVal);
  };

  const handleAuthorNameChange = (nextName: string) => {
    if (fieldErrors.authorName) {
      setFieldErrors((prev) => ({ ...prev, authorName: undefined }));
    }
    setAuthorName(nextName);
    try {
      window.localStorage.setItem(REVIEWER_NAME_STORAGE_KEY, nextName);
    } catch {
      // Ignore storage errors
    }
  };

  const handleSubmit = async (decision: "comment" | "approved" | "changes_requested") => {
    const nextErrors: { authorName?: string; body?: string } = {};
    if (!authorName.trim()) {
      nextErrors.authorName = "Enter your name before submitting feedback.";
    }
    if (decision === "comment" && !body.trim()) {
      nextErrors.body = "Write a note before adding a comment.";
    }
    if (decision === "changes_requested" && !body.trim()) {
      nextErrors.body = "Describe the requested changes before submitting.";
    }
    if (nextErrors.authorName || nextErrors.body) {
      setFieldErrors(nextErrors);
      toast.error(nextErrors.authorName || nextErrors.body || "Complete the required fields.");
      return;
    }
    setFieldErrors({});
    setIsSubmitting(true);
    try {
      await submitPublicReviewCommentServerFn({
        data: {
          token,
          authorName: authorName.trim(),
          body: body.trim(),
          timestampSec: pinnedSec,
          decision,
        },
      });
      setBody("");
      setPinnedSec(null);
      await router.invalidate();
      toast.success(
        decision === "approved"
          ? "Post approved — the workspace owner has been notified."
          : decision === "changes_requested"
            ? "Change request sent to the artist."
            : "Timestamped note added.",
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not submit review");
    } finally {
      setIsSubmitting(false);
    }
  };

  const progressPct = durationSec > 0 ? Math.min(100, (currentSec / durationSec) * 100) : 0;

  return (
    <main className="min-h-screen bg-background text-foreground">
      {/* Top Proof-Room Header Bar */}
      <header className="sticky top-0 z-30 border-b border-sidebar-border bg-sidebar/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <WorkspaceAvatar name={payload.workspaceName} size="md" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
                <span className="font-medium text-violet-200">{payload.workspaceName}</span>
                <span>/</span>
                <span className="truncate">{payload.link.label}</span>
              </div>
              <h1 className="truncate text-base font-semibold tracking-tight text-foreground sm:text-lg">
                {payload.post.title}
              </h1>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <StudioStamp
              tone={
                payload.post.reviewStatus === "approved"
                  ? "success"
                  : payload.post.reviewStatus === "failed"
                    ? "danger"
                    : "warning"
              }
              dot
            >
              {payload.post.reviewStatus.replace("_", " ").toUpperCase()}
            </StudioStamp>
            <StudioStamp tone={payload.post.contentMode === "creator_brand" ? "info" : "brand"}>
              {payload.post.contentMode === "creator_brand" ? "CREATOR BRAND" : "MUSIC MODE"}
            </StudioStamp>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
        <div className="grid items-start gap-8 lg:grid-cols-[400px_minmax(0,1fr)]">
          {/* Left Column: Unobstructed 9:16 Proof Stage + SMPTE Timeline Pins */}
          <div className="space-y-3 lg:sticky lg:top-20">
            {/* Safe Zone Selector */}
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="inline-flex items-center gap-1.5 font-medium text-muted-foreground">
                <IconEye className="size-3.5 text-violet-300" />
                <span>Safe Zones</span>
              </span>
              <div className="inline-flex rounded-[4px] border border-border bg-well p-0.5 font-mono text-[11px]">
                {(
                  [
                    { id: "off", label: "Off" },
                    { id: "instagram_reels", label: "IG" },
                    { id: "tiktok", label: "TT" },
                    { id: "youtube_shorts", label: "YT" },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setSafeZoneMode(opt.id)}
                    className={cn(
                      "cursor-pointer rounded-[3px] px-2.5 py-0.5 font-medium transition-colors",
                      safeZoneMode === opt.id
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* 9:16 Video Frame */}
            <div className="relative aspect-[9/16] w-full overflow-hidden rounded-md border border-rule-strong bg-black">
              {payload.post.videoUrl ? (
                <>
                  <video
                    ref={videoRef}
                    src={payload.post.videoUrl}
                    poster={payload.post.thumbnailUrl ?? undefined}
                    playsInline
                    onClick={togglePlayPause}
                    onPlay={() => setIsPlaying(true)}
                    onPause={() => setIsPlaying(false)}
                    onLoadedMetadata={(e) => {
                      setDurationSec(e.currentTarget.duration || 0);
                    }}
                    onTimeUpdate={(e) => {
                      setCurrentSec(e.currentTarget.currentTime);
                    }}
                    className="size-full cursor-pointer object-contain"
                  />
                  {safeZoneMode !== "off" ? (
                    <SafeZoneOverlay
                      mode={safeZoneMode}
                      captionPreview={payload.post.caption}
                      handlePreview={payload.workspaceName}
                    />
                  ) : null}
                </>
              ) : payload.post.thumbnailUrl ? (
                <img
                  src={payload.post.thumbnailUrl}
                  alt={payload.post.title}
                  className="size-full object-cover"
                />
              ) : (
                <div className="flex size-full items-center justify-center text-sm text-muted-foreground">
                  No video attached yet
                </div>
              )}
            </div>

            {/* Frame.io Timeline Scrubber with Clickable Comment Pins & Transport Controls */}
            {payload.post.videoUrl ? (
              <div className="space-y-3 rounded-[4px] border border-border bg-card p-3.5">
                {/* Timeline Track + Comment Pins */}
                <div className="space-y-1.5">
                  <div
                    role="slider"
                    tabIndex={0}
                    aria-label="Video review timeline"
                    aria-valuemin={0}
                    aria-valuemax={Math.round(durationSec)}
                    aria-valuenow={Math.round(currentSec)}
                    aria-valuetext={`${formatSmpteTimecode(currentSec)} of ${formatSmpteTimecode(durationSec)}`}
                    onKeyDown={(e) => {
                      const step = e.shiftKey ? 5 : 1;
                      if (e.key === "ArrowLeft") {
                        e.preventDefault();
                        seekTo(currentSec - step);
                      } else if (e.key === "ArrowRight") {
                        e.preventDefault();
                        seekTo(currentSec + step);
                      } else if (e.key === "Home") {
                        e.preventDefault();
                        seekTo(0);
                      } else if (e.key === "End") {
                        e.preventDefault();
                        seekTo(durationSec);
                      }
                    }}
                    onClick={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      const ratio = Math.max(
                        0,
                        Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)),
                      );
                      seekTo(ratio * durationSec);
                    }}
                    className="relative flex h-6 cursor-pointer items-center focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
                  >
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-well">
                      <div
                        className="h-full rounded-full bg-primary"
                        style={{ width: `${progressPct}%` }}
                      />
                    </div>

                    {/* Timeline Comment Pins */}
                    {durationSec > 0
                      ? timelinePins.map((pin) => {
                          const leftPct = Math.max(
                            2,
                            Math.min(98, ((pin.timestampSec ?? 0) / durationSec) * 100),
                          );
                          const pinColor =
                            pin.decision === "approved"
                              ? "bg-emerald-400 ring-emerald-400/40"
                              : pin.decision === "changes_requested"
                                ? "bg-rose-400 ring-rose-400/40"
                                : "bg-violet-300 ring-violet-400/40";
                          return (
                            <button
                              key={pin.id}
                              type="button"
                              title={`${pin.authorName} @ ${formatShortTimecode(pin.timestampSec ?? 0)}: ${pin.body}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                setActiveCommentId(pin.id);
                                seekTo(pin.timestampSec ?? 0, false);
                              }}
                              style={{ left: `${leftPct}%` }}
                              className={cn(
                                "absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 cursor-pointer rounded-full ring-2 transition-transform hover:scale-125",
                                pinColor,
                                activeCommentId === pin.id && "scale-125 ring-4",
                              )}
                            />
                          );
                        })
                      : null}
                  </div>

                  {/* SMPTE Timecode + Shortcuts Hint */}
                  <div className="flex items-center justify-between font-mono text-[11px] text-muted-foreground tabular-nums">
                    <span className="text-foreground">
                      {formatSmpteTimecode(currentSec)} / {formatSmpteTimecode(durationSec)}
                    </span>
                    <span className="font-sans text-[10px]">
                      Space · , / . frame · J / L ±2s
                    </span>
                  </div>
                </div>

                {/* Transport Buttons */}
                <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-border pt-2.5">
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="outline"
                      aria-label="Step back 1 frame"
                      title="Previous frame (,)"
                      onClick={() => stepFrame(-1)}
                    >
                      <IconPlayerTrackPrev className="size-3.5" />
                    </Button>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="default"
                      aria-label={isPlaying ? "Pause video" : "Play video"}
                      onClick={togglePlayPause}
                    >
                      {isPlaying ? (
                        <IconPlayerPause className="size-4" />
                      ) : (
                        <IconPlayerPlay className="size-4" />
                      )}
                    </Button>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="outline"
                      aria-label="Step forward 1 frame"
                      title="Next frame (.)"
                      onClick={() => stepFrame(1)}
                    >
                      <IconPlayerTrackNext className="size-3.5" />
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      className="font-mono text-[11px] tabular-nums"
                      onClick={() => {
                        const idx = PLAYBACK_RATES.indexOf(playbackRate);
                        const next = PLAYBACK_RATES[(idx + 1) % PLAYBACK_RATES.length]!;
                        setPlaybackRate(next);
                        if (videoRef.current) videoRef.current.playbackRate = next;
                      }}
                    >
                      {playbackRate}×
                    </Button>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      aria-label={isMuted ? "Unmute video" : "Mute video"}
                      onClick={() => {
                        const v = videoRef.current;
                        if (v) {
                          v.muted = !v.muted;
                          setIsMuted(v.muted);
                        }
                      }}
                    >
                      {isMuted ? (
                        <IconVolumeOff className="size-3.5 text-muted-foreground" />
                      ) : (
                        <IconVolume className="size-3.5" />
                      )}
                    </Button>
                  </div>

                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={captureCurrentTimestamp}
                  >
                    <IconClock className="size-3.5 text-violet-300" />
                    <span className="font-mono text-[11px] tabular-nums">
                      {pinnedSec !== null
                        ? `Pinned @${formatShortTimecode(pinnedSec)}`
                        : "Pin Frame"}
                    </span>
                  </Button>
                </div>
              </div>
            ) : null}
          </div>

          {/* Right Column: Ruled Proof Sheet (Copy, Feedback Form & Review Thread) */}
          <div className="divide-y divide-border lg:border-l lg:border-border lg:pl-8">
            <section className="space-y-3 pb-6">
              <h2 className="text-sm font-semibold tracking-tight text-foreground">
                Post Copy &amp; Hashtags
              </h2>
              <p className="max-w-[68ch] whitespace-pre-wrap text-sm leading-relaxed text-foreground/90">
                {payload.post.caption || "No caption drafted yet."}
              </p>
              {payload.post.hashtags.length > 0 ? (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {payload.post.hashtags.map((h) => {
                    const tag = h.startsWith("#") ? h : `#${h}`;
                    return (
                      <StudioStamp key={tag} tone="brand">
                        {tag}
                      </StudioStamp>
                    );
                  })}
                </div>
              ) : null}
            </section>

            <section className="space-y-4 py-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold tracking-tight text-foreground">
                    Leave Feedback or Sign Off
                  </h2>
                  <p className="text-xs text-muted-foreground">
                    Start typing while watching to auto-pause and pin the exact frame.
                  </p>
                </div>
                {pinnedSec !== null ? (
                  <button
                    type="button"
                    onClick={() => setPinnedSec(null)}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-[3px] border border-primary/45 bg-primary/16 px-2 py-0.5 font-mono text-xs font-medium text-violet-200 tabular-nums hover:bg-primary/24"
                  >
                    @{formatShortTimecode(pinnedSec)}
                    <IconX className="size-3" />
                  </button>
                ) : null}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor={`${idPrefix}-author`} className="text-xs text-muted-foreground">
                  Your Name
                </Label>
                <Input
                  id={`${idPrefix}-author`}
                  value={authorName}
                  onChange={(e) => handleAuthorNameChange(e.target.value)}
                  placeholder="e.g. Alex — Label A&R"
                  aria-invalid={fieldErrors.authorName ? true : undefined}
                  aria-describedby={
                    fieldErrors.authorName ? `${idPrefix}-author-error` : undefined
                  }
                  className="rounded-[4px] bg-well"
                />
                {fieldErrors.authorName ? (
                  <p id={`${idPrefix}-author-error`} role="alert" className="text-xs text-rose-300">
                    {fieldErrors.authorName}
                  </p>
                ) : null}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor={`${idPrefix}-body`} className="text-xs text-muted-foreground">
                  Frame-Accurate Note
                </Label>
                <Textarea
                  id={`${idPrefix}-body`}
                  rows={3}
                  value={body}
                  onChange={(e) => handleBodyChange(e.target.value)}
                  placeholder="e.g. 'Hit the zoom harder right on the drop' or 'Caption looks clean!'"
                  aria-invalid={fieldErrors.body ? true : undefined}
                  aria-describedby={fieldErrors.body ? `${idPrefix}-body-error` : undefined}
                  className="rounded-[4px] bg-well"
                />
                {fieldErrors.body ? (
                  <p id={`${idPrefix}-body-error`} role="alert" className="text-xs text-rose-300">
                    {fieldErrors.body}
                  </p>
                ) : null}
              </div>

              <div className="flex flex-wrap gap-2 pt-1">
                <Button
                  type="button"
                  variant="outline"
                  disabled={isSubmitting}
                  onClick={() => void handleSubmit("comment")}
                >
                  {isSubmitting ? (
                    <IconLoader2 className="size-4 animate-spin" />
                  ) : (
                    <IconMessageCircle className="size-4" />
                  )}
                  <span>Add Note</span>
                </Button>
                {payload.link.allowApproval ? (
                  <>
                    <Button
                      type="button"
                      disabled={isSubmitting}
                      onClick={() => void handleSubmit("approved")}
                    >
                      <IconCheck className="size-4" />
                      <span>Approve for Publish</span>
                    </Button>
                    <Button
                      type="button"
                      variant="destructive"
                      disabled={isSubmitting}
                      onClick={() => void handleSubmit("changes_requested")}
                    >
                      Request Changes
                    </Button>
                  </>
                ) : null}
              </div>
            </section>

            <section className="space-y-3 pt-6">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold tracking-tight text-foreground">
                  Review Thread ({payload.comments.length})
                </h2>
                {timelinePins.length > 0 ? (
                  <span className="font-mono text-xs text-muted-foreground tabular-nums">
                    {timelinePins.length} timeline pin{timelinePins.length === 1 ? "" : "s"}
                  </span>
                ) : null}
              </div>

              {payload.comments.length === 0 ? (
                <Empty className="rounded-[4px] border border-dashed border-border bg-well/60 py-7">
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <IconMessageCircle />
                    </EmptyMedia>
                    <EmptyTitle>No notes yet</EmptyTitle>
                    <EmptyDescription>
                      Play the cut and start typing a note to auto-pin your feedback to the exact frame.
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : (
                <div className="divide-y divide-border border-y border-border">
                  {payload.comments.map((c) => (
                    <div
                      key={c.id}
                      className={cn(
                        "py-3.5 text-sm transition-colors",
                        activeCommentId === c.id && "bg-primary/10 px-3",
                      )}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-foreground">
                          {c.authorName}
                        </span>
                        <div className="flex items-center gap-1.5">
                          {typeof c.timestampSec === "number" ? (
                            <button
                              type="button"
                              onClick={() => {
                                setActiveCommentId(c.id);
                                seekTo(c.timestampSec!, true);
                              }}
                              className="cursor-pointer rounded-[3px] border border-primary/40 bg-primary/14 px-2 py-0.5 font-mono text-[11px] text-violet-200 tabular-nums transition-colors hover:bg-primary/24"
                            >
                              @{formatShortTimecode(c.timestampSec)}
                            </button>
                          ) : null}
                          {c.decision === "approved" ? (
                            <StudioStamp tone="success">APPROVED</StudioStamp>
                          ) : null}
                          {c.decision === "changes_requested" ? (
                            <StudioStamp tone="danger">CHANGES REQUESTED</StudioStamp>
                          ) : null}
                        </div>
                      </div>
                      {c.body ? (
                        <p className="mt-1.5 text-xs leading-relaxed text-foreground/90">
                          {c.body}
                        </p>
                      ) : null}
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        </div>
      </div>
    </main>
  );
}
