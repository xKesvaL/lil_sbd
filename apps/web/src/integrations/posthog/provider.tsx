import { PostHogProvider as BasePostHogProvider } from "@posthog/react";
import { useRouterState } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef } from "react";
import { initWebPostHog, posthog, trackWebPageview } from "#/lib/posthog";

if (typeof window !== "undefined") {
  initWebPostHog();
}

function WebPostHogPageviewTracker() {
  const location = useRouterState({
    select: (s) => ({
      pathname: s.location.pathname,
      searchStr: s.location.searchStr,
    }),
  });
  const lastTrackedRef = useRef<string | null>(null);

  useEffect(() => {
    initWebPostHog();
    const key = `${location.pathname}${location.searchStr}`;
    if (lastTrackedRef.current === key) return;
    lastTrackedRef.current = key;
    trackWebPageview(location.pathname, location.searchStr);
  }, [location.pathname, location.searchStr]);

  return null;
}

interface PostHogProviderProps {
  children: ReactNode;
}

export default function PostHogProvider({ children }: PostHogProviderProps) {
  return (
    <BasePostHogProvider client={posthog}>
      <WebPostHogPageviewTracker />
      {children}
    </BasePostHogProvider>
  );
}
