import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

export const getSmartLinkTrackServerFn = createServerFn({ method: "GET" })
  .validator(z.object({ slug: z.string().min(1) }))
  .handler(async ({ data }) => {
    const { resolveSmartLinkTrackBySlug } = await import("./smart-link.server");
    return resolveSmartLinkTrackBySlug(data.slug);
  });
