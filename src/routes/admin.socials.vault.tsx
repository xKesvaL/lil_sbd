import { createFileRoute, getRouteApi, useNavigate, useRouter } from "@tanstack/react-router";
import { BrollVaultTab } from "#/containers/admin/socials/broll-vault-tab";
import type { SettingsSection } from "#/containers/admin/socials/social-constants";

const studioRouteApi = getRouteApi("/admin/socials");

export const Route = createFileRoute("/admin/socials/vault")({
  component: AdminSocialsVaultPage,
});

function AdminSocialsVaultPage() {
  const data = studioRouteApi.useLoaderData();
  const router = useRouter();
  const navigate = useNavigate();

  const refreshStudioData = async () => {
    await router.invalidate();
  };

  return (
    <BrollVaultTab
      profile={data.profile}
      catalog={data.catalog}
      posts={data.posts}
      rawClips={data.rawClips}
      brollClips={data.brollClips}
      openSlotsNext14Days={data.openSlotsNext14Days}
      connections={data.connections}
      onRefresh={refreshStudioData}
      onNavigateTab={(tab, section?: SettingsSection) => {
        if (tab === "create") {
          void navigate({ to: "/admin/socials" });
        } else if (tab === "queue") {
          void navigate({ to: "/admin/socials/queue" });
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
