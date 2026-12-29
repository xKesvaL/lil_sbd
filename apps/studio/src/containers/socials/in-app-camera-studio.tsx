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
  IconMicrophone,
  IconMicrophoneOff,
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
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@lilsbd/ui/components/badge";
import { Button } from "@lilsbd/ui/components/button";
import { Switch } from "@lilsbd/ui/components/switch";
import { Textarea } from "@lilsbd/ui/components/textarea";
import { resolvePublicAssetUrl } from "@lilsbd/catalog/urls";
import type { ArtistCatalogItemRecord, EditPreset } from "@lilsbd/db/schema";
import { cn } from "@lilsbd/ui/lib/utils";
import { formatDurationSec } from "./social-constants";
import { SafeZoneOverlay, type SafeZoneMode } from "./review-visual-tools";
import { ConfirmActionDialog } from "./studio-ui";

export interface RecordedTakePayload {
  id?: string;
  blob: Blob;
  fileName: string;
  durationSec: number;
  detectedOffsetSec: number;
  width?: number | null;
  height?: number | null;
  exactWindow: boolean;
  targetPostId?: string | null;
}

export interface BatchRolloutItem {
  postId: string;
  title: string;
  startSec: number;
  hookText: string;
  teleprompterScript: string;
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
  mirrored: boolean;
  targetPostId?: string | null;
}

export type StudioOutputBehavior = "mashup" | "pack" | "separate";
export type PackCountOption = "auto" | 2 | 4 | 6 | 8;

interface InAppCameraStudioProps {
  track: ArtistCatalogItemRecord | null;
  defaultCreatorMic?: boolean;
  preset: EditPreset;
  multiFileBehavior: StudioOutputBehavior;
  packCount?: PackCountOption;
  uploadStatusText?: string | null;
  initialStartSec?: number | null;
  initialTeleprompterText?: string | null;
  batchRolloutItems?: BatchRolloutItem[];
  onSubmitBatchRollout?: (
    items: Array<{ postId: string; take: RecordedTakePayload }>,
  ) => Promise<void>;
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

const MAX_TAKES = 6;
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
  if (track.audioPreviewUrl?.trim()) return resolvePublicAssetUrl(track.audioPreviewUrl.trim());
  const master = track.masterAudioPath?.trim();
  if (!master) return null;
  if (master.startsWith("/") || master.startsWith("http://") || master.startsWith("https://")) {
    return resolvePublicAssetUrl(master);
  }
  return `/api/socials/media/${master}`;
}

const formatSec = (sec?: number | null) => formatDurationSec(sec, { floor: true });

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

const SAFE_ZONE_CYCLE: SafeZoneMode[] = ["instagram_reels", "tiktok", "youtube_shorts", "off"];

export function InAppCameraStudio({
  track,
  defaultCreatorMic = !track,
  preset,
  multiFileBehavior: initialBehavior,
  packCount: initialPackCount = "auto",
  uploadStatusText,
  initialStartSec: initialStartSecProp = null,
  initialTeleprompterText = null,
  batchRolloutItems,
  onSubmitBatchRollout,
  onSubmitTakes,
  onClose,
}: InAppCameraStudioProps) {
  const isBatchMode = Boolean(batchRolloutItems && batchRolloutItems.length > 0);
  const [batchIndex, setBatchIndex] = useState(0);
  const currentBatchItem = isBatchMode
    ? (batchRolloutItems![Math.min(batchIndex, batchRolloutItems!.length - 1)] ?? null)
    : null;

  const audioUrl = track ? resolveTrackAudioUrl(track) : null;
  const analysis = track?.audioAnalysis ?? null;
  const trackLabel = track?.title ?? "Creator Mic Studio";

  // Camera & Recording settings
  const [facingMode, setFacingMode] = useState<"user" | "environment">("user");
  const [mirrorPreview, setMirrorPreview] = useState(true);
  const [recordMicAudio, setRecordMicAudio] = useState(defaultCreatorMic || !track);
  const [teleprompterText, setTeleprompterText] = useState(
    () => currentBatchItem?.teleprompterScript ?? initialTeleprompterText ?? "",
  );
  const [showTeleprompterInput, setShowTeleprompterInput] = useState(false);
  const [teleprompterSpeed, setTeleprompterSpeed] = useState<0 | 1 | 2 | 3>(1);
  const [teleprompterSize, setTeleprompterSize] = useState<"sm" | "md" | "lg">("md");
  const [safeZoneMode, setSafeZoneMode] = useState<SafeZoneMode>("instagram_reels");
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraReady, setCameraReady] = useState(false);

  // Track section & recording parameters
  const [trackDurationSec, setTrackDurationSec] = useState<number>(analysis?.durationSec ?? 180);
  const [startSec, setStartSec] = useState<number>(() => {
    if (
      currentBatchItem &&
      Number.isFinite(currentBatchItem.startSec) &&
      currentBatchItem.startSec >= 0
    ) {
      return currentBatchItem.startSec;
    }
    if (
      typeof initialStartSecProp === "number" &&
      Number.isFinite(initialStartSecProp) &&
      initialStartSecProp >= 0
    ) {
      return initialStartSecProp;
    }
    const firstDrop =
      analysis?.drops.find((d) => (d.kind ?? "drop") === "drop") ?? analysis?.drops[0];
    if (firstDrop) {
      return Math.max(0, Number((firstDrop.dropImpactSec - 3.5).toFixed(1)));
    }
    return 0;
  });
  const [clipLengthSec, setClipLengthSec] = useState<number | null>(15);
  const [countdownSetting, setCountdownSetting] = useState<0 | 3 | 5 | 10>(3);
  const [leadInEnabled, setLeadInEnabled] = useState(true);
  const [isAuditioning, setIsAuditioning] = useState(false);
  const [audioStatus, setAudioStatus] = useState<"loading" | "ready" | "error">("loading");
  const [audioErrorText, setAudioErrorText] = useState<string | null>(null);

  // Live capture state
  const [phase, setPhase] = useState<"camera" | "countdown" | "recording" | "preview">("camera");
  const [countdownRemaining, setCountdownRemaining] = useState(0);
  const [inLeadIn, setInLeadIn] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [beatPulse, setBeatPulse] = useState(false);

  // Takes & Preview state
  const [savedTakes, setSavedTakes] = useState<InternalTake[]>([]);
  const [activeTake, setActiveTake] = useState<InternalTake | null>(null);
  const [editingSavedTakeId, setEditingSavedTakeId] = useState<string | null>(null);
  const [isPreviewPlaying, setIsPreviewPlaying] = useState(false);
  const [previewTimeSec, setPreviewTimeSec] = useState(0);
  const [latencyOffsetMs, setLatencyOffsetMs] = useState<number>(0);
  const [submitBehavior, setSubmitBehavior] = useState<StudioOutputBehavior>(initialBehavior);
  const [packCount, setPackCount] = useState<PackCountOption>(initialPackCount);
  const [trimMode, setTrimMode] = useState<"exact" | "ai">("exact");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [confirmCloseOpen, setConfirmCloseOpen] = useState(false);
  const [confirmRetakeOpen, setConfirmRetakeOpen] = useState(false);

  // Refs
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const waveformTrackRef = useRef<HTMLDivElement | null>(null);
  const isScrubbingWaveformRef = useRef(false);
  const liveVideoRef = useRef<HTMLVideoElement | null>(null);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const recordStartWallMsRef = useRef<number>(0);
  const lastElapsedUiMsRef = useRef<number>(0);
  const recordProgressBarRef = useRef<HTMLDivElement | null>(null);
  const teleprompterScrollRef = useRef<HTMLDivElement | null>(null);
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

  // Downsample full energyEnvelope evenly into 72 bars (never truncating at index 96)
  const downsampledWaveformBars = useMemo(() => {
    const env = analysis?.energyEnvelope;
    if (!env || env.length === 0) return [];
    const targetCount = 72;
    const result: number[] = [];
    for (let i = 0; i < targetCount; i++) {
      const startIdx = Math.floor((i / targetCount) * env.length);
      const endIdx = Math.max(startIdx + 1, Math.floor(((i + 1) / targetCount) * env.length));
      let sum = 0;
      let count = 0;
      for (let j = startIdx; j < endIdx && j < env.length; j++) {
        sum += env[j] ?? 0;
        count++;
      }
      result.push(count > 0 ? sum / count : 0.2);
    }
    const maxVal = Math.max(0.05, ...result);
    return result.map((v) => Math.max(0.14, Math.min(1, v / maxVal)));
  }, [analysis?.energyEnvelope]);

  // Setup master audio element with load & error tracking (optional in Creator Mic mode)
  const [audioReloadNonce, setAudioReloadNonce] = useState(0);
  useEffect(() => {
    if (!audioUrl) {
      audioRef.current = null;
      if (recordMicAudio || !track) {
        setAudioStatus("ready");
        setAudioErrorText(null);
      } else {
        setAudioStatus("error");
        setAudioErrorText("Selected track has no master audio file.");
      }
      return;
    }
    setAudioStatus("loading");
    setAudioErrorText(null);
    const audio = new Audio(audioUrl);
    audio.preload = "auto";
    const onLoaded = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        setTrackDurationSec(audio.duration);
      }
      setAudioStatus("ready");
      setAudioErrorText(null);
    };
    const onCanPlay = () => {
      setAudioStatus("ready");
      setAudioErrorText(null);
    };
    const onError = () => {
      setAudioStatus("error");
      setAudioErrorText("Could not load master track audio. Check your connection and retry.");
    };
    const onEnded = () => {
      setIsAuditioning(false);
    };
    audio.addEventListener("loadedmetadata", onLoaded);
    audio.addEventListener("canplay", onCanPlay);
    audio.addEventListener("error", onError);
    audio.addEventListener("ended", onEnded);
    audioRef.current = audio;
    return () => {
      audio.pause();
      audio.removeEventListener("loadedmetadata", onLoaded);
      audio.removeEventListener("canplay", onCanPlay);
      audio.removeEventListener("error", onError);
      audio.removeEventListener("ended", onEnded);
      audio.src = "";
    };
  }, [audioUrl, audioReloadNonce, recordMicAudio, track]);

  // Acquire camera stream: audio: false keeps mobile speaker volume at 100% for Music Sync;
  // audio: true enables Creator Mic Mode for talking-head / studio BTS / tour vlogs.
  const startCameraStream = useCallback(
    async (targetFacing: "user" | "environment", enableMic = recordMicAudio) => {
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
          audio: enableMic
            ? {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true,
              }
            : false,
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
    },
    [recordMicAudio],
  );

  useEffect(() => {
    if (phase === "camera" || phase === "countdown" || phase === "recording") {
      if (!streamRef.current) {
        void startCameraStream(facingMode, recordMicAudio);
      } else if (liveVideoRef.current && liveVideoRef.current.srcObject !== streamRef.current) {
        liveVideoRef.current.srcObject = streamRef.current;
        void liveVideoRef.current.play().catch(() => {});
      }
    }
  }, [phase, facingMode, recordMicAudio, startCameraStream]);

  const handleFlipCamera = () => {
    const next = facingMode === "user" ? "environment" : "user";
    setFacingMode(next);
    setMirrorPreview(next === "user");
    void startCameraStream(next, recordMicAudio);
  };

  const handleToggleMicMode = () => {
    const nextMic = !recordMicAudio;
    setRecordMicAudio(nextMic);
    void startCameraStream(facingMode, nextMic);
    toast.success(
      nextMic
        ? "Creator Mic ON — recording voiceover / talking-head audio"
        : "Music Sync mode — mic muted to keep speaker playback at 100%",
    );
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
    const micOnlyMode = recordMicAudio && !audio;
    if (!stream || (!audio && !micOnlyMode)) {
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
      recordAudioOffsetSecRef.current = audio ? audio.currentTime : 0;
      const nowMs = performance.now();
      recordStartWallMsRef.current = nowMs;
      lastElapsedUiMsRef.current = nowMs;
      if (teleprompterScrollRef.current) {
        teleprompterScrollRef.current.scrollTop = 0;
      }
      setPhase("recording");
      setInLeadIn(false);
      setElapsedSec(0);

      const beats = analysis?.beatsSec ?? [];
      let beatCursor = 0;
      let lastTickMs = nowMs;
      const tick = () => {
        if (!recorderRef.current || recorderRef.current.state !== "recording") return;
        const curMs = performance.now();
        const dtSec = Math.max(0, (curMs - lastTickMs) / 1000);
        lastTickMs = curMs;
        const elapsed = (curMs - recordStartWallMsRef.current) / 1000;

        // Smooth 60fps DOM updates without triggering 60fps React re-renders
        if (recordProgressBarRef.current) {
          const pct =
            clipLengthSec !== null
              ? Math.min(100, (elapsed / Math.max(1, clipLengthSec)) * 100)
              : Math.min(100, (elapsed / 60) * 100);
          recordProgressBarRef.current.style.width = `${pct}%`;
        }
        if (teleprompterScrollRef.current && teleprompterSpeed > 0) {
          const pxPerSec = teleprompterSpeed === 1 ? 18 : teleprompterSpeed === 2 ? 32 : 50;
          teleprompterScrollRef.current.scrollTop += pxPerSec * dtSec;
        }

        // Throttle React HUD clock state updates to 4Hz (250ms) with O(1) amortized beat pointer
        if (curMs - lastElapsedUiMsRef.current >= 250) {
          lastElapsedUiMsRef.current = curMs;
          setElapsedSec(elapsed);
          if (beats.length > 0 && audioRef.current) {
            const curT = audioRef.current.currentTime;
            if (beatCursor > 0 && beats[beatCursor - 1]! > curT) {
              beatCursor = 0;
            }
            while (beatCursor < beats.length && beats[beatCursor]! <= curT - 0.14) {
              beatCursor++;
            }
            const candidate = beats[beatCursor];
            setBeatPulse(candidate !== undefined && curT >= candidate && curT - candidate < 0.14);
          }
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
      const safeSlug = trackLabel.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 24);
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
        mirrored: mirrorPreview,
      };

      setActiveTake(newTake);
      setTrimMode(clipLengthSec !== null && measuredDuration <= 24 ? "exact" : "ai");
      if (clipLengthSec === null && measuredDuration >= 35) {
        setSubmitBehavior("pack");
      }
      setPhase("preview");
    };

    recorderRef.current = recorder;

    // Ensure audio is playing unmuted at the right point right as recording starts (Music Sync)
    if (audio && !recordMicAudio) {
      audio.muted = false;
      if (audio.paused) {
        audio.currentTime = Math.max(0, startSec);
        void audio.play().catch(() => {});
      }
    }
    recorder.start(250);
  }, [
    analysis?.beatsSec,
    clipLengthSec,
    recordMicAudio,
    startSec,
    stopRecording,
    teleprompterSpeed,
    trackLabel,
  ]);

  const handleStartCapture = () => {
    if (savedTakes.length >= MAX_TAKES) {
      toast.error(`Maximum ${MAX_TAKES} takes reached for one session.`);
      return;
    }
    const audio = audioRef.current;
    const isMicOnly = recordMicAudio || !audio;
    if (!cameraReady || (!audio && !recordMicAudio)) {
      toast.error("Wait for camera & audio to finish loading.");
      return;
    }

    stopAudition();

    if (isMicOnly) {
      if (countdownSetting === 0) {
        beginMediaRecording();
        return;
      }
      setPhase("countdown");
      setCountdownRemaining(countdownSetting);
      setInLeadIn(false);
      let remaining = countdownSetting;
      countdownTimerRef.current = setInterval(() => {
        remaining -= 1;
        if (remaining > 0) {
          setCountdownRemaining(remaining);
        } else {
          if (countdownTimerRef.current) {
            clearInterval(countdownTimerRef.current);
            countdownTimerRef.current = null;
          }
          beginMediaRecording();
        }
      }, 1000);
      return;
    }

    // Unlock audio immediately inside the user click gesture (critical for iOS Safari / Android)
    const leadInSec = leadInEnabled && countdownSetting >= 2 && startSec >= 2 ? 2 : 0;

    if (countdownSetting === 0 && audio) {
      audio.muted = false;
      audio.currentTime = Math.max(0, startSec);
      void audio
        .play()
        .then(() => beginMediaRecording())
        .catch(() => toast.error("Could not start audio playback"));
      return;
    }

    // Unlock silently while waiting for lead-in, or start lead-in immediately if countdown == 2
    if (audio) {
      audio.muted = true;
      audio.currentTime = Math.max(0, startSec - leadInSec);
      void audio.play().catch(() => {
        if (countdownTimerRef.current) {
          clearInterval(countdownTimerRef.current);
          countdownTimerRef.current = null;
        }
        setPhase("camera");
        setAudioErrorText("Browser blocked audio playback. Tap Record again to allow synced audio.");
        toast.error("Audio playback was blocked — tap Record again.");
      });
    }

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
            void audioRef.current.play().catch(() => {
              stopRecording();
              setAudioErrorText("Audio playback failed during lead-in. Tap Record to retry.");
              toast.error("Audio failed during lead-in");
            });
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
            void audioRef.current
              .play()
              .then(() => beginMediaRecording())
              .catch(() => {
                setPhase("camera");
                setAudioErrorText("Audio playback failed to start. Tap Record to retry.");
                toast.error("Could not start master audio playback");
              });
            return;
          }
        }
        beginMediaRecording();
      }
    }, 1000);
  };

  // Synced Preview playback controls (unmuted mic playback in Creator Mic mode, clock-locked master audio in Music mode)
  const syncAndPlayPreview = useCallback(
    (take: InternalTake, customLatencyMs = latencyOffsetMs, restart = false) => {
      const video = previewVideoRef.current;
      const audio = audioRef.current;
      if (!video) return;

      if (restart) {
        video.currentTime = 0;
      }

      if (recordMicAudio || !audio) {
        video.muted = false;
        void video
          .play()
          .then(() => setIsPreviewPlaying(true))
          .catch(() => setIsPreviewPlaying(false));
        return;
      }

      video.muted = true;
      const effectiveOffset = Math.max(0, take.rawOffsetSec + customLatencyMs / 1000);
      audio.muted = false;
      audio.currentTime = Math.min(trackDurationSec - 0.1, effectiveOffset + video.currentTime);
      void Promise.all([video.play(), audio.play()])
        .then(() => setIsPreviewPlaying(true))
        .catch(() => setIsPreviewPlaying(false));
    },
    [latencyOffsetMs, recordMicAudio, trackDurationSec],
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

  const handleConfirmRetake = () => {
    pausePreview();
    if (activeTake) {
      if (editingSavedTakeId) {
        // Re-recording a saved take removes it from savedTakes
        setSavedTakes((prev) => prev.filter((t) => t.id !== editingSavedTakeId));
        setEditingSavedTakeId(null);
      }
      URL.revokeObjectURL(activeTake.objectUrl);
      setActiveTake(null);
    }
    setConfirmRetakeOpen(false);
    setPhase("camera");
  };

  const handleSaveAndAddAngle = () => {
    if (!activeTake) return;
    pausePreview();
    if (editingSavedTakeId) {
      setEditingSavedTakeId(null);
      setActiveTake(null);
      setPhase("camera");
      return;
    }
    const taggedTake: InternalTake = currentBatchItem
      ? { ...activeTake, targetPostId: currentBatchItem.postId }
      : activeTake;

    if (isBatchMode && batchRolloutItems) {
      const nextList = [
        ...savedTakes.filter((t) => t.targetPostId !== currentBatchItem?.postId),
        taggedTake,
      ];
      setSavedTakes(nextList);
      setActiveTake(null);
      const nextIdx = batchIndex + 1;
      if (nextIdx < batchRolloutItems.length) {
        const nextItem = batchRolloutItems[nextIdx]!;
        setBatchIndex(nextIdx);
        setStartSec(Math.max(0, nextItem.startSec));
        setTeleprompterText(nextItem.teleprompterScript);
        setPhase("camera");
        toast.success(`Saved Shot ${batchIndex + 1}. Up next: ${nextItem.title}`);
      } else {
        setPhase("camera");
        toast.success(
          `Captured all ${nextList.length} rollout shots! Tap Finish & Upload Batch to render.`,
        );
      }
      return;
    }

    if (savedTakes.length >= 5) {
      toast.info("Maximum 6 takes per session reached.");
    }
    setSavedTakes((prev) => [...prev, taggedTake]);
    setActiveTake(null);
    setPhase("camera");
    toast.success(`Saved Take ${savedTakes.length + 1}. Ready for your next angle!`);
  };

  const handlePreviewSavedTake = (take: InternalTake) => {
    stopAudition();
    setEditingSavedTakeId(take.id);
    setActiveTake(take);
    setPreviewTimeSec(0);
    setTrimMode(take.fixedDurationSec !== null && take.durationSec <= 24 ? "exact" : "ai");
    setPhase("preview");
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
    const activeTagged =
      activeTake && currentBatchItem
        ? { ...activeTake, targetPostId: activeTake.targetPostId ?? currentBatchItem.postId }
        : activeTake;
    const list =
      includeActiveTake && activeTagged
        ? editingSavedTakeId
          ? [...savedTakes]
          : [
              ...(currentBatchItem
                ? savedTakes.filter((t) => t.targetPostId !== currentBatchItem.postId)
                : savedTakes),
              activeTagged,
            ]
        : [...savedTakes];
    if (list.length === 0) return;

    setIsSubmitting(true);
    try {
      const payloads: RecordedTakePayload[] = list.map((t) => ({
        id: t.id,
        blob: t.blob,
        fileName: t.fileName,
        durationSec: t.durationSec,
        detectedOffsetSec: Math.max(0, Number((t.rawOffsetSec + latencyOffsetMs / 1000).toFixed(3))),
        width: t.width,
        height: t.height,
        exactWindow: trimMode === "exact" && t.fixedDurationSec !== null && t.durationSec <= 24,
        targetPostId: t.targetPostId ?? null,
      }));
      if (isBatchMode && onSubmitBatchRollout) {
        const mapped = payloads
          .filter((p): p is RecordedTakePayload & { targetPostId: string } => Boolean(p.targetPostId))
          .map((p) => ({ postId: p.targetPostId, take: p }));
        if (mapped.length > 0) {
          await onSubmitBatchRollout(mapped);
          onClose();
          return;
        }
      }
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

  const requestClose = useCallback(() => {
    if (isSubmitting) return;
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
  }, [activeTake, isSubmitting, onClose, pausePreview, phase, savedTakes.length, stopAudition, stopRecording]);

  // Focus dialog on mount + handle Escape key cleanly
  useEffect(() => {
    dialogRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (confirmCloseOpen || confirmRetakeOpen) return;
        e.preventDefault();
        requestClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [confirmCloseOpen, confirmRetakeOpen, requestClose]);

  const scrubWaveformAtClientX = (clientX: number) => {
    const rect = waveformTrackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const sec = Number((ratio * Math.max(1, trackDurationSec - 2)).toFixed(1));
    stopAudition();
    setStartSec(sec);
  };

  const totalTakeCount = editingSavedTakeId
    ? savedTakes.length
    : savedTakes.length + (activeTake ? 1 : 0);
  const effectiveWindowEnd =
    clipLengthSec !== null
      ? Math.min(trackDurationSec, startSec + clipLengthSec)
      : trackDurationSec;
  const recordProgressPct =
    clipLengthSec !== null
      ? Math.min(100, (elapsedSec / clipLengthSec) * 100)
      : Math.min(100, ((recordAudioOffsetSecRef.current + elapsedSec) / Math.max(1, trackDurationSec)) * 100);

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={`In-App Camera Studio — ${trackLabel}`}
      tabIndex={-1}
      className="fixed inset-0 z-50 flex h-dvh flex-col bg-[#08070d] pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] text-foreground outline-none"
    >
      {/* Top Studio Header Bar */}
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-white/10 bg-black/80 px-3 py-2 backdrop-blur-xl sm:px-5">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex size-8 shrink-0 items-center justify-center border border-violet-400/40 bg-primary/25 text-violet-200">
            <IconCamera className="size-4" />
          </div>
          <div className="min-w-0">
            <p className="truncate text-xs font-bold sm:text-sm">{trackLabel}</p>
            <p className="truncate text-xs text-muted-foreground">
              {track && !recordMicAudio
                ? `${Math.round(analysis?.bpm ?? track.bpm ?? 200)} BPM • Clock-Locked Sync • `
                : "Creator Mic Mode • Direct Voiceover • "}
              <span className="capitalize">{preset}</span> FX
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {totalTakeCount > 0 ? (
            <Badge className="border-violet-400/50 bg-primary/25 text-xs text-violet-100">
              {totalTakeCount}/6 Takes
            </Badge>
          ) : null}

          {phase === "camera" ? (
            <>
              <Button
                type="button"
                size="sm"
                variant={recordMicAudio ? "default" : "outline"}
                onClick={handleToggleMicMode}
                aria-label={recordMicAudio ? "Disable creator microphone" : "Enable creator microphone"}
                aria-pressed={recordMicAudio}
                title={
                  recordMicAudio
                    ? "Creator Mic ON (recording voice/room audio)"
                    : "Music Sync Mode (mic muted so speakers stay loud)"
                }
                className="h-9 px-2.5 text-xs"
              >
                {recordMicAudio ? (
                  <IconMicrophone className="size-4" />
                ) : (
                  <IconMicrophoneOff className="size-4" />
                )}
                <span className="hidden sm:inline">{recordMicAudio ? "Mic On" : "Sync"}</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant={showTeleprompterInput || teleprompterText.trim() ? "default" : "outline"}
                onClick={() => setShowTeleprompterInput((v) => !v)}
                aria-label="Toggle teleprompter hook note"
                title="Add on-screen talking-head prompt / hook reminder"
                className="h-9 px-2 text-xs"
              >
                <span className="text-[0.68rem] font-semibold">Prompt</span>
              </Button>
              <Button
                type="button"
                size="icon"
                variant="outline"
                onClick={handleFlipCamera}
                aria-label="Switch camera"
                title="Switch front / back camera"
              >
                <IconCameraRotate className="size-4" />
              </Button>
              <Button
                type="button"
                size="icon"
                variant={mirrorPreview ? "default" : "outline"}
                onClick={() => setMirrorPreview((v) => !v)}
                aria-label="Toggle mirror preview"
                aria-pressed={mirrorPreview}
                title="Toggle mirror preview"
              >
                <IconFlipHorizontal className="size-4" />
              </Button>
              <Button
                type="button"
                size="sm"
                variant={safeZoneMode !== "off" ? "default" : "outline"}
                onClick={() => {
                  const idx = SAFE_ZONE_CYCLE.indexOf(safeZoneMode);
                  setSafeZoneMode(SAFE_ZONE_CYCLE[(idx + 1) % SAFE_ZONE_CYCLE.length]!);
                }}
                aria-label={`Safe zone overlay: ${safeZoneMode === "off" ? "Off" : safeZoneMode}`}
                title="Cycle IG Reels / TikTok / YT Shorts safe-zone guide"
                className="h-9 px-2.5 text-xs"
              >
                <IconFrame className="size-4" />
                <span className="hidden sm:inline">
                  {safeZoneMode === "off"
                    ? "Guide: Off"
                    : safeZoneMode === "instagram_reels"
                      ? "IG"
                      : safeZoneMode === "tiktok"
                        ? "TikTok"
                        : "YT"}
                </span>
              </Button>
            </>
          ) : null}

          <Button
            type="button"
            size="icon"
            variant="ghost"
            disabled={isSubmitting}
            onClick={requestClose}
            aria-label="Close Camera Studio"
            title="Close Camera Studio (Esc)"
          >
            <IconX className="size-4" />
          </Button>
        </div>
      </header>

      {/* Batch-Film Rollout Playlist Strip */}
      {isBatchMode && currentBatchItem && batchRolloutItems ? (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-primary/35 bg-primary/15 px-3 py-2 text-xs sm:px-5">
          <div className="min-w-0 space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <Badge className="border-violet-400/55 bg-primary/30 font-mono text-[10px] text-violet-100">
                Batch-Film {batchIndex + 1}/{batchRolloutItems.length}
              </Badge>
              <span className="truncate font-semibold text-foreground">
                {currentBatchItem.title}
              </span>
            </div>
            <p className="truncate text-[11px] text-violet-200/85">
              Hook: &ldquo;{currentBatchItem.hookText}&rdquo;
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            {batchIndex + 1 < batchRolloutItems.length ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={phase === "recording" || phase === "countdown" || isSubmitting}
                onClick={() => {
                  const nextIdx = batchIndex + 1;
                  const nextItem = batchRolloutItems[nextIdx]!;
                  setBatchIndex(nextIdx);
                  setStartSec(Math.max(0, nextItem.startSec));
                  setTeleprompterText(nextItem.teleprompterScript);
                }}
              >
                Skip Shot →
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Audio Error Banner */}
      {audioErrorText ? (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-destructive/50 bg-destructive/15 px-3 py-2 text-xs text-rose-200 sm:px-5"
        >
          <span className="inline-flex items-center gap-2">
            <IconAlertTriangle className="size-4 shrink-0 text-rose-300" />
            <span>{audioErrorText}</span>
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setAudioReloadNonce((n) => n + 1)}
          >
            <IconRefresh className="size-3.5" />
            <span>Retry Audio</span>
          </Button>
        </div>
      ) : null}

      {/* Upload Progress Banner (visible above z-50 overlay) */}
      {isSubmitting && uploadStatusText ? (
        <div
          role="status"
          className="flex shrink-0 items-center justify-center gap-2 border-b border-violet-400/40 bg-primary/20 px-3 py-2 text-xs font-medium text-violet-100"
        >
          <IconLoader2 className="size-4 animate-spin" />
          <span>{uploadStatusText}</span>
        </div>
      ) : null}

      {/* Center Stage: Live Camera OR Synced Take Preview (strict 9:16 aspect ratio without stretch) */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-black p-2 sm:p-4">
        <div
          className={cn(
            "relative aspect-9/16 max-h-full max-w-full w-[min(100%,calc((100dvh-16rem)*9/16))] overflow-hidden border bg-black transition-shadow duration-75",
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

              {/* Unified 9:16 Safe-Zone Guide (IG Reels / TikTok / YT Shorts + 1:1 crop) */}
              {safeZoneMode !== "off" && cameraReady && !cameraError ? (
                <SafeZoneOverlay mode={safeZoneMode} />
              ) : null}

              {/* Multiline Auto-Scrolling Teleprompter (Positioned cleanly BELOW Recording HUD) */}
              {teleprompterText.trim() && cameraReady && !cameraError ? (
                <div
                  ref={teleprompterScrollRef}
                  className={cn(
                    "pointer-events-none absolute top-14 right-3 left-3 z-15 max-h-28 overflow-hidden rounded-lg border border-primary/45 bg-black/75 px-3.5 py-2.5 text-center leading-relaxed font-medium whitespace-pre-wrap text-white shadow-lg backdrop-blur-md",
                    teleprompterSize === "sm"
                      ? "text-xs"
                      : teleprompterSize === "lg"
                        ? "text-base"
                        : "text-sm",
                  )}
                >
                  {teleprompterText}
                </div>
              ) : null}

              {showTeleprompterInput && phase === "camera" ? (
                <div className="absolute right-3 bottom-3 left-3 z-25 space-y-2 rounded-xl border border-border/80 bg-[#12101c]/95 p-3 shadow-2xl backdrop-blur-xl">
                  <Textarea
                    rows={3}
                    value={teleprompterText}
                    onChange={(e) => setTeleprompterText(e.target.value)}
                    placeholder="Write your talking points or hook script (multi-line supported)..."
                    className="min-h-18 bg-background/90 text-xs"
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[0.7rem]">
                    <div className="flex items-center gap-1">
                      <span className="text-muted-foreground">Scroll:</span>
                      {(
                        [
                          { v: 0, l: "Off" },
                          { v: 1, l: "Slow" },
                          { v: 2, l: "Med" },
                          { v: 3, l: "Fast" },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.v}
                          type="button"
                          onClick={() => setTeleprompterSpeed(opt.v)}
                          className={cn(
                            "cursor-pointer rounded px-1.5 py-0.5 font-medium transition-colors",
                            teleprompterSpeed === opt.v
                              ? "bg-primary text-primary-foreground"
                              : "bg-muted text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {opt.l}
                        </button>
                      ))}
                    </div>
                    <div className="flex items-center gap-1">
                      {(["sm", "md", "lg"] as const).map((sz) => (
                        <button
                          key={sz}
                          type="button"
                          onClick={() => setTeleprompterSize(sz)}
                          className={cn(
                            "cursor-pointer rounded px-1.5 py-0.5 uppercase font-medium transition-colors",
                            teleprompterSize === sz
                              ? "bg-primary text-primary-foreground"
                              : "bg-muted text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {sz}
                        </button>
                      ))}
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => setShowTeleprompterInput(false)}
                      >
                        Done
                      </Button>
                    </div>
                  </div>
                </div>
              ) : null}

              {/* Countdown Overlay */}
              {phase === "countdown" ? (
                <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-black/45 backdrop-blur-[2px]">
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
                    size="sm"
                    variant="outline"
                    className="mt-2 min-h-10 bg-black/60 px-4"
                    onClick={stopRecording}
                  >
                    Cancel
                  </Button>
                </div>
              ) : null}

              {/* Active Recording HUD */}
              {phase === "recording" ? (
                <>
                  <div className="absolute inset-x-0 top-0 z-20 h-1.5 bg-white/15">
                    <div
                      ref={recordProgressBarRef}
                      className="h-full bg-rose-500"
                      style={{ width: `${recordProgressPct}%` }}
                    />
                  </div>
                  <div className="absolute top-3 left-3 z-20 flex items-center gap-2 border border-rose-500/60 bg-black/75 px-2.5 py-1 text-xs font-bold text-white backdrop-blur-md">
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
                muted={!recordMicAudio && Boolean(audioUrl)}
                onTimeUpdate={(e) => setPreviewTimeSec(e.currentTarget.currentTime)}
                onEnded={() => {
                  setPreviewTimeSec(0);
                  syncAndPlayPreview(activeTake, latencyOffsetMs, true);
                }}
                onClick={() => {
                  if (isPreviewPlaying) pausePreview();
                  else syncAndPlayPreview(activeTake, latencyOffsetMs, false);
                }}
                className={cn(
                  "size-full cursor-pointer object-cover",
                  activeTake.mirrored && "-scale-x-100",
                )}
              />

              <div className="pointer-events-none absolute top-3 left-3 z-10 flex flex-wrap items-center gap-1.5">
                <Badge className="border-emerald-500/50 bg-black/80 text-xs text-emerald-300 backdrop-blur-md">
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
                className="absolute right-3 bottom-3 z-10 flex size-11 cursor-pointer items-center justify-center border border-white/25 bg-black/75 text-white backdrop-blur-md transition-colors hover:bg-black"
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

      {/* Bottom Studio Control Deck (bounded height + scroll safe on 375px portrait) */}
      <footer className="max-h-[44dvh] shrink-0 overflow-y-auto border-t border-white/10 bg-[#0f0d18]/95 px-3 py-3 backdrop-blur-2xl sm:px-5">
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
              {/* Preview Scrubber Bar */}
              <div className="flex items-center gap-2 text-xs">
                <span className="w-10 font-mono text-muted-foreground tabular-nums">
                  {formatSec(previewTimeSec)}
                </span>
                <input
                  type="range"
                  aria-label="Preview playback position"
                  min={0}
                  max={Math.max(0.5, activeTake.durationSec)}
                  step={0.1}
                  value={Math.min(previewTimeSec, activeTake.durationSec)}
                  onChange={(e) => {
                    const nextT = Number(e.target.value);
                    setPreviewTimeSec(nextT);
                    if (previewVideoRef.current) previewVideoRef.current.currentTime = nextT;
                    if (audioRef.current) {
                      const effectiveOffset = Math.max(
                        0,
                        activeTake.rawOffsetSec + latencyOffsetMs / 1000,
                      );
                      audioRef.current.currentTime = Math.min(
                        trackDurationSec - 0.1,
                        effectiveOffset + nextT,
                      );
                    }
                  }}
                  className="h-1.5 flex-1 cursor-pointer accent-primary"
                />
                <span className="w-10 text-right font-mono text-muted-foreground tabular-nums">
                  {formatSec(activeTake.durationSec)}
                </span>
              </div>

              {/* Sync Fine-Tune Slider + ±20ms / ±50ms Steppers */}
              <div className="flex flex-wrap items-center gap-2 border border-border/70 bg-background/70 px-3 py-2 text-xs">
                <div className="flex items-center gap-1.5 text-muted-foreground">
                  <IconClock className="size-3.5 text-violet-300" />
                  <span className="font-semibold text-foreground">Sync Fine-Tune</span>
                  <span className="font-mono text-xs text-violet-300">
                    {latencyOffsetMs > 0 ? `+${latencyOffsetMs}ms` : `${latencyOffsetMs}ms`}
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 px-1.5 font-mono text-xs"
                    onClick={() => handleLatencyChange(latencyOffsetMs - 50)}
                  >
                    -50
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 px-1.5 font-mono text-xs"
                    onClick={() => handleLatencyChange(latencyOffsetMs - 20)}
                  >
                    -20
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 px-1.5 font-mono text-xs"
                    onClick={() => handleLatencyChange(latencyOffsetMs + 20)}
                  >
                    +20
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 px-1.5 font-mono text-xs"
                    onClick={() => handleLatencyChange(latencyOffsetMs + 50)}
                  >
                    +50
                  </Button>
                </div>
                <input
                  type="range"
                  aria-label="Audio sync fine-tune in milliseconds"
                  min={-300}
                  max={300}
                  step={10}
                  value={latencyOffsetMs}
                  onChange={(e) => handleLatencyChange(Number(e.target.value))}
                  className="h-1.5 min-w-28 flex-1 cursor-pointer accent-primary"
                />
                {latencyOffsetMs !== 0 ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs"
                    onClick={() => handleLatencyChange(0)}
                  >
                    Reset
                  </Button>
                ) : (
                  <span className="hidden text-xs text-muted-foreground sm:inline">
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
                        "min-h-8 cursor-pointer px-2.5 py-1 text-xs font-semibold transition-colors",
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
                        "min-h-8 cursor-pointer px-2.5 py-1 text-xs font-semibold transition-colors",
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
                          "min-h-8 cursor-pointer px-2.5 py-1 text-xs font-semibold transition-colors",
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
                            "min-h-8 cursor-pointer px-2 py-1 text-xs font-semibold transition-colors",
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
                  <div className="flex flex-col items-end gap-1">
                    <div className="inline-flex items-center border border-border/75 bg-background/80 p-0.5">
                      <button
                        type="button"
                        onClick={() => setTrimMode("exact")}
                        disabled={activeTake.durationSec > 24}
                        title="Keep the exact section you filmed and add beat-synced FX"
                        className={cn(
                          "min-h-8 cursor-pointer px-2.5 py-1 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40",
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
                          "min-h-8 cursor-pointer px-2.5 py-1 text-xs font-semibold transition-colors",
                          trimMode === "ai"
                            ? "bg-primary text-primary-foreground"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        Let AI Trim
                      </button>
                    </div>
                    {activeTake.durationSec > 24 ? (
                      <span className="text-xs text-muted-foreground">
                        AI Trim required for takes over 24s
                      </span>
                    ) : null}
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
                  onClick={() => setConfirmRetakeOpen(true)}
                >
                  <IconRefresh className="size-4" />
                  <span>Retake</span>
                </Button>

                <div className="flex flex-wrap items-center gap-2">
                  {editingSavedTakeId ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isSubmitting}
                      onClick={handleSaveAndAddAngle}
                    >
                      <span>Back to Camera</span>
                    </Button>
                  ) : savedTakes.length < 5 ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isSubmitting}
                      onClick={handleSaveAndAddAngle}
                    >
                      <IconPlus className="size-4" />
                      <span>
                        {isBatchMode && batchRolloutItems && batchIndex + 1 < batchRolloutItems.length
                          ? `Save & Next Shot (${batchIndex + 2}/${batchRolloutItems.length})`
                          : `Add Another Angle (${totalTakeCount}/6)`}
                      </span>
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
              {/* Saved Takes Strip (tap any pill to re-preview + choose output mode) */}
              {savedTakes.length > 0 ? (
                <div className="space-y-2 border border-violet-400/35 bg-primary/12 px-3 py-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="inline-flex items-center gap-1 font-semibold text-violet-200">
                        <IconArrowsShuffle className="size-3.5" />
                        <span>Saved Takes:</span>
                      </span>
                      {savedTakes.map((t, idx) => (
                        <span
                          key={t.id}
                          className="inline-flex items-center border border-border/70 bg-background/80 text-xs"
                        >
                          <button
                            type="button"
                            onClick={() => handlePreviewSavedTake(t)}
                            title={`Preview Take #${idx + 1}`}
                            className="inline-flex min-h-8 cursor-pointer items-center gap-1 px-2 hover:bg-card/70 hover:text-violet-200"
                          >
                            <IconPlayerPlay className="size-3 text-violet-300" />
                            <span>
                              #{idx + 1} ({formatSec(t.rawOffsetSec)} · {t.durationSec.toFixed(0)}s)
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemoveSavedTake(t.id)}
                            aria-label={`Remove take ${idx + 1}`}
                            className="inline-flex size-8 cursor-pointer items-center justify-center border-l border-border/60 text-muted-foreground hover:bg-destructive/15 hover:text-rose-300"
                          >
                            <IconTrash className="size-3.5" />
                          </button>
                        </span>
                      ))}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <div className="inline-flex items-center border border-border/75 bg-background/80 p-0.5">
                        <button
                          type="button"
                          onClick={() => setSubmitBehavior("mashup")}
                          className={cn(
                            "min-h-7 cursor-pointer px-2 text-xs font-semibold transition-colors",
                            submitBehavior === "mashup"
                              ? "bg-primary text-primary-foreground"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {savedTakes.length > 1 ? "Mashup" : "1 Video"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setSubmitBehavior("pack")}
                          className={cn(
                            "min-h-7 cursor-pointer px-2 text-xs font-semibold transition-colors",
                            submitBehavior === "pack"
                              ? "bg-primary text-primary-foreground"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          Pack
                        </button>
                        {savedTakes.length > 1 ? (
                          <button
                            type="button"
                            onClick={() => setSubmitBehavior("separate")}
                            className={cn(
                              "min-h-7 cursor-pointer px-2 text-xs font-semibold transition-colors",
                              submitBehavior === "separate"
                                ? "bg-primary text-primary-foreground"
                                : "text-muted-foreground hover:text-foreground",
                            )}
                          >
                            Separate
                          </button>
                        ) : null}
                      </div>

                      <Button
                        type="button"
                        size="sm"
                        disabled={isSubmitting}
                        onClick={() => void handleFinalizeAndSend(false)}
                      >
                        {isSubmitting ? (
                          <IconLoader2 className="size-3.5 animate-spin" />
                        ) : (
                          <IconSend className="size-3.5" />
                        )}
                        <span>
                          Send {savedTakes.length} Take{savedTakes.length > 1 ? "s" : ""}
                        </span>
                      </Button>
                    </div>
                  </div>
                </div>
              ) : null}

              {/* Smart Section Picker: 1-Tap Drop/Highlight Chips + Single Pointer-Draggable Waveform Slider */}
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
                        "min-h-8 cursor-pointer border px-2.5 py-1 text-xs font-semibold transition-colors",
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
                            "min-h-8 cursor-pointer border px-2.5 py-1 text-xs font-semibold transition-colors",
                            isActive
                              ? "border-violet-400 bg-primary text-primary-foreground"
                              : isHighlight
                                ? "border-fuchsia-500/40 bg-fuchsia-500/12 text-fuchsia-200 hover:bg-fuchsia-500/25"
                                : "border-border/70 bg-background/70 text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {isHighlight ? d.label || "Highlight" : d.label.replace(/\s*\/\s*Kick Switch/i, "")}{" "}
                          ({formatSec(d.dropImpactSec)})
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span className="font-mono text-foreground">
                      {formatSec(startSec)} – {formatSec(effectiveWindowEnd)}
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={audioStatus === "error"}
                      onClick={toggleAudition}
                    >
                      {isAuditioning ? (
                        <IconPlayerPause className="size-3.5" />
                      ) : (
                        <IconPlayerPlay className="size-3.5" />
                      )}
                      <span>{isAuditioning ? "Stop" : "Hear"}</span>
                    </Button>
                  </div>
                </div>

                {/* Single Pointer-Draggable Waveform Slider (0 Tab Traps, Full Track Downsampling) */}
                <div className="relative">
                  {downsampledWaveformBars.length > 0 ? (
                    <div
                      ref={waveformTrackRef}
                      role="slider"
                      tabIndex={0}
                      aria-label="Recording start position"
                      aria-valuemin={0}
                      aria-valuemax={Math.max(1, Math.floor(trackDurationSec))}
                      aria-valuenow={Math.round(startSec)}
                      aria-valuetext={`${formatSec(startSec)} to ${formatSec(effectiveWindowEnd)}`}
                      onKeyDown={(e) => {
                        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                          e.preventDefault();
                          const step = e.shiftKey ? 5 : 1;
                          const delta = e.key === "ArrowLeft" ? -step : step;
                          stopAudition();
                          setStartSec((prev) =>
                            Number(
                              Math.max(0, Math.min(trackDurationSec - 2, prev + delta)).toFixed(1),
                            ),
                          );
                        }
                      }}
                      onPointerDown={(e) => {
                        isScrubbingWaveformRef.current = true;
                        try {
                          e.currentTarget.setPointerCapture(e.pointerId);
                        } catch {
                          // ignore
                        }
                        scrubWaveformAtClientX(e.clientX);
                      }}
                      onPointerMove={(e) => {
                        if (!isScrubbingWaveformRef.current) return;
                        scrubWaveformAtClientX(e.clientX);
                      }}
                      onPointerUp={() => {
                        isScrubbingWaveformRef.current = false;
                      }}
                      onPointerCancel={() => {
                        isScrubbingWaveformRef.current = false;
                      }}
                      className="relative flex h-11 w-full cursor-ew-resize items-end gap-[2px] overflow-hidden border border-border/70 bg-background/80 px-1 py-1.5 select-none touch-none focus-visible:ring-2 focus-visible:ring-violet-400/70 focus-visible:outline-none"
                    >
                      {downsampledWaveformBars.map((amp, idx) => {
                        const barTime =
                          ((idx + 0.5) / downsampledWaveformBars.length) * trackDurationSec;
                        const inWindow = barTime >= startSec && barTime <= effectiveWindowEnd;
                        return (
                          <span
                            key={idx}
                            aria-hidden="true"
                            style={{ height: `${Math.round(amp * 100)}%` }}
                            className={cn(
                              "pointer-events-none flex-1 transition-colors",
                              inWindow ? "bg-violet-400" : "bg-muted-foreground/30",
                            )}
                          />
                        );
                      })}
                      {(analysis?.drops ?? []).map((drop, idx) => {
                        const pct = Math.max(
                          0,
                          Math.min(100, (drop.dropImpactSec / Math.max(1, trackDurationSec)) * 100),
                        );
                        return (
                          <span
                            key={drop.id || idx}
                            aria-hidden="true"
                            style={{ left: `${pct}%` }}
                            className={cn(
                              "pointer-events-none absolute inset-y-0 w-0.5",
                              (drop.kind ?? "drop") === "drop"
                                ? "bg-amber-400/85"
                                : "bg-fuchsia-400/80",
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
                  <div className="inline-flex h-9 items-center border border-border/75 bg-background/80 p-0.5">
                    {LENGTH_OPTIONS.map((opt) => (
                      <button
                        key={opt.label}
                        type="button"
                        onClick={() => setClipLengthSec(opt.sec)}
                        className={cn(
                          "h-full cursor-pointer px-2.5 text-xs font-semibold transition-colors",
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
                  <div className="inline-flex h-9 items-center border border-border/75 bg-background/80 p-0.5">
                    {TIMER_OPTIONS.map((sec) => (
                      <button
                        key={sec}
                        type="button"
                        onClick={() => setCountdownSetting(sec)}
                        title={sec === 0 ? "Start immediately" : `${sec}-second countdown`}
                        className={cn(
                          "h-full cursor-pointer px-2.5 text-xs font-semibold transition-colors",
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
                    <label className="inline-flex min-h-9 cursor-pointer items-center gap-2 text-xs text-muted-foreground select-none">
                      <Switch
                        size="sm"
                        checked={leadInEnabled}
                        onCheckedChange={setLeadInEnabled}
                      />
                      <span>2s music lead-in</span>
                    </label>
                  ) : null}
                </div>

                {/* Primary Record Shutter Button (6-take cap enforced) */}
                <Button
                  type="button"
                  size="lg"
                  disabled={
                    !cameraReady ||
                    Boolean(cameraError) ||
                    audioStatus === "error" ||
                    phase === "countdown" ||
                    savedTakes.length >= MAX_TAKES
                  }
                  onClick={handleStartCapture}
                  className="border-rose-500 bg-rose-600 px-5 font-bold text-white hover:bg-rose-500"
                >
                  <IconPlayerRecordFilled className="size-4" />
                  <span>
                    {savedTakes.length >= MAX_TAKES
                      ? `Max ${MAX_TAKES} Takes Reached`
                      : savedTakes.length > 0
                        ? `Record Take ${savedTakes.length + 1}`
                        : "Record"}
                  </span>
                </Button>
              </div>
            </div>
          )}
        </div>
      </footer>

      <ConfirmActionDialog
        open={confirmRetakeOpen}
        onOpenChange={setConfirmRetakeOpen}
        title="Discard this take and re-record?"
        description="This recorded take will be permanently discarded so you can record a fresh take."
        confirmLabel="Discard & Retake"
        cancelLabel="Keep Take"
        variant="destructive"
        onConfirm={handleConfirmRetake}
      />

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
