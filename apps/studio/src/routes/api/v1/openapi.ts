import { createFileRoute } from "@tanstack/react-router";

export function buildOpenApiSpec() {
  return {
    openapi: "3.1.0",
    info: {
      title: "Artist & Label Studio Public API",
      version: "1.0.0",
      description:
        "Programmatic API for managing posts, scheduling workflows, analytics, and signed webhooks across artist and label workspaces.",
    },
    components: {
      securitySchemes: {
        BearerApiKey: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "stdo_live_*",
        },
      },
    },
    security: [{ BearerApiKey: [] }],
    paths: {
      "/api/v1/posts": {
        get: {
          summary: "List workspace posts",
          parameters: [
            {
              name: "limit",
              in: "query",
              schema: { type: "integer", minimum: 1, maximum: 100, default: 25 },
            },
          ],
          responses: {
            "200": { description: "Workspace posts list" },
            "401": { description: "Missing or invalid API key" },
            "403": { description: "Missing posts:read scope" },
            "429": { description: "Rate limit exceeded" },
          },
        },
        post: {
          summary: "Create a draft post in the workspace",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["title"],
                  properties: {
                    title: { type: "string" },
                    caption: { type: "string" },
                    contentMode: { type: "string", enum: ["music", "creator_brand"] },
                    hashtags: { type: "array", items: { type: "string" } },
                    platforms: { type: "array", items: { type: "string" } },
                    scheduledFor: { type: "string", format: "date-time" },
                  },
                },
              },
            },
          },
          responses: {
            "201": { description: "Created draft post" },
            "400": { description: "Invalid payload" },
            "401": { description: "Missing or invalid API key" },
            "403": { description: "Missing posts:write scope" },
          },
        },
      },
      "/api/v1/analytics": {
        get: {
          summary: "Get cross-platform workspace analytics and closed-loop AI insights",
          responses: {
            "200": { description: "Workspace analytics summary" },
            "401": { description: "Missing or invalid API key" },
            "403": { description: "Missing analytics:read scope" },
          },
        },
      },
    },
  };
}

export function handleOpenApiGet(): Response {
  return Response.json(buildOpenApiSpec(), {
    status: 200,
    headers: { "Cache-Control": "public, max-age=300" },
  });
}

export const Route = createFileRoute("/api/v1/openapi")({
  server: {
    handlers: {
      GET: async () => handleOpenApiGet(),
    },
  },
});
