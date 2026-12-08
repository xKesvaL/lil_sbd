import { createFileRoute, getRouteApi, useNavigate, useRouter } from "@tanstack/react-router";
import { BrollVaultTab } from "#/containers/admin/socials/broll-vault-tab";
import type {
  ReleasesSection,
  SettingsSection,
} from "#/containers/admin/socials/social-constants";

const studioRouteApi = getRouteApi("/admin/socials");

export const Route = createFileRoute("/admin/socials/vault")({
  head: () => ({
    meta: [
      { title: "B-Roll Vault · LIL SBD Studio" },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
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
      onNavigateTab={(tab, section?: SettingsSection | ReleasesSection) => {
        if (tab === "create") {
          void navigate({ to: "/admin/socials" });
        } else if (tab === "queue") {
          void navigate({ to: "/admin/socials/queue" });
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
