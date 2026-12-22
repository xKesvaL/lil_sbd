import { createFileRoute } from "@tanstack/react-router";
import { handleMetaDeauthWebhook } from "#/server/meta-webhooks.server";

export const Route = createFileRoute("/api/socials/webhooks/meta-deauth")({
  server: {
    handlers: {
      POST: async ({ request }) => handleMetaDeauthWebhook(request),
    },
  },
});
