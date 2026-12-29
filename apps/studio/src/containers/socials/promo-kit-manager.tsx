import {
  IconCheck,
  IconCopy,
  IconDisc,
  IconDownload,
  IconExternalLink,
  IconLoader2,
  IconPlus,
  IconSend,
  IconStarFilled,
  IconTrash,
} from "@tabler/icons-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { resolvePublicAssetUrl } from "@lilsbd/catalog/urls";
import type { ArtistCatalogItemRecord, ReleaseCampaignRecord } from "@lilsbd/db/schema";
import { Button } from "@lilsbd/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@lilsbd/ui/components/dialog";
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
import type { PromoKitWithStats } from "#/server/promo-kits.server";
import { createPromoKitServerFn, revokePromoKitServerFn } from "#/server/socials";
import { formatStudioDateShort } from "./social-constants";
import { ConfirmActionDialog, StudioSelect, StudioStamp } from "./studio-ui";

interface PromoKitManagerProps {
  catalog: ArtistCatalogItemRecord[];
  campaigns: ReleaseCampaignRecord[];
  promoKits: PromoKitWithStats[];
  studioTz: string;
  onRefresh: () => Promise<void>;
}

function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  const s = value === null || value === undefined ? "" : String(value);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replaceAll('"', '""')}"`;
  }
  return s;
}

export function PromoKitManager({
  catalog,
  campaigns,
  promoKits,
  studioTz,
  onRefresh,
}: PromoKitManagerProps) {
  const idPrefix = useId();
  const [createOpen, setCreateOpen] = useState(false);
  const [selectedTrackId, setSelectedTrackId] = useState<string>(catalog[0]?.id ?? "");
  const [selectedCampaignId, setSelectedCampaignId] = useState<string>("");
  const [kitTitle, setKitTitle] = useState("");
  const [pressNote, setPressNote] = useState("");
  const [requireFeedback, setRequireFeedback] = useState(true);
  const [allowMaster, setAllowMaster] = useState(true);
  const [includeTeasers, setIncludeTeasers] = useState(true);
  const [expiresInDays, setExpiresInDays] = useState("30");
  const [isCreating, setIsCreating] = useState(false);

  const [copiedKitId, setCopiedKitId] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<PromoKitWithStats | null>(null);
  const [isRevoking, setIsRevoking] = useState(false);
  const [feedbackKitFilter, setFeedbackKitFilter] = useState<string>("all");

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const openCreateModal = () => {
    const defaultTrack = catalog[0] ?? null;
    setSelectedTrackId(defaultTrack?.id ?? "");
    setSelectedCampaignId("");
    setKitTitle(defaultTrack ? `${defaultTrack.title} — DJ / Press Promo Kit` : "");
    setPressNote("");
    setRequireFeedback(true);
    setAllowMaster(true);
    setIncludeTeasers(true);
    setExpiresInDays("30");
    setCreateOpen(true);
  };

  const handleTrackChange = (nextTrackId: string) => {
    setSelectedTrackId(nextTrackId);
    const track = catalog.find((t) => t.id === nextTrackId);
    if (track) {
      setKitTitle(`${track.title} — DJ / Press Promo Kit`);
    }
  };

  const handleCreateKit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTrackId) {
      toast.error("Select a catalog track first.");
      return;
    }
    setIsCreating(true);
    try {
      const parsedDays = Math.max(1, Math.min(180, Number(expiresInDays) || 30));
      const res = await createPromoKitServerFn({
        data: {
          catalogItemId: selectedTrackId,
          campaignId: selectedCampaignId || null,
          title: kitTitle.trim() || undefined,
          pressNote: pressNote.trim() || undefined,
          requireFeedbackForDownload: requireFeedback,
          allowMasterDownload: allowMaster,
          includeTeaserClips: includeTeasers,
          expiresInDays: parsedDays,
        },
      });
      setCreateOpen(false);
      await onRefresh();
      const origin = typeof window !== "undefined" ? window.location.origin : "";
      const promoUrl = `${origin}/promo/${res.kit.token}`;
      try {
        await navigator.clipboard.writeText(promoUrl);
        toast.success("Promo Kit created and share link copied to clipboard.");
      } catch {
        toast.success("Promo Kit created.");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create Promo Kit.");
    } finally {
      setIsCreating(false);
    }
  };

  const handleCopyLink = async (kit: PromoKitWithStats) => {
    const origin = typeof window !== "undefined" ? window.location.origin : "";
    const url = `${origin}/promo/${kit.token}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedKitId(kit.id);
      toast.success("Copied Promo Kit link");
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedKitId(null), 1800);
    } catch {
      toast.error("Clipboard unavailable.");
    }
  };

  const handleRevoke = async () => {
    if (!revokeTarget) return;
    setIsRevoking(true);
    try {
      await revokePromoKitServerFn({ data: { kitId: revokeTarget.id } });
      setRevokeTarget(null);
      await onRefresh();
      toast.success("Promo Kit link revoked.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not revoke Promo Kit.");
    } finally {
      setIsRevoking(false);
    }
  };

  const sortedAllFeedback = useMemo(() => {
    return promoKits
      .flatMap((kit) =>
        kit.feedback.map((fb) => ({
          kitId: kit.id,
          kitTitle: kit.title,
          trackTitle: kit.trackTitle,
          createdMs: new Date(fb.createdAt).getTime(),
          ...fb,
        })),
      )
      .sort((a, b) => b.createdMs - a.createdMs);
  }, [promoKits]);

  const allFeedbackRows = useMemo(
    () =>
      feedbackKitFilter === "all"
        ? sortedAllFeedback
        : sortedAllFeedback.filter((r) => r.kitId === feedbackKitFilter),
    [sortedAllFeedback, feedbackKitFilter],
  );

  const { totalViews, totalDownloads, totalSupporters } = useMemo(() => {
    let views = 0;
    let downloads = 0;
    let supporters = 0;
    for (const k of promoKits) {
      views += k.viewsCount;
      downloads += k.downloadsCount;
      supporters += k.supportCount;
    }
    return { totalViews: views, totalDownloads: downloads, totalSupporters: supporters };
  }, [promoKits]);

  const handleExportCsv = () => {
    if (allFeedbackRows.length === 0) {
      toast.error("No DJ or curator feedback to export yet.");
      return;
    }
    const headers = [
      "Date",
      "Track",
      "Promo Kit",
      "Name",
      "Affiliation",
      "Email",
      "Rating",
      "Will Support",
      "Favorite Cue",
      "Comment",
    ];
    const lines = [
      headers.join(","),
      ...allFeedbackRows.map((row) =>
        [
          new Date(row.createdAt).toISOString(),
          row.trackTitle,
          row.kitTitle,
          row.recipientName,
          row.affiliation,
          row.recipientEmail,
          row.rating,
          row.willSupport ? "Yes" : "No",
          row.favoriteDropLabel ?? "",
          row.comment,
        ]
          .map(escapeCsvCell)
          .join(","),
      ),
    ];
    const blob = new Blob([lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `dj-promo-feedback-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast.success(`Exported ${allFeedbackRows.length} feedback record(s) to CSV.`);
  };

  return (
    <div className="space-y-6">
      {/* Pressing Sheet Header Strip */}
      <section className="rounded-md border border-border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3.5 sm:px-5">
          <div>
            <h3 className="inline-flex items-center gap-1.5 text-sm font-semibold text-foreground">
              <IconSend className="size-4 text-violet-300" />
              <span>DJ, Label &amp; Curator Promo Kits</span>
            </h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Send private zero-login promo links with audio preview, Audio Brain drop cues,
              press notes, and feedback-gated master/artwork/teaser downloads.
            </p>
          </div>
          <Button size="sm" onClick={openCreateModal} disabled={catalog.length === 0}>
            <IconPlus className="size-3.5" />
            <span>New Promo Kit</span>
          </Button>
        </div>

        {/* Summary Metrics Row */}
        <div className="grid grid-cols-2 divide-x divide-y divide-border bg-well/60 sm:grid-cols-4 sm:divide-y-0">
          <div className="px-4 py-2.5">
            <p className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
              Active Kits
            </p>
            <p className="mt-0.5 font-mono text-base font-semibold tabular-nums text-foreground">
              {promoKits.length}
            </p>
          </div>
          <div className="px-4 py-2.5">
            <p className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
              EPK Views
            </p>
            <p className="mt-0.5 font-mono text-base font-semibold tabular-nums text-foreground">
              {totalViews}
            </p>
          </div>
          <div className="px-4 py-2.5">
            <p className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
              Downloads Unlocked
            </p>
            <p className="mt-0.5 font-mono text-base font-semibold tabular-nums text-foreground">
              {totalDownloads}
            </p>
          </div>
          <div className="px-4 py-2.5">
            <p className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
              Confirmed DJ Support
            </p>
            <p className="mt-0.5 font-mono text-base font-semibold tabular-nums text-emerald-300">
              {totalSupporters}
            </p>
          </div>
        </div>

        {/* Active Promo Kits Ledger */}
        {promoKits.length === 0 ? (
          <div className="p-6">
            <Empty className="border-dashed border-border bg-well/40 py-8">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <IconSend className="size-4 text-violet-300" />
                </EmptyMedia>
                <EmptyTitle className="text-sm">No Promo Kits yet</EmptyTitle>
                <EmptyDescription className="text-xs">
                  {catalog.length === 0
                    ? "Add a track in Tracks & Audio Brain first, then generate a shareable DJ/Press Promo Kit."
                    : "Create a private /promo link for DJs, radio hosts, and playlist curators to preview your track and unlock downloads after leaving 15-second feedback."}
                </EmptyDescription>
              </EmptyHeader>
              {catalog.length > 0 ? (
                <Button size="sm" onClick={openCreateModal}>
                  <IconPlus className="size-3.5" />
                  <span>Create First Promo Kit</span>
                </Button>
              ) : null}
            </Empty>
          </div>
        ) : (
          <div className="divide-y divide-border">
            {promoKits.map((kit) => {
              const promoHref = `/promo/${kit.token}`;
              return (
                <div
                  key={kit.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-5"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    {kit.artworkUrl ? (
                      <img
                        src={resolvePublicAssetUrl(kit.artworkUrl)}
                        alt={kit.trackTitle}
                        className="size-11 shrink-0 rounded-[4px] border border-border object-cover"
                      />
                    ) : (
                      <div className="flex size-11 shrink-0 items-center justify-center rounded-[4px] border border-border bg-well text-violet-300">
                        <IconDisc className="size-5" />
                      </div>
                    )}
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-sm font-semibold text-foreground">
                          {kit.title}
                        </span>
                        <StudioStamp tone={kit.requireFeedbackForDownload ? "brand" : "neutral"}>
                          {kit.requireFeedbackForDownload ? "Feedback Gate" : "Open DL"}
                        </StudioStamp>
                        {kit.avgRating !== null ? (
                          <StudioStamp tone="success">
                            <IconStarFilled className="size-3" />
                            <span>{kit.avgRating}/5</span>
                          </StudioStamp>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono text-[11px] text-muted-foreground tabular-nums">
                        <span>{kit.trackTitle}</span>
                        {kit.trackBpm ? <span>· {kit.trackBpm} BPM</span> : null}
                        <span>· {kit.viewsCount} views</span>
                        <span>· {kit.downloadsCount} DLs</span>
                        <span>· {kit.supportCount} supporting</span>
                        {kit.expiresAt ? (
                          <span>· Exp {formatStudioDateShort(kit.expiresAt, studioTz)}</span>
                        ) : null}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button size="xs" variant="outline" onClick={() => handleCopyLink(kit)}>
                      {copiedKitId === kit.id ? (
                        <>
                          <IconCheck className="size-3.5 text-emerald-400" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <IconCopy className="size-3.5" />
                          <span>Copy Link</span>
                        </>
                      )}
                    </Button>
                    <Button
                      size="xs"
                      variant="outline"
                      nativeButton={false}
                      render={<a href={promoHref} target="_blank" rel="noreferrer" />}
                    >
                      <span>Preview EPK</span>
                      <IconExternalLink className="size-3.5" />
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      className="text-rose-300 hover:bg-rose-500/10 hover:text-rose-200"
                      onClick={() => setRevokeTarget(kit)}
                    >
                      <IconTrash className="size-3.5" />
                      <span>Revoke</span>
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* DJ Support & Feedback Ledger */}
      <section className="rounded-md border border-border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3 sm:px-5">
          <div>
            <h4 className="text-sm font-semibold text-foreground">
              DJ Support &amp; Feedback Ledger
            </h4>
            <p className="text-xs text-muted-foreground">
              Every DJ, curator, and A&amp;R reaction logged before download unlock.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {promoKits.length > 1 ? (
              <StudioSelect
                aria-label="Filter feedback by Promo Kit"
                value={feedbackKitFilter}
                onChange={(e) => setFeedbackKitFilter(e.target.value)}
                className="h-8 w-auto min-w-[160px] text-xs"
              >
                <option value="all">All Promo Kits ({sortedAllFeedback.length})</option>
                {promoKits.map((k) => (
                  <option key={k.id} value={k.id}>
                    {k.trackTitle} ({k.feedbackCount})
                  </option>
                ))}
              </StudioSelect>
            ) : null}
            <Button
              size="xs"
              variant="outline"
              disabled={allFeedbackRows.length === 0}
              onClick={handleExportCsv}
            >
              <IconDownload className="size-3.5" />
              <span>Export CSV</span>
            </Button>
          </div>
        </div>

        {allFeedbackRows.length === 0 ? (
          <div className="px-4 py-8 text-center text-xs text-muted-foreground">
            No feedback logged yet. Share a Promo Kit link to start collecting DJ support quotes
            and ratings.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-border bg-well/60 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
                  <th className="px-4 py-2 font-medium">DJ / Curator</th>
                  <th className="px-4 py-2 font-medium">Track</th>
                  <th className="px-4 py-2 font-medium">Rating</th>
                  <th className="px-4 py-2 font-medium">Support</th>
                  <th className="px-4 py-2 font-medium">Favorite Cue</th>
                  <th className="px-4 py-2 font-medium">Quote / Notes</th>
                  <th className="px-4 py-2 font-medium text-right">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {allFeedbackRows.map((row) => (
                  <tr key={row.id} className="hover:bg-well/40">
                    <td className="px-4 py-2.5 align-top">
                      <p className="font-medium text-foreground">{row.recipientName}</p>
                      <p className="text-[11px] text-muted-foreground">
                        {row.affiliation ? `${row.affiliation} · ` : ""}
                        {row.recipientEmail}
                      </p>
                    </td>
                    <td className="px-4 py-2.5 align-top font-medium text-foreground">
                      {row.trackTitle}
                    </td>
                    <td className="px-4 py-2.5 align-top font-mono tabular-nums text-foreground">
                      {row.rating}/5
                    </td>
                    <td className="px-4 py-2.5 align-top">
                      <StudioStamp tone={row.willSupport ? "success" : "neutral"}>
                        {row.willSupport ? "Supporting" : "Listening"}
                      </StudioStamp>
                    </td>
                    <td className="px-4 py-2.5 align-top font-mono text-[11px] text-muted-foreground">
                      {row.favoriteDropLabel || "—"}
                    </td>
                    <td className="max-w-xs px-4 py-2.5 align-top text-muted-foreground">
                      {row.comment || "—"}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-right align-top font-mono text-[11px] text-muted-foreground">
                      {formatStudioDateShort(row.createdAt, studioTz)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Dialog: Create Promo Kit */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-w-lg border-border bg-card text-foreground">
          <DialogHeader>
            <DialogTitle className="text-base">Create DJ / Press Promo Kit</DialogTitle>
            <DialogDescription className="text-xs">
              Generate a private, zero-login EPK link with audio streaming, drop markers, press
              notes, and optional feedback-gated downloads.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateKit} className="space-y-3.5 py-1">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor={`${idPrefix}-promo-track`} className="text-xs">
                  Track *
                </Label>
                <StudioSelect
                  id={`${idPrefix}-promo-track`}
                  value={selectedTrackId}
                  onChange={(e) => handleTrackChange(e.target.value)}
                >
                  {catalog.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title} ({t.bpm ?? 200} BPM)
                    </option>
                  ))}
                </StudioSelect>
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${idPrefix}-promo-campaign`} className="text-xs">
                  Linked Rollout (optional)
                </Label>
                <StudioSelect
                  id={`${idPrefix}-promo-campaign`}
                  value={selectedCampaignId}
                  onChange={(e) => setSelectedCampaignId(e.target.value)}
                >
                  <option value="">Standalone Promo Kit</option>
                  {campaigns.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </StudioSelect>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-[1fr_110px]">
              <div className="space-y-1">
                <Label htmlFor={`${idPrefix}-promo-title`} className="text-xs">
                  Promo Kit Title
                </Label>
                <Input
                  id={`${idPrefix}-promo-title`}
                  value={kitTitle}
                  onChange={(e) => setKitTitle(e.target.value)}
                  placeholder="Track Title — DJ / Press Promo Kit"
                  className="h-9 bg-well text-xs"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${idPrefix}-promo-expiry`} className="text-xs">
                  Expires (days)
                </Label>
                <Input
                  id={`${idPrefix}-promo-expiry`}
                  type="number"
                  min={1}
                  max={180}
                  value={expiresInDays}
                  onChange={(e) => setExpiresInDays(e.target.value)}
                  className="h-9 bg-well font-mono text-xs"
                />
              </div>
            </div>

            <div className="space-y-1">
              <Label htmlFor={`${idPrefix}-promo-note`} className="text-xs">
                Press / DJ Note (optional)
              </Label>
              <Textarea
                id={`${idPrefix}-promo-note`}
                rows={3}
                value={pressNote}
                onChange={(e) => setPressNote(e.target.value)}
                placeholder="Context for DJs, radio hosts, or labels — BPM/key notes, embargo date, or mix-in tips."
                className="bg-well text-xs"
              />
            </div>

            <div className="divide-y divide-border rounded-[4px] border border-border bg-well">
              <div className="flex items-center justify-between gap-3 px-3 py-2.5">
                <div>
                  <p className="text-xs font-medium text-foreground">
                    Require 15-sec feedback before download
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    Captures DJ rating, support confirmation, and email before unlocking files.
                  </p>
                </div>
                <Switch
                  aria-label="Require 15-sec feedback before download"
                  checked={requireFeedback}
                  onCheckedChange={setRequireFeedback}
                />
              </div>
              <div className="flex items-center justify-between gap-3 px-3 py-2.5">
                <div>
                  <p className="text-xs font-medium text-foreground">Include Master Audio file</p>
                  <p className="text-[11px] text-muted-foreground">
                    Signed download link for full master WAV/MP3.
                  </p>
                </div>
                <Switch
                  aria-label="Include Master Audio file"
                  checked={allowMaster}
                  onCheckedChange={setAllowMaster}
                />
              </div>
              <div className="flex items-center justify-between gap-3 px-3 py-2.5">
                <div>
                  <p className="text-xs font-medium text-foreground">
                    Include 9:16 Teaser MP4s
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    Attaches up to 4 rendered vertical clips for reposts &amp; label stories.
                  </p>
                </div>
                <Switch
                  aria-label="Include 9:16 Teaser MP4s"
                  checked={includeTeasers}
                  onCheckedChange={setIncludeTeasers}
                />
              </div>
            </div>

            <DialogFooter>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setCreateOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={isCreating}>
                {isCreating ? (
                  <IconLoader2 className="size-3.5 animate-spin" />
                ) : (
                  <IconSend className="size-3.5" />
                )}
                <span>Create &amp; Copy Link</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Confirm Revoke Promo Kit */}
      <ConfirmActionDialog
        open={Boolean(revokeTarget)}
        onOpenChange={(open) => {
          if (!open) setRevokeTarget(null);
        }}
        title="Revoke Promo Kit link?"
        description={`"${revokeTarget?.title ?? ""}" will stop working immediately for any DJ or curator holding the link. Logged feedback will be preserved in your database.`}
        confirmLabel="Revoke Link"
        variant="destructive"
        isPending={isRevoking}
        onConfirm={handleRevoke}
      />
    </div>
  );
}
