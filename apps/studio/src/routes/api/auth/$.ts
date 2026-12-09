import { createFileRoute } from "@tanstack/react-router";
import { ensureSchemaInitialized } from "@lilsbd/db";
import { auth } from "@lilsbd/auth";

export const Route = createFileRoute("/api/auth/$")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        await ensureSchemaInitialized();
        return auth.handler(request);
      },
      POST: async ({ request }) => {
        await ensureSchemaInitialized();
        return auth.handler(request);
      },
    },
  },
});
