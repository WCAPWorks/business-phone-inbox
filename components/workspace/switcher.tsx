"use client";

import { useRouter } from "next/navigation";
import { workspacePath } from "@/lib/business/paths";
import { clearWorkspaceCache } from "@/lib/client/workspace-cache";
import { SelectField } from "@/components/ui/select-field";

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
    <SelectField
      ariaLabel="Business"
      variant="ghost"
      value={current.slug}
      options={memberships.map((item) => ({ value: item.slug, label: item.name }))}
      onChange={(slug) => {
        if (slug && slug !== current.slug) {
          clearWorkspaceCache();
          router.push(workspacePath(slug, "/inbox"));
        }
      }}
    />
  );
}
