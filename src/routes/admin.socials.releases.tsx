import { createFileRoute, getRouteApi, useNavigate, useRouter } from "@tanstack/react-router";
import { ReleasesTab } from "#/containers/admin/socials/releases-tab";
import type {
  ReleasesSection,
  SettingsSection,
} from "#/containers/admin/socials/social-constants";

const studioRouteApi = getRouteApi("/admin/socials");
const VALID_RELEASE_SECTIONS: ReleasesSection[] = ["tracks", "rollouts", "stories", "links"];

export const Route = createFileRoute("/admin/socials/releases")({
  validateSearch: (search: Record<string, unknown>): { section?: ReleasesSection } => {
    const raw = typeof search.section === "string" ? search.section : undefined;
    if (raw === "catalog") return { section: "tracks" };
    if (raw && VALID_RELEASE_SECTIONS.includes(raw as ReleasesSection)) {
      return { section: raw as ReleasesSection };
    }
    return {};
  },
  head: () => ({
    meta: [
      { title: "Music & Releases · LIL SBD Studio" },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
  component: AdminSocialsReleasesPage,
});

function AdminSocialsReleasesPage() {
  const data = studioRouteApi.useLoaderData();
  const { section } = Route.useSearch();
  const router = useRouter();
  const navigate = useNavigate();

  return (
    <ReleasesTab
      profile={data.profile}
      catalog={data.catalog}
      campaigns={data.campaigns}
      posts={data.posts}
      connections={data.connections}
      recentJobs={data.recentJobs}
      activeSection={section ?? "rollouts"}
      onChangeSection={(nextSection) => {
        void navigate({
          to: "/admin/socials/releases",
          search: { section: nextSection },
          replace: true,
        });
      }}
      onNavigateTab={(tab, targetSection?: SettingsSection | ReleasesSection) => {
        if (tab === "create") {
          void navigate({ to: "/admin/socials" });
        } else if (tab === "queue") {
          void navigate({ to: "/admin/socials/queue" });
        } else if (tab === "vault") {
          void navigate({ to: "/admin/socials/vault" });
        } else if (tab === "releases") {
          void navigate({
            to: "/admin/socials/releases",
            search: targetSection ? { section: targetSection as ReleasesSection } : {},
          });
        } else {
          void navigate({
            to: "/admin/socials/settings",
            search: targetSection ? { section: targetSection as SettingsSection } : {},
          });
        }
      }}
      onRefresh={async () => {
        await router.invalidate();
      }}
    />
  );
}
