import { createFileRoute } from "@tanstack/react-router";
import { handleMetaDataDeletionWebhook } from "#/server/meta-webhooks.server";

export const Route = createFileRoute("/api/socials/webhooks/meta-data-deletion")({
  server: {
    handlers: {
      POST: async ({ request }) => handleMetaDataDeletionWebhook(request),
    },
  },
});
