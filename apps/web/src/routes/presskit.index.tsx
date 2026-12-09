import { createFileRoute } from "@tanstack/react-router";
import { PressKitIndexPage } from "#/containers/presskit/presskit-index-page.tsx";

export const Route = createFileRoute("/presskit/")({
  head: () => {
    const title = `${"Press Kit"} | ${"LIL SBD"}`;
    const description = "Official Lil SBD press kit, logos, HD photos, and bios for promoters, venues, and media.";

    return {
      meta: [
        { title },
        { name: "description", content: description },
        { property: "og:title", content: title },
        { property: "og:description", content: description },
        { name: "twitter:title", content: title },
        { name: "twitter:description", content: description },
      ],
    };
  },
  component: PressKitIndex,
});

function PressKitIndex() {
  return <PressKitIndexPage />;
}
