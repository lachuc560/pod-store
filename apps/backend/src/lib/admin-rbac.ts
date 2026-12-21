import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { adminSql, sqlRows } from "./admin-request"

export const ADMIN_ROLES = ["owner", "ops", "support", "catalog"] as const
export type AdminRole = (typeof ADMIN_ROLES)[number]

/**
 * Resolves the caller's POD Admin role from `user.metadata.pod_role`.
 * Existing bootstrap admin users without `pod_role` default to `"owner"`, while any
 * unrecognized non-empty value fails closed (`null`).
 */
export async function resolveAdminRole(req: MedusaRequest): Promise<AdminRole | null> {
  const actorId = (req as { auth_context?: { actor_id?: string } }).auth_context?.actor_id
  if (!actorId) return null

  const db = adminSql(req)
  const rows = await sqlRows<{ metadata: Record<string, unknown> | null }>(
    db,
    `select "metadata" from "user" where "id" = ? and "deleted_at" is null limit 1`,
    [actorId]
  )
  if (rows.length === 0) return null

  const rawRole = rows[0]?.metadata?.pod_role
  if (rawRole === undefined || rawRole === null || rawRole === "") {
    return "owner"
  }
  if (typeof rawRole === "string") {
    const normalized = rawRole.trim().toLowerCase()
    if ((ADMIN_ROLES as readonly string[]).includes(normalized)) {
      return normalized as AdminRole
    }
  }
  return null
}

/**
 * Enforces that the authenticated admin user holds one of `allowed` roles.
 */
export function requireAdminRoles(allowed: readonly AdminRole[]) {
  return async function adminRoleMiddleware(
    req: MedusaRequest,
    res: MedusaResponse,
    next: MedusaNextFunction
  ) {
    const role = await resolveAdminRole(req)
    if (!role || !allowed.includes(role)) {
      res.status(403).json({ error: "Insufficient admin permissions." })
      return
    }
    next()
  }
}
