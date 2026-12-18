import { redirect } from "next/navigation";
import { getAppSession } from "@/lib/auth/session";
import { isAllowlistedEmail } from "@/lib/env";
import { validPkce } from "@/lib/auth/mobile";
import AuthorizeClient from "./authorize-client";

export const dynamic = "force-dynamic";

export default async function MobileAuthorize({ searchParams }: { searchParams: Promise<{ state?: string; code_challenge?: string }> }) {
  const { state = "", code_challenge: challenge = "" } = await searchParams;
  if (!validPkce(challenge) || !/^[A-Za-z0-9_-]{24,128}$/.test(state)) {
    return <main className="p-8">Invalid app sign-in request. Return to Business Phone Inbox and try again.</main>;
  }
  const session = await getAppSession();
  if (!session) redirect(`/login?from=${encodeURIComponent(`/mobile/authorize?state=${state}&code_challenge=${challenge}`)}`);
  if (!isAllowlistedEmail(session.user.email)) redirect("/denied");
  return <AuthorizeClient state={state} challenge={challenge} email={session.user.email} />;
}
