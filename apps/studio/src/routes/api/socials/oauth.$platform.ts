import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createFileRoute } from "@tanstack/react-router";
import { and, eq } from "drizzle-orm";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import { type PublishablePlatform, socialConnections } from "@lilsbd/db/schema";
import { auth } from "@lilsbd/auth";
import { encryptOptionalSecret, encryptSecret } from "#/server/security.server";
import { ensureWorkspaceContext, readActiveWorkspaceCookie } from "#/server/workspaces.server";
import { isPublishablePlatform } from "#/server/social-publisher.server";

const OAUTH_STATE_COOKIE = "__studio_oauth_state";
const OAUTH_STATE_TTL_SEC = 10 * 60;

interface OAuthStatePayload {
  state: string;
  userId: string;
  platform: PublishablePlatform;
  codeVerifier?: string;
  exp: number;
}

function getBaseUrl(request: Request): string {
  const envUrl = (process.env.PUBLIC_APP_URL || process.env.BETTER_AUTH_URL || "")
    .trim()
    .replace(/^["']|["']$/g, "");
  if (envUrl) return envUrl.replace(/\/$/, "");
  const u = new URL(request.url);
  return `${u.protocol}//${u.host}`;
}

function getOAuthCookieSigningKey(): Buffer {
  const secret = process.env.BETTER_AUTH_SECRET?.trim();
  if (secret) {
    return createHash("sha256").update(`studio:oauth-state:${secret}`, "utf8").digest();
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("BETTER_AUTH_SECRET is required in production for OAuth state signing.");
  }
  return createHash("sha256").update("studio:dev-only:oauth-state", "utf8").digest();
}

function signOAuthStateCookie(payload: OAuthStatePayload): string {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", getOAuthCookieSigningKey()).update(body, "utf8").digest("base64url");
  return `${body}.${sig}`;
}

function verifyOAuthStateCookie(request: Request): OAuthStatePayload | null {
  const cookieHeader = request.headers.get("cookie") || "";
  const rawCookie = cookieHeader
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${OAUTH_STATE_COOKIE}=`))
    ?.slice(OAUTH_STATE_COOKIE.length + 1);

  if (!rawCookie) return null;
  const dotIdx = rawCookie.indexOf(".");
  if (dotIdx <= 0) return null;

  const body = rawCookie.slice(0, dotIdx);
  const sig = rawCookie.slice(dotIdx + 1);
  const expectedSig = createHmac("sha256", getOAuthCookieSigningKey())
    .update(body, "utf8")
    .digest("base64url");

  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expectedSig, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as OAuthStatePayload;
    if (!parsed || typeof parsed.exp !== "number" || parsed.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function buildStateCookieHeader(value: string, isHttps: boolean, maxAge = OAUTH_STATE_TTL_SEC): string {
  const parts = [
    `${OAUTH_STATE_COOKIE}=${value}`,
    "HttpOnly",
    "SameSite=Lax",
    "Path=/api/socials/oauth",
    `Max-Age=${maxAge}`,
  ];
  if (isHttps) parts.push("Secure");
  return parts.join("; ");
}

function redirectWithCookies(location: string, cookies: string[]): Response {
  const headers = new Headers({ Location: location });
  for (const cookie of cookies) {
    headers.append("Set-Cookie", cookie);
  }
  return new Response(null, { status: 302, headers });
}

export const Route = createFileRoute("/api/socials/oauth/$platform")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        await ensureSchemaInitialized();
        const session = await auth.api.getSession({ headers: request.headers });
        if (!session?.user) {
          return Response.redirect(new URL("/login", request.url).toString(), 302);
        }

        const rawPlatform = params.platform as PublishablePlatform;
        if (!isPublishablePlatform(rawPlatform)) {
          return Response.redirect(
            new URL("/socials/settings?oauth_error=invalid_platform", request.url).toString(),
            302,
          );
        }

        const url = new URL(request.url);
        const oauthError =
          url.searchParams.get("error_description") ||
          url.searchParams.get("error_reason") ||
          url.searchParams.get("error");
        const code = url.searchParams.get("code");
        const baseUrl = getBaseUrl(request);
        const redirectUri = `${baseUrl}/api/socials/oauth/${rawPlatform}`;
        const isHttps = baseUrl.startsWith("https://");
        const clearCookie = buildStateCookieHeader("", isHttps, 0);

        // Handle provider cancellation / access_denied before initiating a new redirect (prevents infinite loop)
        if (oauthError) {
          const msg = encodeURIComponent(
            oauthError === "access_denied"
              ? "Authorization was cancelled or denied by the provider."
              : oauthError,
          );
          return redirectWithCookies(
            `${baseUrl}/socials/settings?section=channels&oauth_error=${msg}`,
            [clearCookie],
          );
        }

        // ------------------------------------------------------------------
        // Step 1: Initiate OAuth Redirect with CSRF state (+ PKCE where needed)
        // ------------------------------------------------------------------
        if (!code) {
          const stateNonce = randomBytes(24).toString("base64url");
          const exp = Math.floor(Date.now() / 1000) + OAUTH_STATE_TTL_SEC;

          if (rawPlatform === "instagram_reels") {
            const clientId =
              process.env.META_APP_ID?.trim() || process.env.INSTAGRAM_APP_ID?.trim();
            if (!clientId) {
              return Response.redirect(
                `${baseUrl}/socials/settings?setup=${rawPlatform}`,
                302,
              );
            }
            const authUrl = new URL("https://www.facebook.com/v21.0/dialog/oauth");
            authUrl.searchParams.set("client_id", clientId);
            authUrl.searchParams.set("redirect_uri", redirectUri);
            authUrl.searchParams.set(
              "scope",
              "instagram_basic,instagram_content_publish,instagram_manage_insights,pages_show_list,pages_read_engagement,business_management",
            );
            authUrl.searchParams.set("response_type", "code");
            authUrl.searchParams.set("state", stateNonce);

            const signedCookie = signOAuthStateCookie({
              state: stateNonce,
              userId: session.user.id,
              platform: rawPlatform,
              exp,
            });
            return redirectWithCookies(authUrl.toString(), [
              buildStateCookieHeader(signedCookie, isHttps),
            ]);
          }

          if (rawPlatform === "tiktok") {
            const clientKey = process.env.TIKTOK_CLIENT_KEY?.trim();
            if (!clientKey) {
              return Response.redirect(
                `${baseUrl}/socials/settings?setup=${rawPlatform}`,
                302,
              );
            }

            const isLocalhost =
              redirectUri.startsWith("http://localhost") ||
              redirectUri.startsWith("http://127.0.0.1");

            const authUrl = new URL("https://www.tiktok.com/v2/auth/authorize/");
            authUrl.searchParams.set("client_key", clientKey);
            authUrl.searchParams.set("redirect_uri", redirectUri);
            authUrl.searchParams.set("scope", "user.info.basic,video.upload,video.publish,video.list");
            authUrl.searchParams.set("response_type", "code");
            authUrl.searchParams.set("state", stateNonce);

            let codeVerifier: string | undefined;
            if (isLocalhost) {
              // TikTok "Desktop" platform requires PKCE (hex-encoded SHA-256) for http://localhost.
              // Keep codeVerifier strictly server-side in the signed HttpOnly cookie, NEVER in URL state.
              codeVerifier = randomBytes(32).toString("hex");
              const codeChallenge = createHash("sha256").update(codeVerifier, "utf8").digest("hex");
              authUrl.searchParams.set("code_challenge", codeChallenge);
              authUrl.searchParams.set("code_challenge_method", "S256");
            }

            const signedCookie = signOAuthStateCookie({
              state: stateNonce,
              userId: session.user.id,
              platform: rawPlatform,
              codeVerifier,
              exp,
            });
            return redirectWithCookies(authUrl.toString(), [
              buildStateCookieHeader(signedCookie, isHttps),
            ]);
          }

          if (rawPlatform === "youtube_shorts") {
            const clientId =
              process.env.GOOGLE_CLIENT_ID?.trim() || process.env.YOUTUBE_CLIENT_ID?.trim();
            if (!clientId) {
              return Response.redirect(
                `${baseUrl}/socials/settings?setup=${rawPlatform}`,
                302,
              );
            }
            const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
            authUrl.searchParams.set("client_id", clientId);
            authUrl.searchParams.set("redirect_uri", redirectUri);
            authUrl.searchParams.set("response_type", "code");
            authUrl.searchParams.set("access_type", "offline");
            authUrl.searchParams.set("prompt", "consent");
            authUrl.searchParams.set("state", stateNonce);
            authUrl.searchParams.set(
              "scope",
              "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly",
            );

            const signedCookie = signOAuthStateCookie({
              state: stateNonce,
              userId: session.user.id,
              platform: rawPlatform,
              exp,
            });
            return redirectWithCookies(authUrl.toString(), [
              buildStateCookieHeader(signedCookie, isHttps),
            ]);
          }
        }

        // ------------------------------------------------------------------
        // Step 2: Validate CSRF state cookie & Handle OAuth Callback (?code=...)
        // ------------------------------------------------------------------
        try {
          const userId = session.user.id;
          const wsCtx = await ensureWorkspaceContext(
            userId,
            session.user,
            readActiveWorkspaceCookie(request.headers),
          );
          const workspaceId = wsCtx.workspace.id;
          const returnedState = url.searchParams.get("state")?.trim() || "";
          const stateCookie = verifyOAuthStateCookie(request);

          if (
            !stateCookie ||
            !returnedState ||
            stateCookie.userId !== userId ||
            stateCookie.platform !== rawPlatform
          ) {
            throw new Error(
              "Invalid or expired OAuth state. Please restart the channel connection from Settings.",
            );
          }

          const stateA = Buffer.from(stateCookie.state, "utf8");
          const stateB = Buffer.from(returnedState, "utf8");
          if (stateA.length !== stateB.length || !timingSafeEqual(stateA, stateB)) {
            throw new Error("OAuth state mismatch. Please try connecting again.");
          }

          if (rawPlatform === "instagram_reels") {
            const clientId =
              process.env.META_APP_ID?.trim() || process.env.INSTAGRAM_APP_ID?.trim();
            const clientSecret = process.env.META_APP_SECRET?.trim();
            if (!clientId || !clientSecret) {
              throw new Error("Meta OAuth credentials are not configured on the server.");
            }

            const tokenUrl = new URL("https://graph.facebook.com/v21.0/oauth/access_token");
            tokenUrl.searchParams.set("client_id", clientId);
            tokenUrl.searchParams.set("client_secret", clientSecret);
            tokenUrl.searchParams.set("redirect_uri", redirectUri);
            tokenUrl.searchParams.set("code", code!);

            const shortRes = await fetch(tokenUrl.toString());
            const shortJson = (await shortRes.json()) as {
              access_token?: string;
              error?: { message?: string };
            };
            if (!shortJson.access_token) {
              throw new Error(
                shortJson.error?.message || "Failed to exchange Meta OAuth code",
              );
            }

            // Exchange for 60-day long-lived token
            const longUrl = new URL("https://graph.facebook.com/v21.0/oauth/access_token");
            longUrl.searchParams.set("grant_type", "fb_exchange_token");
            longUrl.searchParams.set("client_id", clientId);
            longUrl.searchParams.set("client_secret", clientSecret);
            longUrl.searchParams.set("fb_exchange_token", shortJson.access_token);

            const longRes = await fetch(longUrl.toString());
            const longJson = (await longRes.json()) as {
              access_token?: string;
              expires_in?: number;
            };
            const finalToken = (longJson.access_token || shortJson.access_token).trim();

            // Discover linked Instagram Business Account via Facebook Pages (Bearer header, not URL query)
            const pagesRes = await fetch(
              "https://graph.facebook.com/v21.0/me/accounts?fields=id,name,instagram_business_account{id,username,name}",
              {
                headers: { Authorization: `Bearer ${finalToken}` },
              },
            );
            const pagesJson = (await pagesRes.json()) as {
              data?: Array<{
                id: string;
                name: string;
                instagram_business_account?: { id: string; username?: string; name?: string };
              }>;
            };

            const pageWithIg = pagesJson.data?.find((p) => p.instagram_business_account?.id);
            if (!pageWithIg?.instagram_business_account) {
              throw new Error(
                "No Instagram Business/Creator account linked to your Facebook Pages.",
              );
            }

            const igAcct = pageWithIg.instagram_business_account;
            const accountName = igAcct.username ? `@${igAcct.username}` : igAcct.name || "IG Reels";
            const encryptedAccess = encryptSecret(finalToken);
            const expiresAt = longJson.expires_in
              ? new Date(Date.now() + longJson.expires_in * 1000)
              : new Date(Date.now() + 60 * 86_400_000);

            await db.transaction(async (tx) => {
              await tx
                .delete(socialConnections)
                .where(
                  and(
                    eq(socialConnections.userId, userId),
                    eq(socialConnections.workspaceId, workspaceId),
                    eq(socialConnections.platform, "instagram_reels"),
                  ),
                );
              await tx.insert(socialConnections).values({
                id: `conn-${workspaceId}-instagram_reels`,
                userId,
                workspaceId,
                platform: "instagram_reels",
                accountName,
                externalAccountId: igAcct.id,
                accessToken: encryptedAccess,
                tokenExpiresAt: expiresAt,
                scopes:
                  "instagram_basic,instagram_content_publish,instagram_manage_insights,pages_show_list,pages_read_engagement,business_management",
                metadata: { igPageId: pageWithIg.id },
              });
            });
          }

          if (rawPlatform === "tiktok") {
            const clientKey = process.env.TIKTOK_CLIENT_KEY?.trim();
            const clientSecret = process.env.TIKTOK_CLIENT_SECRET?.trim();
            if (!clientKey || !clientSecret) {
              throw new Error("TikTok OAuth credentials are not configured on the server.");
            }
            const codeVerifier = stateCookie.codeVerifier;

            const body = new URLSearchParams({
              client_key: clientKey,
              client_secret: clientSecret,
              code: decodeURIComponent(code!),
              grant_type: "authorization_code",
              redirect_uri: redirectUri,
              ...(codeVerifier ? { code_verifier: codeVerifier } : {}),
            });

            const tokenRes = await fetch("https://open.tiktokapis.com/v2/oauth/token/", {
              method: "POST",
              headers: { "Content-Type": "application/x-www-form-urlencoded" },
              body: body.toString(),
            });

            const tokenJson = (await tokenRes.json()) as {
              access_token?: string;
              refresh_token?: string;
              open_id?: string;
              expires_in?: number;
              scope?: string;
              error_description?: string;
            };

            if (!tokenJson.access_token || !tokenJson.open_id) {
              throw new Error(
                tokenJson.error_description || "TikTok token exchange failed",
              );
            }

            let accountName = "TikTok Creator";
            try {
              const infoRes = await fetch(
                "https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name",
                {
                  headers: { Authorization: `Bearer ${tokenJson.access_token}` },
                },
              );
              const infoJson = (await infoRes.json()) as {
                data?: { user?: { display_name?: string } };
              };
              const u = infoJson.data?.user;
              if (u?.display_name) accountName = u.display_name;
            } catch {
              // Keep default label
            }

            const encryptedAccess = encryptSecret(tokenJson.access_token.trim());
            const encryptedNewRefresh = encryptOptionalSecret(tokenJson.refresh_token);

            await db.transaction(async (tx) => {
              const existingTt = await tx
                .select({ refreshToken: socialConnections.refreshToken })
                .from(socialConnections)
                .where(
                  and(
                    eq(socialConnections.userId, userId),
                    eq(socialConnections.workspaceId, workspaceId),
                    eq(socialConnections.platform, "tiktok"),
                  ),
                )
                .limit(1);

              const refreshToStore =
                encryptedNewRefresh ?? encryptOptionalSecret(existingTt[0]?.refreshToken);

              await tx
                .delete(socialConnections)
                .where(
                  and(
                    eq(socialConnections.userId, userId),
                    eq(socialConnections.workspaceId, workspaceId),
                    eq(socialConnections.platform, "tiktok"),
                  ),
                );

              await tx.insert(socialConnections).values({
                id: `conn-${workspaceId}-tiktok`,
                userId,
                workspaceId,
                platform: "tiktok",
                accountName,
                externalAccountId: tokenJson.open_id!,
                accessToken: encryptedAccess,
                refreshToken: refreshToStore,
                tokenExpiresAt: tokenJson.expires_in
                  ? new Date(Date.now() + tokenJson.expires_in * 1000)
                  : null,
                scopes: tokenJson.scope ?? null,
                metadata: { tiktokPostMode: "inbox" },
              });
            });
          }

          if (rawPlatform === "youtube_shorts") {
            const clientId = (
              process.env.GOOGLE_CLIENT_ID || process.env.YOUTUBE_CLIENT_ID
            )?.trim();
            const clientSecret = (
              process.env.GOOGLE_CLIENT_SECRET || process.env.YOUTUBE_CLIENT_SECRET
            )?.trim();
            if (!clientId || !clientSecret) {
              throw new Error("Google/YouTube OAuth credentials are not configured on the server.");
            }

            const body = new URLSearchParams({
              code: code!,
              client_id: clientId,
              client_secret: clientSecret,
              redirect_uri: redirectUri,
              grant_type: "authorization_code",
            });

            const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
              method: "POST",
              headers: { "Content-Type": "application/x-www-form-urlencoded" },
              body: body.toString(),
            });

            const tokenJson = (await tokenRes.json()) as {
              access_token?: string;
              refresh_token?: string;
              expires_in?: number;
              scope?: string;
              error?: string;
              error_description?: string;
            };

            if (!tokenJson.access_token) {
              throw new Error(
                tokenJson.error_description ||
                  tokenJson.error ||
                  "Google OAuth token exchange failed",
              );
            }

            const chanRes = await fetch(
              "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true",
              {
                headers: { Authorization: `Bearer ${tokenJson.access_token}` },
              },
            );
            const chanJson = (await chanRes.json()) as {
              items?: Array<{ id: string; snippet?: { title?: string; customUrl?: string } }>;
            };

            const channel = chanJson.items?.[0];
            const accountName =
              channel?.snippet?.customUrl || channel?.snippet?.title || "YouTube Channel";
            const externalId = channel?.id || "mine";
            const encryptedAccess = encryptSecret(tokenJson.access_token.trim());
            const encryptedNewRefresh = encryptOptionalSecret(tokenJson.refresh_token);

            await db.transaction(async (tx) => {
              const existingYt = await tx
                .select({ refreshToken: socialConnections.refreshToken })
                .from(socialConnections)
                .where(
                  and(
                    eq(socialConnections.userId, userId),
                    eq(socialConnections.workspaceId, workspaceId),
                    eq(socialConnections.platform, "youtube_shorts"),
                  ),
                )
                .limit(1);

              const refreshToStore =
                encryptedNewRefresh ?? encryptOptionalSecret(existingYt[0]?.refreshToken);

              await tx
                .delete(socialConnections)
                .where(
                  and(
                    eq(socialConnections.userId, userId),
                    eq(socialConnections.workspaceId, workspaceId),
                    eq(socialConnections.platform, "youtube_shorts"),
                  ),
                );

              await tx.insert(socialConnections).values({
                id: `conn-${workspaceId}-youtube_shorts`,
                userId,
                workspaceId,
                platform: "youtube_shorts",
                accountName,
                externalAccountId: externalId,
                accessToken: encryptedAccess,
                refreshToken: refreshToStore,
                tokenExpiresAt: tokenJson.expires_in
                  ? new Date(Date.now() + tokenJson.expires_in * 1000)
                  : null,
                scopes: tokenJson.scope ?? null,
                metadata: { youtubePrivacy: "public" },
              });
            });
          }

          return redirectWithCookies(
            `${baseUrl}/socials/settings?section=channels&connected=${rawPlatform}`,
            [clearCookie],
          );
        } catch (err) {
          const msg = encodeURIComponent(
            err instanceof Error ? err.message : "OAuth connection failed",
          );
          return redirectWithCookies(
            `${baseUrl}/socials/settings?section=channels&oauth_error=${msg}`,
            [clearCookie],
          );
        }
      },
    },
  },
});
