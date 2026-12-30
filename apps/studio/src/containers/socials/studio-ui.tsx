import { IconAlertTriangle, IconLoader2, IconRefresh, IconSelector } from "@tabler/icons-react";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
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

export type StudioStampTone =
  | "brand"
  | "success"
  | "warning"
  | "danger"
  | "info"
  | "neutral";

const STAMP_TONE_STYLES: Record<StudioStampTone, string> = {
  brand: "border-primary/45 bg-primary/14 text-violet-200",
  success: "border-emerald-500/35 bg-emerald-500/12 text-emerald-300",
  warning: "border-amber-500/35 bg-amber-500/12 text-amber-200",
  danger: "border-rose-500/40 bg-rose-500/12 text-rose-200",
  info: "border-sky-500/35 bg-sky-500/12 text-sky-200",
  neutral: "border-border bg-muted/55 text-muted-foreground",
};

const STAMP_DOT_STYLES: Record<StudioStampTone, string> = {
  brand: "bg-violet-400",
  success: "bg-emerald-400",
  warning: "bg-amber-400",
  danger: "bg-rose-400",
  info: "bg-sky-400",
  neutral: "bg-muted-foreground/70",
};

export function StudioStamp({
  tone = "neutral",
  dot = false,
  pulse = false,
  className,
  children,
}: {
  tone?: StudioStampTone;
  dot?: boolean;
  pulse?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-[3px] border px-1.5 py-0.5 font-mono text-[11px] font-medium tracking-[0.03em] tabular-nums",
        STAMP_TONE_STYLES[tone],
        className,
      )}
    >
      {dot ? (
        <span
          aria-hidden="true"
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            STAMP_DOT_STYLES[tone],
            pulse && "animate-pulse",
          )}
        />
      ) : null}
      {children}
    </span>
  );
}

export function StudioSheetHeader({
  title,
  description,
  meta,
  actions,
  className,
}: {
  title: string;
  description?: string;
  meta?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-end justify-between gap-3 border-b border-border pb-3.5",
        className,
      )}
    >
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2.5">
          <h2 className="text-base font-semibold tracking-tight text-foreground">{title}</h2>
          {meta}
        </div>
        {description ? (
          <p className="max-w-[68ch] text-xs leading-relaxed text-muted-foreground">{description}</p>
        ) : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

export function StudioSubNav<T extends string>({
  items,
  value,
  onChange,
  ariaLabel,
  rightSlot,
  className,
}: {
  items: Array<{
    id: T;
    label: string;
    count?: number | string;
    attention?: boolean;
    icon?: React.ReactNode;
  }>;
  value: T;
  onChange: (next: T) => void;
  ariaLabel: string;
  rightSlot?: React.ReactNode;
  className?: string;
}) {
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    const count = items.length;
    if (count === 0) return;
    let nextIdx: number | null = null;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % count;
    else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + count) % count;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = count - 1;
    if (nextIdx !== null) {
      e.preventDefault();
      const target = items[nextIdx];
      if (target) {
        onChange(target.id);
        tabRefs.current[nextIdx]?.focus();
      }
    }
  };

  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 border-b border-border",
        className,
      )}
    >
      <div
        role="tablist"
        aria-label={ariaLabel}
        className="-mb-px flex items-center gap-1 overflow-x-auto"
      >
        {items.map((item, idx) => {
          const active = item.id === value;
          return (
            <button
              key={item.id}
              ref={(el) => {
                tabRefs.current[idx] = el;
              }}
              type="button"
              role="tab"
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              onClick={() => onChange(item.id)}
              onKeyDown={(e) => handleKeyDown(e, idx)}
              className={cn(
                "relative inline-flex shrink-0 cursor-pointer items-center gap-2 border-b-2 px-3 py-2.5 text-[13px] font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none focus-visible:ring-inset",
                active
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted-foreground hover:border-border hover:text-foreground",
              )}
            >
              {item.icon ? (
                <span className={cn("shrink-0", active ? "text-violet-300" : "text-muted-foreground")}>
                  {item.icon}
                </span>
              ) : null}
              <span>{item.label}</span>
              {item.count !== undefined ? (
                <span
                  className={cn(
                    "rounded-[3px] px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums",
                    item.attention
                      ? "bg-amber-500/18 text-amber-200"
                      : active
                        ? "bg-primary/22 text-violet-200"
                        : "bg-muted text-muted-foreground",
                  )}
                >
                  {item.count}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
      {rightSlot ? <div className="flex items-center gap-2 pb-1.5">{rightSlot}</div> : null}
    </div>
  );
}

export function StudioMetricStrip({
  items,
  className,
}: {
  items: Array<{
    label: string;
    value: React.ReactNode;
    detail?: React.ReactNode;
    tone?: StudioStampTone;
  }>;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "grid grid-cols-2 divide-y divide-border border-y border-border bg-card/45 sm:grid-cols-4 sm:divide-x sm:divide-y-0",
        className,
      )}
    >
      {items.map((item) => (
        <div key={item.label} className="flex flex-col justify-between gap-1 px-4 py-3">
          <span className="text-[11px] font-medium text-muted-foreground">{item.label}</span>
          <div className="flex items-baseline justify-between gap-2">
            <span
              className={cn(
                "font-mono text-xl font-semibold tracking-tight tabular-nums",
                item.tone === "success"
                  ? "text-emerald-300"
                  : item.tone === "warning"
                    ? "text-amber-200"
                    : item.tone === "danger"
                      ? "text-rose-200"
                      : item.tone === "brand"
                        ? "text-violet-200"
                        : "text-foreground",
              )}
            >
              {item.value}
            </span>
            {item.detail ? (
              <span className="truncate font-mono text-[11px] text-muted-foreground tabular-nums">
                {item.detail}
              </span>
            ) : null}
          </div>
        </div>
      ))}
    </div>
  );
}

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
      <AlertDialogContent className="rounded-lg border border-border bg-popover studio-elevated">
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
          "h-9 w-full cursor-pointer appearance-none rounded-[4px] border border-input bg-well pr-8 pl-3 text-base font-medium text-foreground transition-colors hover:border-rule-strong focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 md:text-sm [&>option]:bg-popover [&>option]:text-foreground",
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
    size === "sm" ? "size-6 text-[10px]" : size === "lg" ? "size-9 text-xs" : "size-8 text-[11px]";
  if (avatarUrl) {
    return (
      <img
        src={avatarUrl}
        alt={name || "Workspace"}
        className={cn(
          "shrink-0 rounded-[4px] border border-rule-strong object-cover",
          sizeClass,
          className,
        )}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-[4px] border border-primary/50 bg-primary/22 font-mono font-semibold tracking-tight text-violet-100",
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
      <div className="grid grid-cols-2 divide-y divide-border border-y border-border bg-card/45 sm:grid-cols-4 sm:divide-x sm:divide-y-0">
        {Array.from({ length: 4 }).map((_, idx) => (
          <div key={idx} className="space-y-2 px-4 py-3">
            <Skeleton className="h-3 w-20" />
            <Skeleton className="h-6 w-24" />
          </div>
        ))}
      </div>
      <div className="space-y-4 border-t border-border pt-5">
        <Skeleton className="h-5 w-48" />
        <Skeleton className="h-32 w-full rounded-[4px]" />
        <div className="grid gap-4 md:grid-cols-2">
          <Skeleton className="h-24 w-full rounded-[4px]" />
          <Skeleton className="h-24 w-full rounded-[4px]" />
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
    <div className="mx-auto my-8 max-w-lg space-y-4 rounded-md border border-rose-500/35 bg-card p-6 studio-elevated">
      <div className="flex items-start gap-3">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-[4px] border border-rose-500/35 bg-rose-500/12 text-rose-300">
          <IconAlertTriangle className="size-4.5" />
        </div>
        <div className="min-w-0 space-y-1">
          <h2 className="text-base font-semibold text-foreground">
            {isVersionSkew ? "Studio Was Updated" : "This view hit a snag"}
          </h2>
          <p className="text-sm leading-relaxed text-muted-foreground">
            {isVersionSkew
              ? "A newer version of Studio was deployed while this tab was open. Reload to get back in sync."
              : "Your workspace and sidebar are intact. You can retry loading this section or switch tabs."}
          </p>
        </div>
      </div>
      {!isVersionSkew ? (
        <p className="rounded-[4px] border border-border bg-well px-3 py-2 font-mono text-xs break-words text-rose-200">
          {message}
        </p>
      ) : null}
      <div className="flex items-center gap-2 border-t border-border pt-3">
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
