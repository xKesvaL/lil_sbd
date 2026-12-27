import { createFileRoute } from "@tanstack/react-router";
import { handleSongAssetRequest } from "#/server/songs-media.server";

export const Route = createFileRoute("/songs/$")({
  server: {
    handlers: {
      GET: async ({ request, params }) => handleSongAssetRequest(request, params._splat || ""),
      HEAD: async ({ request, params }) => handleSongAssetRequest(request, params._splat || ""),
    },
  },
});
