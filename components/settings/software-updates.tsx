"use client";

import { useEffect, useState } from "react";
import { APP_VERSION } from "@/lib/constants";

type UpdateStatus =
  | { enabled: false; current: string }
  | {
      enabled: true;
      current: string;
      latest: string | null;
      releaseUrl: string | null;
      updateAvailable: boolean;
    };

/**
 * Settings → Software updates. Shows the installed version always. The
 * newest-release lookup only happens when the operator enabled it in
 * hosting settings (OBP_CHECK_FOR_UPDATES=true); see docs/RELEASING.md.
 */
export function SoftwareUpdates() {
  const [status, setStatus] = useState<UpdateStatus | "loading" | "failed">("loading");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch("/api/software-update", { cache: "no-store" });
        if (!response.ok) throw new Error("unavailable");
        const data = (await response.json()) as UpdateStatus;
        if (!cancelled) setStatus(data);
      } catch {
        if (!cancelled) setStatus("failed");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <>
      <h2 className="px-4 pb-1.5 pt-5 text-[13px] font-medium uppercase tracking-[0.04em] text-muted">
        Software updates
      </h2>
      <section className="rounded-[18px] border border-hairline bg-surface px-4 py-3">
        <p className="px-4 py-2 text-sm text-muted">Back up your data and test the update on a copy first. · <a className="underline underline-offset-2" href="/legal.html" target="_blank" rel="noopener">Legal &amp; About</a></p>
        <div className="flex min-h-[40px] items-center justify-between gap-4">
          <span className="shrink-0 text-[16px]">Installed version</span>
          <span className="text-[16px] text-muted">{APP_VERSION}</span>
        </div>
        {status === "loading" ? (
          <p className="pb-1 text-[14px] leading-snug text-muted">Checking…</p>
        ) : status === "failed" ? (
          <p className="pb-1 text-[14px] leading-snug text-muted">
            Couldn&apos;t check for updates right now. Your installation is fine, try again later.
          </p>
        ) : !status.enabled ? (
          <p className="pb-1 text-[14px] leading-snug text-muted">
            This screen does not check for updates unless you turn checking on in your hosting
            settings (name: OBP_CHECK_FOR_UPDATES, value: true). When it is on, this screen asks
            GitHub for the newest release only, it sends nothing about your business or this
            installation, and it never installs anything by itself. You always choose when to
            update.
          </p>
        ) : status.latest === null ? (
          <p className="pb-1 text-[14px] leading-snug text-muted">
            Couldn&apos;t check right now. Your installation is fine, try again later.
          </p>
        ) : status.updateAvailable ? (
          <div className="pb-1">
            <p className="text-[14px] leading-snug text-ink">
              Version {status.latest} is available.{" "}
              {status.releaseUrl ? (
                <a
                  className="font-semibold text-brand underline-offset-2 hover:underline"
                  href={status.releaseUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  Read the release notes
                </a>
              ) : null}
            </p>
            <p className="mt-1 text-[14px] leading-snug text-muted">
              Update through your hosting method: on Railway, accept the template update and
              redeploy; with Docker or Node, follow docs/RELEASING.md. Your messages, contacts,
              accounts, and settings stay exactly as they are, an update only changes the
              software.
            </p>
          </div>
        ) : (
          <p className="pb-1 text-[14px] leading-snug text-muted">You&apos;re on the latest version.</p>
        )}
      </section>
    </>
  );
}
