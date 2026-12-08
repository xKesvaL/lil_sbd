import { createFileRoute, getRouteApi, useNavigate, useRouter } from "@tanstack/react-router";
import { AutopilotQueueTab } from "#/containers/admin/socials/autopilot-queue-tab";
import type {
  ReleasesSection,
  SettingsSection,
} from "#/containers/admin/socials/social-constants";

const studioRouteApi = getRouteApi("/admin/socials");

export const Route = createFileRoute("/admin/socials/queue")({
  head: () => ({
    meta: [
      { title: "Autopilot Queue · LIL SBD Studio" },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
  component: AdminSocialsQueuePage,
});

function AdminSocialsQueuePage() {
  const data = studioRouteApi.useLoaderData();
  const router = useRouter();
  const navigate = useNavigate();

  const refreshStudioData = async () => {
    await router.invalidate();
  };

  return (
    <AutopilotQueueTab
      profile={data.profile}
      posts={data.posts}
      catalog={data.catalog}
      connections={data.connections}
      recentJobs={data.recentJobs}
      openSlotsNext14Days={data.openSlotsNext14Days}
      onRefresh={refreshStudioData}
      onNavigateTab={(tab, section?: SettingsSection | ReleasesSection) => {
        if (tab === "create") {
          void navigate({ to: "/admin/socials" });
        } else if (tab === "vault") {
          void navigate({ to: "/admin/socials/vault" });
        } else if (tab === "releases") {
          const releaseSection =
            section === "tracks" ||
            section === "rollouts" ||
            section === "stories" ||
            section === "links"
              ? section
              : section === "catalog"
                ? "tracks"
                : undefined;
          void navigate({
            to: "/admin/socials/releases",
            search: releaseSection ? { section: releaseSection } : {},
          });
        } else if (section === "catalog") {
          void navigate({ to: "/admin/socials/releases", search: { section: "tracks" } });
        } else {
          void navigate({
            to: "/admin/socials/settings",
            search: section ? { section: section as SettingsSection } : {},
          });
        }
      }}
    />
  );
}
