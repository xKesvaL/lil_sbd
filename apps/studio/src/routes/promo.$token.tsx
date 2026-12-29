import {
  IconCheck,
  IconClock,
  IconCopy,
  IconDisc,
  IconDownload,
  IconLoader2,
  IconMusic,
  IconPhoto,
  IconPlayerPause,
  IconPlayerPlay,
  IconStarFilled,
  IconVideo,
} from "@tabler/icons-react";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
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
import { Switch } from "@lilsbd/ui/components/switch";
import { Textarea } from "@lilsbd/ui/components/textarea";
import {
  formatDurationSec,
  formatStudioDateShort,
  formatStudioMonthDay,
} from "#/containers/socials/social-constants";
import { StudioPageSkeleton, StudioStamp, WorkspaceAvatar } from "#/containers/socials/studio-ui";
import type { PromoKitDownloadBundle } from "#/server/promo-kits.server";
import {
  getPublicPromoKitServerFn,
  submitPublicPromoKitFeedbackServerFn,
} from "#/server/socials";

export const Route = createFileRoute("/promo/$token")({
  pendingComponent: StudioPageSkeleton,
  loader: async ({ params }) => {
    return getPublicPromoKitServerFn({ data: { token: params.token } });
  },
  component: PublicPromoKitPage,
});

const formatCue = (sec: number) => formatDurationSec(sec);

function PublicPromoKitPage() {
  const payload = Route.useLoaderData();
  const { token } = Route.useParams();
  const idPrefix = useId();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  const [recipientName, setRecipientName] = useState("");
  const [recipientEmail, setRecipientEmail] = useState("");
  const [affiliation, setAffiliation] = useState("");
  const [rating, setRating] = useState(5);
  const [willSupport, setWillSupport] = useState(true);
  const [favoriteDropLabel, setFavoriteDropLabel] = useState<string>("");
  const [comment, setComment] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [unlockedDownloads, setUnlockedDownloads] = useState<PromoKitDownloadBundle | null>(
    payload?.downloads ?? null,
  );
  const [feedbackSubmitted, setFeedbackSubmitted] = useState(false);

  useEffect(() => {
    setUnlockedDownloads(payload?.downloads ?? null);
    setFeedbackSubmitted(false);
    setIsPlaying(false);
  }, [token, payload?.downloads]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  if (!payload) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-background p-6">
        <div className="w-full max-w-md rounded-md border border-border bg-card p-6">
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <IconDisc className="size-5 text-violet-300" />
              </EmptyMedia>
              <EmptyTitle>Promo Kit Unavailable</EmptyTitle>
              <EmptyDescription>
                This promo link has expired or been revoked by the artist. Reach out to request a
                fresh link.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </div>
      </main>
    );
  }

  const { kit, workspaceName, artistGenre, track } = payload;

  const handleTogglePlay = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) {
      void audio.play().catch(() => {});
    } else {
      audio.pause();
    }
  };

  const handleSeekDrop = (sec: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = Math.max(0, sec);
    void audio.play().catch(() => {});
  };

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopiedLink(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedLink(false), 1800);
      toast.success("Promo Kit link copied.");
    } catch {
      // ignore
    }
  };

  const handleSubmitFeedback = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!recipientName.trim() || !recipientEmail.includes("@")) {
      toast.error("Enter your name and email address first.");
      return;
    }
    setIsSubmitting(true);
    try {
      const res = await submitPublicPromoKitFeedbackServerFn({
        data: {
          token,
          recipientName: recipientName.trim(),
          recipientEmail: recipientEmail.trim(),
          affiliation: affiliation.trim(),
          rating,
          willSupport,
          favoriteDropLabel: favoriteDropLabel || null,
          comment: comment.trim(),
        },
      });
      setUnlockedDownloads(res.downloads);
      setFeedbackSubmitted(true);
      toast.success("Feedback sent — promo downloads unlocked!");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not submit feedback");
    } finally {
      setIsSubmitting(false);
    }
  };

  const releaseDateStr = formatStudioDateShort(track.releaseDateIso, "UTC");

  return (
    <div className="min-h-screen bg-background text-foreground">
      {/* Top Aubergine Bar */}
      <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-3 border-b border-border bg-sidebar px-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-2.5">
          <WorkspaceAvatar name={workspaceName} size="sm" />
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-foreground">{workspaceName}</p>
            <p className="truncate text-[11px] text-muted-foreground">{kit.title}</p>
          </div>
          <StudioStamp tone="brand" className="hidden sm:inline-flex">
            DJ / PRESS PROMO
          </StudioStamp>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {kit.expiresAt ? (
            <StudioStamp tone="neutral" className="hidden md:inline-flex">
              <IconClock className="size-3" />
              <span>Expires {formatStudioMonthDay(kit.expiresAt, "UTC")}</span>
            </StudioStamp>
          ) : null}
          <Button type="button" size="xs" variant="outline" onClick={() => void handleCopyUrl()}>
            {copiedLink ? (
              <IconCheck className="size-3.5 text-emerald-400" />
            ) : (
              <IconCopy className="size-3.5" />
            )}
            <span>{copiedLink ? "Copied" : "Copy Link"}</span>
          </Button>
        </div>
      </header>

      <main className="mx-auto grid max-w-5xl gap-6 px-4 py-6 lg:grid-cols-[400px_minmax(0,1fr)] lg:px-6">
        {/* Left Proof Column: Artwork, Audio Player, Drop Cues & Specs */}
        <section className="space-y-4">
          <div className="overflow-hidden rounded-md border border-border bg-well">
            {track.artworkUrl ? (
              <img
                src={track.artworkUrl}
                alt={track.title}
                className="aspect-square w-full object-cover"
              />
            ) : (
              <div className="flex aspect-square w-full items-center justify-center bg-well">
                <IconMusic className="size-12 text-violet-300/60" />
              </div>
            )}

            <div className="space-y-3 border-t border-border bg-card p-4">
              <div>
                <h1 className="text-lg font-semibold tracking-tight text-foreground">
                  {track.title}
                </h1>
                <p className="text-xs text-muted-foreground">{track.artists.join(" & ")}</p>
              </div>

              {track.streamAudioUrl ? (
                <div className="space-y-2.5">
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      onClick={handleTogglePlay}
                      className="shrink-0"
                    >
                      {isPlaying ? (
                        <IconPlayerPause className="size-4" />
                      ) : (
                        <IconPlayerPlay className="size-4" />
                      )}
                      <span>{isPlaying ? "Pause" : "Listen"}</span>
                    </Button>
                    <audio
                      ref={audioRef}
                      src={track.streamAudioUrl}
                      controls
                      onPlay={() => setIsPlaying(true)}
                      onPause={() => setIsPlaying(false)}
                      onEnded={() => setIsPlaying(false)}
                      className="h-9 w-full"
                    />
                  </div>

                  {track.drops.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {track.drops.map((d, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => handleSeekDrop(d.startSec)}
                          className="cursor-pointer rounded-[3px] border border-border bg-well px-2 py-1 font-mono text-[11px] text-muted-foreground transition-colors hover:border-primary hover:text-foreground tabular-nums"
                        >
                          {d.label} · {formatCue(d.startSec)}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {/* Spec Ledger */}
              <div className="grid grid-cols-2 divide-x divide-y divide-border border-t border-border pt-2 text-xs">
                <div className="py-1.5 pr-2">
                  <span className="block text-[10px] text-muted-foreground">BPM</span>
                  <span className="font-mono font-medium tabular-nums">
                    {track.bpm ?? "—"}
                  </span>
                </div>
                <div className="py-1.5 pl-3">
                  <span className="block text-[10px] text-muted-foreground">Key</span>
                  <span className="font-mono font-medium">{track.keySignature || "—"}</span>
                </div>
                <div className="py-1.5 pr-2">
                  <span className="block text-[10px] text-muted-foreground">Genre</span>
                  <span className="font-medium">{artistGenre}</span>
                </div>
                <div className="py-1.5 pl-3">
                  <span className="block text-[10px] text-muted-foreground">Release Date</span>
                  <span className="font-mono font-medium tabular-nums">{releaseDateStr}</span>
                </div>
              </div>

              {kit.pressNote ? (
                <div className="border-t border-border pt-3">
                  <p className="text-[11px] font-medium text-muted-foreground">Press / DJ Notes</p>
                  <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-foreground">
                    {kit.pressNote}
                  </p>
                </div>
              ) : null}
            </div>
          </div>
        </section>

        {/* Right Column: Downloads & DJ Support Feedback Sheet */}
        <section className="space-y-5">
          {unlockedDownloads ? (
            <div className="rounded-md border border-emerald-500/35 bg-card p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-foreground">Promo Pack Downloads</h2>
                  <p className="text-xs text-muted-foreground">
                    Signed private download links active for 6 hours.
                  </p>
                </div>
                <StudioStamp tone="success">Unlocked</StudioStamp>
              </div>

              <div className="divide-y divide-border rounded-[4px] border border-border bg-well">
                {unlockedDownloads.masterAudioUrl ? (
                  <div className="flex items-center justify-between gap-3 p-3">
                    <div className="flex items-center gap-2.5 text-xs">
                      <IconMusic className="size-4 text-violet-300" />
                      <div>
                        <p className="font-semibold text-foreground">Master Audio (DJ Ready)</p>
                        <p className="text-[11px] text-muted-foreground">
                          {track.title} · {track.bpm ? `${track.bpm} BPM` : "Full Master"}
                        </p>
                      </div>
                    </div>
                    <Button
                      size="xs"
                      nativeButton={false}
                      render={
                        <a
                          href={unlockedDownloads.masterAudioUrl}
                          download
                          target="_blank"
                          rel="noreferrer"
                        />
                      }
                    >
                      <IconDownload className="size-3.5" />
                      <span>Download Audio</span>
                    </Button>
                  </div>
                ) : null}

                {unlockedDownloads.artworkUrl ? (
                  <div className="flex items-center justify-between gap-3 p-3">
                    <div className="flex items-center gap-2.5 text-xs">
                      <IconPhoto className="size-4 text-violet-300" />
                      <div>
                        <p className="font-semibold text-foreground">High-Res Cover Artwork</p>
                        <p className="text-[11px] text-muted-foreground">Press &amp; playlist cover</p>
                      </div>
                    </div>
                    <Button
                      size="xs"
                      variant="outline"
                      nativeButton={false}
                      render={
                        <a
                          href={unlockedDownloads.artworkUrl}
                          download
                          target="_blank"
                          rel="noreferrer"
                        />
                      }
                    >
                      <IconDownload className="size-3.5" />
                      <span>Artwork</span>
                    </Button>
                  </div>
                ) : null}

                {unlockedDownloads.teaserVideos.map((vid) => (
                  <div key={vid.postId} className="flex items-center justify-between gap-3 p-3">
                    <div className="flex min-w-0 items-center gap-2.5 text-xs">
                      <IconVideo className="size-4 shrink-0 text-violet-300" />
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-foreground">{vid.title}</p>
                        <p className="text-[11px] text-muted-foreground">9:16 Promo Teaser Clip</p>
                      </div>
                    </div>
                    <Button
                      size="xs"
                      variant="outline"
                      nativeButton={false}
                      render={
                        <a href={vid.videoUrl} download target="_blank" rel="noreferrer" />
                      }
                    >
                      <IconDownload className="size-3.5" />
                      <span>MP4</span>
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {!feedbackSubmitted ? (
            <form
              onSubmit={(e) => void handleSubmitFeedback(e)}
              className="space-y-4 rounded-md border border-border bg-card p-5"
            >
              <div>
                <h2 className="text-sm font-semibold text-foreground">
                  {kit.requireFeedbackForDownload
                    ? "Leave Quick DJ / Curator Feedback to Unlock Downloads"
                    : "Leave Optional Support Feedback"}
                </h2>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Takes 15 seconds — goes directly to {workspaceName}&apos;s support log.
                </p>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor={`${idPrefix}-name`} className="text-xs">
                    Your Name / DJ Alias
                  </Label>
                  <Input
                    id={`${idPrefix}-name`}
                    required
                    placeholder="e.g. DJ Apex"
                    value={recipientName}
                    onChange={(e) => setRecipientName(e.target.value)}
                    className="bg-well text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor={`${idPrefix}-email`} className="text-xs">
                    Email
                  </Label>
                  <Input
                    id={`${idPrefix}-email`}
                    type="email"
                    required
                    placeholder="dj@example.com"
                    value={recipientEmail}
                    onChange={(e) => setRecipientEmail(e.target.value)}
                    className="bg-well text-xs"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <Label htmlFor={`${idPrefix}-aff`} className="text-xs">
                  Affiliation / Radio / Playlist / Label (optional)
                </Label>
                <Input
                  id={`${idPrefix}-aff`}
                  placeholder="e.g. Hardcore Radio / Festival Resident"
                  value={affiliation}
                  onChange={(e) => setAffiliation(e.target.value)}
                  className="bg-well text-xs"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 border-y border-border py-3">
                <div className="space-y-1">
                  <span className="block text-xs font-medium text-foreground">Rating</span>
                  <div className="flex items-center gap-1" role="radiogroup" aria-label="Track rating">
                    {[1, 2, 3, 4, 5].map((star) => (
                      <button
                        key={star}
                        type="button"
                        aria-label={`Rate ${star} out of 5`}
                        aria-pressed={rating === star}
                        onClick={() => setRating(star)}
                        className="cursor-pointer rounded-[3px] p-1 transition-colors hover:bg-well"
                      >
                        <IconStarFilled
                          className={`size-5 ${star <= rating ? "text-amber-400" : "text-muted-foreground/30"}`}
                        />
                      </button>
                    ))}
                  </div>
                </div>

                <label
                  htmlFor={`${idPrefix}-support`}
                  className="flex cursor-pointer items-center gap-2 text-xs font-medium text-foreground"
                >
                  <Switch
                    id={`${idPrefix}-support`}
                    checked={willSupport}
                    onCheckedChange={setWillSupport}
                  />
                  <span>Will spin / support</span>
                </label>
              </div>

              {track.drops.length > 0 ? (
                <div className="space-y-1">
                  <span className="block text-xs font-medium text-muted-foreground">
                    Favorite Section (optional)
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {track.drops.map((d, idx) => {
                      const active = favoriteDropLabel === d.label;
                      return (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => setFavoriteDropLabel(active ? "" : d.label)}
                          className={`cursor-pointer rounded-[3px] border px-2 py-1 font-mono text-[11px] transition-colors ${
                            active
                              ? "border-primary bg-primary/20 text-foreground"
                              : "border-border bg-well text-muted-foreground hover:text-foreground"
                          }`}
                        >
                          {d.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              <div className="space-y-1">
                <Label htmlFor={`${idPrefix}-comment`} className="text-xs">
                  Reaction / Support Note
                </Label>
                <Textarea
                  id={`${idPrefix}-comment`}
                  rows={3}
                  placeholder="Quick feedback, where you'll play it, or mix notes..."
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  className="bg-well text-xs"
                />
              </div>

              <Button type="submit" disabled={isSubmitting} className="w-full sm:w-auto">
                {isSubmitting ? <IconLoader2 className="size-3.5 animate-spin" /> : null}
                <span>
                  {kit.requireFeedbackForDownload
                    ? "Submit Feedback & Unlock Downloads"
                    : "Send Feedback"}
                </span>
              </Button>
            </form>
          ) : (
            <div className="rounded-md border border-border bg-card p-4 text-xs text-muted-foreground">
              Thanks for supporting {workspaceName}! Your feedback has been logged.
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
