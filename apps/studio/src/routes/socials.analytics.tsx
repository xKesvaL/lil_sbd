import { createFileRoute, useRouter } from "@tanstack/react-router";
import { AnalyticsGrowthTab } from "#/containers/socials/analytics-growth-tab";
import { StudioPageSkeleton } from "#/containers/socials/studio-ui";
import { getAnalyticsGrowthDashboardServerFn } from "#/server/socials";
import { Route as SocialsParentRoute } from "./socials";

export const Route = createFileRoute("/socials/analytics")({
  pendingComponent: StudioPageSkeleton,
  loader: async () => {
    return getAnalyticsGrowthDashboardServerFn();
  },
  component: SocialsAnalyticsRoutePage,
});

function SocialsAnalyticsRoutePage() {
  const parentData = SocialsParentRoute.useLoaderData();
  const data = Route.useLoaderData();
  const router = useRouter();

  return (
    <AnalyticsGrowthTab
      workspaceName={parentData.activeWorkspace?.name || parentData.profile.stageName}
      posts={parentData.posts}
      analytics={data.analytics}
      reviewLinks={data.reviewLinks}
      referral={data.referral}
      onRefresh={async () => {
        await router.invalidate();
      }}
    />
  );
}
