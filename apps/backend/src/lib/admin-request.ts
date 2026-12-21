import type { MedusaRequest } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

export interface AdminSql {
  raw: (sql: string, params?: unknown[]) => Promise<{ rows?: Array<Record<string, unknown>> }>
}

/** Database connection for admin read models that aggregate in SQL. */
export function adminSql(req: Pick<MedusaRequest, "scope">): AdminSql {
  return req.scope.resolve(ContainerRegistrationKeys.PG_CONNECTION) as unknown as AdminSql
}

export async function sqlRows<T>(db: AdminSql, sql: string, params: unknown[] = []): Promise<T[]> {
  const res = await db.raw(sql, params)
  return (res.rows || []) as T[]
}

export function queryText(value: unknown, maxLength = 120): string {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : ""
}

export function queryPage(
  query: Record<string, unknown> | undefined,
  defaults: { limit: number; max: number }
): { page: number; limit: number; offset: number } {
  const rawPage = Number(query?.page ?? 1)
  const rawLimit = Number(query?.limit ?? defaults.limit)
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.min(100_000, Math.floor(rawPage)) : 1
  const limit =
    Number.isFinite(rawLimit) && rawLimit >= 1
      ? Math.min(defaults.max, Math.floor(rawLimit))
      : defaults.limit
  return { page, limit, offset: (page - 1) * limit }
}

/** Escapes LIKE wildcards so a search for "50%" means the text, not a pattern. */
export function likePattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
}

export async function adminActor(
  req: MedusaRequest,
  db: AdminSql
): Promise<{ id: string; name: string }> {
  const id = (req as { auth_context?: { actor_id?: string } }).auth_context?.actor_id || "admin"
  const [user] = await sqlRows<{ first_name: string | null; last_name: string | null; email: string }>(
    db,
    `select "first_name", "last_name", "email" from "user" where "id" = ? and "deleted_at" is null`,
    [id]
  )
  const name = [user?.first_name, user?.last_name].filter(Boolean).join(" ").trim()
  return { id, name: name || user?.email || id }
}
