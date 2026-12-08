import { createFileRoute, getRouteApi, useNavigate, useRouter } from "@tanstack/react-router";
import { z } from "zod";
import { CreateReviewTab } from "#/containers/admin/socials/create-review-tab";
import type { SettingsSection } from "#/containers/admin/socials/social-constants";

const studioRouteApi = getRouteApi("/admin/socials");

const createSearchSchema = z.object({
  quick: z.enum(["record", "upload"]).optional().catch(undefined),
});

export const Route = createFileRoute("/admin/socials/")({
  validateSearch: createSearchSchema,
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
      onRefresh={refreshStudioData}
      onNavigateTab={(tab, section?: SettingsSection) => {
        if (tab === "queue") {
          void navigate({ to: "/admin/socials/queue" });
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
