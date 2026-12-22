import { createFileRoute } from "@tanstack/react-router";

const DEPRECATED_RESPONSE = () =>
  Response.json(
    {
      error:
        "This legacy upload endpoint has been retired. Use the chunked upload session API at POST /api/socials/uploads/init.",
    },
    { status: 410 },
  );

export const Route = createFileRoute("/api/socials/master-upload")({
  server: {
    handlers: {
      POST: async () => DEPRECATED_RESPONSE(),
    },
  },
});
