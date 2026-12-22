import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { createRequire } from "node:module"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import eraseCustomer from "../../scripts/erase-customer"
import {
  eraseCustomerData,
  findOpenOrders,
  listPrintFileKeys,
  listReviewedProducts,
  normaliseErasureEmail,
} from "../customer-erasure"
import type { KnexQueryLike } from "../upload-attachments"

const EMAIL = "erase-me@example.com"
const OTHER = "keep-me@example.com"

interface PgClient {
  connect(): Promise<void>
  end(): Promise<void>
  query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>
}

describe("customer data erasure (development Postgres, rolled back)", () => {
  let client: PgClient
  const db: KnexQueryLike = {
    async raw(sql, params = []) {
      let i = 0
      return client.query(sql.replace(/\?/g, () => `$${++i}`), params as unknown[])
    },
  }
  const one = async (sql: string) => (await client.query(sql)).rows[0]

  beforeAll(async () => {
    const req = createRequire(__filename)
    const pg = req(req.resolve("pg", { paths: [req.resolve("@medusajs/framework")] })) as {
      Client: new (o: { connectionString: string }) => PgClient
    }
    client = new pg.Client({
      connectionString:
        process.env.DATABASE_URL || "postgres://podstore:podstore_dev@127.0.0.1:55433/podstore",
    })
    await client.connect()
  })
  afterAll(() => client.end())
  beforeEach(async () => {
    await client.query("begin")
    // Same data for two shoppers, so every step is also checked for touching the wrong person.
    for (const [k, email] of [["a", EMAIL.toUpperCase()], ["b", OTHER]]) {
      await client.query(`
        insert into "customer" (id, email, first_name, has_account) values ('cus_er_${k}', '${email}', 'Ann', true);
        insert into "auth_identity" (id, app_metadata) values ('au_er_${k}', '{"customer_id":"cus_er_${k}"}');
        insert into "provider_identity" (id, entity_id, provider, auth_identity_id) values ('pi_er_${k}', '${email}', 'emailpass', 'au_er_${k}');
        insert into "order" (id, email, currency_code, status, version) values ('order_er_${k}', '${email}', 'usd', 'completed', 1);
        insert into "personalisation_snapshot" (id, template_handle, template_version, config_fingerprint, variant_id, resolved_config, canonical_answers)
          values ('snap_er_${k}', 'mug', 1, 'x', 'v', '{}', '{"name":"Ann Smith"}');
        insert into "fulfil_order_state" (id, order_id, status) values ('fls_er_${k}', 'order_er_${k}', 'delivered');
        insert into "fulfil_order_line" (id, order_id, order_line_item_id, product_title, snapshot_id, print_file_key)
          values ('fll_er_${k}', 'order_er_${k}', 'li_er_${k}', 'Mug', 'snap_er_${k}', 'print_${k}.png');
        insert into "fulfil_request" (id, order_id, supplier_code, adapter_key, effective_adapter_key, ship_from_country, idempotency_key, status, delivered_at, payload_json)
          values ('flr_er_${k}', 'order_er_${k}', 'merchize', 'merchize', 'merchize', 'US', 'idem_er_${k}', 'delivered', now() - interval '31 days', '{"name":"Ann Smith"}');
        insert into "pod_upload" (id, storage_key, byte_size, width, height, content_type, owner_token, status, attached_order_id)
          values ('upl_er_${k}', 'photo_${k}.jpg', 1, 1, 1, 'image/jpeg', 't', 'attached', 'order_er_${k}');
        insert into "newsletter_subscriber" (id, email, consented_at) values ('sub_er_${k}', '${email}', now());
        insert into "support_ticket" (id, ticket_number, topic, email, message) values ('tkt_er_${k}', 'T-ER-${k}', 'order', '${email}', 'My name is Ann');
        insert into "notification" (id, "to", channel, data, status) values ('not_er_${k}', '${email}', 'email', '{"name":"Ann"}', 'success');
        insert into "pod_review" (id, product_id, product_handle, order_id, order_line_id, author_name, author_email, rating, title, body, photos, has_photos)
          values ('rev_er_${k}', 'p', 'h_${k}', 'order_er_${k}', 'li_er_${k}', 'Ann S', '${email}', 5, 'Great', 'Lovely',
            '{"items":["/api/uploads/upl_rev_${k}"]}', true);
        insert into "pod_review_photo" (id, review_id, product_id, url) values ('rph_er_${k}', 'rev_er_${k}', 'p', '/api/uploads/upl_rev_${k}');
        insert into "pod_upload" (id, storage_key, byte_size, width, height, content_type, owner_token, purpose, status, attached_entity_type, attached_entity_id)
          values ('upl_rev_${k}', 'review_${k}.jpg', 1, 1, 1, 'image/jpeg', 't', 'review', 'attached', 'review', 'rev_er_${k}');
        insert into "fulfil_email_outbox" (id, request_id, order_id, tracking_number, customer_email, payload_json, status) values
          ('out_er_${k}1', 'flr_er_${k}', 'order_er_${k}', 'T1', '${email}', '{"name":"Ann"}', 'pending'),
          ('out_er_${k}2', 'flr_er_${k}', 'order_er_${k}', 'T2', '${email}', '{"name":"Ann"}', 'sent');
      `)
    }
  })
  afterEach(() => client.query("rollback"))

  it("erases one shopper, keeps the order record, and leaves everyone else alone", async () => {
    expect(await findOpenOrders(db, EMAIL)).toEqual([])
    expect(await listPrintFileKeys(db, EMAIL)).toEqual(["print_a.png"])
    expect(await listReviewedProducts(db, EMAIL)).toEqual(["h_a"])

    const counts = await eraseCustomerData(db, EMAIL)
    expect(counts).toMatchObject({
      uploaded_photos: 2, review_photos: 1, shipping_emails: 2, personalizations: 1, print_files: 1, supplier_payloads: 1, sent_emails: 1,
      support_tickets: 1, reviews: 1, newsletter: 1, sign_ins: 1, accounts: 1,
    })

    const state = (k: string) => one(`select
      (select email from "order" where id = 'order_er_${k}') as order_email,
      (select email from "customer" where id = 'cus_er_${k}') as customer_email,
      (select canonical_answers::text from "personalisation_snapshot" where id = 'snap_er_${k}') as answers,
      (select print_file_key from "fulfil_order_line" where id = 'fll_er_${k}') as print_key,
      (select message from "support_ticket" where id = 'tkt_er_${k}') as message,
      (select "to" from "notification" where id = 'not_er_${k}') as mail_to,
      (select author_name || ': ' || body from "pod_review" where id = 'rev_er_${k}') as review,
      (select status from "pod_upload" where id = 'upl_er_${k}') as upload,
      (select count(*)::int from "provider_identity" where id = 'pi_er_${k}') as sign_ins,
      (select has_photos::text || photos::text from "pod_review" where id = 'rev_er_${k}') as review_photos,
      (select count(*)::int from "pod_review_photo" where review_id = 'rev_er_${k}') as review_photo_rows,
      (select status || coalesce(attached_entity_id, '') from "pod_upload" where id = 'upl_rev_${k}') as review_upload,
      (select string_agg(status || ':' || customer_email, ',' order by id) from "fulfil_email_outbox"
        where order_id = 'order_er_${k}') as emails`)
    expect(await state("a")).toEqual({
      order_email: EMAIL.toUpperCase(), customer_email: null, answers: "{}", print_key: null,
      message: "erased", mail_to: "erased", review: "Customer: Lovely", upload: "ready", sign_ins: 0,
      review_photos: 'false{"items": []}', review_photo_rows: 0, review_upload: "ready", emails: "dropped:erased,sent:erased",
    })
    expect(await state("b")).toEqual({
      order_email: OTHER, customer_email: OTHER, answers: '{"name": "Ann Smith"}', print_key: "print_b.png",
      message: "My name is Ann", mail_to: OTHER, review: "Ann S: Lovely", upload: "attached", sign_ins: 1,
      review_photos: 'true{"items": ["/api/uploads/upl_rev_b"]}', review_photo_rows: 1,
      review_upload: "attachedrev_er_b", emails: `pending:${OTHER},sent:${OTHER}`,
    })
    // The hourly job deletes released files older than a day.
    expect((await one(`select created_at < now() - interval '1 day' as old from "pod_upload" where id = 'upl_er_a'`)).old).toBe(true)
  })

  it("names the orders that still need their personalization", async () => {
    await client.query(`update "fulfil_request" set delivered_at = now() - interval '5 days' where id = 'flr_er_a'`)
    expect((await findOpenOrders(db, EMAIL)).map((o) => o.order_id)).toEqual(["order_er_a"])
    await client.query(`update "fulfil_order_state" set status = 'in_production' where id = 'fls_er_a'`)
    expect((await findOpenOrders(db, EMAIL))[0].status).toBe("in_production")
    await client.query(`update "order" set status = 'canceled' where id = 'order_er_a'`)
    expect(await findOpenOrders(db, EMAIL)).toEqual([])
  })

  it("keeps the sign-in of an admin who shops with the same address", async () => {
    await client.query(`update "auth_identity" set app_metadata = '{"user_id":"user_1","customer_id":"cus_er_a"}' where id = 'au_er_a'`)
    expect(await eraseCustomerData(db, EMAIL)).toMatchObject({ sign_ins: 0, admin_sign_ins: 1 })
    // Nothing may point at the customer record that is gone.
    expect((await one(`select app_metadata from "auth_identity" where id = 'au_er_a'`)).app_metadata).toEqual({ user_id: "user_1" })
  })

  it("clears a print file that only has a local path", async () => {
    await client.query(`update "fulfil_order_line" set print_file_key = null, print_file_dev_path = '/tmp/a.png' where id = 'fll_er_a'`)
    expect((await eraseCustomerData(db, EMAIL)).print_files).toBe(1)
  })

  describe("customer:erase command", () => {
    const deleteFiles = vi.fn(async (_keys: string[]) => {})
    const run = (confirm: boolean, failCommit = false) => {
      vi.stubEnv("CUSTOMER_EMAIL", EMAIL)
      vi.stubEnv("ERASE_CONFIRM", confirm ? EMAIL : "")
      vi.stubEnv("REVALIDATE_SECRET", "")
      const pg = {
        ...db,
        async transaction(fn: (trx: KnexQueryLike) => Promise<unknown>) {
          await client.query("savepoint erase")
          try {
            await fn(db)
            if (failCommit) throw new Error("commit failed")
          } catch (err) {
            await client.query("rollback to savepoint erase")
            throw err
          }
        },
      }
      const services: Record<string, unknown> = {
        [ContainerRegistrationKeys.PG_CONNECTION]: pg,
        [ContainerRegistrationKeys.LOGGER]: { info() {}, warn() {} },
        [Modules.FILE]: { deleteFiles },
      }
      return eraseCustomer({ container: { resolve: (k: string) => services[k] }, args: [] } as unknown as ExecArgs)
    }
    const key = async () => (await one(`select print_file_key from "fulfil_order_line" where id = 'fll_er_a'`)).print_file_key

    beforeEach(() => {
      deleteFiles.mockReset()
      vi.spyOn(console, "log").mockImplementation(() => {})
    })
    afterEach(() => {
      vi.unstubAllEnvs()
      vi.restoreAllMocks()
    })

    it("deletes no file when it is a dry run or the database change fails", async () => {
      await run(false)
      await expect(run(true, true)).rejects.toThrow("commit failed")
      expect(deleteFiles).not.toHaveBeenCalled()
      expect(await key()).toBe("print_a.png")
    })

    it("deletes the files after the database change, and names the ones it could not delete", async () => {
      deleteFiles.mockImplementationOnce(async () => {
        expect(await key()).toBeNull()
        throw new Error("storage is down")
      })
      await expect(run(true)).rejects.toThrow(/still in storage.*print_a\.png/)
      expect(deleteFiles).toHaveBeenCalledWith(["print_a.png"])
    })
  })

  it("refuses anything that is not one full address", () => {
    expect(normaliseErasureEmail(" A@B.com ")).toBe("a@b.com")
    for (const bad of ["", "%", "a@", undefined]) expect(() => normaliseErasureEmail(bad)).toThrow()
  })
})
