import Link from "next/link";
import { signOutAction } from "@/app/login/actions";
import { getInstallationStatus } from "@/lib/install/bootstrap";

export const dynamic = "force-dynamic";

export default async function NoAccessPage() {
  const status = await getInstallationStatus().catch(() => ({ initialized: true }));
  return (
    <main className="screen-narrow flex min-h-[100dvh] flex-col items-center justify-center px-8 text-center">
      <h1 className="text-[22px] font-semibold">No business access</h1>
      <p className="mt-2 max-w-sm text-[15px] leading-snug text-muted">
        This account is signed in, but it is not a member of a business yet.
      </p>
      {!status.initialized ? (
        <p className="mt-4 max-w-sm text-[15px] leading-snug text-muted">
          Setting up a brand-new installation?{" "}
          <Link href="/setup" className="font-semibold text-brand">
            Claim it with your installation token
          </Link>
          .
        </p>
      ) : null}
      <form action={signOutAction} className="mt-6">
        <button type="submit" className="ios-press h-[50px] rounded-[18px] bg-brand px-8 text-[17px] font-semibold text-white">
          Sign out
        </button>
      </form>
    </main>
  );
}
