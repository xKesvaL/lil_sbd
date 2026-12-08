import { createFileRoute, getRouteApi, useNavigate, useRouter } from "@tanstack/react-router";
import { AutopilotQueueTab } from "#/containers/admin/socials/autopilot-queue-tab";
import type { SettingsSection } from "#/containers/admin/socials/social-constants";

const studioRouteApi = getRouteApi("/admin/socials");

export const Route = createFileRoute("/admin/socials/queue")({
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
      onNavigateTab={(tab, section?: SettingsSection) => {
        if (tab === "create") {
          void navigate({ to: "/admin/socials" });
        } else if (tab === "vault") {
          void navigate({ to: "/admin/socials/vault" });
        } else if (tab === "releases") {
          void navigate({ to: "/admin/socials/releases" });
        } else {
          void navigate({
            to: "/admin/socials/settings",
            search: section ? { section } : {},
          });
        }
      }}
    />
  );
}
