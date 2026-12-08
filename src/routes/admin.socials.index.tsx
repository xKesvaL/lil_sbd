import {
  createFileRoute,
  getRouteApi,
  redirect,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { z } from "zod";
import { CreateReviewTab } from "#/containers/admin/socials/create-review-tab";
import type {
  ReleasesSection,
  SettingsSection,
} from "#/containers/admin/socials/social-constants";

const studioRouteApi = getRouteApi("/admin/socials");

const createSearchSchema = z.object({
  quick: z.enum(["record", "upload"]).optional().catch(undefined),
  tab: z.string().optional().catch(undefined),
  connected: z.string().optional().catch(undefined),
  oauth_error: z.string().optional().catch(undefined),
  setup: z.string().optional().catch(undefined),
});

export const Route = createFileRoute("/admin/socials/")({
  validateSearch: createSearchSchema,
  head: () => ({
    meta: [
      { title: "Create & Review · LIL SBD Studio" },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
  beforeLoad: ({ search }) => {
    if (search.tab === "settings" || search.connected || search.oauth_error || search.setup) {
      throw redirect({
        to: "/admin/socials/settings",
        search: {
          section:
            search.connected || search.oauth_error || search.setup ? "channels" : undefined,
          connected: search.connected,
          oauth_error: search.oauth_error,
          setup: search.setup,
        },
        replace: true,
      });
    }
    if (search.tab === "queue") {
      throw redirect({ to: "/admin/socials/queue", replace: true });
    }
    if (search.tab === "vault") {
      throw redirect({ to: "/admin/socials/vault", replace: true });
    }
    if (search.tab === "releases") {
      throw redirect({ to: "/admin/socials/releases", replace: true });
    }
  },
  component: AdminSocialsCreatePage,
});

function AdminSocialsCreatePage() {
  const data = studioRouteApi.useLoaderData();
  const { quick } = Route.useSearch();
  const router = useRouter();
  const navigate = useNavigate();

  const refreshStudioData = async () => {
    await router.invalidate();
  };

  return (
    <CreateReviewTab
      profile={data.profile}
      catalog={data.catalog}
      posts={data.posts}
      rawClips={data.rawClips}
      brollClips={data.brollClips}
      connections={data.connections}
      hashtagPresets={data.hashtagPresets}
      recentJobs={data.recentJobs}
      nextAvailableSlot={data.nextAvailableSlot}
      geminiStatus={data.geminiStatus}
      initialQuickAction={quick}
      onClearQuickAction={() => {
        void navigate({ to: "/admin/socials", search: {}, replace: true });
      }}
      onRefresh={refreshStudioData}
      onNavigateTab={(tab, section?: SettingsSection | ReleasesSection) => {
        if (tab === "queue") {
          void navigate({ to: "/admin/socials/queue" });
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
