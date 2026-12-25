/**
 * Centralized Role-Based Access Control (RBAC) definitions for CSwithBS.
 * Matches `models/User.ts` enum strictly — legacy "EDITOR" is intentionally excluded.
 */

export const ALL_ROLES = [
  "USER",
  "PREMIUM",
  "WRITER",
  "ADMIN",
  "SUPER_ADMIN",
] as const;

export type AppRole = (typeof ALL_ROLES)[number];

export interface AuthUserLike {
  id?: string | null;
  roles?: unknown;
  role?: unknown;
  isPremium?: boolean | null;
}

export function normalizeRoles(user?: AuthUserLike | null): string[] {
  if (!user) return [];
  const raw: unknown[] = [];
  if (Array.isArray(user.roles)) {
    raw.push(...user.roles);
  } else if (typeof user.roles === "string" && user.roles.trim()) {
    raw.push(user.roles);
  }
  if (typeof user.role === "string" && user.role.trim()) {
    raw.push(user.role);
  }
  return Array.from(
    new Set(
      raw
        .map((r) => String(r).trim().toUpperCase())
        .filter((r) => r.length > 0),
    ),
  );
}

export function isValidAppRole(role: string): role is AppRole {
  return (ALL_ROLES as readonly string[]).includes(role.toUpperCase());
}

export function hasRole(user: AuthUserLike | null | undefined, role: AppRole): boolean {
  return normalizeRoles(user).includes(role);
}

export function hasAnyRole(
  user: AuthUserLike | null | undefined,
  allowed: readonly AppRole[],
): boolean {
  const roles = normalizeRoles(user);
  return allowed.some((r) => roles.includes(r));
}

export function isSuperAdmin(user?: AuthUserLike | null): boolean {
  return hasRole(user, "SUPER_ADMIN");
}

export function isAdmin(user?: AuthUserLike | null): boolean {
  return hasAnyRole(user, ["ADMIN", "SUPER_ADMIN"]);
}

export function isStaff(user?: AuthUserLike | null): boolean {
  return hasAnyRole(user, ["WRITER", "ADMIN", "SUPER_ADMIN"]);
}

/**
 * Checks whether `actor` may assign `requestedRoles` to `target`.
 * - Only SUPER_ADMIN can assign/revoke ADMIN or SUPER_ADMIN or modify peer/superior ADMIN/SUPER_ADMIN accounts.
 * - ADMIN can assign/revoke USER and WRITER on non-admin accounts, never on self.
 */
export function canModifyUserAccess(params: {
  actor?: AuthUserLike | null;
  target?: AuthUserLike | null;
  requestedRoles?: string[];
  changingAccessFlags?: boolean;
}): { ok: true } | { ok: false; error: string } {
  const { actor, target, requestedRoles, changingAccessFlags } = params;
  if (!isAdmin(actor)) {
    return { ok: false, error: "Unauthorized: Admins only." };
  }

  if (isSuperAdmin(actor)) {
    return { ok: true };
  }

  const isSelf =
    Boolean(actor?.id) &&
    Boolean(target?.id) &&
    String(actor?.id) === String(target?.id);
  const targetRoles = normalizeRoles(target);
  const targetIsPrivileged =
    targetRoles.includes("ADMIN") || targetRoles.includes("SUPER_ADMIN");

  if (targetIsPrivileged && !isSelf) {
    return {
      ok: false,
      error: "Unauthorized: Cannot modify a superior or peer admin.",
    };
  }

  if (
    Array.isArray(requestedRoles) &&
    requestedRoles.some((r) => {
      const upper = String(r).toUpperCase();
      return upper === "ADMIN" || upper === "SUPER_ADMIN";
    })
  ) {
    return {
      ok: false,
      error: "Unauthorized: Admins cannot grant Admin or Super Admin roles.",
    };
  }

  if (isSelf && (requestedRoles !== undefined || changingAccessFlags)) {
    return {
      ok: false,
      error: "Unauthorized: Cannot modify your own roles or access level.",
    };
  }

  return { ok: true };
}
