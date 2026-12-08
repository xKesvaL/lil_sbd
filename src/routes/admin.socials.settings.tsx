import { createFileRoute, getRouteApi, useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { toast } from "sonner";
import type { SettingsSection } from "#/containers/admin/socials/social-constants";
import { TracksSettingsTab } from "#/containers/admin/socials/tracks-settings-tab";

const studioRouteApi = getRouteApi("/admin/socials");

const VALID_SECTIONS: SettingsSection[] = ["catalog", "channels", "cadence", "system"];

export const Route = createFileRoute("/admin/socials/settings")({
  validateSearch: (search: Record<string, unknown>): { section?: SettingsSection } => {
    const raw = typeof search.section === "string" ? search.section : undefined;
    if (raw && VALID_SECTIONS.includes(raw as SettingsSection)) {
      return { section: raw as SettingsSection };
    }
    return {};
  },
  component: AdminSocialsSettingsPage,
});

function AdminSocialsSettingsPage() {
  const data = studioRouteApi.useLoaderData();
  const { section } = Route.useSearch();
  const router = useRouter();
  const navigate = useNavigate();

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const connected = params.get("connected");
    const oauthErr = params.get("oauth_error");

    if (connected) {
      toast.success(`Connected ${connected.replace("_", " ")} account!`);
      void navigate({
        to: "/admin/socials/settings",
        search: { section: "channels" },
        replace: true,
      });
    } else if (oauthErr) {
      toast.error(`OAuth error: ${oauthErr}`);
      void navigate({
        to: "/admin/socials/settings",
        search: { section: "channels" },
        replace: true,
      });
    }
  }, [navigate]);

  const refreshStudioData = async () => {
    await router.invalidate();
  };

  return (
    <TracksSettingsTab
      profile={data.profile}
      catalog={data.catalog}
      hashtagPresets={data.hashtagPresets}
      connections={data.connections}
      oauthEnvConfigured={data.oauthEnvConfigured}
      storageStats={data.storageStats}
      diagnostics={data.diagnostics}
      setupReminders={data.setupReminders}
      recentJobs={data.recentJobs}
      activeSection={section ?? "catalog"}
      onChangeSection={(nextSection) => {
        void navigate({
          to: "/admin/socials/settings",
          search: { section: nextSection },
          replace: true,
        });
      }}
      onNavigateTab={(tab) => {
        if (tab === "create") void navigate({ to: "/admin/socials" });
        else if (tab === "queue") void navigate({ to: "/admin/socials/queue" });
        else if (tab === "vault") void navigate({ to: "/admin/socials/vault" });
        else if (tab === "releases") void navigate({ to: "/admin/socials/releases" });
      }}
      onRefresh={refreshStudioData}
    />
  );
}
