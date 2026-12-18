"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { WorkspacePortal } from "@/components/ui/portal";
import { Check } from "lucide-react";

export function useToastMessage(timeoutMs = 2200) {
  const [message, setMessage] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);

  const show = useCallback(
    (text: string) => {
      window.clearTimeout(timer.current);
      setMessage(text);
      timer.current = window.setTimeout(() => setMessage(null), timeoutMs);
    },
    [timeoutMs],
  );

  useEffect(() => () => window.clearTimeout(timer.current), []);

  return { message, show };
}

export function ToastPill({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <WorkspacePortal>
    <div className="pointer-events-none fixed inset-x-0 bottom-32 z-[60] flex justify-center px-6" aria-live="polite">
      <p className="toast-enter glass-float flex max-h-12 items-center gap-1.5 rounded-full px-4 py-2.5 text-[15px] font-medium text-ink">
        <Check className="h-4 w-4 text-success" strokeWidth={2.5} aria-hidden />
        {message}
      </p>
    </div>
    </WorkspacePortal>
  );
}
