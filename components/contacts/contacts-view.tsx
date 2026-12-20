"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ChevronLeft, Plus, Upload, Users } from "lucide-react";
import { api } from "@/lib/client/api";
import { withBusiness, workspacePath } from "@/lib/business/paths";
import { formatPhoneDisplay } from "@/lib/phone";
import { SearchField } from "@/components/ui/search-field";

type Contact = {
  id: string;
  phoneE164: string;
  displayName: string | null;
  email: string | null;
  company: string | null;
  tags: string[];
  notes: string | null;
};

const inputClass = "min-h-[48px] w-full rounded-[14px] bg-surface2 px-[14px] text-[16px] text-ink outline-none focus-visible:ring-2 focus-visible:ring-brand";

export function ContactsView({ businessSlug }: { businessSlug: string }) {
  const [query, setQuery] = useState("");
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [phone, setPhone] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [company, setCompany] = useState("");
  const [tags, setTags] = useState("");
  const [notes, setNotes] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editCompany, setEditCompany] = useState("");
  const [editEmail, setEditEmail] = useState("");
  const [editTags, setEditTags] = useState("");
  const [editNotes, setEditNotes] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const path = withBusiness(businessSlug, `/api/contacts?limit=200${query.trim() ? `&q=${encodeURIComponent(query.trim())}` : ""}`);
      const result = await api<{ contacts: Contact[] }>(path);
      setContacts(result.contacts);
      setError(null);
    } catch {
      setError("Contacts could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [businessSlug, query]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), query ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [load, query]);

  async function add(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(withBusiness(businessSlug, "/api/contacts"), {
        method: "POST",
        body: JSON.stringify({
          phoneE164: phone.trim(),
          displayName: name.trim() || null,
          email: email.trim() || null,
          company: company.trim() || null,
          tags: tags.split(",").map((t) => t.trim()).filter(Boolean).slice(0, 20),
          notes: notes.trim() || null,
        }),
      });
      setPhone("");
      setName("");
      setEmail("");
      setCompany("");
      setTags("");
      setNotes("");
      setShowAdd(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Contact could not be added.");
    } finally {
      setBusy(false);
    }
  }

  function startEdit(contact: Contact) {
    setEditingId(contact.id);
    setConfirmDeleteId(null);
    setEditName(contact.displayName ?? "");
    setEditCompany(contact.company ?? "");
    setEditEmail(contact.email ?? "");
    setEditTags(contact.tags.join(", "));
    setEditNotes(contact.notes ?? "");
    setError(null);
  }

  async function saveEdit(event: React.FormEvent, id: string) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(withBusiness(businessSlug, `/api/contacts/${id}`), {
        method: "PATCH",
        body: JSON.stringify({
          displayName: editName.trim() || null,
          company: editCompany.trim() || null,
          email: editEmail.trim() || null,
          tags: editTags.split(",").map((t) => t.trim()).filter(Boolean).slice(0, 20),
          notes: editNotes.trim() || null,
        }),
      });
      setEditingId(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Contact could not be updated.");
    } finally {
      setBusy(false);
    }
  }

  async function removeContact(id: string) {
    setBusy(true);
    setError(null);
    try {
      await api(withBusiness(businessSlug, `/api/contacts/${id}`), { method: "DELETE" });
      setConfirmDeleteId(null);
      if (editingId === id) setEditingId(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Contact could not be deleted.");
    } finally {
      setBusy(false);
    }
  }

  async function importCsv(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const csvText = await file.text();
      const result = await api<{ created: number; skipped: number }>(withBusiness(businessSlug, "/api/contacts"), {
        method: "PUT",
        body: JSON.stringify({ csvText }),
      });
      setError(`Imported ${result.created} contacts${result.skipped ? `, skipped ${result.skipped}` : ""}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Import failed.");
    } finally {
      setBusy(false);
      event.target.value = "";
    }
  }

  return (
    <div className="screen-narrow flex h-[100dvh] flex-col" style={{ paddingTop: "var(--sat)" }}>
      <header className="glass-nav z-10 flex items-center px-2 py-1.5">
        <Link href={workspacePath(businessSlug, "/inbox")} aria-label="Back to Messages" className="ios-press chrome-press flex h-11 w-11 items-center justify-center rounded-full text-brand">
          <ChevronLeft className="h-7 w-7" strokeWidth={2.25} />
        </Link>
        <h1 className="flex-1 text-center text-[17px] font-semibold">Contacts</h1>
        <span className="w-11" />
      </header>

      <div className="smooth-scroll flex-1 overflow-y-auto px-4 pb-[calc(var(--sab)+24px)] pt-2">
        <SearchField value={query} onChange={setQuery} placeholder="Search name, company, or number" />

        <div className="mt-3 flex gap-2">
          <button
            type="button"
            onClick={() => setShowAdd((v) => !v)}
            className="ios-press flex h-[44px] flex-1 items-center justify-center gap-1.5 rounded-[14px] bg-brand text-[15px] font-semibold text-white"
          >
            <Plus className="h-4 w-4" aria-hidden /> Add contact
          </button>
          <label className="ios-press flex h-[44px] flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-[14px] border border-hairline bg-surface text-[15px] font-semibold text-ink hover:bg-surface2">
            <Upload className="h-4 w-4" aria-hidden /> Import CSV
            <input type="file" accept=".csv,text/csv" className="sr-only" onChange={importCsv} disabled={busy} />
          </label>
        </div>
        <p className="mt-2 text-[12px] leading-snug text-faint">
          CSV needs a header row with a phone (or phone_e164) column; name, email and company are optional.
        </p>

        {showAdd ? (
          <form onSubmit={add} className="mt-4 space-y-2 rounded-[18px] border border-hairline bg-surface p-4">
            <input required value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Phone, e.g. +1 555 010 0000" inputMode="tel" aria-label="Phone" className={inputClass} />
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name (optional)" aria-label="Name" className={inputClass} />
            <input value={company} onChange={(e) => setCompany(e.target.value)} placeholder="Company (optional)" aria-label="Company" className={inputClass} />
            <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Email (optional)" type="email" aria-label="Email" className={inputClass} />
            <input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="Tags (optional, comma separated)" aria-label="Tags" className={inputClass} />
            <textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Notes (optional, only your team sees these)" aria-label="Notes" rows={2} className="w-full rounded-[14px] bg-surface2 px-[13px] py-2.5 text-[15px] text-ink outline-none focus-visible:ring-2 focus-visible:ring-brand" />
            <button type="submit" disabled={busy} className="ios-press flex h-[48px] w-full items-center justify-center rounded-[14px] bg-brand text-[16px] font-semibold text-white disabled:opacity-60">
              {busy ? "Adding…" : "Add contact"}
            </button>
          </form>
        ) : null}

        {error ? <p role="status" className="mt-3 text-[14px] leading-snug text-muted">{error}</p> : null}

        {loading ? (
          <p role="status" className="mt-8 text-center text-[15px] text-muted">Loading contacts…</p>
        ) : contacts.length === 0 ? (
          <div className="mt-10 text-center">
            <span className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-brand-soft text-brand"><Users className="h-6 w-6" aria-hidden /></span>
            <h2 className="text-[18px] font-semibold text-ink">No contacts yet</h2>
            <p className="mx-auto mt-1 max-w-[280px] text-[14px] leading-snug text-muted">
              People who text your business appear here automatically. Add regulars so their names show up in your inbox.
            </p>
          </div>
        ) : (
          <ul className="mt-4 overflow-hidden rounded-[18px] border border-hairline bg-surface">
            {contacts.map((contact, index) => (
              <li key={contact.id} className={`px-4 py-3 transition-colors duration-100 hover:bg-[var(--row-hover)] ${index > 0 ? "border-t border-hairline" : ""}`}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[16px] font-medium text-ink">{contact.displayName || formatPhoneDisplay(contact.phoneE164)}</p>
                    <p className="truncate text-[13px] text-muted">
                      {formatPhoneDisplay(contact.phoneE164)}
                      {contact.company ? ` · ${contact.company}` : ""}
                      {contact.email ? ` · ${contact.email}` : ""}
                    </p>
                  </div>
                  <div className="flex shrink-0 gap-1.5">
                    <button type="button" onClick={() => (editingId === contact.id ? setEditingId(null) : startEdit(contact))} className="ios-press rounded-full bg-surface2 px-3 py-1.5 text-[13px] font-semibold text-brand">
                      {editingId === contact.id ? "Close" : "Edit"}
                    </button>
                    <button type="button" onClick={() => setConfirmDeleteId(contact.id)} className="ios-press rounded-full bg-surface2 px-3 py-1.5 text-[13px] font-semibold text-danger">
                      Delete
                    </button>
                  </div>
                </div>
                {contact.notes ? <p className="mt-1 line-clamp-2 text-[13px] leading-snug text-muted">{contact.notes}</p> : null}
                {contact.tags.length ? (
                  <p className="mt-1 flex flex-wrap gap-1">
                    {contact.tags.map((tag) => (
                      <span key={tag} className="rounded-full bg-surface2 px-2 py-0.5 text-[11px] font-medium text-muted">{tag}</span>
                    ))}
                  </p>
                ) : null}
                {editingId === contact.id ? (
                  <form onSubmit={(e) => void saveEdit(e, contact.id)} className="mt-3 space-y-2">
                    <p className="text-[12px] leading-snug text-faint">
                      Number stays {formatPhoneDisplay(contact.phoneE164)} so conversation history stays attached. Add a new contact to use a different number.
                    </p>
                    <input value={editName} onChange={(e) => setEditName(e.target.value)} placeholder="Name" aria-label="Edit name" className={inputClass} />
                    <input value={editCompany} onChange={(e) => setEditCompany(e.target.value)} placeholder="Company" aria-label="Edit company" className={inputClass} />
                    <input value={editEmail} onChange={(e) => setEditEmail(e.target.value)} placeholder="Email" type="email" aria-label="Edit email" className={inputClass} />
                    <input value={editTags} onChange={(e) => setEditTags(e.target.value)} placeholder="Tags (comma separated)" aria-label="Edit tags" className={inputClass} />
                    <textarea value={editNotes} onChange={(e) => setEditNotes(e.target.value)} placeholder="Notes (only your team sees these)" aria-label="Edit notes" rows={2} className="w-full rounded-[14px] bg-surface2 px-[13px] py-2.5 text-[15px] text-ink outline-none focus-visible:ring-2 focus-visible:ring-brand" />
                    <button type="submit" disabled={busy} className="ios-press flex h-[44px] w-full items-center justify-center rounded-[14px] bg-brand text-[15px] font-semibold text-white disabled:opacity-60">
                      {busy ? "Saving…" : "Save changes"}
                    </button>
                  </form>
                ) : null}
                {confirmDeleteId === contact.id ? (
                  <div className="mt-3 rounded-[14px] bg-surface2 p-3">
                    <p className="text-[14px] text-ink">Delete {contact.displayName || formatPhoneDisplay(contact.phoneE164)}?</p>
                    <p className="mt-0.5 text-[13px] leading-snug text-muted">The contact record goes away. Past conversations stay in the inbox.</p>
                    <div className="mt-2 flex gap-2">
                      <button type="button" disabled={busy} onClick={() => void removeContact(contact.id)} className="ios-press flex h-[40px] flex-1 items-center justify-center rounded-[12px] bg-danger text-[14px] font-semibold text-white disabled:opacity-60">
                        Yes, delete
                      </button>
                      <button type="button" onClick={() => setConfirmDeleteId(null)} className="ios-press flex h-[40px] flex-1 items-center justify-center rounded-[12px] bg-surface text-[14px] font-semibold text-ink">
                        Keep contact
                      </button>
                    </div>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
