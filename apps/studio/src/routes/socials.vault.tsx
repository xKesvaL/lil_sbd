import { createFileRoute, getRouteApi, useNavigate, useRouter } from "@tanstack/react-router";
import { z } from "zod";
import { BrollVaultTab } from "#/containers/socials/broll-vault-tab";
import type {
  ReleasesSection,
  SettingsSection,
} from "#/containers/socials/social-constants";
import { StudioPageSkeleton } from "#/containers/socials/studio-ui";

const studioRouteApi = getRouteApi("/socials");

const vaultSearchSchema = z.object({
  openFill: z.string().optional().catch(undefined),
});

export const Route = createFileRoute("/socials/vault")({
  pendingComponent: StudioPageSkeleton,
  validateSearch: vaultSearchSchema,
  head: () => ({
    meta: [
      { title: "B-Roll Vault · Social Autopilot Studio" },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
  component: AdminSocialsVaultPage,
});

function AdminSocialsVaultPage() {
  const data = studioRouteApi.useLoaderData();
  const { openFill } = Route.useSearch();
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
      initialOpenFill={openFill === "1"}
      onClearInitialOpenFill={() => {
        void navigate({ to: "/socials/vault", search: {}, replace: true });
      }}
      onRefresh={refreshStudioData}
      onNavigateTab={(tab, section?: SettingsSection | ReleasesSection) => {
        if (tab === "create") {
          void navigate({ to: "/socials" });
        } else if (tab === "queue") {
          void navigate({ to: "/socials/queue" });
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
