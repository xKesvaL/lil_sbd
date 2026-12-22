import {
  IconArrowLeft,
  IconArrowRight,
  IconBuilding,
  IconCalendarClock,
  IconCamera,
  IconCheck,
  IconDisc,
  IconLayoutGrid,
  IconLoader2,
  IconMusic,
  IconPlugConnected,
  IconSparkles,
  IconUpload,
  IconVideo,
  IconWand,
  IconWaveSine,
} from "@tabler/icons-react";
import { useId, useRef, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@lilsbd/ui/components/badge";
import { Button } from "@lilsbd/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@lilsbd/ui/components/dialog";
import { Input } from "@lilsbd/ui/components/input";
import { Label } from "@lilsbd/ui/components/label";
import { Progress } from "@lilsbd/ui/components/progress";
import { Textarea } from "@lilsbd/ui/components/textarea";
import type { ArtistProfileRecord } from "@lilsbd/db/schema";
import { cn } from "@lilsbd/ui/lib/utils";
import { uploadMediaWithOptimization } from "#/lib/chunked-uploader";
import {
  completeOnboardingServerFn,
  createAutopilotDraftServerFn,
} from "#/server/socials";

interface DirectUploadResult {
  videoUrl: string;
  videoFileName?: string;
  videoSizeBytes?: number;
}

interface StudioWalkthroughModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  profile: ArtistProfileRecord;
  organizationKind?: "solo_artist" | "label" | "agency";
  onSkip: () => void;
  onRefresh: () => Promise<void>;
  onNavigateCreate: (quick?: "record" | "upload") => void;
  onNavigateTracks: () => void;
  onNavigateQueue: () => void;
  onNavigateChannels: () => void;
}

const CAPABILITY_PILLARS = [
  {
    id: "audio_brain",
    title: "Beat-Synced Auto-Edit",
    subtitle: "Audio Brain + Master Swap",
    Icon: IconWaveSine,
    highlight: "Drop raw phone clips + a WAV/MP3 master",
    description:
      "Studio detects exact BPM and drop timestamps, swaps noisy room audio for your clean master, and cuts camera angles on the beat with kinetic FX.",
    tags: ["Auto BPM & Drops", "Clean Master Swap", "Multi-Take Cuts"],
  },
  {
    id: "ai_director",
    title: "AI Director & Safe Zones",
    subtitle: "Hooks, Captions & Framing",
    Icon: IconWand,
    highlight: "Platform-native copy without staring at a blank page",
    description:
      "Generates on-screen hooks, tailored IG Reels / TikTok / YT Shorts copy, hashtags, and previews live captions right inside realistic platform safe-zone guides.",
    tags: ["AI Hooks & Copy", "IG / TT / YT Safe Zones", "Cover Frame Picker"],
  },
  {
    id: "creator_studio",
    title: "Creator Brand & Camera",
    subtitle: "Mic-Only + Teleprompter",
    Icon: IconCamera,
    highlight: "Artists are brands too — no track required",
    description:
      "Record talking-head vlogs, studio breakdowns, or release announcements right in the browser with an auto-scrolling teleprompter and unmuted mic preview.",
    tags: ["Scrolling Teleprompter", "Creator Brand Mode", "No Track Needed"],
  },
  {
    id: "queue_review",
    title: "Visual Grid & Client Review",
    subtitle: "Calendar + Frame.io Links",
    Icon: IconCalendarClock,
    highlight: "Plan weeks ahead & share no-login review links",
    description:
      "Preview your 3-column Instagram phone grid, drag-and-drop your Week/Month calendar, and send frame-accurate timestamp review links to labels or collaborators.",
    tags: ["Phone-Frame IG Grid", "Week/Month D&D", "No-Login Review Links"],
  },
] as const;

export function StudioWalkthroughModal({
  open,
  onOpenChange,
  profile,
  organizationKind = "solo_artist",
  onSkip,
  onRefresh,
  onNavigateCreate,
  onNavigateTracks,
  onNavigateQueue,
  onNavigateChannels,
}: StudioWalkthroughModalProps) {
  const idPrefix = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [activePillarId, setActivePillarId] =
    useState<(typeof CAPABILITY_PILLARS)[number]["id"]>("audio_brain");

  // Step 2: Identity & Mode
  const [orgKind, setOrgKind] = useState<"solo_artist" | "label">(
    organizationKind === "label" ? "label" : "solo_artist",
  );
  const [stageName, setStageName] = useState(profile.stageName || "");
  const [genre, setGenre] = useState(profile.genre || "Electronic / Pop");
  const [defaultMode, setDefaultMode] = useState<"music" | "creator_brand">(
    profile.defaultContentMode === "creator_brand" ? "creator_brand" : "music",
  );
  const [brandVoice, setBrandVoice] = useState(profile.brandVoice || "");
  const [isSavingProfile, setIsSavingProfile] = useState(false);

  // Step 3: Try First Video Upload (Zero Social Connections Required!)
  const [clipNote, setClipNote] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadPct, setUploadPct] = useState<number>(0);
  const [uploadStage, setUploadStage] = useState<string>("");
  const [createdDraftTitle, setCreatedDraftTitle] = useState<string | null>(null);

  const activePillar =
    CAPABILITY_PILLARS.find((p) => p.id === activePillarId) ?? CAPABILITY_PILLARS[0];

  const handleSaveIdentityAndAdvance = async () => {
    setIsSavingProfile(true);
    try {
      const detectedTz =
        typeof Intl !== "undefined"
          ? Intl.DateTimeFormat().resolvedOptions().timeZone
          : undefined;
      await completeOnboardingServerFn({
        data: {
          organizationKind: orgKind,
          stageName: stageName.trim() || profile.stageName || "Artist Studio",
          genre: genre.trim() || "Electronic / Pop",
          brandVoice: brandVoice.trim(),
          defaultContentMode: defaultMode,
          timezone: detectedTz,
        },
      });
      await onRefresh();
      setStep(3);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save workspace identity");
    } finally {
      setIsSavingProfile(false);
    }
  };

  const handleFirstVideoFile = async (file: File) => {
    if (!file.type.startsWith("video/")) {
      toast.error("Pick a video file (.mp4, .mov, or .webm) to try your first draft.");
      return;
    }
    setIsUploading(true);
    setUploadPct(5);
    setUploadStage("Preparing video...");
    try {
      const uploaded = await uploadMediaWithOptimization<DirectUploadResult>({
        file,
        purpose: "direct",
        onProgress: (ev) => {
          setUploadPct(Math.max(8, Math.min(95, ev.stagePct)));
          setUploadStage(ev.label);
        },
      });
      if (!uploaded?.videoUrl) {
        throw new Error("Upload did not return a video URL.");
      }
      setUploadPct(96);
      setUploadStage("Generating AI hook, caption & Review Inbox card...");
      await createAutopilotDraftServerFn({
        data: {
          catalogItemId: null,
          contentMode: defaultMode,
          creatorNotes: clipNote.trim() || undefined,
          useAiCopy: true,
          videoUrl: uploaded.videoUrl,
          videoFileName: uploaded.videoFileName || file.name,
          videoSizeBytes: uploaded.videoSizeBytes ?? file.size,
          platforms: ["instagram_reels", "tiktok", "youtube_shorts"],
          editMode: "manual",
        },
      });
      setCreatedDraftTitle(file.name.replace(/\.[^/.]+$/, ""));
      setUploadPct(100);
      await onRefresh();
      toast.success("Your first video is live in Review Inbox!");
      setStep(4);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not upload your test video");
    } finally {
      setIsUploading(false);
      setUploadStage("");
    }
  };

  const handleSkipAll = () => {
    onSkip();
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto rounded-xl border border-border/80 bg-popover p-0 sm:max-w-2xl">
        {/* Header with Progress & Always-Visible Skip */}
        <div className="border-b border-border/70 px-6 py-4">
          <DialogHeader className="space-y-2">
            <div className="flex items-center justify-between gap-2 pr-6">
              <DialogTitle className="flex items-center gap-2 text-base font-semibold">
                <span className="flex size-7 items-center justify-center rounded-lg border border-primary/40 bg-primary/18 text-violet-300">
                  <IconSparkles className="size-4" />
                </span>
                <span>
                  {step === 1
                    ? "Welcome to Social Autopilot Studio"
                    : step === 2
                      ? "Tailor Your Artist / Brand Profile"
                      : step === 3
                        ? "Add Your First Video — Try It Out"
                        : "Your First Draft Is Ready!"}
                </span>
              </DialogTitle>
              <Badge variant="outline" className="font-mono text-[0.7rem]">
                Step {step} / 4
              </Badge>
            </div>
            <DialogDescription className="text-xs">
              {step === 1
                ? "Everything you need to turn raw clips and tracks into scheduled short-form drops — no social accounts required to test."
                : step === 2
                  ? "Sets your AI Director voice, default creation mode, and Audio Brain defaults. You can change any of these later."
                  : step === 3
                    ? "Drop any short vertical video right here (no IG/TikTok/YouTube login needed) to see AI copy, Safe Zones, and Review Inbox in action."
                    : "Your video is ready to preview with live platform Safe Zones, caption editing, and shareable client review links."}
            </DialogDescription>
            <Progress value={(step / 4) * 100} className="h-1.5" />
          </DialogHeader>
        </div>

        {/* Step Body */}
        <div className="space-y-5 px-6 py-5">
          {/* STEP 1: INTERACTIVE CAPABILITY SHOWCASE */}
          {step === 1 ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/8 px-3.5 py-2 text-xs text-emerald-200">
                <IconCheck className="size-4 shrink-0 text-emerald-300" />
                <span>
                  <strong className="text-emerald-100">Zero connections needed</strong> to try the
                  full editing, AI copy, Safe-Zone preview, and Review workflow.
                </span>
              </div>

              <div className="grid gap-2.5 sm:grid-cols-2">
                {CAPABILITY_PILLARS.map((pillar) => {
                  const active = pillar.id === activePillarId;
                  return (
                    <button
                      key={pillar.id}
                      type="button"
                      onClick={() => setActivePillarId(pillar.id)}
                      className={cn(
                        "flex cursor-pointer items-start gap-3 rounded-xl border p-3.5 text-left transition-all focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                        active
                          ? "border-primary/65 bg-primary/14 shadow-sm"
                          : "border-border/70 bg-background/55 hover:border-border hover:bg-card/80",
                      )}
                    >
                      <span
                        className={cn(
                          "mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border",
                          active
                            ? "border-primary/45 bg-primary/25 text-violet-200"
                            : "border-border/70 bg-card text-muted-foreground",
                        )}
                      >
                        <pillar.Icon className="size-4" />
                      </span>
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-foreground">{pillar.title}</p>
                        <p className="text-[0.7rem] text-muted-foreground">{pillar.subtitle}</p>
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Active Capability Detail Card */}
              <div className="space-y-2.5 rounded-xl border border-primary/35 bg-gradient-to-br from-primary/12 via-card/85 to-background/80 p-4">
                <div className="flex items-center gap-2 text-xs font-semibold text-violet-200">
                  <activePillar.Icon className="size-4" />
                  <span>{activePillar.highlight}</span>
                </div>
                <p className="text-xs leading-relaxed text-foreground/90">
                  {activePillar.description}
                </p>
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {activePillar.tags.map((tag) => (
                    <Badge
                      key={tag}
                      variant="outline"
                      className="border-primary/35 bg-background/60 text-[0.6875rem] text-violet-200"
                    >
                      {tag}
                    </Badge>
                  ))}
                </div>
              </div>
            </div>
          ) : null}

          {/* STEP 2: IDENTITY & DEFAULT MODE */}
          {step === 2 ? (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setOrgKind("solo_artist")}
                  className={cn(
                    "flex cursor-pointer items-center gap-2.5 rounded-lg border p-3 text-left text-xs transition-colors",
                    orgKind === "solo_artist"
                      ? "border-primary bg-primary/15 text-foreground"
                      : "border-border/70 bg-background/55 text-muted-foreground hover:text-foreground",
                  )}
                >
                  <IconMusic className="size-4 shrink-0 text-violet-300" />
                  <span>
                    <strong className="block text-foreground">Solo Artist / Creator</strong>
                    Single project &amp; brand
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setOrgKind("label")}
                  className={cn(
                    "flex cursor-pointer items-center gap-2.5 rounded-lg border p-3 text-left text-xs transition-colors",
                    orgKind === "label"
                      ? "border-primary bg-primary/15 text-foreground"
                      : "border-border/70 bg-background/55 text-muted-foreground hover:text-foreground",
                  )}
                >
                  <IconBuilding className="size-4 shrink-0 text-violet-300" />
                  <span>
                    <strong className="block text-foreground">Label / Management</strong>
                    Multi-artist roster
                  </span>
                </button>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor={`${idPrefix}-wt-name`} className="text-xs text-muted-foreground">
                    Artist or Brand Name
                  </Label>
                  <Input
                    id={`${idPrefix}-wt-name`}
                    value={stageName}
                    onChange={(e) => setStageName(e.target.value)}
                    placeholder="e.g. LIL SBD or Midnight Records"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor={`${idPrefix}-wt-genre`} className="text-xs text-muted-foreground">
                    Music Genre / Niche
                  </Label>
                  <Input
                    id={`${idPrefix}-wt-genre`}
                    value={genre}
                    onChange={(e) => setGenre(e.target.value)}
                    placeholder="Uptempo Hardcore, House, Hip-Hop..."
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">
                  Default Creation Mode (switchable anytime)
                </Label>
                <div className="grid gap-2.5 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => setDefaultMode("music")}
                    className={cn(
                      "flex cursor-pointer flex-col gap-1 rounded-lg border p-3 text-left text-xs transition-colors",
                      defaultMode === "music"
                        ? "border-primary bg-primary/15 text-foreground"
                        : "border-border/70 bg-background/55 text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
                      <IconDisc className="size-4 text-violet-300" />
                      Music Beat-Sync
                    </span>
                    <span className="text-[0.7rem]">
                      Sync clips to master audio, detect drops, and cut on the beat.
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setDefaultMode("creator_brand")}
                    className={cn(
                      "flex cursor-pointer flex-col gap-1 rounded-lg border p-3 text-left text-xs transition-colors",
                      defaultMode === "creator_brand"
                        ? "border-primary bg-primary/15 text-foreground"
                        : "border-border/70 bg-background/55 text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
                      <IconVideo className="size-4 text-violet-300" />
                      Creator Brand / Vlog
                    </span>
                    <span className="text-[0.7rem]">
                      Talking-head, BTS &amp; teleprompter clips with no backing track needed.
                    </span>
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor={`${idPrefix}-wt-voice`} className="text-xs text-muted-foreground">
                  Brand Voice (optional)
                </Label>
                <Textarea
                  id={`${idPrefix}-wt-voice`}
                  rows={2}
                  value={brandVoice}
                  onChange={(e) => setBrandVoice(e.target.value)}
                  placeholder="e.g. Direct, human, authentic — focus on sound design, live energy, and studio stories"
                />
              </div>
            </div>
          ) : null}

          {/* STEP 3: ADD YOUR FIRST VIDEO RIGHT HERE */}
          {step === 3 ? (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor={`${idPrefix}-wt-note`} className="text-xs text-muted-foreground">
                  Optional context for AI Director (what&apos;s in this clip?)
                </Label>
                <Input
                  id={`${idPrefix}-wt-note`}
                  value={clipNote}
                  onChange={(e) => setClipNote(e.target.value)}
                  placeholder="e.g. Teasing my unreleased drop from last night's studio session"
                  disabled={isUploading}
                />
              </div>

              {/* Real Interactive Upload Dropzone */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  if (!isUploading) setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDragging(false);
                  if (isUploading) return;
                  const file = e.dataTransfer.files?.[0];
                  if (file) void handleFirstVideoFile(file);
                }}
                className={cn(
                  "flex flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed p-7 text-center transition-colors",
                  isDragging
                    ? "border-primary bg-primary/15"
                    : "border-border/80 bg-background/55 hover:border-primary/50",
                )}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (file) void handleFirstVideoFile(file);
                  }}
                />

                {isUploading ? (
                  <div className="w-full max-w-sm space-y-2.5">
                    <div className="flex items-center justify-center gap-2 text-sm font-semibold text-foreground">
                      <IconLoader2 className="size-4 animate-spin text-violet-300" />
                      <span>Uploading &amp; Drafting ({uploadPct}%)</span>
                    </div>
                    <Progress value={uploadPct} className="h-2" />
                    <p className="text-xs text-muted-foreground">{uploadStage}</p>
                  </div>
                ) : (
                  <>
                    <div className="flex size-12 items-center justify-center rounded-xl border border-primary/40 bg-primary/15 text-violet-300">
                      <IconUpload className="size-6" />
                    </div>
                    <div className="space-y-1">
                      <p className="text-sm font-semibold text-foreground">
                        Drop your first vertical video here
                      </p>
                      <p className="text-xs text-muted-foreground">
                        MP4, MOV, or WebM · Instant AI caption, hooks &amp; Safe-Zone preview · No
                        social account needed
                      </p>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <IconUpload className="size-3.5" />
                      <span>Choose Video File</span>
                    </Button>
                  </>
                )}
              </div>

              {/* Alternative Quick-Launch Paths */}
              <div className="grid gap-2.5 sm:grid-cols-2">
                <button
                  type="button"
                  disabled={isUploading}
                  onClick={() => {
                    onSkip();
                    onOpenChange(false);
                    onNavigateCreate("record");
                  }}
                  className="flex cursor-pointer items-center gap-3 rounded-lg border border-border/75 bg-background/55 p-3 text-left text-xs transition-colors hover:border-primary/50 hover:bg-card"
                >
                  <IconCamera className="size-4.5 shrink-0 text-violet-300" />
                  <div>
                    <p className="font-semibold text-foreground">Record in Browser Camera</p>
                    <p className="text-[0.7rem] text-muted-foreground">
                      Open camera + scrolling teleprompter now
                    </p>
                  </div>
                </button>
                <button
                  type="button"
                  disabled={isUploading}
                  onClick={() => {
                    onSkip();
                    onOpenChange(false);
                    onNavigateTracks();
                  }}
                  className="flex cursor-pointer items-center gap-3 rounded-lg border border-border/75 bg-background/55 p-3 text-left text-xs transition-colors hover:border-primary/50 hover:bg-card"
                >
                  <IconDisc className="size-4.5 shrink-0 text-violet-300" />
                  <div>
                    <p className="font-semibold text-foreground">Upload a Master Track First</p>
                    <p className="text-[0.7rem] text-muted-foreground">
                      Analyze BPM &amp; drops for Beat-Sync Auto-Edit
                    </p>
                  </div>
                </button>
              </div>
            </div>
          ) : null}

          {/* STEP 4: FIRST DRAFT READY CELEBRATION */}
          {step === 4 ? (
            <div className="space-y-4">
              <div className="flex flex-col items-center gap-2.5 rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-6 text-center">
                <span className="flex size-11 items-center justify-center rounded-full border border-emerald-400/50 bg-emerald-500/20 text-emerald-300">
                  <IconCheck className="size-6" />
                </span>
                <p className="text-base font-semibold text-foreground">
                  {createdDraftTitle
                    ? `"${createdDraftTitle}" is in your Review Inbox`
                    : "Your first video is ready in Review Inbox"}
                </p>
                <p className="max-w-md text-xs leading-relaxed text-muted-foreground">
                  You can inspect it with IG/TikTok/YT Safe Zones, tweak the AI hooks and captions,
                  pick a 1:1 grid cover frame, or share a no-login review link right away.
                </p>
              </div>

              <div className="grid gap-2.5 sm:grid-cols-3">
                <button
                  type="button"
                  onClick={() => {
                    onSkip();
                    onOpenChange(false);
                    onNavigateCreate();
                  }}
                  className="flex cursor-pointer flex-col gap-1.5 rounded-lg border border-primary/55 bg-primary/15 p-3.5 text-left text-xs transition-colors hover:bg-primary/22"
                >
                  <IconWand className="size-4 text-violet-300" />
                  <strong className="text-foreground">Open Review Inbox</strong>
                  <span className="text-[0.7rem] text-muted-foreground">
                    Inspect Safe Zones &amp; AI copy
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onSkip();
                    onOpenChange(false);
                    onNavigateQueue();
                  }}
                  className="flex cursor-pointer flex-col gap-1.5 rounded-lg border border-border/75 bg-background/55 p-3.5 text-left text-xs transition-colors hover:border-border hover:bg-card"
                >
                  <IconLayoutGrid className="size-4 text-violet-300" />
                  <strong className="text-foreground">Visual Grid &amp; Queue</strong>
                  <span className="text-[0.7rem] text-muted-foreground">
                    Preview your IG phone feed
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onSkip();
                    onOpenChange(false);
                    onNavigateChannels();
                  }}
                  className="flex cursor-pointer flex-col gap-1.5 rounded-lg border border-border/75 bg-background/55 p-3.5 text-left text-xs transition-colors hover:border-border hover:bg-card"
                >
                  <IconPlugConnected className="size-4 text-violet-300" />
                  <strong className="text-foreground">Connect Channels Later</strong>
                  <span className="text-[0.7rem] text-muted-foreground">
                    Link IG, TikTok &amp; YT anytime
                  </span>
                </button>
              </div>
            </div>
          ) : null}
        </div>

        {/* Footer Navigation */}
        <DialogFooter className="flex-row items-center justify-between border-t border-border/70 px-6 py-3.5 sm:justify-between">
          <div className="flex items-center gap-2">
            {step > 1 && step < 4 ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={isSavingProfile || isUploading}
                onClick={() => setStep((s) => (s === 3 ? 2 : 1))}
              >
                <IconArrowLeft className="size-3.5" />
                <span>Back</span>
              </Button>
            ) : null}
            {step < 4 ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={isUploading}
                onClick={handleSkipAll}
                className="text-muted-foreground hover:text-foreground"
              >
                Skip walkthrough
              </Button>
            ) : null}
          </div>

          <div className="flex items-center gap-2">
            {step === 1 ? (
              <Button type="button" size="sm" onClick={() => setStep(2)}>
                <span>Set Up &amp; Try First Video</span>
                <IconArrowRight className="size-3.5" />
              </Button>
            ) : step === 2 ? (
              <Button
                type="button"
                size="sm"
                disabled={isSavingProfile}
                onClick={() => void handleSaveIdentityAndAdvance()}
              >
                {isSavingProfile ? (
                  <IconLoader2 className="size-3.5 animate-spin" />
                ) : (
                  <IconArrowRight className="size-3.5" />
                )}
                <span>Save &amp; Try First Video</span>
              </Button>
            ) : step === 3 ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={isUploading}
                onClick={() => {
                  onSkip();
                  onOpenChange(false);
                  onNavigateCreate();
                }}
              >
                <span>Explore Studio Directly</span>
                <IconArrowRight className="size-3.5" />
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  onSkip();
                  onOpenChange(false);
                  onNavigateCreate();
                }}
              >
                <span>Open My First Video</span>
                <IconArrowRight className="size-3.5" />
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
