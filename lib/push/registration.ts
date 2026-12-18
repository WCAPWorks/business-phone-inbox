import { z } from "zod";

// Push delivery makes an outbound request: never accept arbitrary intranet URLs.
export const subscriptionSchema = z.object({
  endpoint: z.string().url().max(2048).refine((value) => {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.port &&
      ["web.push.apple.com", "fcm.googleapis.com", "updates.push.services.mozilla.com", "push.services.mozilla.com", "notify.windows.com"]
        .some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`));
  }),
  keys: z.object({
    p256dh: z.string().regex(/^[A-Za-z0-9_-]+={0,2}$/).refine((v) => Buffer.from(v, "base64url").length === 65),
    auth: z.string().regex(/^[A-Za-z0-9_-]+={0,2}$/).refine((v) => Buffer.from(v, "base64url").length === 16),
  }),
});
export const PUSH_DEVICE_COOKIE = "obp-push-device";

export function parsePushDeviceId(value: string | undefined) {
  const parsed = z.uuid().safeParse(value);
  return parsed.success ? parsed.data : undefined;
}
