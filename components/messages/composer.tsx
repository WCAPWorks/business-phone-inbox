"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { prepareImage } from "@/lib/media/prepare-image";
import { api } from "@/lib/client/api";
import { withBusiness } from "@/lib/business/paths";
import { ArrowUp, CloudOff, LoaderCircle, Paperclip, X } from "lucide-react";
import { estimateSegments } from "@/lib/twilio/segmentation";

const subscribeHydration = () => () => {};

function draftKey(businessSlug: string, conversationId: string) {
  return `obp-draft-${businessSlug}-${conversationId}`;
}

function loadDraft(businessSlug: string, conversationId: string) {
  try {
    return window.sessionStorage.getItem(draftKey(businessSlug, conversationId)) ?? "";
  } catch {
    return "";
  }
}

export function Composer({
  businessSlug,
  conversationId,
  offline,
  optedOut,
  maxSegments,
  onSend,
}: {
  businessSlug: string;
  conversationId: string;
  offline: boolean;
  optedOut: boolean;
  maxSegments: number;
  onSend: (body: string, attachmentIds?: string[]) => Promise<void>;
}) {
  const hydrated = useSyncExternalStore(subscribeHydration, () => true, () => false);
  const [value, setValue] = useState("");
  const [images, setImages] = useState<Array<{ id: string; preview: string }>>([]);
  const [uploading, setUploading] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const uploadLock = useRef(false);
  async function attach(file: File) {
    if (uploadLock.current || images.length >= 3) return;
    uploadLock.current = true;
    setUploading(true);
    setImageError(null);
    try {
      const prepared = await prepareImage(file);
      const preview = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error("Could not read image."));
        reader.readAsDataURL(prepared);
      });
      const result = await api<{ id: string }>(withBusiness(businessSlug, "/api/media"), {
        method: "POST",
        body: JSON.stringify({ conversationId, data: preview.split(",")[1] }),
      });
      setImages((current) => [...current, { id: result.id, preview }]);
    } catch (error) { setImageError(error instanceof Error ? error.message : "Upload failed."); }
    finally { uploadLock.current = false; setUploading(false); if (picker.current) picker.current.value = ""; }
  }
  const [locked, setLocked] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const estimate = useMemo(() => estimateSegments(value, { smartEncode: true }), [value]);
  const over = estimate.segments > maxSegments;
  const empty = value.trim().length === 0;

  /* Saved-reply insertion from the teamwork panel. */
  useEffect(() => {
    function onInsert(event: Event) {
      const detail = (event as CustomEvent<{ conversationId: string; text: string }>).detail;
      if (!detail || detail.conversationId !== conversationId) return;
      setValue((current) => (current.trim() ? `${current.replace(/\s*$/, " ")}${detail.text}` : detail.text));
      area.current?.focus();
    }
    window.addEventListener("obp:insert-draft", onInsert);
    return () => window.removeEventListener("obp:insert-draft", onInsert);
  }, [conversationId]);

  /* Restore the session draft; never lose typing to a poll or focus change. */
  useEffect(() => {
    const timer = window.setTimeout(() => setValue(loadDraft(businessSlug, conversationId)), 0);
    return () => window.clearTimeout(timer);
  }, [businessSlug, conversationId]);

  const draftSaveTimerRef = useRef<number | null>(null);
  useEffect(() => {
    if (draftSaveTimerRef.current !== null) window.clearTimeout(draftSaveTimerRef.current);
    draftSaveTimerRef.current = window.setTimeout(() => {
      draftSaveTimerRef.current = null;
      try {
        if (value) window.sessionStorage.setItem(draftKey(businessSlug, conversationId), value);
        else window.sessionStorage.removeItem(draftKey(businessSlug, conversationId));
      } catch {
        /* private mode: typing still works, it just isn't restored */
      }
    }, 250);
    return () => {
      if (draftSaveTimerRef.current !== null) {
        window.clearTimeout(draftSaveTimerRef.current);
        draftSaveTimerRef.current = null;
      }
    };
  }, [value, businessSlug, conversationId]);

  useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      const el = area.current;
      if (!el) return;
      el.style.height = "auto";
      el.style.height = `${Math.min(el.scrollHeight, 124)}px`;
    });
    return () => window.cancelAnimationFrame(raf);
  }, [value]);

  const blocked = offline || optedOut || locked || uploading || (empty && !images.length) || over;

  async function submit() {
    if (blocked) return;
    const body = value;
    setLocked(true);
    try {
      await onSend(body, images.map((image) => image.id));
      setImages([]);
      setValue("");
      try {
        window.sessionStorage.removeItem(draftKey(businessSlug, conversationId));
      } catch {
        /* noop */
      }
    } finally {
      setLocked(false);
      area.current?.focus({ preventScroll: true });
    }
  }

  const showCount = !empty && !over && (estimate.segments > 1 || estimate.remainingInSegment <= 15);

  return (
    <div className="px-3" style={{ paddingBottom: "max(10px, calc(var(--sab) + var(--keyboard-offset)))" }}>
      <div className="thread-column">
        {offline ? (
          <div className="flex justify-center pb-2" role="status">
            <p className="glass-float flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[13px] font-medium text-muted">
              <CloudOff className="h-4 w-4" aria-hidden />
              Offline, sending is paused
            </p>
          </div>
        ) : null}
        {optedOut && !offline ? (
          <div className="flex justify-center pb-2" role="status">
            <p className="glass-float rounded-full px-3.5 py-1.5 text-[13px] font-medium text-danger">
              This number opted out, sending is unavailable
            </p>
          </div>
        ) : null}
        {over ? (
          <p role="alert" className="pb-1.5 pr-3 text-right text-[13px] font-medium text-danger">
            Message is too long. Shorten it before sending.
          </p>
        ) : showCount ? (
          <p className="pb-1.5 pr-3 text-right text-[12px] font-medium text-faint" aria-live="polite">
            {estimate.segments} SMS{estimate.unicodeTriggered ? " · Unicode" : ""}
          </p>
        ) : null}

        {imageError ? <p role="alert" className="pb-2 text-sm text-danger">{imageError}</p> : null}
        {images.length ? <div className="flex gap-2 pb-2" aria-label="Attached images">
          {images.map((image, index) => <div key={image.id} className="relative">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={image.preview} alt={`Attachment ${index + 1}`} className="h-20 w-20 rounded-xl object-cover" />
            <button type="button" disabled={locked} aria-label={`Remove attachment ${index + 1}`} onClick={() => setImages((current) => current.filter((item) => item.id !== image.id))} className="absolute right-0 top-0 rounded-full bg-surface2 p-2"><X className="h-4 w-4" /></button>
          </div>)}
        </div> : null}
        <form
          className="composer-shell glass-float flex items-end gap-1 rounded-[26px] px-2 py-2 pl-5"
          onSubmit={(event) => {
            event.preventDefault();
            /* Send failures surface via the thread; the draft is always kept. */
            void submit().catch(() => {});
          }}
        >
          <input ref={picker} disabled={!hydrated || locked || uploading || offline || optedOut} type="file" accept="image/jpeg,image/png,image/gif" className="sr-only" tabIndex={-1} aria-label="Choose image" onChange={(event) => { const file = event.target.files?.[0]; if (file) void attach(file); }} />
          <button type="button" aria-label={uploading ? "Uploading image" : "Attach image"} disabled={!hydrated || offline || optedOut || locked || uploading || images.length >= 3} onClick={() => picker.current?.click()} className="ios-press flex h-11 w-11 shrink-0 items-center justify-center rounded-full disabled:opacity-40">
            {uploading ? <LoaderCircle className="h-5 w-5 animate-spin" /> : <Paperclip className="h-5 w-5" />}
          </button>
          <label className="sr-only" htmlFor="composer">
            Message
          </label>
          <textarea
            id="composer"
            ref={area}
            rows={1}
            value={value}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                event.preventDefault();
                /* Send failures surface via the thread; the draft is always kept. */
                void submit().catch(() => {});
              }
            }}
            placeholder={offline ? "Offline" : optedOut ? "Unavailable" : "Message"}
            disabled={offline || optedOut || locked}
            aria-label="Message"
            data-testid="composer"
            enterKeyHint="enter"
            className="max-h-[124px] min-h-[30px] flex-1 resize-none bg-transparent py-2 text-[17px] leading-[1.35] text-ink outline-none placeholder:text-faint disabled:opacity-60"
          />
          <button
            type="submit"
            disabled={blocked}
            aria-label="Send"
            className="ios-press flex h-11 w-11 shrink-0 items-center justify-center rounded-full"
          >
            <span
              className={`flex h-8 w-8 items-center justify-center rounded-full transition-colors duration-150 ${
                blocked ? "bg-surface2 text-faint" : "bg-brand text-white"
              }`}
            >
              {locked ? (
                <LoaderCircle className="h-[18px] w-[18px] animate-spin" strokeWidth={2.5} aria-hidden />
              ) : (
                <ArrowUp className="h-[18px] w-[18px]" strokeWidth={2.75} aria-hidden />
              )}
            </span>
          </button>
        </form>
      </div>
    </div>
  );
}
