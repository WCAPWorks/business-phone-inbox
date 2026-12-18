import { signOutAction } from "@/app/login/actions";

export const dynamic = "force-dynamic";

export default function DeniedPage() {
  return (
    <main className="screen-narrow flex min-h-[100dvh] flex-col items-center justify-center px-6 text-center">
      <div className="relative h-[64px] w-[88px]" aria-hidden>
        <span className="absolute left-0 top-2 h-10 w-[52px] rounded-[16px] rounded-bl-[6px] bg-inbound" />
        <span className="absolute bottom-0 right-0 h-10 w-[52px] rounded-[16px] rounded-br-[6px] bg-surface2 ring-1 ring-hairline" />
      </div>
      <h1 className="mt-5 text-[22px] font-semibold">Access denied</h1>
      <p className="mt-1.5 max-w-[280px] text-[15px] leading-snug text-muted">
        This account is signed in but is not on this installation allowlist.
      </p>
      <form action={signOutAction} className="mt-6">
        <button type="submit" className="ios-press h-[50px] rounded-[18px] bg-brand px-8 text-[17px] font-semibold text-white">
          Sign out
        </button>
      </form>
    </main>
  );
}
