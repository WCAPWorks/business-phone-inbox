"use client";

import { memo, useState, type ReactNode } from "react";
import { AlertCircle, Check, RotateCcw, Trash2 } from "lucide-react";
import { deliveryLabel, twilioErrorCopy } from "@/lib/twilio/status";
import { formatDateLabel, formatTime } from "@/lib/time";
import type { MessageDto } from "@/lib/messages/types";

const URL_PATTERN = /(https?:\/\/[^\s<>"')]+|www\.[^\s<>"')]+)/g;

function Linkified({ text }: { text: string }) {
  /* Split keeps captured URLs at odd indices; no shared-regex mutation. */
  const chunks = text.split(URL_PATTERN);
  const parts: ReactNode[] = [];
  for (let i = 0; i < chunks.length; i += 1) {
    const chunk = chunks[i];
    if (i % 2 === 1) {
      const href = chunk.startsWith("http") ? chunk : `https://${chunk}`;
      parts.push(
        <a key={i} href={href} target="_blank" rel="noreferrer" onClick={(event) => event.stopPropagation()} className="msg-link">
          {chunk}
        </a>,
      );
    } else if (chunk) {
      parts.push(chunk);
    }
  }
  return <>{parts}</>;
}

export type PendingMessage = {
  pending: true;
  numMedia?: number;
  clientRequestId: string;
  body: string;
  createdAt: string;
  delivery: "sending" | "failed";
  error: string | null;
};

export type ThreadItem = MessageDto | PendingMessage;

export function isPending(item: ThreadItem): item is PendingMessage {
  return "pending" in item && item.pending === true;
}

export function itemId(item: ThreadItem): string {
  return isPending(item) ? `pending-${item.clientRequestId}` : item.id;
}

function MessageBubbleBase({
  item,
  grouped,
  showStatus,
  enter,
  onRetry,
  onDelete,
  onDismissPending,
  selecting,
  selected,
  onToggleSelect,
}: {
  item: ThreadItem;
  grouped: boolean;
  showStatus: boolean;
  enter: boolean;
  onRetry: (body: string) => void;
  onDelete?: (item: MessageDto) => void;
  onDismissPending?: (clientRequestId: string) => void;
  selecting?: boolean;
  selected?: boolean;
  onToggleSelect?: (id: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const pending = isPending(item);
  const messageId = pending ? null : item.id;
  /* Pending (unsent) bubbles can't be selected or server-deleted. */
  const selectable = Boolean(selecting && messageId && onToggleSelect);
  const toggle = () => {
    if (selectable && messageId) onToggleSelect?.(messageId);
    else setExpanded((value) => !value);
  };
  const outbound = pending || item.direction === "outbound";
  const body = pending ? item.body : item.body;
  const numMedia = pending ? item.numMedia ?? 0 : item.numMedia;
  const created = new Date(item.createdAt);
  const failed = pending ? item.delivery === "failed" : item.delivery === "failed";
  const unknown = !pending && item.delivery === "unknown";

  const statusText = pending
    ? item.delivery === "failed"
      ? "Not Delivered"
      : "Sending…"
    : item.delivery === "failed"
      ? "Not Delivered"
      : deliveryLabel(item.delivery);

  const showDetails = expanded && !selecting;

  return (
    <div
      onClick={selectable && messageId ? () => onToggleSelect?.(messageId) : undefined}
      className={`flex ${outbound ? "justify-end" : "justify-start"} ${grouped ? "mt-1.5" : "mt-3.5"} ${enter ? "msg-enter" : ""}`}
    >
      {selecting && !pending ? (
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            if (messageId) onToggleSelect?.(messageId);
          }}
          aria-pressed={Boolean(selected)}
          aria-label={selected ? "Deselect message" : "Select message"}
          className="ios-press mr-1 flex w-11 shrink-0 items-center justify-center self-stretch"
        >
          <span
            className={`flex h-6 w-6 items-center justify-center rounded-full border-2 ${
              selected ? "border-brand bg-brand" : "border-hairline bg-surface2"
            }`}
          >
            {selected ? <Check className="h-4 w-4 text-white" strokeWidth={3} aria-hidden /> : null}
          </span>
        </button>
      ) : null}
      <div className={`flex max-w-[80%] flex-col ${outbound ? "items-end" : "items-start"}`}>
        {/* Tap toggles details; text stays natively selectable. Keyboard users get the meta button below. */}
        <div
          onClick={toggle}
          className={`msg-body px-[15px] py-[10px] text-[17px] leading-[1.4] ${
            outbound ? `bubble-out ${grouped ? "bubble-out-grouped" : ""}` : `bubble-in ${grouped ? "bubble-in-grouped" : ""}`
          }`}
        >
          {!pending && item.media?.map((media, index) => (
            <ImageAttachment key={media.url} url={media.url} index={index} />
          ))}
          {body ? (
            <Linkified text={body} />
          ) : numMedia > 0 && (pending || !item.media?.length) ? (
            <span className={outbound ? "text-white/90" : "text-muted"}>Image attachment</span>
          ) : null}
          {numMedia > 0 && body && (pending || !item.media?.length) ? (
            <span className={`mt-1 block text-[13px] ${outbound ? "text-white/80" : "text-muted"}`}>+ attachment</span>
          ) : null}
        </div>

        {/* Minimal metadata: time on inbound group breaks, sender on shared-outbound breaks. */}
        {!grouped && !outbound ? (
          <button
            type="button"
            onClick={toggle}
            aria-expanded={showDetails}
            aria-label={`Message details, sent at ${formatTime(created)}`}
            className="ios-press mt-1.5 px-1 text-[12px] text-faint"
            suppressHydrationWarning
          >
            {formatTime(created)}
          </button>
        ) : null}
        {!grouped && outbound && !pending && item.sentByName ? (
          <button type="button" onClick={toggle} aria-expanded={showDetails} aria-label="Message details" className="ios-press mt-1.5 px-1 text-[12px] text-faint">
            {item.sentByName}
          </button>
        ) : null}

        {/* Status lives only under the latest outgoing message. */}
        {showStatus && outbound ? (
          <button
            type="button"
            onClick={toggle}
            aria-expanded={showDetails}
            aria-label={failed ? "Not delivered. Show details." : `${statusText}. Show details.`}
            className={`ios-press mt-1.5 flex items-center gap-1 px-1 text-[12px] font-medium ${failed ? "text-danger" : unknown ? "text-muted" : "text-faint"}`}
          >
            {failed || unknown ? <AlertCircle className="h-3 w-3" aria-hidden /> : null}
            {statusText}
          </button>
        ) : null}

        {showDetails ? (
          <div className={`mt-1.5 max-w-[280px] px-1 text-[12px] leading-relaxed text-muted ${outbound ? "text-right" : "text-left"}`}>
            <p suppressHydrationWarning>
              {formatDateLabel(created)} · {formatTime(created)}
              {!pending && outbound ? ` · ${deliveryLabel(item.delivery)}` : ""}
            </p>
            {failed ? (
              <p className="mt-0.5">{pending ? item.error || "The message was not delivered." : twilioErrorCopy(item.errorCode)}</p>
            ) : null}
            {unknown && !pending ? <p className="mt-0.5">Check before retrying, it may still arrive.</p> : null}
            {failed && numMedia === 0 ? (
              <span className={`mt-1.5 flex gap-2 ${outbound ? "justify-end" : "justify-start"}`}>
                <button
                  type="button"
                  onClick={() => onRetry(body)}
                  className="ios-press inline-flex h-9 items-center gap-1.5 rounded-full bg-surface2 px-3.5 text-[13px] font-semibold text-brand"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden />
                  Retry
                </button>
                {pending && onDismissPending ? (
                  <button
                    type="button"
                    onClick={() => onDismissPending(item.clientRequestId)}
                    aria-label="Dismiss unsent message"
                    className="ios-press inline-flex h-9 items-center rounded-full bg-surface2 px-3.5 text-[13px] font-semibold text-muted"
                  >
                    Dismiss
                  </button>
                ) : null}
              </span>
            ) : null}
            {!pending && onDelete ? (
              <button
                type="button"
                onClick={() => onDelete(item)}
                aria-label="Delete message"
                className="ios-press mt-1.5 inline-flex h-9 items-center gap-1.5 rounded-full bg-surface2 px-3.5 text-[13px] font-semibold text-danger"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden />
                Delete
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function ImageAttachment({ url, index }: { url: string; index: number }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <a href={url} target="_blank" rel="noreferrer" className="block text-sm underline" onClick={(event) => event.stopPropagation()}>Attachment unavailable · open to retry</a>;
  return <a href={url} target="_blank" rel="noreferrer" aria-label={`Open image ${index + 1}`} onClick={(event) => event.stopPropagation()}>
    {/* Authenticated media must bypass the public Next image optimizer. */}
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img src={url} alt={`Image attachment ${index + 1}`} loading="lazy" decoding="async" onError={() => setFailed(true)} className="mb-1 max-h-80 w-full min-w-24 rounded-lg object-contain" />
  </a>;
}

export const MessageBubble = memo(MessageBubbleBase);
