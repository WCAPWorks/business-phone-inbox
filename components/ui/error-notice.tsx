"use client";

import { AlertCircle, AlertTriangle, RotateCcw } from "lucide-react";
import { toPlainEnglishError, type ErrorInput } from "@/lib/errors/plain-english";

/**
 * Accessible, plain-English error/warning box. Leads with what happened and
 * how to fix it in everyday language; technical error codes stay collapsed
 * inside a native <details> disclosure so developers can still inspect them.
 */
export function ErrorNotice({
  error,
  tone = "error",
  onRetry,
  retryLabel = "Try again",
  className = "",
}: {
  error: ErrorInput | string;
  tone?: "error" | "warning";
  onRetry?: () => void;
  retryLabel?: string;
  className?: string;
}) {
  const info = typeof error === "string"
    ? toPlainEnglishError({ message: error })
    : toPlainEnglishError(error);
  const isWarning = tone === "warning";

  return (
    <div
      role={isWarning ? "status" : "alert"}
      className={`rounded-[16px] border p-3.5 text-left ${
        isWarning
          ? "border-amber-500/25 bg-amber-500/10 text-ink"
          : "border-danger/25 bg-danger/8 text-ink"
      } ${className}`}
    >
      <div className="flex items-start gap-2.5">
        {isWarning ? (
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
        ) : (
          <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-danger" aria-hidden />
        )}
        <div className="min-w-0 flex-1">
          <p className="text-[14.5px] font-semibold leading-snug text-ink">{info.title}</p>
          <p className="mt-1 text-[13.5px] leading-relaxed text-muted">{info.explanation}</p>
          <p className="mt-1 text-[13.5px] leading-relaxed text-ink/90">{info.action}</p>
          {onRetry ? (
            <button
              type="button"
              onClick={onRetry}
              className="ios-press mt-2.5 inline-flex min-h-[36px] items-center gap-1.5 rounded-full bg-surface px-3.5 text-[13px] font-semibold text-ink ring-1 ring-hairline"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden />
              {retryLabel}
            </button>
          ) : null}
          {info.technicalDetail ? (
            <details className="mt-2.5 text-[12px] text-muted">
              <summary className="cursor-pointer select-none font-medium text-muted hover:text-ink">
                Technical details
              </summary>
              <p className="mt-1 font-mono text-[11.5px] leading-snug text-faint">{info.technicalDetail}</p>
            </details>
          ) : null}
        </div>
      </div>
    </div>
  );
}
