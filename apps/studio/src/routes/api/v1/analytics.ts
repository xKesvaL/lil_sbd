import { createFileRoute } from "@tanstack/react-router";
import { getWorkspaceAnalyticsSummary } from "#/server/analytics.server";
import { authenticateApiKeyRequest } from "#/server/developer-api.server";
import { createCorrelationId, recordHttpMetric } from "#/server/observability.server";

export async function handleV1AnalyticsGet(request: Request): Promise<Response> {
  const correlationId = createCorrelationId(request);
  const authResult = await authenticateApiKeyRequest(request, "analytics:read");
  if (!authResult.ok) {
    recordHttpMetric("/api/v1/analytics", "GET", authResult.response.status);
    return authResult.response;
  }

  const summary = await getWorkspaceAnalyticsSummary(
    authResult.ctx.userId,
    authResult.ctx.workspaceId,
  );
  recordHttpMetric("/api/v1/analytics", "GET", 200);
  return Response.json(
    { data: summary },
    {
      status: 200,
      headers: {
        "X-Request-Id": correlationId,
        "X-RateLimit-Limit": String(authResult.ctx.rateLimit.limit),
        "X-RateLimit-Remaining": String(authResult.ctx.rateLimit.remaining),
      },
    },
  );
}

export const Route = createFileRoute("/api/v1/analytics")({
  server: {
    handlers: {
      GET: async ({ request }) => handleV1AnalyticsGet(request),
    },
  },
});
