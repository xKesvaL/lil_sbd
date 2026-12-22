import { createFileRoute, getRouteApi, useNavigate, useRouter } from "@tanstack/react-router";
import { AutopilotQueueTab } from "#/containers/socials/autopilot-queue-tab";
import type {
  ReleasesSection,
  SettingsSection,
} from "#/containers/socials/social-constants";
import { StudioPageSkeleton } from "#/containers/socials/studio-ui";

const studioRouteApi = getRouteApi("/socials");

export const Route = createFileRoute("/socials/queue")({
  pendingComponent: StudioPageSkeleton,
  head: () => ({
    meta: [
      { title: "Autopilot Queue · Social Autopilot Studio" },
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
          void navigate({ to: "/socials" });
        } else if (tab === "vault") {
          void navigate({ to: "/socials/vault" });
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
            to: "/socials/releases",
            search: releaseSection ? { section: releaseSection } : {},
          });
        } else if (section === "catalog") {
          void navigate({ to: "/socials/releases", search: { section: "tracks" } });
        } else {
          void navigate({
            to: "/socials/settings",
            search: section ? { section: section as SettingsSection } : {},
          });
        }
      }}
    />
  );
}
