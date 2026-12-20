"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { WorkspacePortal } from "@/components/ui/portal";

const EXIT_MS = 200;
const DISMISS_DISTANCE_PX = 96;

export function BottomSheet({
  open,
  onClose,
  label,
  children,
}: {
  open: boolean;
  onClose: () => void;
  label: string;
  children: ReactNode;
}) {
  const [prevOpen, setPrevOpen] = useState(open);
  const [render, setRender] = useState(open);
  const [dragY, setDragY] = useState(0);
  const [dragging, setDragging] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const touchStartYRef = useRef<number | null>(null);

  // Sync render/drag state cleanly when re-opening (avoids cascading effect renders and fixes second-close bug).
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setRender(true);
      setDragY(0);
      setDragging(false);
    }
  }

  useEffect(() => {
    if (open) return;
    const timer = window.setTimeout(() => setRender(false), EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [open]);

  const visible = open || render;

  useEffect(() => {
    if (!visible) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
        return;
      }
      if (event.key !== "Tab" || !panel.current) return;
      const focusables = Array.from(
        panel.current.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => el.offsetParent !== null || el === document.activeElement);
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previous;
      previouslyFocused?.focus?.({ preventScroll: true });
    };
  }, [visible, onClose]);

  useEffect(() => {
    if (!visible) return;
    const timer = window.setTimeout(() => {
      const target = panel.current?.querySelector<HTMLElement>("[data-autofocus]") ?? panel.current;
      target?.focus({ preventScroll: true });
    }, 60);
    return () => window.clearTimeout(timer);
  }, [visible]);

  if (!visible) return null;

  return (
    <WorkspacePortal>
      <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-6" role="dialog" aria-modal="true" aria-label={label}>
        <button
          type="button"
          aria-label="Close"
          tabIndex={-1}
          onClick={onClose}
          className={`absolute inset-0 bg-black/45 ${open ? "fade-enter" : "fade-exit"}`}
        />
        <div
          ref={panel}
          tabIndex={-1}
          className={`relative flex max-h-[92dvh] w-full max-w-[560px] flex-col rounded-t-[28px] bg-app outline-none sm:rounded-[28px] ${
            open ? "sheet-enter" : "sheet-exit"
          }`}
          style={{
            paddingBottom: "max(20px, var(--sab))",
            boxShadow: "var(--float-shadow)",
            transform: dragY > 0 ? `translate3d(0, ${dragY}px, 0)` : undefined,
            transition: dragging ? "none" : dragY > 0 ? "transform 180ms var(--ease-ios)" : undefined,
          }}
        >
          <div
            className="flex shrink-0 cursor-grab justify-center pb-1 pt-3 touch-none sm:cursor-default"
            aria-hidden
            onTouchStart={(event) => {
              touchStartYRef.current = event.touches[0]?.clientY ?? null;
              setDragging(true);
            }}
            onTouchMove={(event) => {
              const start = touchStartYRef.current;
              const current = event.touches[0]?.clientY ?? null;
              if (start === null || current === null) return;
              const delta = Math.max(0, current - start);
              setDragY(delta);
            }}
            onTouchEnd={() => {
              const shouldClose = dragY > DISMISS_DISTANCE_PX;
              touchStartYRef.current = null;
              setDragging(false);
              if (shouldClose) {
                setDragY(0);
                onClose();
              } else {
                setDragY(0);
              }
            }}
          >
            <span className="h-[5px] w-10 rounded-full bg-hairline" />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-2 pt-1">{children}</div>
        </div>
      </div>
    </WorkspacePortal>
  );
}
