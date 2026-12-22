import { execFile } from "node:child_process"
import { createRequire } from "node:module"
import { resolve } from "node:path"
import { promisify } from "node:util"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

const run = promisify(execFile)
const SCRIPT = resolve(__dirname, "../../../../../scripts/check-problems-alert.mjs")
const DB_URL =
  process.env.DATABASE_URL || "postgres://podstore:podstore_dev@127.0.0.1:55433/podstore"
const SCHEMA = `alert_check_${process.pid}`
const TABLES = [
  "order",
  "order_payment_collection",
  "payment",
  "capture",
  "refund",
  "post_order_task",
  "fulfil_email_outbox",
  "fulfil_order_state",
  "fulfil_request",
]

interface PgClient {
  connect(): Promise<void>
  end(): Promise<void>
  query(sql: string): Promise<unknown>
}

/** The script opens its own connection, so it gets empty copies of the real tables to read. */
describe("check-problems-alert.mjs (development Postgres, own schema)", () => {
  let client: PgClient

  beforeAll(async () => {
    const req = createRequire(__filename)
    const pg = req(req.resolve("pg", { paths: [req.resolve("@medusajs/framework")] })) as {
      Client: new (o: { connectionString: string }) => PgClient
    }
    client = new pg.Client({ connectionString: DB_URL })
    await client.connect()
    await client.query(`create schema "${SCHEMA}"`)
    for (const t of TABLES) {
      await client.query(
        `create table "${SCHEMA}"."${t}" (like public."${t}" including defaults including generated)`
      )
    }
    await client.query(`set search_path to "${SCHEMA}"`)
  })
  afterAll(async () => {
    await client.query(`drop schema if exists "${SCHEMA}" cascade`)
    await client.end()
  })
  beforeEach(async () => {
    await client.query(`truncate ${TABLES.map((t) => `"${t}"`).join(", ")}`)
  })

  async function counts(): Promise<Record<string, number>> {
    const url = new URL(DB_URL)
    url.searchParams.set("options", `-c search_path=${SCHEMA}`)
    const { stdout } = await run(process.execPath, [SCRIPT, "--dry-run"], {
      env: { ...process.env, DATABASE_URL: url.toString() },
    })
    return JSON.parse(stdout.trim().split("\n").pop()!).counts
  }

  it("a failed refund does not hide a canceled order whose money was never returned", async () => {
    await client.query(`
      insert into "order" (id, currency_code, status, version, canceled_at) values ('o1', 'usd', 'canceled', 1, now());
      insert into "order_payment_collection" (id, order_id, payment_collection_id) values ('l1', 'o1', 'pc1');
      insert into "payment" (id, amount, raw_amount, currency_code, provider_id, payment_collection_id, payment_session_id, captured_at)
        values ('p1', 21.14, '{"value":"21.14"}', 'usd', 'pp', 'pc1', 'ps1', now());
      insert into "capture" (id, amount, raw_amount, payment_id) values ('c1', 21.14, '{"value":"21.14"}', 'p1');
      insert into "refund" (id, amount, raw_amount, payment_id, status) values
        ('r1', 21.14, '{"value":"21.14"}', 'p1', 'failed'), ('r2', 20, '{"value":"20"}', 'p1', 'failed');
    `)
    expect((await counts()).unrefunded_canceled_orders).toBe(1)

    await client.query(
      `insert into "refund" (id, amount, raw_amount, payment_id, status) values ('r3', 5, '{"value":"5"}', 'p1', 'succeeded')`
    )
    expect((await counts()).unrefunded_canceled_orders).toBe(1)

    await client.query(
      `insert into "refund" (id, amount, raw_amount, payment_id, status) values ('r4', 16.14, '{"value":"16.14"}', 'p1', 'pending')`
    )
    expect((await counts()).unrefunded_canceled_orders).toBe(0)

    // A refund still pending after 15 minutes did not go through.
    await client.query(`update "refund" set updated_at = now() - interval '16 minutes' where id = 'r4'`)
    expect((await counts()).unrefunded_canceled_orders).toBe(1)
  }, 30_000)

  it("counts a silent supplier request even when its submit time was never stored", async () => {
    await client.query(`
      insert into "fulfil_request" (id, order_id, supplier_code, adapter_key, effective_adapter_key, ship_from_country, idempotency_key, status, is_dry_run, created_at)
      values ('q1', 'o1', 'm', 'm', 'm', 'US', 'i1', 'submitted', false, now() - interval '5 days'),
             ('q2', 'o2', 'm', 'm', 'm', 'US', 'i2', 'submitted', false, now() - interval '3 days')`)
    expect((await counts()).orders_stalled_at_supplier).toBe(1)
  }, 30_000)
})
