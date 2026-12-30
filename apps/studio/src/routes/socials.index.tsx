import {
  createFileRoute,
  getRouteApi,
  redirect,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { z } from "zod";
import { CreateReviewTab } from "#/containers/socials/create-review-tab";
import type {
  ReleasesSection,
  SettingsSection,
} from "#/containers/socials/social-constants";
import { StudioPageSkeleton } from "#/containers/socials/studio-ui";

const studioRouteApi = getRouteApi("/socials");

const createSearchSchema = z.object({
  quick: z.enum(["record", "upload", "visualizer"]).optional().catch(undefined),
  postId: z.string().optional().catch(undefined),
  tab: z.string().optional().catch(undefined),
  connected: z.string().optional().catch(undefined),
  oauth_error: z.string().optional().catch(undefined),
  setup: z.string().optional().catch(undefined),
});

export const Route = createFileRoute("/socials/")({
  pendingComponent: StudioPageSkeleton,
  validateSearch: createSearchSchema,
  head: () => ({
    meta: [
      { title: "Create & Review · Social Autopilot Studio" },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
  beforeLoad: ({ search }) => {
    if (search.tab === "settings" || search.connected || search.oauth_error || search.setup) {
      throw redirect({
        to: "/socials/settings",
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
      throw redirect({ to: "/socials/queue", replace: true });
    }
    if (search.tab === "vault") {
      throw redirect({ to: "/socials/vault", replace: true });
    }
    if (search.tab === "releases") {
      throw redirect({ to: "/socials/releases", replace: true });
    }
  },
  component: AdminSocialsCreatePage,
});

function AdminSocialsCreatePage() {
  const data = studioRouteApi.useLoaderData();
  const { quick, postId } = Route.useSearch();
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
      reviewComments={data.reviewComments}
      connections={data.connections}
      hashtagPresets={data.hashtagPresets}
      recentJobs={data.recentJobs}
      dailyShootBriefs={data.dailyShootBriefs}
      nextAvailableSlot={data.nextAvailableSlot}
      geminiStatus={data.geminiStatus}
      initialQuickAction={quick}
      initialPostId={postId}
      onClearQuickAction={() => {
        void navigate({ to: "/socials", search: {}, replace: true });
      }}
      onClearInitialPostId={() => {
        void navigate({ to: "/socials", search: {}, replace: true });
      }}
      onRefresh={refreshStudioData}
      onNavigateTab={(tab, section?: SettingsSection | ReleasesSection) => {
        if (tab === "queue") {
          void navigate({ to: "/socials/queue" });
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
