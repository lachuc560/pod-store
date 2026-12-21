import { createRequire } from "node:module"
import type { AdminSql } from "../admin-request"

/** Knex-like `raw` over a real Postgres pool, for specs that check SQL against the dev database. */
export function openTestDb(): { db: AdminSql; close: () => Promise<void> } {
  const req = createRequire(__filename)
  const pgMod = req(req.resolve("pg", { paths: [req.resolve("@medusajs/framework")] })) as {
    Pool: new (opts: { connectionString: string; max?: number }) => {
      query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>
      end(): Promise<void>
    }
  }
  const pool = new pgMod.Pool({
    connectionString:
      process.env.DATABASE_URL || "postgres://podstore:podstore_dev@127.0.0.1:55433/podstore",
    max: 6,
  })
  return {
    db: {
      async raw(sql, params = []) {
        let i = 0
        return { rows: (await pool.query(sql.replace(/\?/g, () => `$${++i}`), params)).rows }
      },
    },
    close: () => pool.end(),
  }
}
