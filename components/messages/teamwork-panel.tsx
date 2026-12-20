"use client";

import { useCallback, useEffect, useState } from "react";
import { CalendarClock, Lock, Pencil, Trash2, X } from "lucide-react";
import { api, ApiError } from "@/lib/client/api";
import { withBusiness } from "@/lib/business/paths";
import { SelectField } from "@/components/ui/select-field";

type Collab = {
  assignedToUserId: string | null;
  status: string;
  updatedAt: string;
};
type Member = { userId: string; displayName?: string | null; email?: string | null; normalizedRole: string };
type Note = { id: string; body: string; authorName: string; authorUserId?: string; createdAt: string };
type Scheduled = { id: string; body: string; scheduledFor: string; status: string };
type SavedReply = { id: string; title: string; body: string; shared: boolean };

const inputClass = "min-h-[46px] w-full rounded-[14px] bg-surface2 px-[13px] text-[15px] text-ink outline-none focus-visible:ring-2 focus-visible:ring-brand";

function friendly(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback;
}

/**
 * Shared-inbox teamwork inside the contact sheet: assignment, status,
 * internal notes (never sent to customers), scheduled messages, and saved
 * replies. All data comes from the membership-checked APIs.
 */
export function TeamworkPanel({
  businessSlug,
  conversationId,
  onClose,
}: {
  businessSlug: string;
  conversationId: string;
  onClose: () => void;
}) {
  const [collab, setCollab] = useState<Collab | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [scheduled, setScheduled] = useState<Scheduled[]>([]);
  const [replies, setReplies] = useState<SavedReply[]>([]);
  const [editingReplyId, setEditingReplyId] = useState<string | null>(null);
  const [editingScheduledId, setEditingScheduledId] = useState<string | null>(null);
  const [editScheduledBody, setEditScheduledBody] = useState("");
  const [editScheduledFor, setEditScheduledFor] = useState("");
  const [confirmDeleteReplyId, setConfirmDeleteReplyId] = useState<string | null>(null);
  const [confirmDeleteNoteId, setConfirmDeleteNoteId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [noteBody, setNoteBody] = useState("");
  const [scheduleBody, setScheduleBody] = useState("");
  const [scheduleFor, setScheduleFor] = useState("");
  const [replyTitle, setReplyTitle] = useState("");
  const [replyBody, setReplyBody] = useState("");
  const [replyShared, setReplyShared] = useState(true);

  const load = useCallback(async () => {
    try {
      const [conversation, memberResult, noteResult, scheduledResult, replyResult] = await Promise.all([
        api<Collab & { id: string }>(withBusiness(businessSlug, `/api/conversations/${conversationId}`)),
        api<{ members: Member[] }>(withBusiness(businessSlug, "/api/business/members")),
        api<{ notes: Note[] }>(withBusiness(businessSlug, `/api/conversations/${conversationId}/notes`)),
        api<{ items: Scheduled[] }>(withBusiness(businessSlug, `/api/scheduled?conversationId=${conversationId}`)),
        api<{ items: SavedReply[] }>(withBusiness(businessSlug, "/api/saved-replies")),
      ]);
      setCollab(conversation);
      setMembers(memberResult.members);
      setNotes(noteResult.notes);
      setScheduled(scheduledResult.items.filter((i) => i.status === "pending"));
      setReplies(replyResult.items);
      setError(null);
    } catch (err) {
      setError(friendly(err, "Team tools could not be loaded."));
    }
  }, [businessSlug, conversationId]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  async function patchCollab(patch: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    try {
      const updated = await api<Collab>(withBusiness(businessSlug, `/api/conversations/${conversationId}`), {
        method: "PATCH",
        body: JSON.stringify({ ...patch, expectedUpdatedAt: collab?.updatedAt ?? null }),
      });
      setCollab(updated);
    } catch (err) {
      setError(friendly(err, "Could not update this conversation."));
      void load();
    } finally {
      setBusy(false);
    }
  }

  async function addNote(event: React.FormEvent) {
    event.preventDefault();
    if (!noteBody.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api(withBusiness(businessSlug, `/api/conversations/${conversationId}/notes`), {
        method: "POST",
        body: JSON.stringify({ body: noteBody.trim() }),
      });
      setNoteBody("");
      await load();
    } catch (err) {
      setError(friendly(err, "Note could not be saved."));
    } finally {
      setBusy(false);
    }
  }

  async function deleteNote(id: string) {
    setBusy(true);
    setError(null);
    try {
      await api(withBusiness(businessSlug, `/api/conversations/${conversationId}/notes?noteId=${encodeURIComponent(id)}`), { method: "DELETE" });
      setConfirmDeleteNoteId(null);
      await load();
    } catch (err) {
      setError(friendly(err, "Note could not be deleted."));
    } finally {
      setBusy(false);
    }
  }

  async function schedule(event: React.FormEvent) {
    event.preventDefault();
    if (!scheduleBody.trim() || !scheduleFor) return;
    setBusy(true);
    setError(null);
    try {
      await api(withBusiness(businessSlug, "/api/scheduled"), {
        method: "POST",
        body: JSON.stringify({
          conversationId,
          body: scheduleBody.trim(),
          scheduledFor: new Date(scheduleFor).toISOString(),
        }),
      });
      setScheduleBody("");
      setScheduleFor("");
      await load();
    } catch (err) {
      setError(friendly(err, "Message could not be scheduled."));
    } finally {
      setBusy(false);
    }
  }

  async function cancelScheduled(id: string) {
    setBusy(true);
    try {
      await api(withBusiness(businessSlug, `/api/scheduled/${id}`), { method: "DELETE" });
      await load();
    } catch (err) {
      setError(friendly(err, "Could not cancel that scheduled message."));
    } finally {
      setBusy(false);
    }
  }

  function startEditScheduled(item: Scheduled) {
    setEditingScheduledId(item.id);
    setEditScheduledBody(item.body);
    const local = new Date(item.scheduledFor);
    const pad = (n: number) => String(n).padStart(2, "0");
    setEditScheduledFor(`${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())}T${pad(local.getHours())}:${pad(local.getMinutes())}`);
  }

  async function saveScheduledEdit(event: React.FormEvent, id: string) {
    event.preventDefault();
    if (!editScheduledBody.trim() || !editScheduledFor) return;
    setBusy(true);
    setError(null);
    try {
      await api(withBusiness(businessSlug, `/api/scheduled/${id}`), {
        method: "PATCH",
        body: JSON.stringify({ body: editScheduledBody.trim(), scheduledFor: new Date(editScheduledFor).toISOString() }),
      });
      setEditingScheduledId(null);
      await load();
    } catch (err) {
      setError(friendly(err, "Scheduled message could not be updated."));
    } finally {
      setBusy(false);
    }
  }

  async function deleteReply(id: string) {
    setBusy(true);
    setError(null);
    try {
      await api(withBusiness(businessSlug, `/api/saved-replies?id=${encodeURIComponent(id)}`), { method: "DELETE" });
      setConfirmDeleteReplyId(null);
      if (editingReplyId === id) { setEditingReplyId(null); setReplyTitle(""); setReplyBody(""); }
      await load();
    } catch (err) {
      setError(friendly(err, "Saved reply could not be deleted."));
    } finally {
      setBusy(false);
    }
  }

  async function saveReply(event: React.FormEvent) {
    event.preventDefault();
    if (!replyTitle.trim() || !replyBody.trim()) return;
    setBusy(true);
    setError(null);
    try {
      if (editingReplyId) {
        await api(withBusiness(businessSlug, "/api/saved-replies"), {
          method: "PATCH",
          body: JSON.stringify({ id: editingReplyId, title: replyTitle.trim(), body: replyBody.trim(), shared: replyShared }),
        });
      } else {
        await api(withBusiness(businessSlug, "/api/saved-replies"), {
          method: "POST",
          body: JSON.stringify({ title: replyTitle.trim(), body: replyBody.trim(), shared: replyShared }),
        });
      }
      setEditingReplyId(null);
      setReplyTitle("");
      setReplyBody("");
      await load();
    } catch (err) {
      setError(friendly(err, editingReplyId ? "Saved reply could not be updated." : "Saved reply could not be created."));
    } finally {
      setBusy(false);
    }
  }

  function insertReply(body: string) {
    window.dispatchEvent(new CustomEvent("obp:insert-draft", { detail: { conversationId, text: body } }));
    onClose();
  }

  return (
    <div className="mt-2 border-t border-hairline pt-4 pb-3">
      <h3 className="text-[15px] font-semibold text-ink">Teamwork</h3>

      <label className="mt-3 block text-[13px] font-medium text-muted" htmlFor="tw-assign">Assigned to</label>
      <SelectField
        id="tw-assign"
        ariaLabel="Assigned to"
        disabled={busy || !collab}
        value={collab?.assignedToUserId ?? ""}
        onChange={(next) => void patchCollab({ assignedToUserId: next || null })}
        options={[
          { value: "", label: "Unassigned" },
          ...members.map((member) => ({
            value: member.userId,
            label: `${member.displayName || member.email || "Team member"}${
              member.normalizedRole && member.normalizedRole !== "member"
                ? ` · ${member.normalizedRole[0].toUpperCase()}${member.normalizedRole.slice(1)}`
                : ""
            }`,
          })),
        ]}
        className="mt-1"
      />

      <p className="mt-3 text-[13px] font-medium text-muted" id="tw-status-label">Status</p>
      <div className="mt-1 flex gap-1.5" role="radiogroup" aria-labelledby="tw-status-label">
        {(["open", "resolved", "archived"] as const).map((status) => (
          <button
            key={status}
            type="button"
            role="radio"
            aria-checked={collab?.status === status}
            disabled={busy || !collab}
            onClick={() => void patchCollab({ status })}
            className={`ios-press h-[38px] flex-1 rounded-[12px] text-[14px] font-semibold capitalize ${collab?.status === status ? "bg-brand text-white" : "bg-surface2 text-ink"}`}
          >
            {status}
          </button>
        ))}
      </div>

      <h4 className="mt-5 flex items-center gap-1.5 text-[14px] font-semibold text-ink">
        <Lock className="h-4 w-4 text-muted" aria-hidden /> Internal notes
      </h4>
      <p className="mt-0.5 text-[12px] leading-snug text-faint">Only your team sees these. They are never sent to the customer.</p>
      {notes.length > 0 ? (
        <ul className="mt-2 space-y-2">
          {notes.map((note) => (
            <li key={note.id} className="rounded-[14px] bg-surface2 px-3 py-2.5">
              <div className="flex items-start justify-between gap-2">
                <p className="min-w-0 flex-1 text-[14px] leading-snug text-ink">{note.body}</p>
                <button type="button" disabled={busy} onClick={() => setConfirmDeleteNoteId(note.id)} aria-label="Delete note" className="ios-press flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-full bg-surface text-danger">
                  <Trash2 className="h-3.5 w-3.5" aria-hidden />
                </button>
              </div>
              {confirmDeleteNoteId === note.id ? (
                <div className="mt-2 flex gap-2">
                  <button type="button" disabled={busy} onClick={() => void deleteNote(note.id)} className="ios-press flex h-[34px] flex-1 items-center justify-center rounded-[10px] bg-danger px-3 text-[13px] font-semibold text-white disabled:opacity-60">Yes, delete note</button>
                  <button type="button" onClick={() => setConfirmDeleteNoteId(null)} className="ios-press flex h-[34px] flex-1 items-center justify-center rounded-[10px] bg-surface px-3 text-[13px] font-semibold text-ink">Keep note</button>
                </div>
              ) : null}
              <p className="mt-1 text-[12px] text-muted">{note.authorName} · {new Date(note.createdAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</p>
            </li>
          ))}
        </ul>
      ) : null}
      <form onSubmit={addNote} className="mt-2 space-y-2">
        <textarea
          value={noteBody}
          onChange={(e) => setNoteBody(e.target.value)}
          placeholder="Add an internal note…"
          aria-label="New internal note"
          rows={2}
          className="w-full rounded-[14px] bg-surface2 px-[13px] py-2.5 text-[15px] text-ink outline-none focus-visible:ring-2 focus-visible:ring-brand"
        />
        <button type="submit" disabled={busy || !noteBody.trim()} className="ios-press h-[42px] w-full rounded-[12px] bg-surface2 text-[15px] font-semibold text-ink disabled:opacity-60">
          Add note
        </button>
      </form>

      <h4 className="mt-5 flex items-center gap-1.5 text-[14px] font-semibold text-ink">
        <CalendarClock className="h-4 w-4 text-muted" aria-hidden /> Scheduled messages
      </h4>
      {scheduled.length > 0 ? (
        <ul className="mt-2 space-y-2">
          {scheduled.map((item) => (
            <li key={item.id} className="flex items-start gap-2 rounded-[14px] bg-surface2 px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="truncate text-[14px] text-ink">{item.body}</p>
                <p className="text-[12px] text-muted">{new Date(item.scheduledFor).toLocaleString()}</p>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => (editingScheduledId === item.id ? setEditingScheduledId(null) : startEditScheduled(item))}
                aria-label="Edit scheduled message"
                className="ios-press flex h-[32px] w-[32px] shrink-0 items-center justify-center rounded-full bg-surface text-brand"
              >
                <Pencil className="h-3.5 w-3.5" aria-hidden />
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void cancelScheduled(item.id)}
                aria-label="Cancel scheduled message"
                className="ios-press flex h-[32px] w-[32px] shrink-0 items-center justify-center rounded-full bg-surface text-danger"
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {editingScheduledId ? (
        <form onSubmit={(e) => void saveScheduledEdit(e, editingScheduledId)} className="mt-2 space-y-2 rounded-[14px] bg-surface2 p-3">
          <p className="text-[13px] font-semibold text-ink">Edit scheduled message</p>
          <textarea value={editScheduledBody} onChange={(e) => setEditScheduledBody(e.target.value)} aria-label="Edit scheduled message text" rows={2} className="w-full rounded-[12px] bg-surface px-[12px] py-2.5 text-[15px] text-ink outline-none focus-visible:ring-2 focus-visible:ring-brand" />
          <input type="datetime-local" value={editScheduledFor} onChange={(e) => setEditScheduledFor(e.target.value)} aria-label="Edit scheduled send time" className="min-h-[44px] w-full rounded-[12px] bg-surface px-[12px] text-[15px] text-ink outline-none focus-visible:ring-2 focus-visible:ring-brand" />
          <div className="flex gap-2">
            <button type="submit" disabled={busy || !editScheduledBody.trim() || !editScheduledFor} className="ios-press flex h-[40px] flex-1 items-center justify-center rounded-[12px] bg-brand text-[14px] font-semibold text-white disabled:opacity-60">Save changes</button>
            <button type="button" onClick={() => setEditingScheduledId(null)} className="ios-press flex h-[40px] flex-1 items-center justify-center rounded-[12px] bg-surface text-[14px] font-semibold text-ink">Cancel edit</button>
          </div>
        </form>
      ) : null}
      {scheduled.length === 0 && !editingScheduledId ? (
        <p className="mt-1 text-[13px] text-muted">Nothing scheduled.</p>
      ) : null}
      <form onSubmit={schedule} className="mt-2 space-y-2">
        <textarea
          value={scheduleBody}
          onChange={(e) => setScheduleBody(e.target.value)}
          placeholder="Message to send later…"
          aria-label="Scheduled message text"
          rows={2}
          className="w-full rounded-[14px] bg-surface2 px-[13px] py-2.5 text-[15px] text-ink outline-none focus-visible:ring-2 focus-visible:ring-brand"
        />
        <div className="flex gap-2">
          <input
            type="datetime-local"
            required
            value={scheduleFor}
            onChange={(e) => setScheduleFor(e.target.value)}
            aria-label="Send at"
            className={`${inputClass} flex-1`}
          />
          <button type="submit" disabled={busy || !scheduleBody.trim() || !scheduleFor} className="ios-press h-[46px] shrink-0 rounded-[12px] bg-brand px-4 text-[15px] font-semibold text-white disabled:opacity-60">
            Schedule
          </button>
        </div>
      </form>

      <h4 className="mt-5 text-[14px] font-semibold text-ink">Saved replies</h4>
      {replies.length > 0 ? (
        <ul className="mt-2 space-y-2">
          {replies.map((reply) => (
            <li key={reply.id} className="flex items-start gap-2 rounded-[14px] bg-surface2 px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="truncate text-[14px] font-medium text-ink">{reply.title} <span className="text-[11px] font-normal text-faint">{reply.shared ? "· shared" : "· personal"}</span></p>
                <p className="truncate text-[13px] text-muted">{reply.body}</p>
              </div>
              <div className="flex shrink-0 gap-1.5">
                <button type="button" onClick={() => insertReply(reply.body)} className="ios-press rounded-full bg-surface px-3 py-1.5 text-[13px] font-semibold text-brand">
                  Use
                </button>
                <button type="button" disabled={busy} onClick={() => { setEditingReplyId(reply.id); setReplyTitle(reply.title); setReplyBody(reply.body); setReplyShared(reply.shared); }} aria-label={`Edit saved reply ${reply.title}`} className="ios-press flex h-[30px] w-[30px] items-center justify-center rounded-full bg-surface text-brand">
                  <Pencil className="h-3.5 w-3.5" aria-hidden />
                </button>
                <button type="button" disabled={busy} onClick={() => setConfirmDeleteReplyId(reply.id)} aria-label={`Delete saved reply ${reply.title}`} className="ios-press flex h-[30px] w-[30px] items-center justify-center rounded-full bg-surface text-danger">
                  <Trash2 className="h-3.5 w-3.5" aria-hidden />
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 text-[13px] text-muted">No saved replies yet.</p>
      )}
      {confirmDeleteReplyId ? (
        <div className="mt-2 rounded-[14px] bg-surface2 p-3">
          <p className="text-[14px] text-ink">Delete this saved reply?</p>
          <div className="mt-2 flex gap-2">
            <button type="button" disabled={busy} onClick={() => void deleteReply(confirmDeleteReplyId)} className="ios-press flex h-[36px] flex-1 items-center justify-center rounded-[10px] bg-danger text-[13px] font-semibold text-white disabled:opacity-60">Yes, delete</button>
            <button type="button" onClick={() => setConfirmDeleteReplyId(null)} className="ios-press flex h-[36px] flex-1 items-center justify-center rounded-[10px] bg-surface text-[13px] font-semibold text-ink">Keep reply</button>
          </div>
        </div>
      ) : null}
      {editingReplyId ? (
        <div className="mt-2 flex items-center justify-between rounded-[12px] bg-brand-soft px-3 py-2">
          <p className="text-[13px] font-semibold text-ink">Editing a saved reply</p>
          <button type="button" onClick={() => { setEditingReplyId(null); setReplyTitle(""); setReplyBody(""); }} className="ios-press text-[13px] font-semibold text-brand">Cancel edit</button>
        </div>
      ) : null}
      <form onSubmit={saveReply} className="mt-2 space-y-2">
        <input value={replyTitle} onChange={(e) => setReplyTitle(e.target.value)} placeholder="Title, e.g. Hours" aria-label="Saved reply title" className={inputClass} />
        <textarea
          value={replyBody}
          onChange={(e) => setReplyBody(e.target.value)}
          placeholder="Reply text…"
          aria-label="Saved reply text"
          rows={2}
          className="w-full rounded-[14px] bg-surface2 px-[13px] py-2.5 text-[15px] text-ink outline-none focus-visible:ring-2 focus-visible:ring-brand"
        />
        <label className="flex items-center gap-2 text-[14px] text-ink">
          <input type="checkbox" checked={replyShared} onChange={(e) => setReplyShared(e.target.checked)} className="h-5 w-5 accent-[var(--brand)]" />
          Share with the team
        </label>
        <button type="submit" disabled={busy || !replyTitle.trim() || !replyBody.trim()} className="ios-press h-[42px] w-full rounded-[12px] bg-surface2 text-[15px] font-semibold text-ink disabled:opacity-60">
          {editingReplyId ? "Save changes" : "Save reply"}
        </button>
      </form>

      {error ? <p role="alert" className="mt-3 text-[14px] leading-snug text-danger">{error}</p> : null}
    </div>
  );
}
