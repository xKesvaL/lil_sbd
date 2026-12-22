import { createFileRoute } from "@tanstack/react-router";
import { recordHttpMetric } from "#/server/observability.server";
import {
  handleStripeWebhookEvent,
  type StripeWebhookEvent,
  verifyStripeWebhookSignature,
} from "#/server/stripe-billing.server";

export async function handleStripeWebhookPost(request: Request): Promise<Response> {
  const rawBody = await request.text();
  const signature = request.headers.get("stripe-signature");

  if (!verifyStripeWebhookSignature(rawBody, signature)) {
    recordHttpMetric("/api/billing/stripe-webhook", "POST", 400);
    return Response.json({ error: "Invalid Stripe signature" }, { status: 400 });
  }

  let event: StripeWebhookEvent;
  try {
    event = JSON.parse(rawBody) as StripeWebhookEvent;
  } catch {
    recordHttpMetric("/api/billing/stripe-webhook", "POST", 400);
    return Response.json({ error: "Malformed JSON payload" }, { status: 400 });
  }

  const result = await handleStripeWebhookEvent(event);
  recordHttpMetric("/api/billing/stripe-webhook", "POST", 200);
  return Response.json({ received: true, ...result }, { status: 200 });
}

export const Route = createFileRoute("/api/billing/stripe-webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => handleStripeWebhookPost(request),
    },
  },
});
