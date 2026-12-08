import { createFileRoute, getRouteApi, useRouter } from "@tanstack/react-router";
import { ReleasesTab } from "#/containers/admin/socials/releases-tab";

const studioRouteApi = getRouteApi("/admin/socials");

export const Route = createFileRoute("/admin/socials/releases")({
  component: AdminSocialsReleasesPage,
});

function AdminSocialsReleasesPage() {
  const data = studioRouteApi.useLoaderData();
  const router = useRouter();

  return (
    <ReleasesTab
      profile={data.profile}
      catalog={data.catalog}
      campaigns={data.campaigns}
      posts={data.posts}
      connections={data.connections}
      onRefresh={async () => {
        await router.invalidate();
      }}
    />
  );
}
