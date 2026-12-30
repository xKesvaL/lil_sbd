import {
  IconCalendarClock,
  IconCamera,
  IconChartBar,
  IconCheck,
  IconDisc,
  IconFolder,
  IconKeyboard,
  IconMusic,
  IconPlugConnected,
  IconPlus,
  IconSparkles,
  IconUsers,
  IconVideo,
  IconWaveSine,
} from "@tabler/icons-react";
import { useEffect, useRef } from "react";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "@lilsbd/ui/components/command";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@lilsbd/ui/components/dialog";
import { Kbd } from "@lilsbd/ui/components/kbd";
import type { ArtistCatalogItemRecord, SocialPostRecord } from "@lilsbd/db/schema";

export type StudioCommandRoute =
  | "/socials"
  | "/socials/queue"
  | "/socials/vault"
  | "/socials/releases"
  | "/socials/analytics"
  | "/socials/settings";

interface WorkspaceSummary {
  id: string;
  name: string;
  kind?: string;
}

interface StudioCommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  shortcutsOpen: boolean;
  onShortcutsOpenChange: (open: boolean) => void;
  activeWorkspaceId?: string;
  workspaces: WorkspaceSummary[];
  catalog: ArtistCatalogItemRecord[];
  posts: SocialPostRecord[];
  onNavigate: (to: StudioCommandRoute, search?: Record<string, string>) => void;
  onSwitchWorkspace: (workspaceId: string) => void;
  onOpenCreateWorkspace: () => void;
}

const ROUTE_CHORDS: Array<{
  key: string;
  to: StudioCommandRoute;
  label: string;
  shortcut: string;
  Icon: typeof IconSparkles;
}> = [
  { key: "c", to: "/socials", label: "Create & Review", shortcut: "G C", Icon: IconSparkles },
  { key: "q", to: "/socials/queue", label: "Autopilot Queue", shortcut: "G Q", Icon: IconCalendarClock },
  { key: "v", to: "/socials/vault", label: "B-Roll Vault", shortcut: "G V", Icon: IconFolder },
  { key: "m", to: "/socials/releases", label: "Music & Releases", shortcut: "G M", Icon: IconDisc },
  { key: "a", to: "/socials/analytics", label: "Analytics & Growth", shortcut: "G A", Icon: IconChartBar },
  { key: "s", to: "/socials/settings", label: "Settings", shortcut: "G S", Icon: IconPlugConnected },
];

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  return (
    tag === "input" ||
    tag === "textarea" ||
    tag === "select" ||
    target.isContentEditable ||
    Boolean(target.closest("[contenteditable='true'], [role='textbox']"))
  );
}

export function StudioCommandPalette({
  open,
  onOpenChange,
  shortcutsOpen,
  onShortcutsOpenChange,
  activeWorkspaceId,
  workspaces,
  catalog,
  posts,
  onNavigate,
  onSwitchWorkspace,
  onOpenCreateWorkspace,
}: StudioCommandPaletteProps) {
  const gChordTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const gChordArmedRef = useRef(false);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Cmd+K / Ctrl+K opens Command Palette anywhere
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        onOpenChange(!open);
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTypingTarget(e.target)) return;

      // "?" opens Keyboard Shortcuts reference
      if (e.key === "?" && !open) {
        e.preventDefault();
        onShortcutsOpenChange(!shortcutsOpen);
        return;
      }

      // Linear-style G + <letter> global navigation chords
      const key = e.key.toLowerCase();
      if (gChordArmedRef.current) {
        gChordArmedRef.current = false;
        if (gChordTimerRef.current) {
          clearTimeout(gChordTimerRef.current);
          gChordTimerRef.current = null;
        }
        const matched = ROUTE_CHORDS.find((r) => r.key === key);
        if (matched) {
          e.preventDefault();
          onNavigate(matched.to);
        }
        return;
      }

      if (key === "g" && !open && !shortcutsOpen) {
        gChordArmedRef.current = true;
        gChordTimerRef.current = setTimeout(() => {
          gChordArmedRef.current = false;
        }, 900);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      if (gChordTimerRef.current) clearTimeout(gChordTimerRef.current);
    };
  }, [open, shortcutsOpen, onOpenChange, onShortcutsOpenChange, onNavigate]);

  const runAndClose = (fn: () => void) => {
    onOpenChange(false);
    fn();
  };

  return (
    <>
      <CommandDialog
        open={open}
        onOpenChange={onOpenChange}
        title="Studio Command Palette"
        description="Jump to pages, switch workspaces, or find tracks and posts."
      >
        <Command>
          <CommandInput placeholder="Search pages, workspaces, tracks, or posts..." />
          <CommandList>
            <CommandEmpty>No matching studio commands found.</CommandEmpty>

            <CommandGroup heading="Quick Actions">
              <CommandItem
                value="record synced clip camera studio"
                onSelect={() => runAndClose(() => onNavigate("/socials", { quick: "record" }))}
              >
                <IconCamera className="size-4 text-rose-300" />
                <span>Record Synced Clip</span>
                <CommandShortcut>Camera</CommandShortcut>
              </CommandItem>
              <CommandItem
                value="generate audio reel visualizer zero footage"
                onSelect={() => runAndClose(() => onNavigate("/socials", { quick: "visualizer" }))}
              >
                <IconWaveSine className="size-4 text-violet-300" />
                <span>Generate Audio Reel</span>
                <CommandShortcut>9:16</CommandShortcut>
              </CommandItem>
              <CommandItem
                value="fill next 2 weeks broll vault batch"
                onSelect={() => runAndClose(() => onNavigate("/socials/vault", { openFill: "1" }))}
              >
                <IconSparkles className="size-4 text-violet-300" />
                <span>Fill Next 2 Weeks from Vault</span>
                <CommandShortcut>Vault</CommandShortcut>
              </CommandItem>
            </CommandGroup>

            <CommandSeparator />

            <CommandGroup heading="Navigation">
              {ROUTE_CHORDS.map((item) => (
                <CommandItem
                  key={item.to}
                  value={`${item.label} ${item.shortcut}`}
                  onSelect={() => runAndClose(() => onNavigate(item.to))}
                >
                  <item.Icon className="size-4 text-violet-300" />
                  <span>{item.label}</span>
                  <CommandShortcut>{item.shortcut}</CommandShortcut>
                </CommandItem>
              ))}
            </CommandGroup>

            <CommandSeparator />

            <CommandGroup heading="Workspaces">
              {workspaces.map((ws) => {
                const isCurrent = ws.id === activeWorkspaceId;
                return (
                  <CommandItem
                    key={ws.id}
                    value={`workspace ${ws.name}`}
                    onSelect={() => runAndClose(() => onSwitchWorkspace(ws.id))}
                  >
                    <IconUsers className="size-4 text-muted-foreground" />
                    <span className="truncate">{ws.name}</span>
                    {isCurrent ? (
                      <span className="ml-auto inline-flex items-center gap-1 text-xs text-violet-300">
                        <IconCheck className="size-3.5" />
                        Active
                      </span>
                    ) : null}
                  </CommandItem>
                );
              })}
              <CommandItem
                value="create new artist brand workspace"
                onSelect={() => runAndClose(onOpenCreateWorkspace)}
              >
                <IconPlus className="size-4 text-violet-300" />
                <span>Add Artist / Brand Workspace</span>
              </CommandItem>
              <CommandItem
                value="keyboard shortcuts help"
                onSelect={() => runAndClose(() => onShortcutsOpenChange(true))}
              >
                <IconKeyboard className="size-4 text-muted-foreground" />
                <span>View Keyboard Shortcuts</span>
                <CommandShortcut>?</CommandShortcut>
              </CommandItem>
            </CommandGroup>

            {catalog.length > 0 ? (
              <>
                <CommandSeparator />
                <CommandGroup heading="Tracks">
                  {catalog.slice(0, 8).map((track) => (
                    <CommandItem
                      key={track.id}
                      value={`track ${track.title} ${track.bpm ?? ""}`}
                      onSelect={() =>
                        runAndClose(() => onNavigate("/socials/releases", { section: "tracks" }))
                      }
                    >
                      <IconMusic className="size-4 text-violet-300" />
                      <span className="truncate">{track.title}</span>
                      {track.bpm ? (
                        <CommandShortcut>{Math.round(track.bpm)} BPM</CommandShortcut>
                      ) : null}
                    </CommandItem>
                  ))}
                </CommandGroup>
              </>
            ) : null}

            {posts.length > 0 ? (
              <>
                <CommandSeparator />
                <CommandGroup heading="Recent Posts">
                  {posts.slice(0, 8).map((post) => (
                    <CommandItem
                      key={post.id}
                      value={`post ${post.title} ${post.reviewStatus}`}
                      onSelect={() =>
                        runAndClose(() =>
                          onNavigate(
                            post.reviewStatus === "approved" || post.status === "posted"
                              ? "/socials/queue"
                              : "/socials",
                            { postId: post.id },
                          ),
                        )
                      }
                    >
                      <IconVideo className="size-4 text-muted-foreground" />
                      <span className="truncate">{post.title}</span>
                      <CommandShortcut className="capitalize">
                        {post.reviewStatus.replace("_", " ")}
                      </CommandShortcut>
                    </CommandItem>
                  ))}
                </CommandGroup>
              </>
            ) : null}
          </CommandList>
        </Command>
      </CommandDialog>

      <Dialog open={shortcutsOpen} onOpenChange={onShortcutsOpenChange}>
        <DialogContent className="rounded-lg border border-border bg-popover studio-elevated sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base font-semibold">
              <IconKeyboard className="size-4.5 text-violet-300" />
              <span>Keyboard Shortcuts</span>
            </DialogTitle>
            <DialogDescription className="text-xs">
              Navigate Studio at keyboard speed from any screen.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-1 text-xs">
            <div className="divide-y divide-border/70 border-y border-border">
              <div className="flex items-center justify-between py-2">
                <span>Open Command Palette</span>
                <span className="flex items-center gap-1">
                  <Kbd>⌘</Kbd>
                  <Kbd>K</Kbd>
                </span>
              </div>
              <div className="flex items-center justify-between py-2">
                <span>Show Keyboard Shortcuts</span>
                <Kbd>?</Kbd>
              </div>
            </div>

            <div className="space-y-1.5">
              <p className="font-mono text-[11px] font-medium text-muted-foreground">
                Go To View
              </p>
              <div className="divide-y divide-border/70 border-y border-border">
                {ROUTE_CHORDS.map((r) => (
                  <div key={r.to} className="flex items-center justify-between py-1.5">
                    <span>{r.label}</span>
                    <span className="flex items-center gap-1">
                      <Kbd>G</Kbd>
                      <Kbd>{r.key.toUpperCase()}</Kbd>
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <p className="font-mono text-[11px] font-medium text-muted-foreground">
                Review Inbox Triage
              </p>
              <div className="divide-y divide-border/70 border-y border-border">
                {[
                  { label: "Play / Pause Cut", keys: ["Space"] },
                  { label: "Next / Previous Draft", keys: ["J", "K"] },
                  { label: "Approve for Autopilot", keys: ["A"] },
                  { label: "Apply Copy Template", keys: ["R"] },
                  { label: "Re-roll Cut", keys: ["E"] },
                  { label: "Discard Draft", keys: ["Shift", "D"] },
                ].map((item) => (
                  <div key={item.label} className="flex items-center justify-between py-1.5">
                    <span>{item.label}</span>
                    <span className="flex items-center gap-1">
                      {item.keys.map((k) => (
                        <Kbd key={k}>{k}</Kbd>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
