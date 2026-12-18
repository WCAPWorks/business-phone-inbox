import { BusinessError } from "@/lib/business/access";
import type { BusinessAccess } from "@/lib/business/access";

/**
 * Explicit role → permission matrix. Enforced server-side through
 * requirePermission(); hiding buttons in the UI is never sufficient.
 *
 * Roles: owner > admin > manager > member.
 * Legacy private roles map forward: "sales" → manager, anything else → member.
 */
export type BusinessPermission =
  | "view_conversations"
  | "send_messages"
  | "schedule_messages"
  | "manage_contacts"
  | "manage_campaigns"
  | "approve_campaigns"
  | "make_calls"
  | "receive_calls"
  | "view_usage"
  | "export_data"
  | "manage_team"
  | "manage_workspace"
  | "configure_telecom";

export type NormalizedRole = "owner" | "admin" | "manager" | "member";

export function normalizeRole(role: string | null | undefined): NormalizedRole {
  switch ((role ?? "").trim().toLowerCase()) {
    case "owner":
      return "owner";
    case "admin":
      return "admin";
    case "manager":
    case "sales":
      return "manager";
    default:
      return "member";
  }
}

/** Roles an administrator may assign through the team UI. */
export const ASSIGNABLE_ROLES = ["admin", "manager", "member"] as const;
export type AssignableRole = (typeof ASSIGNABLE_ROLES)[number];

const OWNER_PERMISSIONS: BusinessPermission[] = [
  "view_conversations",
  "send_messages",
  "schedule_messages",
  "manage_contacts",
  "manage_campaigns",
  "approve_campaigns",
  "make_calls",
  "receive_calls",
  "view_usage",
  "export_data",
  "manage_team",
  "manage_workspace",
  "configure_telecom",
];

const ROLE_PERMISSIONS: Record<NormalizedRole, BusinessPermission[]> = {
  owner: OWNER_PERMISSIONS,
  admin: OWNER_PERMISSIONS,
  manager: [
    "view_conversations",
    "send_messages",
    "schedule_messages",
    "manage_contacts",
    "manage_campaigns",
    "approve_campaigns",
    "make_calls",
    "receive_calls",
    "view_usage",
  ],
  member: [
    "view_conversations",
    "send_messages",
    "schedule_messages",
    "make_calls",
    "receive_calls",
  ],
};

export function roleHasPermission(role: string | null | undefined, permission: BusinessPermission): boolean {
  return ROLE_PERMISSIONS[normalizeRole(role)].includes(permission);
}

export function requirePermission(access: BusinessAccess, permission: BusinessPermission) {
  if (!roleHasPermission(access.membership.role, permission)) {
    throw new BusinessError(403, "FORBIDDEN_ROLE", "Your role does not allow this action.");
  }
}
