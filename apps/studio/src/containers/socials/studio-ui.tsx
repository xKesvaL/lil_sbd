import { IconLoader2, IconSelector } from "@tabler/icons-react";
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
import { cn } from "@lilsbd/ui/lib/utils";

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
  return (
    <AlertDialog open={open} onOpenChange={(next) => !isPending && onOpenChange(next)}>
      <AlertDialogContent className="border border-border/80 bg-popover/98 shadow-2xl backdrop-blur-xl">
        <AlertDialogHeader>
          <AlertDialogTitle className="text-base font-bold text-foreground">
            {title}
          </AlertDialogTitle>
          <AlertDialogDescription className="text-xs leading-relaxed text-muted-foreground">
            {description}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel size="sm" disabled={isPending}>
            {cancelLabel}
          </AlertDialogCancel>
          {secondaryAction ? (
            <Button
              type="button"
              size="sm"
              variant={secondaryAction.variant ?? "outline"}
              disabled={isPending}
              onClick={() => void secondaryAction.onClick()}
            >
              {isPending ? <IconLoader2 className="size-3.5 animate-spin" /> : null}
              <span>{secondaryAction.label}</span>
            </Button>
          ) : null}
          <AlertDialogAction
            size="sm"
            variant={variant === "destructive" ? "destructive" : "default"}
            disabled={isPending}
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
          "h-9 w-full cursor-pointer appearance-none border border-border/80 bg-background/85 pr-8 pl-3 text-xs font-medium text-foreground transition-colors focus-visible:border-violet-400 focus-visible:ring-2 focus-visible:ring-violet-400/30 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 [&>option]:bg-popover [&>option]:text-foreground",
          className,
        )}
        {...props}
      >
        {children}
      </select>
      <IconSelector
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 right-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
      />
    </div>
  );
}
