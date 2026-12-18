"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { api } from "@/lib/client/api";
import { withBusiness, workspacePath } from "@/lib/business/paths";
import { formatPhoneDisplay, normalizeToE164 } from "@/lib/phone";

export function NewConversationView({
  businessSlug,
  businessName,
  callerIdDisplay,
}: {
  businessSlug: string;
  businessName: string;
  callerIdDisplay: string | null;
}) {
  const router = useRouter();
  const [phone, setPhone] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const e164 = normalizeToE164(phone);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (!e164) {
      setError("Enter a valid mobile number.");
      return;
    }
    setPending(true);
    try {
      const created = await api<{ id: string }>(withBusiness(businessSlug, "/api/conversations"), {
        method: "POST",
        body: JSON.stringify({ phone: e164, confirm: true }),
      });
      const displayName = name.trim();
      if (displayName) {
        await api(withBusiness(businessSlug, `/api/conversations/${created.id}`), {
          method: "PATCH",
          body: JSON.stringify({ displayName }),
        });
      }
      router.replace(workspacePath(businessSlug, `/c/${created.id}`));
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start that conversation.");
      setPending(false);
    }
  }

  return (
    <div className="screen-narrow flex h-[100dvh] flex-col" style={{ paddingTop: "var(--sat)" }}>
      <header className="glass-nav z-10 flex items-center px-2 py-1.5">
        <Link href={workspacePath(businessSlug, "/inbox")} aria-label="Back to Messages" className="ios-press chrome-press flex h-11 w-11 items-center justify-center rounded-full text-brand">
          <ChevronLeft className="h-7 w-7" strokeWidth={2.25} />
        </Link>
        <h1 className="flex-1 text-center text-[17px] font-semibold">New Message</h1>
        <span className="w-11" />
      </header>
      <form onSubmit={onSubmit} className="smooth-scroll flex-1 overflow-y-auto px-5 pb-[calc(var(--sab)+24px)] pt-6">
        <div>
          <label className="px-1 text-[15px] font-medium" htmlFor="to">
            To
          </label>
          <input
            id="to"
            name="phone"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            autoFocus
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
            placeholder="Phone number"
            className="mt-2 h-[54px] w-full rounded-[18px] bg-surface px-4 text-[17px] text-ink outline-none ring-1 ring-hairline placeholder:text-faint focus:shadow-[0_0_0_2px_var(--brand)]"
          />
          {e164 ? <p className="mt-2 px-1 text-[13px] text-muted">{formatPhoneDisplay(e164)}</p> : null}
        </div>
        <div className="mt-6">
          <label className="px-1 text-[15px] font-medium" htmlFor="name">
            Name <span className="font-normal text-faint">(optional)</span>
          </label>
          <input
            id="name"
            name="name"
            type="text"
            autoComplete="off"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Contact name"
            maxLength={80}
            className="mt-2 h-[54px] w-full rounded-[18px] bg-surface px-4 text-[17px] text-ink outline-none ring-1 ring-hairline placeholder:text-faint focus:shadow-[0_0_0_2px_var(--brand)]"
          />
        </div>
        {error ? (
          <p role="alert" className="mt-3 px-1 text-[14px] text-danger">
            {error}
          </p>
        ) : (
          <p className="mt-3 px-1 text-[13px] leading-snug text-faint">
            Texts send from {businessName}
            {callerIdDisplay ? ` · ${callerIdDisplay}` : ""}.
          </p>
        )}
        <button
          type="submit"
          disabled={pending || !e164}
          className="ios-press mt-6 h-[54px] w-full rounded-[18px] bg-brand text-[17px] font-semibold text-white disabled:opacity-40"
        >
          {pending ? "Opening…" : "Next"}
        </button>
      </form>
    </div>
  );
}
