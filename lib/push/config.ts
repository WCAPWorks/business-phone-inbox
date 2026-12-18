import { createECDH } from "node:crypto";
import { setVapidDetails } from "web-push";
import { getEnv } from "@/lib/env";

export function pushConfiguration() {
  const env = getEnv();
  if (!env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY || !env.VAPID_SUBJECT) return null;
  try {
    const pair = createECDH("prime256v1");
    pair.setPrivateKey(Buffer.from(env.VAPID_PRIVATE_KEY, "base64url"));
    if (pair.getPublicKey().toString("base64url") !== env.NEXT_PUBLIC_VAPID_PUBLIC_KEY) return null;
    setVapidDetails(env.VAPID_SUBJECT, env.NEXT_PUBLIC_VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY);
    return { publicKey: env.NEXT_PUBLIC_VAPID_PUBLIC_KEY };
  } catch { return null; }
}
