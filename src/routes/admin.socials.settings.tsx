import {
  createFileRoute,
  getRouteApi,
  redirect,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import type { PublishablePlatform } from "#/db/schema";
import {
  PLATFORM_META,
  PUBLISHABLE_PLATFORMS,
  type ReleasesSection,
  type SettingsSection,
} from "#/containers/admin/socials/social-constants";
import { TracksSettingsTab } from "#/containers/admin/socials/tracks-settings-tab";

const studioRouteApi = getRouteApi("/admin/socials");

const VALID_SECTIONS: SettingsSection[] = ["catalog", "channels", "cadence", "system"];

export const Route = createFileRoute("/admin/socials/settings")({
  validateSearch: (
    search: Record<string, unknown>,
  ): {
    section?: SettingsSection;
    connected?: string;
    oauth_error?: string;
    setup?: string;
  } => {
    const raw = typeof search.section === "string" ? search.section : undefined;
    const section =
      raw && VALID_SECTIONS.includes(raw as SettingsSection)
        ? (raw as SettingsSection)
        : undefined;
    return {
      ...(section ? { section } : {}),
      ...(typeof search.connected === "string" ? { connected: search.connected } : {}),
      ...(typeof search.oauth_error === "string" ? { oauth_error: search.oauth_error } : {}),
      ...(typeof search.setup === "string" ? { setup: search.setup } : {}),
    };
  },
  head: () => ({
    meta: [
      { title: "Settings · LIL SBD Studio" },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
  beforeLoad: ({ search }) => {
    if (search.section === "catalog") {
      throw redirect({
        to: "/admin/socials/releases",
        search: { section: "tracks" },
        replace: true,
      });
    }
  },
  component: AdminSocialsSettingsPage,
});

function AdminSocialsSettingsPage() {
  const data = studioRouteApi.useLoaderData();
  const { section, connected, oauth_error: oauthErr, setup } = Route.useSearch();
  const router = useRouter();
  const navigate = useNavigate();

  const [oauthErrorBanner, setOauthErrorBanner] = useState<string | null>(null);
  const [setupPlatform, setSetupPlatform] = useState<PublishablePlatform | null>(null);

  useEffect(() => {
    if (connected) {
      const label =
        PLATFORM_META[connected as keyof typeof PLATFORM_META]?.label ??
        connected.replaceAll("_", " ");
      toast.success(`Connected ${label} account!`);
      setOauthErrorBanner(null);
      void navigate({
        to: "/admin/socials/settings",
        search: { section: "channels" },
        replace: true,
      });
    } else if (oauthErr) {
      setOauthErrorBanner(oauthErr);
      toast.error(`OAuth error: ${oauthErr}`);
      void navigate({
        to: "/admin/socials/settings",
        search: { section: "channels" },
        replace: true,
      });
    } else if (setup) {
      if (PUBLISHABLE_PLATFORMS.includes(setup as PublishablePlatform)) {
        setSetupPlatform(setup as PublishablePlatform);
      }
      void navigate({
        to: "/admin/socials/settings",
        search: { section: "channels" },
        replace: true,
      });
    }
  }, [connected, oauthErr, setup, navigate]);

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
      activeSection={section && section !== "catalog" ? section : "channels"}
      hideCatalogTab
      oauthErrorBanner={oauthErrorBanner}
      onDismissOAuthError={() => setOauthErrorBanner(null)}
      initialSetupPlatform={setupPlatform}
      onConsumeSetupPlatform={() => setSetupPlatform(null)}
      onChangeSection={(nextSection) => {
        if (nextSection === "catalog") {
          void navigate({
            to: "/admin/socials/releases",
            search: { section: "tracks" },
            replace: true,
          });
          return;
        }
        void navigate({
          to: "/admin/socials/settings",
          search: { section: nextSection },
          replace: true,
        });
      }}
      onNavigateTab={(tab, targetSection?: SettingsSection | ReleasesSection) => {
        if (tab === "create") void navigate({ to: "/admin/socials" });
        else if (tab === "queue") void navigate({ to: "/admin/socials/queue" });
        else if (tab === "vault") void navigate({ to: "/admin/socials/vault" });
        else if (tab === "releases") {
          void navigate({
            to: "/admin/socials/releases",
            search: targetSection ? { section: targetSection as ReleasesSection } : {},
          });
        }
      }}
      onRefresh={refreshStudioData}
    />
  );
}
