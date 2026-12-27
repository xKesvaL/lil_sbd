import { createCsrfMiddleware, createMiddleware, createStart } from "@tanstack/react-start";
import {
  createStudioVersionMismatchError,
  fetchServerStudioBuildId,
  getStudioBuildId,
  isLikelyVersionSkewError,
  isStudioVersionMismatchError,
  isVersionSkewBuild,
  notifyStudioUpdateAvailable,
  STUDIO_BUILD_HEADER,
  STUDIO_VERSION_MISMATCH_MESSAGE,
} from "#/lib/studio-version";

/**
 * Checks whether an incoming server-function HTTP request comes from an older
 * client bundle than the currently running server build. Returns a plain-text
 * 409 Response so TanStack Start's `serverFnFetcher` rejects with a clear
 * version-mismatch message instead of failing with a cryptic `"Invariant failed"`.
 */
export function buildServerFnSkewResponse(
  request: Request,
  serverBuildId: string = getStudioBuildId(),
): Response | null {
  const clientBuildId = request.headers.get(STUDIO_BUILD_HEADER);
  if (!isVersionSkewBuild(clientBuildId, serverBuildId)) {
    return null;
  }

  return new Response(STUDIO_VERSION_MISMATCH_MESSAGE, {
    status: 409,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      [STUDIO_BUILD_HEADER]: serverBuildId,
    },
  });
}

/**
 * Normalizes client-side server-function errors caused by deploy version skew
 * (409 mismatch, production `"Invariant failed"`, or missing serverFn ID) and
 * immediately broadcasts an update signal to the Studio shell.
 */
export async function handleClientServerFnSkewError(
  error: unknown,
  options?: {
    clientBuildId?: string;
    fetchImpl?: typeof fetch;
  },
): Promise<unknown> {
  if (isStudioVersionMismatchError(error)) {
    notifyStudioUpdateAvailable("server_fn");
    return createStudioVersionMismatchError();
  }

  const clientBuildId = options?.clientBuildId ?? getStudioBuildId();
  if (clientBuildId !== "dev" && isLikelyVersionSkewError(error)) {
    const serverBuildId = await fetchServerStudioBuildId(options?.fetchImpl);
    if (isVersionSkewBuild(clientBuildId, serverBuildId)) {
      notifyStudioUpdateAvailable("server_fn", serverBuildId);
      return createStudioVersionMismatchError(serverBuildId);
    }
  }

  return error;
}

const csrfMiddleware = createCsrfMiddleware({
  filter: (ctx) => ctx.handlerType === "serverFn",
});

const studioVersionRequestMiddleware = createMiddleware({ type: "request" }).server(
  async ({ request, handlerType, next }) => {
    const serverBuildId = getStudioBuildId();

    if (handlerType === "serverFn") {
      const skewResponse = buildServerFnSkewResponse(request, serverBuildId);
      if (skewResponse) {
        return skewResponse;
      }
    }

    const result = await next();
    if (serverBuildId !== "dev" && result?.response) {
      try {
        result.response.headers.set(STUDIO_BUILD_HEADER, serverBuildId);
      } catch {
        // Ignore immutable response headers (e.g. proxied or synthetic responses)
      }
    }
    return result;
  },
);

const studioVersionFunctionMiddleware = createMiddleware({ type: "function" }).client(
  async ({ next }) => {
    // During SSR loaders, server functions execute in-process (no version skew possible).
    if (typeof window === "undefined") {
      return next();
    }

    const clientBuildId = getStudioBuildId();
    const headers =
      clientBuildId !== "dev" ? { [STUDIO_BUILD_HEADER]: clientBuildId } : undefined;

    try {
      return await next(headers ? { headers } : undefined);
    } catch (err) {
      throw await handleClientServerFnSkewError(err, { clientBuildId });
    }
  },
);

export const startInstance = createStart(() => ({
  requestMiddleware: [csrfMiddleware, studioVersionRequestMiddleware],
  functionMiddleware: [studioVersionFunctionMiddleware],
}));
