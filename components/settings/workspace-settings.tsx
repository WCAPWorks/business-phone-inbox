"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { api, ApiError } from "@/lib/client/api";
import { withBusiness } from "@/lib/business/paths";
import { formatPhoneDisplay } from "@/lib/phone";
import { AccentPicker } from "@/components/settings/accent-picker";
import { ErrorNotice } from "@/components/ui/error-notice";
import { SelectField } from "@/components/ui/select-field";
import { useWorkspaceTheme } from "@/components/workspace/workspace-theme-provider";

type Settings = {
  id: string;
  name: string;
  slug: string;
  timeZone: string;
  voiceMode: string;
  voiceForwardingE164: string | null;
  voiceRingTimeoutSeconds: number;
  businessHours: Record<string, [string, string] | null> | null;
  afterHoursBehavior: string;
  voicemailGreetingUrl: string | null;
  accentColor: string;
  updatedAt?: string;
};

type Phone = { id: string; phoneE164: string; isPrimary: boolean; smsEnabled: boolean; voiceEnabled: boolean };

const inputClass = "min-h-[48px] w-full rounded-[14px] bg-surface2 px-[14px] text-[16px] text-ink outline-none focus-visible:ring-2 focus-visible:ring-brand";
const labelClass = "mt-3 block text-[13px] font-medium text-muted";

const VOICE_MODE_HELP: Record<string, string> = {
  disabled: "Nobody rings in the browser. Incoming calls keep following whatever you set up in Twilio (such as a phone or outside receptionist).",
  external_receptionist: "Your existing phone system or receptionist keeps answering calls. This app handles texts and outbound calls only.",
  in_app: "Open browser tabs ring first, then your backup forwarding number, then voicemail. Only choose this when you want your team answering calls here.",
};

export function WorkspaceSettingsForm({ businessSlug }: { businessSlug: string }) {
  const router = useRouter();
  const theme = useWorkspaceTheme();
  const [persisted, setPersisted] = useState<Settings | null>(null);
  const [draft, setDraft] = useState<Settings | null>(null);
  const [phones, setPhones] = useState<Phone[]>([]);
  const [error, setError] = useState<{ message: string; code?: string; status?: number } | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [newPhone, setNewPhone] = useState("");
  const [confirmRemovePhoneId, setConfirmRemovePhoneId] = useState<string | null>(null);

  // Sequence guards prevent stale loads or slow saves from overwriting newer selections.
  const loadSeqRef = useRef(0);
  const saveSeqRef = useRef(0);
  const dirtyAccentRef = useRef(false);

  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    try {
      const result = await api<{ settings: Settings; phones: Phone[] }>(withBusiness(businessSlug, "/api/business/settings"));
      if (seq !== loadSeqRef.current) return;
      setPersisted(result.settings);
      setPhones(result.phones);
      setDraft((prev) => {
        // Keep an active unsaved accent edit intact if a background load finishes mid-edit.
        if (prev && dirtyAccentRef.current) {
          return { ...result.settings, accentColor: prev.accentColor };
        }
        return result.settings;
      });
      if (theme && !dirtyAccentRef.current) {
        theme.commitAccent(result.settings.accentColor, result.settings.updatedAt ?? null);
      }
      setError(null);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      setError({
        message: err instanceof ApiError ? err.message : "Business settings could not be loaded.",
        code: err instanceof ApiError ? err.code : undefined,
        status: err instanceof ApiError ? err.status : undefined,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [businessSlug]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  function updateAccent(hex: string) {
    dirtyAccentRef.current = true;
    setSaved(false);
    setDraft((prev) => (prev ? { ...prev, accentColor: hex } : prev));
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!draft) return;
    const seq = ++saveSeqRef.current;
    // Invalidate any in-flight load so it cannot overwrite this save's response.
    loadSeqRef.current += 1;
    const submittedAccent = draft.accentColor;
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const result = await api<{ settings: Settings }>(withBusiness(businessSlug, "/api/business/settings"), {
        method: "PATCH",
        body: JSON.stringify({
          name: draft.name,
          timeZone: draft.timeZone,
          voiceMode: draft.voiceMode,
          voiceForwardingE164: draft.voiceForwardingE164,
          voiceRingTimeoutSeconds: draft.voiceRingTimeoutSeconds,
          afterHoursBehavior: draft.afterHoursBehavior,
          voicemailGreetingUrl: draft.voicemailGreetingUrl,
          businessHours: draft.businessHours,
          accentColor: submittedAccent,
        }),
      });
      if (seq !== saveSeqRef.current) return;
      dirtyAccentRef.current = false;
      setPersisted(result.settings);
      setDraft(result.settings);
      theme?.commitAccent(result.settings.accentColor, result.settings.updatedAt ?? null);
      setSaved(true);
      router.refresh();
    } catch (err) {
      if (seq !== saveSeqRef.current) return;
      // Restore the last saved colour immediately so the UI matches persisted state.
      dirtyAccentRef.current = false;
      if (persisted) {
        setDraft((prev) => (prev ? { ...prev, accentColor: persisted.accentColor } : prev));
      }
      theme?.clearPreview();
      setError({
        message: err instanceof ApiError ? err.message : "Settings could not be saved.",
        code: err instanceof ApiError ? err.code : undefined,
        status: err instanceof ApiError ? err.status : undefined,
      });
    } finally {
      if (seq === saveSeqRef.current) setBusy(false);
    }
  }

  async function removePhone(id: string) {
    setBusy(true);
    setError(null);
    try {
      await api(withBusiness(businessSlug, `/api/business/settings?phoneId=${encodeURIComponent(id)}`), { method: "DELETE" });
      setConfirmRemovePhoneId(null);
      await load();
    } catch (err) {
      setError({
        message: err instanceof ApiError ? err.message : "That number could not be removed.",
        code: err instanceof ApiError ? err.code : undefined,
        status: err instanceof ApiError ? err.status : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  async function addPhone(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(withBusiness(businessSlug, "/api/business/settings"), {
        method: "POST",
        body: JSON.stringify({ phoneE164: newPhone.trim(), makePrimary: true, smsEnabled: true, voiceEnabled: true }),
      });
      setNewPhone("");
      await load();
    } catch (err) {
      setError({
        message: err instanceof ApiError ? err.message : "That number could not be added.",
        code: err instanceof ApiError ? err.code : undefined,
        status: err instanceof ApiError ? err.status : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  if (!draft) {
    return (
      <>
        <h2 className="px-4 pb-1.5 pt-5 text-[13px] font-medium tracking-[0.04em] text-muted uppercase">Business &amp; calls</h2>
        {error ? (
          <div className="px-1">
            <ErrorNotice error={{ ...error, context: "settings" }} onRetry={() => void load()} />
          </div>
        ) : (
          <p role="status" className="px-4 text-[15px] text-muted">Loading business settings…</p>
        )}
      </>
    );
  }

  return (
    <>
      <h2 className="px-4 pb-1.5 pt-5 text-[13px] font-medium tracking-[0.04em] text-muted uppercase">Business &amp; calls</h2>
      <form onSubmit={save} className="rounded-[18px] border border-hairline bg-surface p-4">
        <span className="block text-[13px] font-medium text-muted" id="ws-accent-label">Workspace colour</span>
        <div className="mt-2" aria-labelledby="ws-accent-label">
          <AccentPicker value={draft.accentColor} onChange={updateAccent} />
        </div>
        <p className="mt-1.5 text-[12.5px] leading-snug text-muted">
          Updates buttons, active navigation, and your sent message bubbles for this workspace as soon as you save.
        </p>

        <label className={`${labelClass} mt-4`} htmlFor="ws-name">Business name</label>
        <input id="ws-name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} className={`${inputClass} mt-1`} />

        <label className={labelClass} htmlFor="ws-tz">Time zone</label>
        <input id="ws-tz" value={draft.timeZone} onChange={(e) => setDraft({ ...draft, timeZone: e.target.value })} placeholder="America/Toronto" className={`${inputClass} mt-1`} />

        <label className={labelClass} htmlFor="ws-voice-mode">Incoming calls</label>
        <SelectField
          id="ws-voice-mode"
          ariaLabel="Incoming calls"
          value={draft.voiceMode}
          onChange={(next) => setDraft({ ...draft, voiceMode: next })}
          options={[
            { value: "disabled", label: "Off in this app" },
            { value: "external_receptionist", label: "Outside phone system or receptionist answers" },
            { value: "in_app", label: "Ring my team in the browser" },
          ]}
          className="mt-1"
        />
        <p className="mt-1.5 text-[13px] leading-snug text-muted">{VOICE_MODE_HELP[draft.voiceMode]}</p>

        <label className={labelClass} htmlFor="ws-forward">Backup forwarding number (optional)</label>
        <p className="text-[13px] leading-snug text-muted">Forwarding adds Twilio per-minute charges. Double-check the number and never forward back to your own business line. Confirm voicemail privacy and consent. <a className="underline underline-offset-2" href="/legal.html" target="_blank" rel="noopener">Legal &amp; About</a></p>
        <input
          id="ws-forward"
          value={draft.voiceForwardingE164 ?? ""}
          onChange={(e) => setDraft({ ...draft, voiceForwardingE164: e.target.value || null })}
          placeholder="+1 555 010 0000"
          inputMode="tel"
          className={`${inputClass} mt-1`}
        />

        <div className="flex gap-2">
          <div className="flex-1">
            <label className={labelClass} htmlFor="ws-ring">Ring seconds</label>
            <input
              id="ws-ring"
              type="number"
              min={5}
              max={60}
              value={draft.voiceRingTimeoutSeconds}
              onChange={(e) => setDraft({ ...draft, voiceRingTimeoutSeconds: Number(e.target.value) })}
              className={`${inputClass} mt-1`}
            />
          </div>
          <div className="flex-1">
            <label className={labelClass} htmlFor="ws-after">After hours</label>
            <SelectField
              id="ws-after"
              ariaLabel="After hours"
              value={draft.afterHoursBehavior}
              onChange={(next) => setDraft({ ...draft, afterHoursBehavior: next })}
              options={[
                { value: "voicemail", label: "Voicemail" },
                { value: "forwarding", label: "Forwarding number" },
                { value: "external_receptionist", label: "Outside receptionist" },
              ]}
              className="mt-1"
              menuAlign="right"
            />
          </div>
        </div>

        <label className={labelClass} htmlFor="ws-greeting">Voicemail greeting audio link (optional, https)</label>
        <input
          id="ws-greeting"
          value={draft.voicemailGreetingUrl ?? ""}
          onChange={(e) => setDraft({ ...draft, voicemailGreetingUrl: e.target.value || null })}
          placeholder="https://…/greeting.mp3"
          inputMode="url"
          className={`${inputClass} mt-1`}
        />

        {error ? <ErrorNotice className="mt-3" error={{ ...error, context: "settings" }} /> : null}
        {saved ? <p role="status" className="mt-3 text-[14px] font-medium text-success">Saved. Your changes are live across this workspace.</p> : null}
        <button type="submit" disabled={busy} className="ios-press mt-4 flex h-[48px] w-full items-center justify-center rounded-[14px] bg-brand text-[16px] font-semibold text-white disabled:opacity-60">
          {busy ? "Saving…" : "Save business settings"}
        </button>
      </form>

      <h3 className="px-4 pb-1.5 pt-5 text-[13px] font-medium tracking-[0.04em] text-muted uppercase">Business numbers</h3>
      <section className="overflow-hidden rounded-[18px] border border-hairline bg-surface">
        {phones.length === 0 ? (
          <p className="px-4 py-4 text-[15px] leading-snug text-muted">No phone number yet. Add your Twilio number below, or pick one in Phone connection above.</p>
        ) : (
          phones.map((phone, index) => (
            <div key={phone.id} className={`${index > 0 ? "border-t border-hairline" : ""}`}>
              <div className="flex items-center justify-between gap-3 px-4 py-3">
                <span className="min-w-0 truncate text-[16px] tabular-nums text-ink">{formatPhoneDisplay(phone.phoneE164)}</span>
                <span className="flex shrink-0 items-center gap-2">
                  <span className="text-[13px] text-muted">
                    {phone.isPrimary ? "Primary · " : ""}{phone.smsEnabled ? "Texting on" : "Texting off"}{phone.voiceEnabled ? " · Calling on" : ""}
                  </span>
                  {phones.length > 1 ? (
                    <button type="button" disabled={busy} onClick={() => setConfirmRemovePhoneId(phone.id)} className="ios-press rounded-full bg-surface2 px-3 py-1.5 text-[13px] font-semibold text-danger disabled:opacity-60">
                      Remove
                    </button>
                  ) : null}
                </span>
              </div>
              {confirmRemovePhoneId === phone.id ? (
                <div className="px-4 pb-3">
                  <div className="rounded-[14px] bg-surface2 p-3">
                    <p className="text-[14px] text-ink">Remove {formatPhoneDisplay(phone.phoneE164)} from this business?</p>
                    <p className="mt-0.5 text-[13px] leading-snug text-muted">Texts and calls to this number stop reaching this app. Past conversations stay. You can add the number back any time.</p>
                    <div className="mt-2 flex gap-2">
                      <button type="button" disabled={busy} onClick={() => void removePhone(phone.id)} className="ios-press flex h-[40px] flex-1 items-center justify-center rounded-[12px] bg-danger text-[14px] font-semibold text-white disabled:opacity-60">
                        Yes, remove
                      </button>
                      <button type="button" onClick={() => setConfirmRemovePhoneId(null)} className="ios-press flex h-[40px] flex-1 items-center justify-center rounded-[12px] bg-surface text-[14px] font-semibold text-ink">
                        Keep number
                      </button>
                    </div>
                  </div>
                </div>
              ) : null}
            </div>
          ))
        )}
      </section>
      <form onSubmit={addPhone} className="mt-3 flex gap-2">
        <input value={newPhone} onChange={(e) => setNewPhone(e.target.value)} placeholder="Add number, e.g. +1 555 010 0000" inputMode="tel" aria-label="New business phone number" className={`${inputClass} flex-1`} />
        <button type="submit" disabled={busy || !newPhone.trim()} className="ios-press flex h-[48px] shrink-0 items-center justify-center rounded-[14px] bg-surface px-4 text-[15px] font-semibold text-ink disabled:opacity-60">
          Add
        </button>
      </form>
    </>
  );
}
