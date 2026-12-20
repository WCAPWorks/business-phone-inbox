/**
 * Subtle, layout-matched route skeleton shown only if a server navigation takes
 * longer than a brief moment (delayed opacity fade-in prevents skeleton flashes
 * on fast local/warm transitions).
 */
export default function WorkspaceLoading() {
  return (
    <div
      role="status"
      aria-label="Loading"
      className="screen-narrow flex h-[100dvh] flex-col gap-3 px-4 pt-[calc(var(--sat)+20px)] opacity-0"
      style={{ animation: "fade-in 180ms ease 140ms forwards" }}
    >
      <div className="h-9 w-40 rounded-xl bg-surface2 skeleton" />
      <div className="h-11 w-full rounded-[14px] bg-surface2 skeleton" />
      <div className="mt-2 space-y-2">
        <div className="h-[72px] w-full rounded-[18px] bg-surface skeleton" />
        <div className="h-[72px] w-full rounded-[18px] bg-surface skeleton" />
        <div className="h-[72px] w-full rounded-[18px] bg-surface skeleton" />
        <div className="h-[72px] w-full rounded-[18px] bg-surface skeleton" />
      </div>
    </div>
  );
}
