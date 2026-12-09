import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { DownloadPage } from "#/containers/download/download-page.tsx";

const downloadSearchSchema = z.object({
  /** Preselects tracks: `?track=induzaag` or `?track=induzaag,kino`. */
  track: z.string().optional().catch(undefined),
});

export const Route = createFileRoute("/download")({
  validateSearch: downloadSearchSchema,
  head: () => {
    const title = `${"Free downloads"} | ${"LIL SBD"}`;
    const description = "Download Lil SBD tracks for free in WAV or MP3. Uptempo hardcore, zaag kicks, no strings attached.";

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
  component: Download,
});

function Download() {
  const { track } = Route.useSearch();

  // Remount when the preselection changes so the initial selection follows the URL.
  return <DownloadPage key={track ?? ""} initialTrackParam={track} />;
}
