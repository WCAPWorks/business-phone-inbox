import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export function sha256Hex(value: string) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function hmacSign(secret: string, value: string) {
  return createHmac("sha256", secret).update(value).digest("hex");
}

export function hmacVerify(secret: string, value: string, signature: string) {
  return secretsEqual(hmacSign(secret, value), signature);
}

export function secretsEqual(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function newId() {
  return crypto.randomUUID();
}
