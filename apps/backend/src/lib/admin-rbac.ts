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
 * A user without a role is `"owner"` only when it is the first admin account (created by
 * `seed:admin`). Anyone invited later has no access until the owner gives them a role, and an
 * unrecognized value fails closed (`null`).
 */
export async function resolveAdminRole(req: MedusaRequest): Promise<AdminRole | null> {
  const actorId = (req as { auth_context?: { actor_id?: string } }).auth_context?.actor_id
  if (!actorId) return null

  const db = adminSql(req)
  const rows = await sqlRows<{ metadata: Record<string, unknown> | null; is_first: boolean }>(
    db,
    `select u."metadata",
            u."id" = (select f."id" from "user" f order by f."created_at" asc, f."id" asc limit 1) as is_first
       from "user" u where u."id" = ? and u."deleted_at" is null limit 1`,
    [actorId]
  )
  if (rows.length === 0) return null

  const rawRole = rows[0]?.metadata?.pod_role
  if (rawRole === undefined || rawRole === null || rawRole === "") {
    return rows[0].is_first === true ? "owner" : null
  }
  if (typeof rawRole === "string") {
    const normalized = rawRole.trim().toLowerCase()
    if ((ADMIN_ROLES as readonly string[]).includes(normalized)) {
      return normalized as AdminRole
    }
  }
  return null
}

const READ = ["GET", "HEAD"]

interface AdminPolicyRule {
  path: RegExp
  /** Omitted: every method. */
  methods?: readonly string[]
  roles: readonly AdminRole[] | "public"
}

/**
 * Who may call what under `/admin`. The first matching rule decides. A route that no rule names,
 * including every built-in Medusa route added later, is for the owner only.
 */
const ADMIN_POLICY: readonly AdminPolicyRule[] = [
  // Medusa serves these without a signed-in user.
  { path: /^\/admin\/(invites\/accept|feature-flags)$/, roles: "public" },
  // The admin screens load these for every signed-in user. Reading only: `users/me` also holds the role.
  {
    path: /^\/admin\/(users\/me|stores|regions|currencies|sales-channels|locales|plugins|notifications|property-labels|views|layouts|search)(\/|$)/,
    methods: READ,
    roles: ADMIN_ROLES,
  },
  { path: /^\/admin\/dashboard$/, methods: READ, roles: ["owner", "ops"] },

  { path: /^\/admin\/pod\/catalog(\/|$)/, roles: ["owner", "catalog"] },
  { path: /^\/admin\/pod\/uploads(\/|$)/, methods: READ, roles: ["owner", "ops", "support"] },
  { path: /^\/admin\/fulfil(\/|$)/, methods: READ, roles: ["owner", "ops", "support"] },
  { path: /^\/admin\/fulfil(\/|$)/, roles: ["owner", "ops"] },
  { path: /^\/admin\/problems(\/|$)/, methods: READ, roles: ["owner", "ops", "support"] },
  { path: /^\/admin\/problems(\/|$)/, roles: ["owner", "ops"] },
  { path: /^\/admin\/(support|reviews)(\/|$)/, roles: ["owner", "ops", "support"] },

  {
    path: /^\/admin\/(orders|customers|returns|exchanges|claims|order-changes|payments|refund-reasons|return-reasons|shipping-options)(\/|$)/,
    methods: READ,
    roles: ["owner", "ops", "support"],
  },
  // Canceling, capturing and refunding.
  { path: /^\/admin\/(orders|payments)(\/|$)/, roles: ["owner", "ops"] },

  {
    path: /^\/admin\/(products|product-[a-z]+|collections)(\/|$)/,
    methods: READ,
    roles: ADMIN_ROLES,
  },
  { path: /^\/admin\/(products|product-[a-z]+|collections|uploads)(\/|$)/, roles: ["owner", "catalog"] },
]

export function adminRolesFor(method: string, path: string): readonly AdminRole[] | "public" {
  // Express matches routes without regard to case or a trailing slash, so the policy must too.
  const clean = path.split("?")[0].toLowerCase().replace(/\/+$/, "")
  const verb = method.toUpperCase()
  const rule = ADMIN_POLICY.find(
    (r) => r.path.test(clean) && (!r.methods || r.methods.includes(verb))
  )
  return rule ? rule.roles : ["owner"]
}

/** Applies ADMIN_POLICY to every `/admin` request. */
export async function enforceAdminRolePolicy(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const allowed = adminRolesFor(req.method, req.originalUrl || req.path)
  if (allowed === "public" || req.method === "OPTIONS") {
    next()
    return
  }
  const role = await resolveAdminRole(req)
  if (!role || !allowed.includes(role)) {
    res.status(403).json({
      type: "not_allowed",
      message: "Your admin role does not allow this.",
      error: "Insufficient admin permissions.",
    })
    return
  }
  next()
}
