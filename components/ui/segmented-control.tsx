"use client";

export type SegmentOption<T extends string> = {
  value: T;
  label: string;
  count?: number;
};

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: Array<SegmentOption<T>>;
  value: T;
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-full bg-surface2 p-1">
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(option.value)}
            className={`ios-press flex h-9 items-center gap-1.5 rounded-full px-4 text-[14px] font-medium ${
              selected ? "bg-surface text-ink shadow-[0_1px_3px_rgb(0_0_0/0.14)]" : "text-muted"
            }`}
          >
            {option.label}
            {typeof option.count === "number" && option.count > 0 ? (
              <span
                className={`flex min-h-[20px] min-w-[20px] items-center justify-center rounded-full px-1 text-[12px] font-semibold ${
                  selected ? "bg-brand text-white" : "bg-brand-soft text-brand"
                }`}
              >
                {option.count > 99 ? "99+" : option.count}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
