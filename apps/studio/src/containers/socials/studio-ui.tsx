import { IconAlertTriangle, IconLoader2, IconRefresh, IconSelector } from "@tabler/icons-react";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type * as React from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@lilsbd/ui/components/alert-dialog";
import { Button } from "@lilsbd/ui/components/button";
import { Skeleton } from "@lilsbd/ui/components/skeleton";
import { cn } from "@lilsbd/ui/lib/utils";
import { isLikelyVersionSkewError, isStudioVersionMismatchError } from "#/lib/studio-version";

interface ConfirmActionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: "default" | "destructive";
  isPending?: boolean;
  onConfirm: () => void | Promise<void>;
  secondaryAction?: {
    label: string;
    variant?: "default" | "outline" | "secondary" | "destructive";
    isPending?: boolean;
    onClick: () => void | Promise<void>;
  };
}

export function ConfirmActionDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  variant = "destructive",
  isPending = false,
  onConfirm,
  secondaryAction,
}: ConfirmActionDialogProps) {
  const anyPending = isPending || Boolean(secondaryAction?.isPending);
  return (
    <AlertDialog open={open} onOpenChange={(next) => !anyPending && onOpenChange(next)}>
      <AlertDialogContent className="rounded-xl border border-border bg-popover shadow-2xl">
        <AlertDialogHeader>
          <AlertDialogTitle className="text-base font-semibold text-foreground">
            {title}
          </AlertDialogTitle>
          <AlertDialogDescription className="text-sm leading-relaxed text-muted-foreground">
            {description}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel size="sm" disabled={anyPending}>
            {cancelLabel}
          </AlertDialogCancel>
          {secondaryAction ? (
            <Button
              type="button"
              size="sm"
              variant={secondaryAction.variant ?? "outline"}
              disabled={anyPending}
              onClick={() => void secondaryAction.onClick()}
            >
              {secondaryAction.isPending ? <IconLoader2 className="size-3.5 animate-spin" /> : null}
              <span>{secondaryAction.label}</span>
            </Button>
          ) : null}
          <AlertDialogAction
            size="sm"
            variant={variant === "destructive" ? "destructive" : "default"}
            disabled={anyPending}
            onClick={() => void onConfirm()}
          >
            {isPending ? <IconLoader2 className="size-3.5 animate-spin" /> : null}
            <span>{confirmLabel}</span>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

interface StudioDirtyEntry {
  id: string;
  sectionLabel: string;
}

interface StudioDirtyGuardContextValue {
  dirtyEntries: StudioDirtyEntry[];
  hasDirtyChanges: boolean;
  dirtySummary: string;
  setDirtyEntry: (id: string, isDirty: boolean, sectionLabel: string) => void;
  clearAllDirty: () => void;
}

const StudioDirtyGuardContext = createContext<StudioDirtyGuardContextValue | null>(null);

export function StudioDirtyGuardProvider({ children }: { children: React.ReactNode }) {
  const [entriesMap, setEntriesMap] = useState<Record<string, string>>({});

  const setDirtyEntry = useCallback((id: string, isDirty: boolean, sectionLabel: string) => {
    setEntriesMap((prev) => {
      if (isDirty) {
        if (prev[id] === sectionLabel) return prev;
        return { ...prev, [id]: sectionLabel };
      }
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);

  const clearAllDirty = useCallback(() => {
    setEntriesMap({});
  }, []);

  const dirtyEntries = useMemo(
    () => Object.entries(entriesMap).map(([id, sectionLabel]) => ({ id, sectionLabel })),
    [entriesMap],
  );
  const hasDirtyChanges = dirtyEntries.length > 0;
  const dirtySummary = useMemo(() => {
    const labels = Array.from(new Set(dirtyEntries.map((e) => e.sectionLabel)));
    return labels.join(", ");
  }, [dirtyEntries]);

  useEffect(() => {
    if (!hasDirtyChanges || typeof window === "undefined") return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [hasDirtyChanges]);

  const value = useMemo(
    () => ({ dirtyEntries, hasDirtyChanges, dirtySummary, setDirtyEntry, clearAllDirty }),
    [dirtyEntries, hasDirtyChanges, dirtySummary, setDirtyEntry, clearAllDirty],
  );

  return (
    <StudioDirtyGuardContext.Provider value={value}>{children}</StudioDirtyGuardContext.Provider>
  );
}

export function useStudioDirtyGuard() {
  return useContext(StudioDirtyGuardContext);
}

export function useRegisterStudioDirty(id: string, isDirty: boolean, sectionLabel: string) {
  const ctx = useContext(StudioDirtyGuardContext);
  const setDirtyEntry = ctx?.setDirtyEntry;
  useEffect(() => {
    if (!setDirtyEntry) return;
    setDirtyEntry(id, isDirty, sectionLabel);
    return () => {
      setDirtyEntry(id, false, sectionLabel);
    };
  }, [id, isDirty, sectionLabel, setDirtyEntry]);
}

interface StudioSelectProps extends React.ComponentProps<"select"> {
  wrapperClassName?: string;
}

export function StudioSelect({
  className,
  wrapperClassName,
  children,
  ...props
}: StudioSelectProps) {
  return (
    <div className={cn("relative w-full", wrapperClassName)}>
      <select
        className={cn(
          "h-9 w-full cursor-pointer appearance-none rounded-md border border-input bg-input/30 pr-8 pl-3 text-base font-medium text-foreground transition-colors focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 md:text-sm [&>option]:bg-popover [&>option]:text-foreground",
          className,
        )}
        {...props}
      >
        {children}
      </select>
      <IconSelector
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-muted-foreground"
      />
    </div>
  );
}

export function getWorkspaceInitials(name?: string | null): string {
  const clean = (name || "Studio").trim();
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0]![0] ?? ""}${words[1]![0] ?? ""}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase() || "ST";
}

export function WorkspaceAvatar({
  name,
  avatarUrl,
  size = "md",
  className,
}: {
  name?: string | null;
  avatarUrl?: string | null;
  size?: "sm" | "md" | "lg";
  className?: string;
}) {
  const sizeClass =
    size === "sm" ? "size-6 text-[10px]" : size === "lg" ? "size-9 text-xs" : "size-8 text-xs";
  if (avatarUrl) {
    return (
      <img
        src={avatarUrl}
        alt={name || "Workspace"}
        className={cn("shrink-0 rounded-md border border-white/10 object-cover", sizeClass, className)}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-md border border-primary/40 bg-gradient-to-br from-primary/90 via-purple-600/80 to-violet-900/90 font-bold tracking-tight text-white shadow-inner",
        sizeClass,
        className,
      )}
    >
      {getWorkspaceInitials(name)}
    </span>
  );
}

export function StudioPageSkeleton() {
  return (
    <div className="space-y-6 py-2">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, idx) => (
          <div key={idx} className="space-y-2 rounded-lg border border-border bg-card/60 p-4">
            <Skeleton className="h-3 w-20" />
            <Skeleton className="h-7 w-28" />
          </div>
        ))}
      </div>
      <div className="space-y-3 rounded-lg border border-border bg-card/60 p-5">
        <Skeleton className="h-5 w-48" />
        <Skeleton className="h-32 w-full" />
        <div className="grid gap-3 md:grid-cols-2">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      </div>
    </div>
  );
}

export function StudioRouteErrorFallback({
  error,
  reset,
}: {
  error: unknown;
  reset?: () => void;
}) {
  const isVersionSkew =
    isStudioVersionMismatchError(error) || isLikelyVersionSkewError(error);
  const message =
    error instanceof Error && error.message
      ? error.message
      : "An unexpected error occurred while loading this studio view.";
  return (
    <div className="mx-auto my-8 max-w-lg space-y-4 rounded-xl border border-rose-500/35 bg-card p-6 shadow-xl">
      <div className="flex items-start gap-3">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-rose-500/15 text-rose-300">
          <IconAlertTriangle className="size-5" />
        </div>
        <div className="min-w-0 space-y-1">
          <h2 className="text-base font-semibold text-foreground">
            {isVersionSkew ? "Studio Was Updated" : "This view hit a snag"}
          </h2>
          <p className="text-sm text-muted-foreground">
            {isVersionSkew
              ? "A newer version of Studio was deployed while this tab was open. Reload to get back in sync."
              : "Your workspace and sidebar are intact. You can retry loading this section or switch tabs."}
          </p>
        </div>
      </div>
      {!isVersionSkew ? (
        <p className="rounded-md border border-border bg-background/70 px-3 py-2 font-mono text-xs text-rose-200 break-words">
          {message}
        </p>
      ) : null}
      <div className="flex items-center gap-2">
        {isVersionSkew ? (
          <Button
            size="sm"
            onClick={() => typeof window !== "undefined" && window.location.reload()}
          >
            <IconRefresh className="size-3.5" />
            <span>Reload Studio</span>
          </Button>
        ) : (
          <>
            {reset ? (
              <Button size="sm" onClick={reset}>
                <IconRefresh className="size-3.5" />
                <span>Retry Section</span>
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="outline"
              onClick={() => typeof window !== "undefined" && window.location.reload()}
            >
              Reload Studio
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
