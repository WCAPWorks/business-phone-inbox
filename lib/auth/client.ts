"use client";

import { createAuthClient as createBAClient } from "better-auth/react";
import { passkeyClient } from "@better-auth/passkey/client";
import { twoFactorClient } from "better-auth/client/plugins";

/**
 * The public edition always uses self-managed Better Auth. The flag is
 * kept (always true) for callers that branch on provider capabilities.
 */
export const betterAuthEnabled = true;

export function createBetterAuthClient(options?: {
  onTwoFactorRedirect?: (context: { twoFactorMethods?: string[] }) => void;
}) {
  return createBAClient({
    plugins: [
      passkeyClient(),
      twoFactorClient({
        onTwoFactorRedirect: options?.onTwoFactorRedirect,
      }),
    ],
  });
}

export const betterAuthClient = typeof window === "undefined" ? null : createBetterAuthClient();

