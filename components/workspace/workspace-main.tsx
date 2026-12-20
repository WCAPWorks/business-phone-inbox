/**
 * Workspace content frame: desktop rail offset matches WorkspaceRail's 96px width.
 * Keeps the route tree mounted stably across navigation without forcing a full
 * unmount/remount or replaying entrance animations on every conversation click.
 */
export function WorkspaceMain({ children }: { children: React.ReactNode }) {
  return <div className="workspace-main lg:pl-[96px]">{children}</div>;
}
