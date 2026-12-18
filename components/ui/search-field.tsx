"use client";

import { useRef, useState } from "react";
import { Search, X } from "lucide-react";

export function SearchField({
  value,
  onChange,
  placeholder = "Search",
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}) {
  const [focused, setFocused] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const active = focused || value.length > 0;

  return (
    <div className="flex items-center gap-2">
      <label
        className={`relative flex h-11 flex-1 items-center rounded-2xl bg-surface2 transition-[box-shadow,background-color] duration-150 ${
          focused ? "bg-surface shadow-[0_0_0_2px_var(--brand)]" : ""
        }`}
      >
        <Search className="pointer-events-none ml-3 h-[18px] w-[18px] shrink-0 text-faint" aria-hidden />
        <span className="sr-only">Search conversations</span>
        <input
          ref={input}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          placeholder={placeholder}
          enterKeyHint="search"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          className="h-full w-full bg-transparent px-2 text-[17px] text-ink outline-none placeholder:text-faint"
        />
        {value ? (
          <button
            type="button"
            aria-label="Clear search"
            className="ios-press mr-1.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-faint"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              onChange("");
              input.current?.focus();
            }}
          >
            <X className="h-4 w-4" strokeWidth={2.5} aria-hidden />
          </button>
        ) : null}
      </label>
      {active ? (
        <button
          type="button"
          className="ios-press h-11 shrink-0 px-1 text-[17px] text-brand"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            onChange("");
            setFocused(false);
            input.current?.blur();
          }}
        >
          Cancel
        </button>
      ) : null}
    </div>
  );
}
