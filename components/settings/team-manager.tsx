"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, Copy, Link2, UserMinus, UserPlus, X } from "lucide-react";
import { api, ApiError } from "@/lib/client/api";
import { withBusiness } from "@/lib/business/paths";
import { SelectField } from "@/components/ui/select-field";

type Member = { id: string; userId: string; displayName?: string | null; email?: string | null; role: string; normalizedRole: string; status: string };
type Invite = { id: string; email: string; role: string; claimedAt: string | null; expiresAt: string | null; revokedAt: string | null };

const inputClass = "min-h-[48px] w-full rounded-[14px] bg-surface2 px-[14px] text-[16px] text-ink outline-none focus-visible:ring-2 focus-visible:ring-brand";

export const ROLE_HELP: Record<string, string> = {
  owner: "Full control, including transferring ownership. Only one owner at a time.",
  admin: "Full control like the owner: team, settings, phone setup, exports, and campaigns.",
  manager: "Team member plus: manage contacts, run and approve campaigns, and view usage. No exports, team changes, or settings.",
  member: "Read and reply to conversations, schedule messages, and take calls. No contacts, campaigns, exports, or settings.",
};

export function TeamManager({ businessSlug, role, currentUserId }: { businessSlug: string; role: string; currentUserId: string }) {
  const canManage = role === "owner" || role === "admin";
  const [members, setMembers] = useState<Member[]>([]);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<"member" | "manager" | "admin">("member");
  const [days, setDays] = useState(7);
  const [newLink, setNewLink] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmTransfer, setConfirmTransfer] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await api<{ members: Member[]; invites: Invite[] }>(withBusiness(businessSlug, "/api/business/members"));
      setMembers(result.members);
      setInvites(result.invites);
      setError(null);
    } catch {
      setError("Team could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [businessSlug]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  async function act(body: Record<string, unknown>, after?: () => void) {
    setBusy(true);
    setError(null);
    try {
      const result = await api<{ invite?: { invitePath: string } }>(withBusiness(businessSlug, "/api/business/members"), {
        method: "POST",
        body: JSON.stringify(body),
      });
      if (result.invite?.invitePath) {
        setNewLink(`${window.location.origin}${result.invite.invitePath}`);
      }
      after?.();
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That change could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  const pending = invites.filter((i) => !i.claimedAt && !i.revokedAt);

  return (
    <>
      <h2 className="px-4 pb-1.5 pt-5 text-[13px] font-medium tracking-[0.04em] text-muted uppercase">Team</h2>
      <section className="overflow-hidden rounded-[18px] border border-hairline bg-surface">
        {loading ? (
          <p role="status" className="px-4 py-4 text-[15px] text-muted">Loading team…</p>
        ) : members.length === 0 ? (
          <p className="px-4 py-4 text-[15px] text-muted">No team members yet.</p>
        ) : (
          members.map((member, index) => (
            <div key={member.id} className={`px-4 py-3 ${index > 0 ? "border-t border-hairline" : ""}`}>
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                <div className="min-w-0 flex-1 basis-40">
                  <p className="truncate text-[16px] font-medium text-ink">
                    {member.userId === currentUserId ? "You" : member.displayName || member.email || "Team member"}
                  </p>
                  <p className="truncate text-[13px] text-muted" title={[member.normalizedRole, member.email, member.status !== "active" ? member.status : null].filter(Boolean).join(" · ")}>
                    <span className="capitalize">{member.normalizedRole}</span>
                    {member.userId !== currentUserId && member.email ? ` · ${member.email}` : ""}
                    {member.status !== "active" ? ` · ${member.status}` : ""}
                  </p>
                </div>
                {canManage && member.userId !== currentUserId ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <SelectField
                      variant="compact"
                      title={ROLE_HELP[member.normalizedRole]}
                      ariaLabel={`Role for ${member.displayName || member.email || "team member"}`}
                      value={member.normalizedRole === "owner" ? "admin" : member.normalizedRole}
                      disabled={busy || member.normalizedRole === "owner"}
                      onChange={(next) => void act({ action: "role", userId: member.userId, role: next })}
                      options={[
                        { value: "admin", label: "Admin" },
                        { value: "manager", label: "Manager" },
                        { value: "member", label: "Member" },
                      ]}
                      menuAlign="right"
                    />
                    {role === "owner" ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmTransfer(member.userId)}
                        className="ios-press rounded-[10px] bg-surface2 px-2.5 py-2 text-[13px] font-semibold text-ink"
                      >
                        Make owner
                      </button>
                    ) : null}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirmRemove(member.userId)}
                      aria-label={`Remove ${member.displayName || member.email || "team member"}`}
                      className="ios-press flex h-[36px] w-[36px] items-center justify-center rounded-full bg-surface2 text-danger"
                    >
                      <UserMinus className="h-4 w-4" aria-hidden />
                    </button>
                  </div>
                ) : null}
              </div>
              {confirmTransfer === member.userId ? (
                <div className="mt-2 flex gap-2">
                  <button type="button" disabled={busy} onClick={() => void act({ action: "transfer", userId: member.userId }, () => setConfirmTransfer(null))} className="ios-press flex h-[40px] flex-1 items-center justify-center rounded-[12px] bg-danger text-[14px] font-semibold text-white">
                    Yes, transfer ownership
                  </button>
                  <button type="button" onClick={() => setConfirmTransfer(null)} className="ios-press flex h-[40px] flex-1 items-center justify-center rounded-[12px] bg-surface2 text-[14px] font-semibold">Cancel</button>
                </div>
              ) : null}
              {confirmRemove === member.userId ? (
                <div className="mt-2 flex gap-2">
                  <button type="button" disabled={busy} onClick={() => void act({ action: "remove", userId: member.userId }, () => setConfirmRemove(null))} className="ios-press flex h-[40px] flex-1 items-center justify-center rounded-[12px] bg-danger text-[14px] font-semibold text-white">
                    Yes, remove them
                  </button>
                  <button type="button" onClick={() => setConfirmRemove(null)} className="ios-press flex h-[40px] flex-1 items-center justify-center rounded-[12px] bg-surface2 text-[14px] font-semibold">Cancel</button>
                </div>
              ) : null}
            </div>
          ))
        )}
      </section>

      {canManage ? (
        <>
          <h3 className="px-4 pb-1.5 pt-5 text-[13px] font-medium tracking-[0.04em] text-muted uppercase">Invite</h3>
          <form
            className="space-y-2 rounded-[18px] border border-hairline bg-surface p-4"
            onSubmit={(e) => {
              e.preventDefault();
              void act({
                action: "invite",
                email: email.trim() || undefined,
                role: inviteRole,
                expiresInDays: days,
              }, () => setEmail(""));
            }}
          >
            <input value={email} onChange={(e) => setEmail(e.target.value)} type="email" placeholder="Email (optional, link works for anyone)" aria-label="Email for invitation" className={inputClass} />
            <div className="flex gap-2">
              <SelectField
                ariaLabel="Invitation role"
                value={inviteRole}
                onChange={(next) => setInviteRole(next as "member" | "manager" | "admin")}
                options={[
                  { value: "member", label: "Member" },
                  { value: "manager", label: "Manager" },
                  { value: "admin", label: "Admin" },
                ]}
                className="flex-1"
              />
              <SelectField
                ariaLabel="Invitation expiry"
                value={String(days)}
                onChange={(next) => setDays(Number(next))}
                options={[
                  { value: "1", label: "1 day" },
                  { value: "7", label: "7 days" },
                  { value: "30", label: "30 days" },
                ]}
                className="flex-1"
                menuAlign="right"
              />
            </div>
            <p className="text-[13px] leading-snug text-muted" role="note">
              <span className="font-semibold text-ink capitalize">{inviteRole}:</span> {ROLE_HELP[inviteRole]} The link expires in {days === 1 ? "1 day" : `${days} days`} and works once.
            </p>
            <button type="submit" disabled={busy} className="ios-press flex h-[48px] w-full items-center justify-center gap-2 rounded-[14px] bg-brand text-[16px] font-semibold text-white disabled:opacity-60">
              <UserPlus className="h-5 w-5" aria-hidden /> {busy ? "Creating…" : "Create invitation link"}
            </button>
            <p className="text-[12px] leading-snug text-faint">
              Share the link privately (text, email, or in person). It works once, then expires. No email account needs to be configured.
            </p>
          </form>

          {newLink ? (
            <div className="mt-3 rounded-[18px] border border-hairline bg-surface p-4">
              <p className="flex items-center gap-1.5 text-[14px] font-semibold text-ink"><Link2 className="h-4 w-4 text-brand" aria-hidden /> Invitation link (shown once)</p>
              <input readOnly value={newLink} aria-label="Invitation link" className={`${inputClass} mt-2 text-[13px]`} onFocus={(e) => e.target.select()} />
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(newLink).then(() => {
                    setCopiedLink(true);
                    window.setTimeout(() => setCopiedLink(false), 2000);
                  }).catch(() => undefined);
                }}
                className="ios-press mt-2 flex h-[40px] items-center gap-1.5 rounded-full bg-brand px-4 text-[14px] font-semibold text-white"
              >
                {copiedLink ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />}
                {copiedLink ? "Copied" : "Copy link"}
              </button>
              <p className="mt-2 text-[13px] leading-snug text-muted">Send this link privately to your employee. It works once and expires.</p>
            </div>
          ) : null}

          {pending.length > 0 ? (
            <>
              <h3 className="px-4 pb-1.5 pt-5 text-[13px] font-medium tracking-[0.04em] text-muted uppercase">Pending invitations</h3>
              <section className="overflow-hidden rounded-[18px] border border-hairline bg-surface">
                {pending.map((invite, index) => (
                  <div key={invite.id} className={`flex items-center justify-between gap-3 px-4 py-3 ${index > 0 ? "border-t border-hairline" : ""}`}>
                    <div className="min-w-0">
                      <p className="truncate text-[15px] text-ink">{invite.email || "Anyone with the link"}</p>
                      <p className="text-[12px] text-muted capitalize">
                        {invite.role}{invite.expiresAt ? ` · expires ${new Date(invite.expiresAt).toLocaleDateString()}` : ""}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void act({ action: "revoke", inviteId: invite.id })}
                      aria-label="Revoke invitation"
                      className="ios-press flex h-[36px] w-[36px] shrink-0 items-center justify-center rounded-full bg-surface2 text-danger"
                    >
                      <X className="h-4 w-4" aria-hidden />
                    </button>
                  </div>
                ))}
              </section>
            </>
          ) : null}
        </>
      ) : null}

      {error ? <p role="alert" className="mt-3 px-1 text-[14px] leading-snug text-danger">{error}</p> : null}
    </>
  );
}
