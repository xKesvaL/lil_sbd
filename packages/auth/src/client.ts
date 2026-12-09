import { createAuthClient } from "better-auth/react";

export function createLilSbdAuthClient(baseURL?: string) {
  return createAuthClient({
    baseURL:
      baseURL ?? (typeof window !== "undefined" ? window.location.origin : "http://localhost:3001"),
  });
}

export const authClient = createLilSbdAuthClient();

export const { signIn, signUp, signOut, useSession } = authClient;
