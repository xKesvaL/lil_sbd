import { createFileRoute, getRouteApi, useNavigate, useRouter } from "@tanstack/react-router";
import { ReleasesTab } from "#/containers/socials/releases-tab";
import type {
  ReleasesSection,
  SettingsSection,
} from "#/containers/socials/social-constants";
import { StudioPageSkeleton } from "#/containers/socials/studio-ui";

const studioRouteApi = getRouteApi("/socials");
const VALID_RELEASE_SECTIONS: ReleasesSection[] = ["tracks", "rollouts", "stories", "links", "promos"];

export const Route = createFileRoute("/socials/releases")({
  pendingComponent: StudioPageSkeleton,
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
      { title: "Music & Releases · Social Autopilot Studio" },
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
      brollClips={data.brollClips}
      promoKits={data.promoKits}
      connections={data.connections}
      recentJobs={data.recentJobs}
      activeSection={section ?? "rollouts"}
      onChangeSection={(nextSection) => {
        void navigate({
          to: "/socials/releases",
          search: { section: nextSection },
          replace: true,
        });
      }}
      onNavigateTab={(tab, targetSection?: SettingsSection | ReleasesSection) => {
        if (tab === "create") {
          void navigate({ to: "/socials" });
        } else if (tab === "queue") {
          void navigate({ to: "/socials/queue" });
        } else if (tab === "vault") {
          void navigate({ to: "/socials/vault" });
        } else if (tab === "releases") {
          void navigate({
            to: "/socials/releases",
            search: targetSection ? { section: targetSection as ReleasesSection } : {},
          });
        } else {
          void navigate({
            to: "/socials/settings",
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
