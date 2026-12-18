"use client";

import { useState } from "react";
import { Check, Copy, Eraser, Pencil, Phone, Trash2 } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { BottomSheet } from "@/components/ui/bottom-sheet";
import { ToastPill, useToastMessage } from "@/components/ui/toast";
import { ApiError, api } from "@/lib/client/api";
import { withBusiness } from "@/lib/business/paths";
import { TeamworkPanel } from "@/components/messages/teamwork-panel";

export function ContactSheet({
  open,
  onClose,
  businessSlug,
  conversationId,
  displayName,
  phone,
  phoneDisplay,
  voiceEnabled,
  onCall,
  onNameSaved,
  onCleared,
  onDeleted,
  canDelete = false,
}: {
  open: boolean;
  onClose: () => void;
  businessSlug: string;
  conversationId: string;
  displayName: string | null;
  phone: string;
  phoneDisplay: string;
  voiceEnabled?: boolean;
  onCall?: () => void;
  onNameSaved: (name: string | null) => void;
  onCleared?: () => void;
  onDeleted?: () => void;
  canDelete?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(displayName ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<"clear" | "delete" | null>(null);
  const [busy, setBusy] = useState(false);
  const { message, show } = useToastMessage();

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const data = await api<{ displayName: string | null }>(withBusiness(businessSlug, `/api/conversations/${conversationId}`), {
        method: "PATCH",
        body: JSON.stringify({ displayName: name.trim() || null }),
      });
      onNameSaved(data.displayName);
      setEditing(false);
      show("Name updated");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the name.");
    } finally {
      setSaving(false);
    }
  }

  async function copyNumber() {
    try {
      await navigator.clipboard.writeText(phone);
      show("Copied");
    } catch {
      setError("Could not copy the number.");
    }
  }

  function close() {
    setConfirming(null);
    setError(null);
    onClose();
  }

  async function clearMessages() {
    setBusy(true);
    setError(null);
    try {
      await api(withBusiness(businessSlug, `/api/conversations/${conversationId}/messages`), {
        method: "DELETE",
        body: JSON.stringify({ clear: true }),
      });
      setConfirming(null);
      onClose();
      onCleared?.();
    } catch (error) {
      // Already gone on another device counts as cleared.
      if (error instanceof ApiError && error.status === 404) {
        setConfirming(null);
        onClose();
        onCleared?.();
        return;
      }
      setError(error instanceof Error ? error.message : "Could not clear the messages.");
    } finally {
      setBusy(false);
    }
  }

  async function deleteConversation() {
    setBusy(true);
    setError(null);
    try {
      await api(withBusiness(businessSlug, `/api/conversations/${conversationId}`), { method: "DELETE" });
      setConfirming(null);
      onDeleted?.();
    } catch (error) {
      // Already gone on another device counts as deleted.
      if (error instanceof ApiError && error.status === 404) {
        setConfirming(null);
        onDeleted?.();
        return;
      }
      setError(error instanceof Error ? error.message : "Could not delete the conversation.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <BottomSheet open={open} onClose={close} label="Contact details">
        <div className="flex flex-col items-center pt-1">
          <Avatar seed={phone} name={displayName} size={72} label={`Avatar for ${displayName || phoneDisplay}`} />
          <p className="mt-3 max-w-full truncate text-[20px] font-semibold">{displayName || phoneDisplay}</p>
          {displayName ? <p className="mt-0.5 text-[15px] text-muted">{phoneDisplay}</p> : null}
        </div>

        {editing ? (
          <form
            className="mt-5"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <label className="text-[13px] font-medium text-muted" htmlFor="contact-name">
              Name
            </label>
            <input
              id="contact-name"
              data-autofocus
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Contact name"
              maxLength={80}
              autoComplete="off"
              className="mt-1.5 h-[50px] w-full rounded-2xl bg-surface2 px-4 text-[17px] text-ink outline-none placeholder:text-faint focus:bg-surface focus:shadow-[0_0_0_2px_var(--brand)]"
            />
            {error ? (
              <p role="alert" className="mt-2 text-[14px] text-danger">
                {error}
              </p>
            ) : null}
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                onClick={() => {
                  setEditing(false);
                  setName(displayName ?? "");
                  setError(null);
                }}
                className="ios-press h-[50px] flex-1 rounded-2xl bg-surface2 text-[17px] font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="ios-press h-[50px] flex-1 rounded-2xl bg-brand text-[17px] font-semibold text-white disabled:opacity-60"
              >
                {saving ? "Saving…" : "Save"}
              </button>
            </div>
          </form>
        ) : (
          <div className="mt-5 flex flex-col gap-2 pb-3">
            {onCall ? (
              <button
                type="button"
                onClick={onCall}
                disabled={!voiceEnabled}
                title={voiceEnabled ? "Call this number" : "Voice calling is turned off"}
                className="ios-press flex h-[50px] items-center justify-center gap-2 rounded-2xl bg-brand text-[17px] font-semibold text-white disabled:opacity-50"
              >
                <Phone className="h-[18px] w-[18px]" aria-hidden />
                Call
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => {
                setName(displayName ?? "");
                setError(null);
                setEditing(true);
              }}
              className="ios-press flex h-[50px] items-center justify-center gap-2 rounded-2xl bg-surface2 text-[17px] font-medium"
            >
              <Pencil className="h-[18px] w-[18px] text-muted" aria-hidden />
              {displayName ? "Edit name" : "Add name"}
            </button>
            <button
              type="button"
              onClick={() => void copyNumber()}
              className="ios-press flex h-[50px] items-center justify-center gap-2 rounded-2xl bg-surface2 text-[17px] font-medium"
            >
              {message === "Copied" ? (
                <Check className="h-[18px] w-[18px] text-success" aria-hidden />
              ) : (
                <Copy className="h-[18px] w-[18px] text-muted" aria-hidden />
              )}
              Copy number
            </button>

            {confirming ? (
              <div className="rounded-2xl bg-surface2 p-4">
                <p className="text-[15px] font-semibold">
                  {confirming === "clear" ? "Clear all messages?" : "Delete this conversation?"}
                </p>
                <p className="mt-1 text-[14px] leading-snug text-muted">
                  {confirming === "clear"
                    ? "Every message is removed for both operators, but the contact stays in the inbox."
                    : "The contact and every message are removed for both operators."}{" "}
                  This cannot be undone.
                </p>
                <div className="mt-3 flex gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirming(null)}
                    className="ios-press h-[50px] flex-1 rounded-2xl bg-surface text-[17px] font-semibold"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void (confirming === "clear" ? clearMessages() : deleteConversation())}
                    disabled={busy}
                    className="ios-press h-[50px] flex-1 rounded-2xl bg-danger text-[17px] font-semibold text-white disabled:opacity-60"
                  >
                    {busy ? "Working…" : confirming === "clear" ? "Clear" : "Delete"}
                  </button>
                </div>
              </div>
            ) : canDelete ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setConfirming("clear");
                  }}
                  aria-label="Clear messages"
                  className="ios-press flex h-[50px] items-center justify-center gap-2 rounded-2xl bg-surface2 text-[17px] font-medium text-danger"
                >
                  <Eraser className="h-[18px] w-[18px]" aria-hidden />
                  Clear messages…
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setConfirming("delete");
                  }}
                  aria-label="Delete conversation"
                  className="ios-press flex h-[50px] items-center justify-center gap-2 rounded-2xl bg-surface2 text-[17px] font-medium text-danger"
                >
                  <Trash2 className="h-[18px] w-[18px]" aria-hidden />
                  Delete conversation…
                </button>
              </>
            ) : null}
            {error ? (
              <p role="alert" className="text-center text-[14px] text-danger">
                {error}
              </p>
            ) : null}
            <TeamworkPanel businessSlug={businessSlug} conversationId={conversationId} onClose={() => onClose()} />
          </div>
        )}
      </BottomSheet>
      <ToastPill message={message} />
    </>
  );
}
