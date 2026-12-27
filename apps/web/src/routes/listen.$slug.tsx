import {
  IconArrowLeft,
  IconBellRinging,
  IconCheck,
  IconClock,
  IconCopy,
  IconDownload,
  IconExternalLink,
  IconMusic,
  IconPlayerPause,
  IconPlayerPlay,
} from "@tabler/icons-react";
import { createFileRoute, Link, notFound } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { BorderRotate } from "#/components/animated-gradient-border";
import { Badge } from "@lilsbd/ui/components/badge";
import { Button, buttonVariants } from "@lilsbd/ui/components/button";
import { Card, CardContent } from "@lilsbd/ui/components/card";
import { useAudioStore } from "#/lib/audio-store";
import { trackWebEvent } from "#/lib/posthog";
import { listenProviderOrder, providerConfig } from "@lilsbd/catalog/providers";
import { cn } from "@lilsbd/ui/lib/utils";
import { getSmartLinkTrackServerFn } from "#/server/smart-link";

export const Route = createFileRoute("/listen/$slug")({
  loader: async ({ params }) => {
    const track = await getSmartLinkTrackServerFn({ data: { slug: params.slug } });
    if (!track) {
      throw notFound();
    }
    return { track };
  },
  head: ({ loaderData }) => {
    const track = loaderData?.track;
    if (!track) return {};
    const artistLine = track.artists.join(" & ");
    const title = `${track.title} — ${artistLine} | LIL SBD`;
    const isUpcoming = new Date(track.releaseDateIso).getTime() > Date.now();
    const description = isUpcoming
      ? `${track.title} by ${artistLine} drops ${new Date(track.releaseDateIso).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" })}.`
      : track.isFreeDownload
        ? `Listen & download ${track.title} by ${artistLine} for free (WAV / MP3).`
        : `Stream ${track.title} by ${artistLine} on Spotify, SoundCloud, YouTube Music, and Apple Music.`;

    return {
      meta: [
        { title },
        { name: "description", content: description },
        { property: "og:title", content: title },
        { property: "og:description", content: description },
        { property: "og:image", content: track.artworkUrl },
        { name: "twitter:title", content: title },
        { name: "twitter:description", content: description },
        { name: "twitter:image", content: track.artworkUrl },
      ],
    };
  },
  component: SmartLinkPage,
});

function formatCountdown(remainingMs: number): {
  days: string;
  hours: string;
  mins: string;
  secs: string;
} {
  const totalSec = Math.max(0, Math.floor(remainingMs / 1000));
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  return {
    days: String(days).padStart(2, "0"),
    hours: String(hours).padStart(2, "0"),
    mins: String(mins).padStart(2, "0"),
    secs: String(secs).padStart(2, "0"),
  };
}

function SmartLinkPage() {
  const { track } = Route.useLoaderData();
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [copied, setCopied] = useState(false);

  // Audio preview integrated directly with the global site AudioStore & MiniPlayer
  const currentTrack = useAudioStore((s) => s.currentTrack);
  const globalIsPlaying = useAudioStore((s) => s.isPlaying);
  const setCurrentTrack = useAudioStore((s) => s.setCurrentTrack);
  const togglePlay = useAudioStore((s) => s.togglePlay);

  const isPlayingThisTrack = currentTrack?.id === track.slug && globalIsPlaying;

  const releaseMs = new Date(track.releaseDateIso).getTime();
  const isPreRelease = Number.isFinite(releaseMs) && releaseMs > nowMs;

  useEffect(() => {
    if (!isPreRelease) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [isPreRelease]);

  const handleTogglePreview = () => {
    if (!track.audioPreviewUrl) return;
    if (currentTrack?.id === track.slug) {
      togglePlay();
      return;
    }
    trackWebEvent("web_audio_play", {
      track_id: track.slug,
      track_title: track.title,
      artist: track.artists.join(" & "),
      source: "smart_link",
    });
    setCurrentTrack({
      id: track.slug,
      url: track.audioPreviewUrl,
      title: track.title,
      artist: track.artists.join(" & "),
      artwork: track.artworkUrl,
      album: track.album ?? undefined,
    });
  };

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      trackWebEvent("web_smart_link_copied", { track_slug: track.slug });
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard restrictions
    }
  };

  const providerButtons = listenProviderOrder.flatMap((provider) => {
    const href = track.links[provider];
    if (!href) return [];
    const cfg = providerConfig[provider];
    return [{ provider, href, label: cfg.label(), Icon: cfg.Icon, className: cfg.className }];
  });

  const countdown = formatCountdown(releaseMs - nowMs);
  const formattedReleaseDate = new Date(track.releaseDateIso).toLocaleDateString("en-US", {
    timeZone: "UTC",
    year: "numeric",
    month: "short",
    day: "numeric",
  });

  return (
    <section className="kcontainer section flex min-h-[78vh] flex-col items-center justify-center py-8 sm:py-12">
      <div className="w-full max-w-md space-y-4">
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 transition-colors hover:text-foreground"
          >
            <IconArrowLeft className="size-3.5" />
            <span>lilsbd.com</span>
          </Link>
          <button
            type="button"
            onClick={handleCopyLink}
            className="inline-flex items-center gap-1 border border-border/70 bg-background/60 px-2 py-1 text-[0.7rem] text-muted-foreground transition-colors hover:text-foreground"
          >
            {copied ? (
              <>
                <IconCheck className="size-3 text-emerald-400" />
                <span className="text-emerald-300">Copied</span>
              </>
            ) : (
              <>
                <IconCopy className="size-3" />
                <span>Share Link</span>
              </>
            )}
          </button>
        </div>

        <Card className="overflow-hidden border border-violet-400/35 bg-background/70 backdrop-blur-xl ring-0">
          <CardContent className="space-y-5 p-5 sm:p-6">
            {/* Artwork + Preview Trigger */}
            <div className="relative">
              <BorderRotate
                borderRadius={0}
                style={{ animationPlayState: isPlayingThisTrack ? "running" : "paused" }}
              >
                <div className="relative aspect-square w-full overflow-hidden bg-black">
                  <img
                    src={track.artworkUrl}
                    alt={track.title}
                    className="size-full object-cover"
                  />
                  {track.audioPreviewUrl ? (
                    <button
                      type="button"
                      onClick={handleTogglePreview}
                      aria-label={isPlayingThisTrack ? "Pause preview" : "Play preview"}
                      className="absolute right-3 bottom-3 inline-flex items-center gap-1.5 border border-violet-300/60 bg-black/80 px-3 py-1.5 text-xs font-semibold text-white backdrop-blur-md transition-colors hover:bg-primary"
                    >
                      {isPlayingThisTrack ? (
                        <>
                          <IconPlayerPause className="size-4" />
                          <span>Pause</span>
                        </>
                      ) : (
                        <>
                          <IconPlayerPlay className="size-4" />
                          <span>Preview</span>
                        </>
                      )}
                    </button>
                  ) : null}
                </div>
              </BorderRotate>
            </div>

            {/* Track Identity */}
            <div className="space-y-2 text-center">
              <div className="flex flex-wrap items-center justify-center gap-1.5">
                {isPreRelease ? (
                  <Badge className="border-amber-400/50 bg-amber-500/20 text-[0.68rem] uppercase tracking-wider text-amber-200">
                    <IconClock className="mr-1 size-3" />
                    Drops {formattedReleaseDate}
                  </Badge>
                ) : track.isFreeDownload ? (
                  <Badge className="border-violet-400/50 bg-primary/25 text-[0.68rem] uppercase tracking-wider text-violet-100">
                    Free DJ Download
                  </Badge>
                ) : (
                  <Badge className="border-emerald-400/45 bg-emerald-500/15 text-[0.68rem] uppercase tracking-wider text-emerald-200">
                    Out Now
                  </Badge>
                )}
                {track.bpm ? (
                  <Badge variant="outline" className="text-[0.68rem] font-mono">
                    {track.bpm} BPM
                  </Badge>
                ) : null}
                {track.album ? (
                  <Badge variant="outline" className="text-[0.68rem]">
                    {track.album}
                  </Badge>
                ) : null}
              </div>

              <h1 className="text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
                {track.title}
              </h1>
              <p className="text-sm font-medium text-muted-foreground">
                {track.artists.join(" & ")}
              </p>
            </div>

            {/* Pre-Release Countdown Mode */}
            {isPreRelease ? (
              <div className="space-y-4">
                <div className="grid grid-cols-4 gap-2 border border-violet-400/30 bg-card/60 p-3 text-center">
                  {[
                    { label: "Days", value: countdown.days },
                    { label: "Hrs", value: countdown.hours },
                    { label: "Min", value: countdown.mins },
                    { label: "Sec", value: countdown.secs },
                  ].map((unit) => (
                    <div key={unit.label} className="space-y-0.5">
                      <p
                        className="font-mono text-xl font-bold text-foreground sm:text-2xl"
                        suppressHydrationWarning
                      >
                        {unit.value}
                      </p>
                      <p className="text-[0.62rem] uppercase tracking-widest text-muted-foreground">
                        {unit.label}
                      </p>
                    </div>
                  ))}
                </div>

                {track.links.preSaveUrl ? (
                  <Button
                    size="lg"
                    className="w-full justify-between"
                    nativeButton={false}
                    render={
                      <a
                        href={track.links.preSaveUrl}
                        target="_blank"
                        rel="noreferrer"
                        onClick={() =>
                          trackWebEvent("web_presave_click", {
                            track_slug: track.slug,
                            track_title: track.title,
                          })
                        }
                      />
                    }
                  >
                    <span className="inline-flex items-center gap-2 font-semibold">
                      <IconBellRinging className="size-4" />
                      Pre-Save Release
                    </span>
                    <IconExternalLink className="size-4" />
                  </Button>
                ) : null}

                {providerButtons.length > 0 ? (
                  <div className="space-y-2 pt-1">
                    <p className="text-center text-[0.7rem] uppercase tracking-widest text-muted-foreground">
                      Available links
                    </p>
                    {providerButtons.map(({ provider, href, label, Icon, className }) => (
                      <a
                        key={provider}
                        href={href}
                        target="_blank"
                        rel="noreferrer"
                        onClick={() =>
                          trackWebEvent("web_streaming_link_click", {
                            provider,
                            track_slug: track.slug,
                            track_title: track.title,
                            placement: "smart_link",
                          })
                        }
                        className={cn(
                          buttonVariants({ size: "lg" }),
                          className,
                          "w-full justify-between font-semibold",
                        )}
                      >
                        <span className="inline-flex items-center gap-2.5">
                          <Icon className="size-5" />
                          <span>{label}</span>
                        </span>
                        <IconExternalLink className="size-4 opacity-80" />
                      </a>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : (
              /* Released Mode: Free Download + Streaming Providers */
              <div className="space-y-2.5">
                {track.isFreeDownload && track.downloadable ? (
                  <Link
                    to="/download"
                    search={{ track: track.slug }}
                    className={cn(
                      buttonVariants({ size: "lg" }),
                      "w-full justify-between bg-primary font-semibold text-primary-foreground hover:bg-primary/90",
                    )}
                  >
                    <span className="inline-flex items-center gap-2.5">
                      <IconDownload className="size-5" />
                      <span>Free Download (WAV / MP3)</span>
                    </span>
                    <IconExternalLink className="size-4 opacity-80" />
                  </Link>
                ) : null}

                {providerButtons.map(({ provider, href, label, Icon, className }) => (
                  <a
                    key={provider}
                    href={href}
                    target="_blank"
                    rel="noreferrer"
                    onClick={() =>
                      trackWebEvent("web_streaming_link_click", {
                        provider,
                        track_slug: track.slug,
                        track_title: track.title,
                        placement: "smart_link",
                      })
                    }
                    className={cn(
                      buttonVariants({ size: "lg" }),
                      className,
                      "w-full justify-between font-semibold",
                    )}
                  >
                    <span className="inline-flex items-center gap-2.5">
                      <Icon className="size-5" />
                      <span>{label}</span>
                    </span>
                    <IconExternalLink className="size-4 opacity-80" />
                  </a>
                ))}

                {!track.isFreeDownload && track.downloadable ? (
                  <Link
                    to="/download"
                    search={{ track: track.slug }}
                    className={cn(
                      buttonVariants({ size: "lg", variant: "outline" }),
                      "w-full justify-between border-violet-400/40 bg-card/60 font-semibold hover:bg-card",
                    )}
                  >
                    <span className="inline-flex items-center gap-2.5">
                      <IconDownload className="size-5 text-violet-300" />
                      <span>Free DJ Download (WAV / MP3)</span>
                    </span>
                    <IconExternalLink className="size-4 opacity-70" />
                  </Link>
                ) : null}

                {track.links.customUrl ? (
                  <a
                    href={track.links.customUrl}
                    target="_blank"
                    rel="noreferrer"
                    className={cn(
                      buttonVariants({ size: "lg", variant: "outline" }),
                      "w-full justify-between font-semibold",
                    )}
                  >
                    <span className="inline-flex items-center gap-2.5">
                      <IconMusic className="size-5" />
                      <span>Listen / More Info</span>
                    </span>
                    <IconExternalLink className="size-4 opacity-70" />
                  </a>
                ) : null}
              </div>
            )}

            <div className="border-t border-border/50 pt-3 text-center">
              <Link
                to="/"
                hash="music"
                className="inline-flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
              >
                <IconMusic className="size-3.5 text-violet-300" />
                <span>Explore full LIL SBD discography</span>
              </Link>
            </div>
          </CardContent>
        </Card>
      </div>
    </section>
  );
}
