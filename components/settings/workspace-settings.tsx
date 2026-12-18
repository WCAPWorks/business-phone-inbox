"use client";

import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "@/lib/client/api";
import { withBusiness } from "@/lib/business/paths";
import { formatPhoneDisplay } from "@/lib/phone";
import { AccentPicker } from "@/components/settings/accent-picker";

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
};

type Phone = { id: string; phoneE164: string; isPrimary: boolean; smsEnabled: boolean; voiceEnabled: boolean };

const inputClass = "min-h-[48px] w-full rounded-[14px] bg-surface2 px-[14px] text-[16px] text-ink outline-none focus-visible:ring-2 focus-visible:ring-brand";
const labelClass = "mt-3 block text-[13px] font-medium text-muted";

const VOICE_MODE_HELP: Record<string, string> = {
  disabled: "Nobody rings in the browser. Calls follow whatever your number does in Twilio today (for example, an external receptionist).",
  external_receptionist: "Your existing external system keeps answering. This app only sends texts and places outbound calls. Nothing here changes your number's routing.",
  in_app: "Your team's open browser tabs ring first, then your forwarding number, then voicemail. Only after choosing this should you point the number's Voice webhook at this app in Twilio, this app never changes that setting for you.",
};

export function WorkspaceSettingsForm({ businessSlug }: { businessSlug: string }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [phones, setPhones] = useState<Phone[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [newPhone, setNewPhone] = useState("");
  const [confirmRemovePhoneId, setConfirmRemovePhoneId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await api<{ settings: Settings; phones: Phone[] }>(withBusiness(businessSlug, "/api/business/settings"));
      setSettings(result.settings);
      setPhones(result.phones);
    } catch {
      setError("Business settings could not be loaded.");
    }
  }, [businessSlug]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!settings) return;
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const result = await api<{ settings: Settings }>(withBusiness(businessSlug, "/api/business/settings"), {
        method: "PATCH",
        body: JSON.stringify({
          name: settings.name,
          timeZone: settings.timeZone,
          voiceMode: settings.voiceMode,
          voiceForwardingE164: settings.voiceForwardingE164,
          voiceRingTimeoutSeconds: settings.voiceRingTimeoutSeconds,
          afterHoursBehavior: settings.afterHoursBehavior,
          voicemailGreetingUrl: settings.voicemailGreetingUrl,
          businessHours: settings.businessHours,
          accentColor: settings.accentColor,
        }),
      });
      setSettings(result.settings);
      setSaved(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Settings could not be saved.");
    } finally {
      setBusy(false);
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
      setError(err instanceof ApiError ? err.message : "That number could not be removed.");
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
      setError(err instanceof ApiError ? err.message : "That number could not be added.");
    } finally {
      setBusy(false);
    }
  }

  if (!settings) {
    return (
      <>
        <h2 className="px-4 pb-1.5 pt-5 text-[13px] font-medium tracking-[0.04em] text-muted uppercase">Business &amp; calls</h2>
        <p role="status" className="px-4 text-[15px] text-muted">{error ?? "Loading business settings…"}</p>
      </>
    );
  }

  return (
    <>
      <h2 className="px-4 pb-1.5 pt-5 text-[13px] font-medium tracking-[0.04em] text-muted uppercase">Business &amp; calls</h2>
      <form onSubmit={save} className="rounded-[18px] bg-surface p-4">
        <span className="block text-[13px] font-medium text-muted" id="ws-accent-label">Workspace colour</span>
        <div className="mt-2" aria-labelledby="ws-accent-label">
          <AccentPicker value={settings.accentColor} onChange={(hex) => setSettings({ ...settings, accentColor: hex })} />
        </div>
        <label className={`${labelClass} mt-4`} htmlFor="ws-name">Business name</label>
        <input id="ws-name" value={settings.name} onChange={(e) => setSettings({ ...settings, name: e.target.value })} className={`${inputClass} mt-1`} />

        <label className={labelClass} htmlFor="ws-tz">Time zone</label>
        <input id="ws-tz" value={settings.timeZone} onChange={(e) => setSettings({ ...settings, timeZone: e.target.value })} placeholder="America/Toronto" className={`${inputClass} mt-1`} />

        <label className={labelClass} htmlFor="ws-voice-mode">Incoming calls</label>
        <select
          id="ws-voice-mode"
          value={settings.voiceMode}
          onChange={(e) => setSettings({ ...settings, voiceMode: e.target.value })}
          className={`${inputClass} obp-select mt-1`}
        >
          <option value="disabled">Off in this app</option>
          <option value="external_receptionist">External receptionist answers</option>
          <option value="in_app">Ring my team in the browser</option>
        </select>
        <p className="mt-1.5 text-[13px] leading-snug text-muted">{VOICE_MODE_HELP[settings.voiceMode]}</p>

        <label className={labelClass} htmlFor="ws-forward">Forward unanswered calls to (optional)</label>
        <p className="text-sm text-muted">Forwarded calls can cost extra. Check the number and make sure calls cannot loop back. Protect voicemail and get any required consent. <a className="underline underline-offset-2" href="/legal.html" target="_blank" rel="noopener">Legal &amp; About</a></p>
        <input
          id="ws-forward"
          value={settings.voiceForwardingE164 ?? ""}
          onChange={(e) => setSettings({ ...settings, voiceForwardingE164: e.target.value || null })}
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
              value={settings.voiceRingTimeoutSeconds}
              onChange={(e) => setSettings({ ...settings, voiceRingTimeoutSeconds: Number(e.target.value) })}
              className={`${inputClass} mt-1`}
            />
          </div>
          <div className="flex-1">
            <label className={labelClass} htmlFor="ws-after">After hours</label>
            <select
              id="ws-after"
              value={settings.afterHoursBehavior}
              onChange={(e) => setSettings({ ...settings, afterHoursBehavior: e.target.value })}
              className={`${inputClass} obp-select mt-1`}
            >
              <option value="voicemail">Voicemail</option>
              <option value="forwarding">Forwarding number</option>
              <option value="external_receptionist">External receptionist</option>
            </select>
          </div>
        </div>

        <label className={labelClass} htmlFor="ws-greeting">Voicemail greeting audio URL (optional, https)</label>
        <input
          id="ws-greeting"
          value={settings.voicemailGreetingUrl ?? ""}
          onChange={(e) => setSettings({ ...settings, voicemailGreetingUrl: e.target.value || null })}
          placeholder="https://…/greeting.mp3"
          inputMode="url"
          className={`${inputClass} mt-1`}
        />

        {error ? <p role="alert" className="mt-3 text-[14px] leading-snug text-danger">{error}</p> : null}
        {saved ? <p role="status" className="mt-3 text-[14px] text-success">Saved.</p> : null}
        <button type="submit" disabled={busy} className="ios-press mt-4 flex h-[48px] w-full items-center justify-center rounded-[14px] bg-brand text-[16px] font-semibold text-white disabled:opacity-60">
          {busy ? "Saving…" : "Save business settings"}
        </button>
      </form>

      <h3 className="px-4 pb-1.5 pt-5 text-[13px] font-medium tracking-[0.04em] text-muted uppercase">Business numbers</h3>
      <section className="overflow-hidden rounded-[18px] bg-surface">
        {phones.length === 0 ? (
          <p className="px-4 py-4 text-[15px] leading-snug text-muted">No phone number yet. Add your Twilio number below, then finish connecting it under Phone connection.</p>
        ) : (
          phones.map((phone, index) => (
            <div key={phone.id} className={`${index > 0 ? "border-t border-hairline" : ""}`}>
              <div className="flex items-center justify-between gap-3 px-4 py-3">
                <span className="min-w-0 truncate text-[16px] text-ink">{formatPhoneDisplay(phone.phoneE164)}</span>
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
