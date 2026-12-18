import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { exchangeMobileCode, issueMobileCode, refreshMobileSession, requireMobileUser, revokeMobileSession } from "@/lib/auth/mobile";

const user = { id: "user-alex", email: "alex@example.test", name: "Alex" };
const verifier = () => randomBytes(32).toString("base64url");
const request = (token: string) => new Request("http://127.0.0.1:3000/api/mobile/workspaces", { headers: { authorization: `Bearer ${token}` } });

describe("native mobile session", () => {
  it("exchanges a one-time PKCE code, rotates refresh, and revokes access", async () => {
    const proof = verifier();
    const challenge = createHash("sha256").update(proof).digest("base64url");
    const code = await issueMobileCode(user, challenge);
    await expect(exchangeMobileCode(code, verifier())).rejects.toThrow();
    const first = await exchangeMobileCode(code, proof);
    expect(first.user).toEqual(user);
    expect(await requireMobileUser(request(first.accessToken))).toEqual(user);
    await expect(exchangeMobileCode(code, proof)).rejects.toThrow();
    const second = await refreshMobileSession(first.refreshToken);
    await expect(refreshMobileSession(first.refreshToken)).rejects.toThrow();
    await expect(requireMobileUser(request(first.accessToken))).rejects.toThrow();
    expect(await requireMobileUser(request(second.accessToken))).toEqual(user);
    await revokeMobileSession(request(second.accessToken));
    await expect(requireMobileUser(request(second.accessToken))).rejects.toThrow();
  });
});
