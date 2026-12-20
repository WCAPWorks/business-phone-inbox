"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";

export type SelectOption = {
  value: string;
  label: string;
  description?: string;
};

/**
 * Custom accessible dropdown (combobox + floating listbox) with pixel-accurate
 * vertical centering, brand-matched active checkmark, smooth chevron rotation,
 * keyboard navigation, auto flip-up near viewport bottom, and clean Light/Dark
 * rendering across every browser (including Chromium/Electron webviews).
 */
export function SelectField({
  id,
  ariaLabel,
  title,
  value,
  options,
  onChange,
  disabled = false,
  variant = "field",
  className = "",
  menuAlign = "left",
}: {
  id?: string;
  ariaLabel?: string;
  title?: string;
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  variant?: "field" | "compact" | "ghost";
  className?: string;
  menuAlign?: "left" | "right";
}) {
  const [open, setOpen] = useState(false);
  const [flipUp, setFlipUp] = useState(false);
  const [activeIndex, setActiveIndex] = useState(() =>
    Math.max(0, options.findIndex((o) => o.value === value)),
  );
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const listId = useId();

  const selected = options.find((o) => o.value === value) ?? options[0];

  useEffect(() => {
    if (!open || !listRef.current) return;
    const list = listRef.current;
    const option = document.getElementById(`${listId}-opt-${activeIndex}`);
    if (!option) return;
    const listRect = list.getBoundingClientRect();
    const optionRect = option.getBoundingClientRect();
    if (optionRect.top < listRect.top) list.scrollTop -= listRect.top - optionRect.top;
    else if (optionRect.bottom > listRect.bottom) list.scrollTop += optionRect.bottom - listRect.bottom;
  }, [open, activeIndex, listId]);

  function toggleOpen() {
    if (disabled) return;
    if (!open && buttonRef.current) {
      const rect = buttonRef.current.getBoundingClientRect();
      const estimatedMenuHeight = Math.min(options.length * 40 + 12, 290);
      setFlipUp(window.innerHeight - rect.bottom < estimatedMenuHeight && rect.top > estimatedMenuHeight);
      setActiveIndex(Math.max(0, options.findIndex((o) => o.value === value)));
    }
    setOpen((prev) => !prev);
  }

  function selectOption(nextValue: string) {
    setOpen(false);
    if (nextValue !== value) onChange(nextValue);
    buttonRef.current?.focus();
  }

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: MouseEvent | TouchEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        buttonRef.current?.focus();
      }
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("touchstart", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("touchstart", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  function onTriggerKeyDown(event: React.KeyboardEvent<HTMLButtonElement>) {
    if (disabled) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        toggleOpen();
        return;
      }
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setActiveIndex((idx) => (idx + delta + options.length) % options.length);
    } else if (event.key === "Home" && open) {
      event.preventDefault();
      setActiveIndex(0);
    } else if (event.key === "End" && open) {
      event.preventDefault();
      setActiveIndex(Math.max(0, options.length - 1));
    } else if ((event.key === "Enter" || event.key === " ") && open) {
      event.preventDefault();
      const target = options[activeIndex];
      if (target) selectOption(target.value);
    }
  }

  const triggerClass =
    variant === "ghost"
      ? "inline-flex h-[32px] max-w-[220px] items-center gap-1.5 rounded-[10px] px-2 -ml-2 text-[13.5px] font-semibold leading-none text-ink transition-colors duration-100 hover:bg-[var(--row-hover)] active:bg-[var(--row-pressed)] focus-visible:outline-2 focus-visible:outline-brand disabled:opacity-50"
      : variant === "compact"
        ? "inline-flex h-[36px] min-w-[104px] items-center justify-between gap-2 rounded-[10px] border border-hairline bg-surface2/75 px-3 text-[13.5px] font-medium leading-none text-ink transition-colors duration-100 hover:bg-surface2 focus-visible:outline-2 focus-visible:outline-brand disabled:opacity-50"
        : "flex h-[46px] w-full items-center justify-between gap-2 rounded-[14px] border border-hairline bg-surface2/75 px-3.5 text-[15px] font-medium leading-none text-ink transition-colors duration-100 hover:bg-surface2 focus-visible:outline-2 focus-visible:outline-brand disabled:opacity-50";

  const rootWidth = variant === "field" ? "w-full" : "inline-block";

  return (
    <div ref={rootRef} className={`relative ${rootWidth} ${className}`}>
      <button
        ref={buttonRef}
        id={id}
        type="button"
        role="combobox"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? `${listId}-opt-${activeIndex}` : undefined}
        title={title}
        disabled={disabled}
        onClick={toggleOpen}
        onKeyDown={onTriggerKeyDown}
        className={triggerClass}
      >
        <span className="truncate">{selected?.label ?? ""}</span>
        <ChevronDown
          aria-hidden
          className={`h-4 w-4 shrink-0 text-muted transition-transform duration-150 ${open ? "rotate-180" : ""}`}
        />
      </button>

      {open ? (
        <ul
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label={ariaLabel}
          className={`absolute z-50 max-h-[280px] min-w-[max(100%,180px)] overflow-y-auto rounded-[14px] border border-hairline bg-surface p-1 text-left ${
            flipUp ? "bottom-[calc(100%+6px)]" : "top-[calc(100%+6px)]"
          } ${menuAlign === "right" ? "right-0" : "left-0"}`}
          style={{ boxShadow: "var(--float-shadow)" }}
        >
          {options.map((opt, idx) => {
            const isSelected = opt.value === value;
            const isActive = idx === activeIndex;
            return (
              <li
                key={opt.value}
                id={`${listId}-opt-${idx}`}
                role="option"
                aria-selected={isSelected}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => selectOption(opt.value)}
                className={`flex min-h-[38px] cursor-pointer items-center justify-between gap-3 rounded-[10px] px-2.5 py-2 text-[14px] leading-snug transition-colors duration-100 ${
                  isSelected
                    ? "bg-brand-soft font-semibold text-brand"
                    : isActive
                      ? "bg-[var(--row-hover)] text-ink"
                      : "text-ink hover:bg-[var(--row-hover)]"
                }`}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{opt.label}</span>
                  {opt.description ? (
                    <span className="mt-0.5 block text-[12px] font-normal text-muted">
                      {opt.description}
                    </span>
                  ) : null}
                </span>
                {isSelected ? <Check aria-hidden className="h-4 w-4 shrink-0 text-brand" strokeWidth={2.5} /> : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
