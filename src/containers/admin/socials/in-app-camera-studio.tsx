import {
  IconAlertTriangle,
  IconArrowsShuffle,
  IconCamera,
  IconCameraRotate,
  IconCheck,
  IconClock,
  IconFlipHorizontal,
  IconFrame,
  IconLoader2,
  IconMusic,
  IconPlayerPause,
  IconPlayerPlay,
  IconPlayerRecordFilled,
  IconPlayerStopFilled,
  IconPlus,
  IconRefresh,
  IconSend,
  IconTrash,
  IconX,
} from "@tabler/icons-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import { Switch } from "#/components/ui/switch";
import type { ArtistCatalogItemRecord, EditPreset } from "#/db/schema";
import { cn } from "#/lib/utils";
import { ConfirmActionDialog } from "./studio-ui";

export interface RecordedTakePayload {
  blob: Blob;
  fileName: string;
  durationSec: number;
  detectedOffsetSec: number;
  width?: number | null;
  height?: number | null;
  exactWindow: boolean;
}

interface InternalTake {
  id: string;
  blob: Blob;
  objectUrl: string;
  fileName: string;
  durationSec: number;
  rawOffsetSec: number;
  width?: number | null;
  height?: number | null;
  fixedDurationSec: number | null;
}

export type StudioOutputBehavior = "mashup" | "pack" | "separate";
export type PackCountOption = "auto" | 2 | 4 | 6 | 8;

interface InAppCameraStudioProps {
  track: ArtistCatalogItemRecord;
  preset: EditPreset;
  multiFileBehavior: StudioOutputBehavior;
  packCount?: PackCountOption;
  onSubmitTakes: (
    takes: RecordedTakePayload[],
    options: {
      behavior: StudioOutputBehavior;
      packCount: PackCountOption;
      trimMode: "exact" | "ai";
    },
  ) => Promise<void>;
  onClose: () => void;
}

const LATENCY_STORAGE_KEY = "lil-sbd:recorder-latency-ms:v1";
const LENGTH_OPTIONS: Array<{ label: string; sec: number | null }> = [
  { label: "10s", sec: 10 },
  { label: "15s", sec: 15 },
  { label: "20s", sec: 20 },
  { label: "Free", sec: null },
];
const TIMER_OPTIONS = [0, 3, 5, 10] as const;
const PACK_COUNT_OPTIONS: PackCountOption[] = ["auto", 2, 4, 6, 8];

export function resolveTrackAudioUrl(track: ArtistCatalogItemRecord): string | null {
  if (track.audioPreviewUrl?.trim()) return track.audioPreviewUrl.trim();
  const master = track.masterAudioPath?.trim();
  if (!master) return null;
  if (master.startsWith("/") || master.startsWith("http://") || master.startsWith("https://")) {
    return master;
  }
  return `/api/socials/media/${master}`;
}

function formatSec(sec?: number | null): string {
  if (sec === null || sec === undefined || Number.isNaN(sec)) return "0:00";
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, "0")}`;
}

function pickSupportedMimeType(): { mimeType: string; extension: "mp4" | "webm" } {
  if (typeof MediaRecorder === "undefined") {
    return { mimeType: "", extension: "webm" };
  }
  const candidates: Array<{ mimeType: string; extension: "mp4" | "webm" }> = [
    { mimeType: "video/mp4;codecs=avc1.42E01E", extension: "mp4" },
    { mimeType: "video/mp4", extension: "mp4" },
    { mimeType: "video/webm;codecs=vp9", extension: "webm" },
    { mimeType: "video/webm;codecs=vp8", extension: "webm" },
    { mimeType: "video/webm", extension: "webm" },
  ];
  for (const c of candidates) {
    if (MediaRecorder.isTypeSupported(c.mimeType)) {
      return c;
    }
  }
  return { mimeType: "", extension: "webm" };
}

export function InAppCameraStudio({
  track,
  preset,
  multiFileBehavior: initialBehavior,
  packCount: initialPackCount = "auto",
  onSubmitTakes,
  onClose,
}: InAppCameraStudioProps) {
  const audioUrl = resolveTrackAudioUrl(track);
  const analysis = track.audioAnalysis ?? null;
  const initialStartSec = (() => {
    const firstDrop =
      analysis?.drops.find((d) => (d.kind ?? "drop") === "drop") ?? analysis?.drops[0];
    if (firstDrop) {
      return Math.max(0, Number((firstDrop.dropImpactSec - 3.5).toFixed(1)));
    }
    return 0;
  })();

  // Camera & Recording settings
  const [facingMode, setFacingMode] = useState<"user" | "environment">("user");
  const [mirrorPreview, setMirrorPreview] = useState(true);
  const [showSafeZone, setShowSafeZone] = useState(true);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraReady, setCameraReady] = useState(false);

  // Track section & recording parameters
  const [trackDurationSec, setTrackDurationSec] = useState<number>(analysis?.durationSec ?? 180);
  const [startSec, setStartSec] = useState<number>(initialStartSec);
  const [clipLengthSec, setClipLengthSec] = useState<number | null>(15);
  const [countdownSetting, setCountdownSetting] = useState<0 | 3 | 5 | 10>(3);
  const [leadInEnabled, setLeadInEnabled] = useState(true);
  const [isAuditioning, setIsAuditioning] = useState(false);

  // Live capture state
  const [phase, setPhase] = useState<"camera" | "countdown" | "recording" | "preview">("camera");
  const [countdownRemaining, setCountdownRemaining] = useState(0);
  const [inLeadIn, setInLeadIn] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [beatPulse, setBeatPulse] = useState(false);

  // Takes & Preview state
  const [savedTakes, setSavedTakes] = useState<InternalTake[]>([]);
  const [activeTake, setActiveTake] = useState<InternalTake | null>(null);
  const [isPreviewPlaying, setIsPreviewPlaying] = useState(false);
  const [latencyOffsetMs, setLatencyOffsetMs] = useState<number>(0);
  const [submitBehavior, setSubmitBehavior] = useState<StudioOutputBehavior>(initialBehavior);
  const [packCount, setPackCount] = useState<PackCountOption>(initialPackCount);
  const [trimMode, setTrimMode] = useState<"exact" | "ai">("exact");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [confirmCloseOpen, setConfirmCloseOpen] = useState(false);

  // Refs
  const liveVideoRef = useRef<HTMLVideoElement | null>(null);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const recordStartWallMsRef = useRef<number>(0);
  const recordAudioOffsetSecRef = useRef<number>(0);
  const countdownTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const rafRef = useRef<number | null>(null);
  const savedTakesRef = useRef<InternalTake[]>([]);
  const activeTakeRef = useRef<InternalTake | null>(null);

  savedTakesRef.current = savedTakes;
  activeTakeRef.current = activeTake;

  // Hydrate remembered Bluetooth/speaker latency offset
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const raw = window.localStorage.getItem(LATENCY_STORAGE_KEY);
      if (raw !== null) {
        const parsed = Number(raw);
        if (Number.isFinite(parsed) && parsed >= -300 && parsed <= 300) {
          setLatencyOffsetMs(parsed);
        }
      }
    } catch {
      // ignore
    }
  }, []);

  const updateLatencyOffsetMs = (nextMs: number) => {
    const clamped = Math.max(-300, Math.min(300, Math.round(nextMs)));
    setLatencyOffsetMs(clamped);
    try {
      window.localStorage.setItem(LATENCY_STORAGE_KEY, String(clamped));
    } catch {
      // ignore
    }
  };

  // Lock background page scroll while overlay is mounted
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  // Cleanup all object URLs, timers, audio, and streams on unmount
  useEffect(() => {
    return () => {
      if (countdownTimerRef.current) clearInterval(countdownTimerRef.current);
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      if (recorderRef.current && recorderRef.current.state !== "inactive") {
        try {
          recorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      if (streamRef.current) {
        for (const t of streamRef.current.getTracks()) t.stop();
      }
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.src = "";
      }
      for (const take of savedTakesRef.current) {
        URL.revokeObjectURL(take.objectUrl);
      }
      if (activeTakeRef.current) {
        URL.revokeObjectURL(activeTakeRef.current.objectUrl);
      }
    };
  }, []);

  // Setup master audio element
  useEffect(() => {
    if (!audioUrl) return;
    const audio = new Audio(audioUrl);
    audio.preload = "auto";
    const onLoaded = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        setTrackDurationSec(audio.duration);
      }
    };
    const onEnded = () => {
      setIsAuditioning(false);
    };
    audio.addEventListener("loadedmetadata", onLoaded);
    audio.addEventListener("ended", onEnded);
    audioRef.current = audio;
    return () => {
      audio.pause();
      audio.removeEventListener("loadedmetadata", onLoaded);
      audio.removeEventListener("ended", onEnded);
      audio.src = "";
    };
  }, [audioUrl]);

  // Acquire video-only camera stream (audio: false keeps mobile speaker volume at 100%)
  const startCameraStream = useCallback(async (targetFacing: "user" | "environment") => {
    setCameraError(null);
    setCameraReady(false);

    if (streamRef.current) {
      for (const t of streamRef.current.getTracks()) t.stop();
      streamRef.current = null;
    }

    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setCameraError(
        "Camera access is unavailable in this browser context. On mobile, make sure you open the studio over HTTPS (or localhost).",
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: targetFacing },
          width: { ideal: 1080 },
          height: { ideal: 1920 },
          frameRate: { ideal: 30 },
        },
        audio: false,
      });
      streamRef.current = stream;
      if (liveVideoRef.current) {
        liveVideoRef.current.srcObject = stream;
        await liveVideoRef.current.play().catch(() => {});
      }
      setCameraReady(true);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "Could not access camera. Check browser permissions.";
      setCameraError(msg);
    }
  }, []);

  useEffect(() => {
    if (phase === "camera" || phase === "countdown" || phase === "recording") {
      if (!streamRef.current) {
        void startCameraStream(facingMode);
      } else if (liveVideoRef.current && liveVideoRef.current.srcObject !== streamRef.current) {
        liveVideoRef.current.srcObject = streamRef.current;
        void liveVideoRef.current.play().catch(() => {});
      }
    }
  }, [phase, facingMode, startCameraStream]);

  const handleFlipCamera = () => {
    const next = facingMode === "user" ? "environment" : "user";
    setFacingMode(next);
    setMirrorPreview(next === "user");
    void startCameraStream(next);
  };

  const stopAudition = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause();
    }
    setIsAuditioning(false);
  }, []);

  const toggleAudition = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (isAuditioning) {
      stopAudition();
      return;
    }
    audio.muted = false;
    audio.currentTime = Math.max(0, Math.min(trackDurationSec - 1, startSec));
    void audio
      .play()
      .then(() => setIsAuditioning(true))
      .catch(() => toast.error("Tap again to allow audio playback"));
  };

  const stopRecording = useCallback(() => {
    if (countdownTimerRef.current) {
      clearInterval(countdownTimerRef.current);
      countdownTimerRef.current = null;
    }
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.muted = false;
    }
    setBeatPulse(false);
    setInLeadIn(false);

    if (recorderRef.current && recorderRef.current.state === "recording") {
      try {
        recorderRef.current.stop();
      } catch {
        setPhase("camera");
      }
    } else {
      setPhase("camera");
    }
  }, []);

  const beginMediaRecording = useCallback(() => {
    const stream = streamRef.current;
    const audio = audioRef.current;
    if (!stream || !audio) {
      toast.error("Camera or track audio not ready");
      setPhase("camera");
      return;
    }

    const { mimeType, extension } = pickSupportedMimeType();
    chunksRef.current = [];

    let recorder: MediaRecorder;
    try {
      recorder = mimeType
        ? new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 6_000_000 })
        : new MediaRecorder(stream);
    } catch {
      recorder = new MediaRecorder(stream);
    }

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        chunksRef.current.push(ev.data);
      }
    };

    recorder.onstart = () => {
      // Exact audio timestamp at the instant MediaRecorder begins encoding frame 0
      recordAudioOffsetSecRef.current = audio.currentTime;
      recordStartWallMsRef.current = performance.now();
      setPhase("recording");
      setInLeadIn(false);
      setElapsedSec(0);

      const beats = analysis?.beatsSec ?? [];
      const tick = () => {
        if (!recorderRef.current || recorderRef.current.state !== "recording") return;
        const elapsed = (performance.now() - recordStartWallMsRef.current) / 1000;
        setElapsedSec(elapsed);

        if (beats.length > 0 && audioRef.current) {
          const curT = audioRef.current.currentTime;
          const nearBeat = beats.some((b) => curT >= b && curT - b < 0.09);
          setBeatPulse(nearBeat);
        }

        const hitLengthLimit = clipLengthSec !== null && elapsed >= clipLengthSec;
        const hitTrackEnd = Boolean(audioRef.current?.ended);
        if (hitLengthLimit || hitTrackEnd) {
          stopRecording();
          return;
        }
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    };

    recorder.onstop = () => {
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (audioRef.current) {
        audioRef.current.pause();
      }
      const measuredDuration = Math.max(
        0.5,
        Number(((performance.now() - recordStartWallMsRef.current) / 1000).toFixed(2)),
      );
      const blob = new Blob(chunksRef.current, {
        type: recorder.mimeType || mimeType || "video/webm",
      });
      if (blob.size < 1024) {
        toast.error("Recording was too short. Try again.");
        setPhase("camera");
        return;
      }

      const videoTrack = stream.getVideoTracks()[0];
      const settings = videoTrack?.getSettings();
      const safeSlug = track.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 24);
      const takeIndex = savedTakesRef.current.length + 1;
      const newTake: InternalTake = {
        id: `take-${Date.now()}-${takeIndex}`,
        blob,
        objectUrl: URL.createObjectURL(blob),
        fileName: `${safeSlug || "clip"}-take${takeIndex}.${extension}`,
        durationSec: measuredDuration,
        rawOffsetSec: Number(recordAudioOffsetSecRef.current.toFixed(3)),
        width: settings?.width ?? null,
        height: settings?.height ?? null,
        fixedDurationSec: clipLengthSec,
      };

      setActiveTake(newTake);
      setTrimMode(clipLengthSec !== null && measuredDuration <= 24 ? "exact" : "ai");
      if (clipLengthSec === null && measuredDuration >= 35) {
        setSubmitBehavior("pack");
      }
      setPhase("preview");
    };

    recorderRef.current = recorder;

    // Ensure audio is playing unmuted at the right point right as recording starts
    audio.muted = false;
    if (audio.paused) {
      audio.currentTime = Math.max(0, startSec);
      void audio.play().catch(() => {});
    }
    recorder.start(250);
  }, [analysis?.beatsSec, clipLengthSec, startSec, stopRecording, track.title]);

  const handleStartCapture = () => {
    const audio = audioRef.current;
    if (!audio || !cameraReady) {
      toast.error("Wait for camera & track audio to finish loading.");
      return;
    }

    stopAudition();

    // Unlock audio immediately inside the user click gesture (critical for iOS Safari / Android)
    const leadInSec = leadInEnabled && countdownSetting >= 2 && startSec >= 2 ? 2 : 0;

    if (countdownSetting === 0) {
      audio.muted = false;
      audio.currentTime = Math.max(0, startSec);
      void audio
        .play()
        .then(() => beginMediaRecording())
        .catch(() => toast.error("Could not start audio playback"));
      return;
    }

    // Unlock silently while waiting for lead-in, or start lead-in immediately if countdown == 2
    audio.muted = true;
    audio.currentTime = Math.max(0, startSec - leadInSec);
    void audio.play().catch(() => {});

    setPhase("countdown");
    setCountdownRemaining(countdownSetting);
    setInLeadIn(false);

    let remaining = countdownSetting;
    countdownTimerRef.current = setInterval(() => {
      remaining -= 1;

      if (remaining > 0) {
        setCountdownRemaining(remaining);
        if (leadInSec > 0 && remaining === leadInSec && audioRef.current) {
          audioRef.current.currentTime = Math.max(0, startSec - leadInSec);
          audioRef.current.muted = false;
          if (audioRef.current.paused) {
            void audioRef.current.play().catch(() => {});
          }
          setInLeadIn(true);
        }
      } else {
        if (countdownTimerRef.current) {
          clearInterval(countdownTimerRef.current);
          countdownTimerRef.current = null;
        }
        if (audioRef.current) {
          if (leadInSec === 0) {
            audioRef.current.currentTime = Math.max(0, startSec);
            audioRef.current.muted = false;
          } else {
            audioRef.current.muted = false;
          }
          if (audioRef.current.paused) {
            void audioRef.current.play().catch(() => {});
          }
        }
        beginMediaRecording();
      }
    }, 1000);
  };

  // Synced Preview playback controls (video muted + master audio clock-locked)
  const syncAndPlayPreview = useCallback(
    (take: InternalTake, customLatencyMs = latencyOffsetMs, restart = false) => {
      const video = previewVideoRef.current;
      const audio = audioRef.current;
      if (!video || !audio) return;

      const effectiveOffset = Math.max(0, take.rawOffsetSec + customLatencyMs / 1000);
      if (restart) {
        video.currentTime = 0;
      }
      audio.muted = false;
      audio.currentTime = Math.min(trackDurationSec - 0.1, effectiveOffset + video.currentTime);
      void Promise.all([video.play(), audio.play()])
        .then(() => setIsPreviewPlaying(true))
        .catch(() => setIsPreviewPlaying(false));
    },
    [latencyOffsetMs, trackDurationSec],
  );

  const pausePreview = useCallback(() => {
    previewVideoRef.current?.pause();
    audioRef.current?.pause();
    setIsPreviewPlaying(false);
  }, []);

  // Auto-start synced preview whenever entering preview phase
  useEffect(() => {
    if (phase !== "preview" || !activeTake) return;
    const t = setTimeout(() => {
      syncAndPlayPreview(activeTake, latencyOffsetMs, true);
    }, 120);
    return () => {
      clearTimeout(t);
      audioRef.current?.pause();
      setIsPreviewPlaying(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, activeTake?.id]);

  // Re-sync audio smoothly when user drags the Bluetooth/latency slider during preview
  const handleLatencyChange = (nextMs: number) => {
    updateLatencyOffsetMs(nextMs);
    if (phase === "preview" && activeTake && previewVideoRef.current && audioRef.current) {
      const effectiveOffset = Math.max(0, activeTake.rawOffsetSec + nextMs / 1000);
      audioRef.current.currentTime = Math.min(
        trackDurationSec - 0.1,
        effectiveOffset + previewVideoRef.current.currentTime,
      );
    }
  };

  const handleRetake = () => {
    pausePreview();
    if (activeTake) {
      URL.revokeObjectURL(activeTake.objectUrl);
      setActiveTake(null);
    }
    setPhase("camera");
  };

  const handleSaveAndAddAngle = () => {
    if (!activeTake) return;
    pausePreview();
    if (savedTakes.length >= 5) {
      toast.info("Maximum 6 takes per session reached.");
    }
    setSavedTakes((prev) => [...prev, activeTake]);
    setActiveTake(null);
    setPhase("camera");
    toast.success(`Saved Take ${savedTakes.length + 1}. Ready for your next angle!`);
  };

  const handleRemoveSavedTake = (id: string) => {
    setSavedTakes((prev) => {
      const target = prev.find((t) => t.id === id);
      if (target) URL.revokeObjectURL(target.objectUrl);
      return prev.filter((t) => t.id !== id);
    });
  };

  const handleFinalizeAndSend = async (includeActiveTake: boolean) => {
    pausePreview();
    const list =
      includeActiveTake && activeTake ? [...savedTakes, activeTake] : [...savedTakes];
    if (list.length === 0) return;

    setIsSubmitting(true);
    try {
      const payloads: RecordedTakePayload[] = list.map((t) => ({
        blob: t.blob,
        fileName: t.fileName,
        durationSec: t.durationSec,
        detectedOffsetSec: Math.max(0, Number((t.rawOffsetSec + latencyOffsetMs / 1000).toFixed(3))),
        width: t.width,
        height: t.height,
        exactWindow: trimMode === "exact" && t.fixedDurationSec !== null && t.durationSec <= 24,
      }));
      await onSubmitTakes(payloads, {
        behavior:
          submitBehavior === "pack"
            ? "pack"
            : list.length > 1
              ? submitBehavior
              : "separate",
        packCount,
        trimMode,
      });
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not upload recorded take(s)");
      setIsSubmitting(false);
    }
  };

  const requestClose = () => {
    if (phase === "recording" || phase === "countdown") {
      stopRecording();
      return;
    }
    if (savedTakes.length > 0 || activeTake) {
      setConfirmCloseOpen(true);
      return;
    }
    stopAudition();
    pausePreview();
    onClose();
  };

  const totalTakeCount = savedTakes.length + (activeTake ? 1 : 0);
  const effectiveWindowEnd =
    clipLengthSec !== null
      ? Math.min(trackDurationSec, startSec + clipLengthSec)
      : trackDurationSec;
  const recordProgressPct =
    clipLengthSec !== null
      ? Math.min(100, (elapsedSec / clipLengthSec) * 100)
      : Math.min(100, ((recordAudioOffsetSecRef.current + elapsedSec) / Math.max(1, trackDurationSec)) * 100);

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[#08070d] text-foreground">
      {/* Top Studio Header Bar */}
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-white/10 bg-black/80 px-3 py-2.5 backdrop-blur-xl sm:px-5">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex size-8 shrink-0 items-center justify-center border border-violet-400/40 bg-primary/25 text-violet-200">
            <IconCamera className="size-4" />
          </div>
          <div className="min-w-0">
            <p className="truncate text-xs font-bold sm:text-sm">{track.title}</p>
            <p className="truncate text-[0.68rem] text-muted-foreground">
              {Math.round(analysis?.bpm ?? track.bpm ?? 200)} BPM • Clock-Locked Sync •{" "}
              <span className="capitalize">{preset}</span> FX
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {totalTakeCount > 0 ? (
            <Badge className="border-violet-400/50 bg-primary/25 text-[0.68rem] text-violet-100">
              {totalTakeCount}/6 Takes
            </Badge>
          ) : null}

          {phase === "camera" ? (
            <>
              <Button
                type="button"
                size="icon-xs"
                variant="outline"
                onClick={handleFlipCamera}
                aria-label="Switch camera"
                title="Switch front / back camera"
              >
                <IconCameraRotate className="size-3.5" />
              </Button>
              <Button
                type="button"
                size="icon-xs"
                variant={mirrorPreview ? "default" : "outline"}
                onClick={() => setMirrorPreview((v) => !v)}
                aria-label="Toggle mirror preview"
                title="Toggle mirror preview"
              >
                <IconFlipHorizontal className="size-3.5" />
              </Button>
              <Button
                type="button"
                size="icon-xs"
                variant={showSafeZone ? "default" : "outline"}
                onClick={() => setShowSafeZone((v) => !v)}
                aria-label="Toggle 9:16 safe-zone guide"
                title="Toggle Reels / TikTok / Shorts safe-zone guide"
              >
                <IconFrame className="size-3.5" />
              </Button>
            </>
          ) : null}

          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            disabled={isSubmitting}
            onClick={requestClose}
            aria-label="Close Camera Studio"
            title="Close Camera Studio"
          >
            <IconX className="size-4" />
          </Button>
        </div>
      </header>

      {/* Center Stage: Live Camera OR Synced Take Preview */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-black p-2 sm:p-4">
        <div
          className={cn(
            "relative h-full max-h-full aspect-9/16 max-w-full overflow-hidden border bg-black transition-shadow duration-75",
            beatPulse
              ? "border-violet-400 shadow-[0_0_32px_-4px_rgba(167,139,250,0.65)]"
              : "border-white/15",
          )}
        >
          {/* LIVE CAMERA FEED */}
          {phase !== "preview" ? (
            <>
              <video
                ref={liveVideoRef}
                autoPlay
                playsInline
                muted
                className={cn(
                  "size-full object-cover",
                  mirrorPreview && "-scale-x-100",
                )}
              />

              {cameraError ? (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/90 p-6 text-center">
                  <IconAlertTriangle className="size-9 text-amber-400" />
                  <p className="text-sm font-bold text-foreground">Camera access needed</p>
                  <p className="max-w-xs text-xs leading-relaxed text-muted-foreground">
                    {cameraError}
                  </p>
                  <Button size="sm" onClick={() => void startCameraStream(facingMode)}>
                    <IconRefresh className="size-3.5" />
                    <span>Retry Camera</span>
                  </Button>
                </div>
              ) : !cameraReady ? (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/85 text-xs text-muted-foreground">
                  <IconLoader2 className="size-7 animate-spin text-violet-300" />
                  <span>Starting camera (video-only)...</span>
                </div>
              ) : null}

              {/* 9:16 Reels / TikTok / Shorts Safe-Zone Guide */}
              {showSafeZone && cameraReady && !cameraError ? (
                <div className="pointer-events-none absolute inset-0">
                  <div className="absolute inset-x-3 top-[12%] bottom-[22%] border border-dashed border-white/25" />
                  <span className="absolute top-[12%] left-4 -translate-y-4 text-[0.58rem] font-semibold uppercase tracking-widest text-white/40">
                    Safe Framing Zone
                  </span>
                </div>
              ) : null}

              {/* Countdown Overlay */}
              {phase === "countdown" ? (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/45 backdrop-blur-[2px]">
                  <span className="font-mono text-7xl font-black text-white drop-shadow-[0_4px_24px_rgba(0,0,0,0.8)]">
                    {countdownRemaining}
                  </span>
                  <Badge className="border-violet-400/60 bg-black/75 px-3 py-1 text-xs text-violet-200">
                    {inLeadIn ? (
                      <>
                        <IconMusic className="mr-1.5 size-3.5 animate-pulse" />
                        Music lead-in — get ready!
                      </>
                    ) : (
                      "Get into position..."
                    )}
                  </Badge>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    className="mt-2 bg-black/60"
                    onClick={stopRecording}
                  >
                    Cancel
                  </Button>
                </div>
              ) : null}

              {/* Active Recording HUD */}
              {phase === "recording" ? (
                <>
                  <div className="absolute inset-x-0 top-0 h-1.5 bg-white/15">
                    <div
                      className="h-full bg-rose-500 transition-[width] duration-75"
                      style={{ width: `${recordProgressPct}%` }}
                    />
                  </div>
                  <div className="absolute top-3 left-3 flex items-center gap-2 border border-rose-500/60 bg-black/75 px-2.5 py-1 text-xs font-bold text-white backdrop-blur-md">
                    <span className="size-2 animate-pulse rounded-full bg-rose-500" />
                    <span className="font-mono tabular-nums">
                      {formatSec(elapsedSec)}
                      {clipLengthSec !== null ? ` / ${formatSec(clipLengthSec)}` : " (Free)"}
                    </span>
                  </div>
                </>
              ) : null}
            </>
          ) : activeTake ? (
            /* SYNCED LOCAL PREVIEW FEED */
            <>
              <video
                ref={previewVideoRef}
                src={activeTake.objectUrl}
                playsInline
                muted
                onEnded={() => {
                  syncAndPlayPreview(activeTake, latencyOffsetMs, true);
                }}
                onClick={() => {
                  if (isPreviewPlaying) pausePreview();
                  else syncAndPlayPreview(activeTake, latencyOffsetMs, false);
                }}
                className={cn(
                  "size-full cursor-pointer object-cover",
                  mirrorPreview && "-scale-x-100",
                )}
              />

              <div className="pointer-events-none absolute top-3 left-3 flex flex-wrap items-center gap-1.5">
                <Badge className="border-emerald-500/50 bg-black/80 text-[0.68rem] text-emerald-300 backdrop-blur-md">
                  <IconCheck className="mr-1 size-3" />
                  Synced @ {formatSec(Math.max(0, activeTake.rawOffsetSec + latencyOffsetMs / 1000))}{" "}
                  • {activeTake.durationSec.toFixed(1)}s
                </Badge>
              </div>

              <button
                type="button"
                onClick={() => {
                  if (isPreviewPlaying) pausePreview();
                  else syncAndPlayPreview(activeTake, latencyOffsetMs, false);
                }}
                aria-label={isPreviewPlaying ? "Pause preview" : "Play synced preview"}
                className="absolute right-3 bottom-3 flex size-10 cursor-pointer items-center justify-center border border-white/25 bg-black/75 text-white backdrop-blur-md transition-colors hover:bg-black"
              >
                {isPreviewPlaying ? (
                  <IconPlayerPause className="size-5" />
                ) : (
                  <IconPlayerPlay className="size-5" />
                )}
              </button>
            </>
          ) : null}
        </div>
      </div>

      {/* Bottom Studio Control Deck */}
      <footer className="shrink-0 border-t border-white/10 bg-[#0f0d18]/95 px-3 py-3 backdrop-blur-2xl sm:px-5">
        <div className="mx-auto max-w-3xl space-y-3">
          {phase === "recording" ? (
            <div className="flex items-center justify-center py-1">
              <button
                type="button"
                onClick={stopRecording}
                aria-label="Stop recording"
                className="flex size-16 cursor-pointer items-center justify-center rounded-full border-4 border-white/80 bg-rose-600 text-white shadow-[0_0_24px_rgba(225,29,72,0.65)] transition-transform active:scale-95"
              >
                <IconPlayerStopFilled className="size-6" />
              </button>
            </div>
          ) : phase === "preview" && activeTake ? (
            /* PREVIEW & LATENCY CALIBRATION DECK */
            <div className="space-y-3">
              {/* Sync Fine-Tune Slider (Remembered for Bluetooth speakers/earbuds) */}
              <div className="flex flex-wrap items-center gap-3 border border-border/70 bg-background/70 px-3 py-2 text-xs">
                <div className="flex items-center gap-1.5 text-muted-foreground">
                  <IconClock className="size-3.5 text-violet-300" />
                  <span className="font-semibold text-foreground">Sync Fine-Tune</span>
                  <span className="font-mono text-[0.7rem] text-violet-300">
                    {latencyOffsetMs > 0 ? `+${latencyOffsetMs}ms` : `${latencyOffsetMs}ms`}
                  </span>
                </div>
                <input
                  type="range"
                  aria-label="Audio sync fine-tune in milliseconds"
                  min={-300}
                  max={300}
                  step={10}
                  value={latencyOffsetMs}
                  onChange={(e) => handleLatencyChange(Number(e.target.value))}
                  className="h-1.5 min-w-36 flex-1 cursor-pointer accent-primary"
                />
                {latencyOffsetMs !== 0 ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => handleLatencyChange(0)}
                  >
                    Reset
                  </Button>
                ) : (
                  <span className="hidden text-[0.68rem] text-muted-foreground sm:inline">
                    Saved for Bluetooth
                  </span>
                )}
              </div>

              {/* Output Mode, Pack Count & Trim Options Row */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex items-center border border-border/75 bg-background/80 p-0.5">
                    <button
                      type="button"
                      onClick={() => setSubmitBehavior("mashup")}
                      title={
                        totalTakeCount > 1
                          ? "Combine all takes into 1 beat-cut mashup video"
                          : "Generate 1 edited video from this take"
                      }
                      className={cn(
                        "cursor-pointer px-2.5 py-1 text-[0.7rem] font-semibold transition-colors",
                        submitBehavior === "mashup"
                          ? "bg-primary text-primary-foreground"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {totalTakeCount > 1 ? `1 Mashup (${totalTakeCount} angles)` : "1 Video"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setSubmitBehavior("pack")}
                      title="Generate multiple distinct videos across drops & highlights from your recorded footage"
                      className={cn(
                        "cursor-pointer px-2.5 py-1 text-[0.7rem] font-semibold transition-colors",
                        submitBehavior === "pack"
                          ? "bg-primary text-primary-foreground"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      Content Pack
                    </button>
                    {totalTakeCount > 1 ? (
                      <button
                        type="button"
                        onClick={() => setSubmitBehavior("separate")}
                        className={cn(
                          "cursor-pointer px-2.5 py-1 text-[0.7rem] font-semibold transition-colors",
                          submitBehavior === "separate"
                            ? "bg-primary text-primary-foreground"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        Separate
                      </button>
                    ) : null}
                  </div>

                  {submitBehavior === "pack" ? (
                    <div className="inline-flex items-center border border-violet-400/45 bg-background/80 p-0.5">
                      {PACK_COUNT_OPTIONS.map((cnt) => (
                        <button
                          key={String(cnt)}
                          type="button"
                          onClick={() => setPackCount(cnt)}
                          className={cn(
                            "cursor-pointer px-2 py-1 text-[0.68rem] font-semibold transition-colors",
                            packCount === cnt
                              ? "bg-primary text-primary-foreground"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {cnt === "auto" ? "Auto" : `${cnt}`}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>

                {submitBehavior !== "pack" ? (
                  <div className="inline-flex items-center border border-border/75 bg-background/80 p-0.5">
                    <button
                      type="button"
                      onClick={() => setTrimMode("exact")}
                      disabled={activeTake.durationSec > 24}
                      title="Keep the exact section you filmed and add beat-synced FX"
                      className={cn(
                        "cursor-pointer px-2.5 py-1 text-[0.7rem] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40",
                        trimMode === "exact"
                          ? "bg-primary text-primary-foreground"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      Keep Exact Take
                    </button>
                    <button
                      type="button"
                      onClick={() => setTrimMode("ai")}
                      title="Let AI Director pick the strongest highlight window inside your recording"
                      className={cn(
                        "cursor-pointer px-2.5 py-1 text-[0.7rem] font-semibold transition-colors",
                        trimMode === "ai"
                          ? "bg-primary text-primary-foreground"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      Let AI Trim
                    </button>
                  </div>
                ) : null}
              </div>

              {/* Preview Actions */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={isSubmitting}
                  onClick={handleRetake}
                >
                  <IconRefresh className="size-4" />
                  <span>Retake</span>
                </Button>

                <div className="flex flex-wrap items-center gap-2">
                  {savedTakes.length < 5 ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isSubmitting}
                      onClick={handleSaveAndAddAngle}
                    >
                      <IconPlus className="size-4" />
                      <span>Add Another Angle ({totalTakeCount}/6)</span>
                    </Button>
                  ) : null}

                  <Button
                    type="button"
                    size="sm"
                    disabled={isSubmitting}
                    onClick={() => void handleFinalizeAndSend(true)}
                  >
                    {isSubmitting ? (
                      <IconLoader2 className="size-4 animate-spin" />
                    ) : (
                      <IconSend className="size-4" />
                    )}
                    <span>
                      {isSubmitting
                        ? "Uploading..."
                        : submitBehavior === "pack"
                          ? packCount === "auto"
                            ? "Generate Content Pack (Auto)"
                            : `Generate ${packCount} Videos`
                          : totalTakeCount > 1
                            ? `Send ${totalTakeCount} Takes to Auto-Edit`
                            : "Send to Auto-Edit"}
                    </span>
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            /* CAMERA IDLE CONTROL DECK: SECTION PICKER + TIMING + SHUTTER */
            <div className="space-y-3">
              {/* Saved Takes Strip (when recording multi-angle mashup) */}
              {savedTakes.length > 0 ? (
                <div className="flex flex-wrap items-center justify-between gap-2 border border-violet-400/35 bg-primary/12 px-3 py-2 text-xs">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="inline-flex items-center gap-1 font-semibold text-violet-200">
                      <IconArrowsShuffle className="size-3.5" />
                      <span>Saved Takes:</span>
                    </span>
                    {savedTakes.map((t, idx) => (
                      <span
                        key={t.id}
                        className="inline-flex items-center gap-1 border border-border/70 bg-background/80 px-2 py-0.5 text-[0.68rem]"
                      >
                        <span>
                          #{idx + 1} ({formatSec(t.rawOffsetSec)} · {t.durationSec.toFixed(0)}s)
                        </span>
                        <button
                          type="button"
                          onClick={() => handleRemoveSavedTake(t.id)}
                          aria-label={`Remove take ${idx + 1}`}
                          className="cursor-pointer text-muted-foreground hover:text-rose-300"
                        >
                          <IconTrash className="size-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                  <Button
                    type="button"
                    size="xs"
                    disabled={isSubmitting}
                    onClick={() => void handleFinalizeAndSend(false)}
                  >
                    {isSubmitting ? (
                      <IconLoader2 className="size-3 animate-spin" />
                    ) : (
                      <IconSend className="size-3" />
                    )}
                    <span>Send {savedTakes.length} Take{savedTakes.length > 1 ? "s" : ""}</span>
                  </Button>
                </div>
              ) : null}

              {/* Smart Section Picker: 1-Tap Drop/Highlight Chips + Scrubbable Mini-Waveform */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <div className="flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        stopAudition();
                        setStartSec(0);
                      }}
                      className={cn(
                        "cursor-pointer border px-2 py-0.5 text-[0.68rem] font-semibold transition-colors",
                        startSec < 0.5
                          ? "border-violet-400 bg-primary text-primary-foreground"
                          : "border-border/70 bg-background/70 text-muted-foreground hover:text-foreground",
                      )}
                    >
                      Start 0:00
                    </button>
                    {(analysis?.drops ?? []).map((d, idx) => {
                      const target = Math.max(0, Number((d.dropImpactSec - 3.5).toFixed(1)));
                      const isActive = Math.abs(startSec - target) < 1.0;
                      const isHighlight = (d.kind ?? "drop") !== "drop";
                      return (
                        <button
                          key={d.id || idx}
                          type="button"
                          onClick={() => {
                            stopAudition();
                            setStartSec(target);
                          }}
                          className={cn(
                            "cursor-pointer border px-2 py-0.5 text-[0.68rem] font-semibold transition-colors",
                            isActive
                              ? "border-violet-400 bg-primary text-primary-foreground"
                              : isHighlight
                                ? "border-fuchsia-500/40 bg-fuchsia-500/12 text-fuchsia-200 hover:bg-fuchsia-500/25"
                                : "border-border/70 bg-background/70 text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {isHighlight ? "Highlight" : d.label.replace(/\s*\/\s*Kick Switch/i, "")}{" "}
                          ({formatSec(d.dropImpactSec)})
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex items-center gap-2 text-[0.7rem] text-muted-foreground">
                    <span className="font-mono text-foreground">
                      {formatSec(startSec)} – {formatSec(effectiveWindowEnd)}
                    </span>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={toggleAudition}
                    >
                      {isAuditioning ? (
                        <IconPlayerPause className="size-3" />
                      ) : (
                        <IconPlayerPlay className="size-3" />
                      )}
                      <span>{isAuditioning ? "Stop" : "Hear"}</span>
                    </Button>
                  </div>
                </div>

                {/* Scrubbable Waveform Bar */}
                <div className="relative">
                  {analysis?.energyEnvelope?.length ? (
                    <div className="flex h-8 items-end gap-[1px] overflow-hidden border border-border/60 bg-background/80 px-1 py-1">
                      {analysis.energyEnvelope.slice(0, 96).map((amp, idx) => {
                        const totalBars = Math.min(96, analysis.energyEnvelope.length);
                        const barTime = (idx / totalBars) * trackDurationSec;
                        const inWindow = barTime >= startSec && barTime <= effectiveWindowEnd;
                        return (
                          <button
                            key={idx}
                            type="button"
                            onClick={() => {
                              stopAudition();
                              setStartSec(Number(barTime.toFixed(1)));
                            }}
                            aria-label={`Set recording start to ${formatSec(barTime)}`}
                            style={{ height: `${Math.max(14, Math.round(amp * 100))}%` }}
                            className={cn(
                              "flex-1 cursor-pointer rounded-[1px] transition-colors",
                              inWindow ? "bg-violet-400" : "bg-muted-foreground/30",
                            )}
                          />
                        );
                      })}
                    </div>
                  ) : (
                    <input
                      type="range"
                      aria-label="Track start timestamp"
                      min={0}
                      max={Math.max(1, Math.floor(trackDurationSec - 4))}
                      step={0.5}
                      value={startSec}
                      onChange={(e) => {
                        stopAudition();
                        setStartSec(Number(e.target.value));
                      }}
                      className="h-2 w-full cursor-pointer accent-primary"
                    />
                  )}
                </div>
              </div>

              {/* Length + Countdown + Lead-In + Big Shutter */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  {/* Length */}
                  <div className="inline-flex h-8 items-center border border-border/75 bg-background/80 p-0.5">
                    {LENGTH_OPTIONS.map((opt) => (
                      <button
                        key={opt.label}
                        type="button"
                        onClick={() => setClipLengthSec(opt.sec)}
                        className={cn(
                          "h-full cursor-pointer px-2 text-[0.7rem] font-semibold transition-colors",
                          clipLengthSec === opt.sec
                            ? "bg-primary text-primary-foreground"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  {/* Countdown */}
                  <div className="inline-flex h-8 items-center border border-border/75 bg-background/80 p-0.5">
                    {TIMER_OPTIONS.map((sec) => (
                      <button
                        key={sec}
                        type="button"
                        onClick={() => setCountdownSetting(sec)}
                        title={sec === 0 ? "Start immediately" : `${sec}-second countdown`}
                        className={cn(
                          "h-full cursor-pointer px-2 text-[0.7rem] font-semibold transition-colors",
                          countdownSetting === sec
                            ? "bg-primary text-primary-foreground"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {sec === 0 ? "Now" : `${sec}s`}
                      </button>
                    ))}
                  </div>

                  {countdownSetting >= 2 ? (
                    <label className="inline-flex cursor-pointer items-center gap-1.5 text-[0.7rem] text-muted-foreground select-none">
                      <Switch
                        size="sm"
                        checked={leadInEnabled}
                        onCheckedChange={setLeadInEnabled}
                      />
                      <span>2s music lead-in</span>
                    </label>
                  ) : null}
                </div>

                {/* Primary Record Shutter Button */}
                <Button
                  type="button"
                  size="lg"
                  disabled={!cameraReady || Boolean(cameraError) || phase === "countdown"}
                  onClick={handleStartCapture}
                  className="bg-rose-600 px-5 font-bold text-white hover:bg-rose-500 border-rose-500"
                >
                  <IconPlayerRecordFilled className="size-4" />
                  <span>{savedTakes.length > 0 ? `Record Take ${savedTakes.length + 1}` : "Record"}</span>
                </Button>
              </div>
            </div>
          )}
        </div>
      </footer>

      <ConfirmActionDialog
        open={confirmCloseOpen}
        onOpenChange={setConfirmCloseOpen}
        title="Discard recorded takes?"
        description={`You have ${totalTakeCount} unsent take${totalTakeCount > 1 ? "s" : ""} in this session. Closing will discard them.`}
        confirmLabel="Discard & Close"
        variant="destructive"
        onConfirm={() => {
          stopAudition();
          pausePreview();
          setConfirmCloseOpen(false);
          onClose();
        }}
      />
    </div>
  );
}
