"use client";

import { useRouter } from "next/navigation";
import { workspacePath } from "@/lib/business/paths";
import { clearWorkspaceCache } from "@/lib/client/workspace-cache";

export function WorkspaceSwitcher({
  current,
  memberships,
}: {
  current: { slug: string; name: string };
  memberships: Array<{ slug: string; name: string }>;
}) {
  const router = useRouter();
  if (memberships.length <= 1) {
    return <p className="text-[13px] font-semibold text-muted">{current.name}</p>;
  }
  return (
    <label className="inline-flex items-center">
      <span className="sr-only">Business</span>
      <select
        aria-label="Business"
        value={current.slug}
        onChange={(event) => {
          const slug = event.target.value;
          if (slug && slug !== current.slug) {
            clearWorkspaceCache();
            router.push(workspacePath(slug, "/inbox"));
          }
        }}
        className="obp-select max-w-[220px] bg-transparent text-[13px] font-semibold text-ink"
      >
        {memberships.map((item) => (
          <option key={item.slug} value={item.slug}>
            {item.name}
          </option>
        ))}
      </select>
    </label>
  );
}
