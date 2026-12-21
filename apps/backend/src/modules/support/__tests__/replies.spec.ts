import { randomBytes } from "node:crypto"
import { Modules } from "@medusajs/framework/utils"
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { openTestDb } from "../../../lib/__tests__/pg-test-db"
import {
  classifySendError,
  createAndSendReply,
  deliverReply,
  listReplies,
  renderSupportReplyEmailHtml,
  validateReplyInput,
} from "../replies"

const { db, close } = openTestDb()
const send = vi.fn()
const container = {
  resolve(key: string) {
    if (key === Modules.NOTIFICATION) return { createNotifications: send }
    throw new Error(`Unexpected resolve: ${key}`)
  },
} as never

let ticketId: string

beforeEach(async () => {
  send.mockReset()
  send.mockResolvedValue({ id: "noti_1" })
  const tag = randomBytes(6).toString("hex")
  ticketId = `tkt_spec_${tag}`
  await db.raw(
    `insert into "support_ticket" ("id", "ticket_number", "topic", "order_number", "email", "message", "status")
     values (?, ?, 'shipping', '#42', 'reply-spec@example.com', 'Where is my order please?', 'new')`,
    [ticketId, `SUP-SPEC-${tag}`]
  )
})

afterEach(async () => {
  await db.raw(`delete from "support_ticket_reply" where "ticket_id" = ?`, [ticketId])
  await db.raw(`delete from "support_ticket" where "id" = ?`, [ticketId])
})

afterAll(close)

const reply = (over: Partial<Parameters<typeof createAndSendReply>[2]> = {}) =>
  createAndSendReply(container, db, {
    ticketId,
    body: "It ships tomorrow.",
    idempotencyKey: "spec-key-0001",
    authorName: "Owner",
    ...over,
  })

async function ticket() {
  return (await db.raw(`select "status", "replied_at" from "support_ticket" where "id" = ?`, [ticketId])).rows![0]
}

describe("support replies", () => {
  it("emails the customer, keeps the reply in history, and opens the ticket", async () => {
    const res = await reply()
    expect(res.reply.status).toBe("sent")
    expect(send).toHaveBeenCalledTimes(1)
    const mail = send.mock.calls[0][0]
    expect(mail.to).toBe("reply-spec@example.com")
    expect(mail.data.html).toContain("It ships tomorrow.")
    expect(await ticket()).toMatchObject({ status: "open", replied_at: expect.any(Date) })

    await reply({ body: "Second answer.", idempotencyKey: "spec-key-0002", closeTicket: true })
    expect((await listReplies(db, ticketId)).map((r) => r.body)).toEqual(["It ships tomorrow.", "Second answer."])
    expect((await ticket()).status).toBe("closed")
  })

  it("sends once when the same submission arrives five times at once", async () => {
    await Promise.all(Array.from({ length: 5 }, () => reply()))
    expect(send).toHaveBeenCalledTimes(1)
    expect(await listReplies(db, ticketId)).toHaveLength(1)
  })

  it("rejects a reused key with different text", async () => {
    await reply()
    await expect(reply({ body: "Something else" })).rejects.toMatchObject({ status: 409 })
    expect(send).toHaveBeenCalledTimes(1)
  })

  it("shows a refused send as failed, leaves the ticket new, and can be retried", async () => {
    send.mockRejectedValueOnce(new Error("SMTP command failed (550): mailbox unavailable"))
    const first = await reply()
    expect(first.reply).toMatchObject({ status: "failed", last_error: expect.stringContaining("550") })
    expect(await ticket()).toMatchObject({ status: "new", replied_at: null })

    const again = await deliverReply(container, db, first.reply.id)
    expect(again.reply).toMatchObject({ status: "sent", attempts: 2, last_error: null })
    const keys = send.mock.calls.map((c) => c[0].idempotency_key)
    expect(new Set(keys).size).toBe(2)
  })

  it("never resends a timed out reply unless the operator confirms", async () => {
    send.mockRejectedValueOnce(new Error("SMTP connection timed out."))
    const first = await reply()
    expect(first.reply.status).toBe("unknown")
    await expect(deliverReply(container, db, first.reply.id)).rejects.toMatchObject({ status: 409 })
    expect(send).toHaveBeenCalledTimes(1)
    expect((await deliverReply(container, db, first.reply.id, { confirmResend: true })).reply.status).toBe("sent")
  })

  it("treats a reply stuck in sending as unknown after the lease", async () => {
    const first = await reply()
    await db.raw(
      `update "support_ticket_reply" set "status" = 'sending', "claimed_at" = now() - interval '10 minutes' where "id" = ?`,
      [first.reply.id]
    )
    expect((await listReplies(db, ticketId))[0].status).toBe("unknown")
    await expect(deliverReply(container, db, first.reply.id)).rejects.toMatchObject({ status: 409 })
  })

  it("answers 404 for a ticket that does not exist", async () => {
    await expect(reply({ ticketId: "tkt_missing" })).rejects.toMatchObject({ status: 404 })
  })
})

describe("reply helpers", () => {
  it("escapes the reply and keeps paragraphs", () => {
    const html = renderSupportReplyEmailHtml({
      storeName: "Shop",
      storefrontUrl: "https://shop.example/",
      ticketNumber: "SUP-1",
      topic: "shipping",
      orderNumber: "#42",
      body: "Hi <script>x</script>\nline two\n\nnext",
    })
    expect(html).not.toContain("<script>")
    expect(html).toContain("<br />line two")
    expect(html).toContain("https://shop.example/support?order=42")
  })

  it("validates body and key, and only closes on a real boolean", () => {
    expect(validateReplyInput({ body: "  ", idempotency_key: "abcdefgh" }).ok).toBe(false)
    expect(validateReplyInput({ body: "x".repeat(4001), idempotency_key: "abcdefgh" }).ok).toBe(false)
    expect(validateReplyInput({ body: "ok" }).ok).toBe(false)
    expect(validateReplyInput({ body: "ok", idempotency_key: "abcdefgh", close_ticket: "true" })).toMatchObject({
      ok: true,
      closeTicket: false,
    })
  })

  it("separates refused sends from unknown outcomes", () => {
    expect(classifySendError(new Error("connect ECONNREFUSED 127.0.0.1:587"))).toBe("failed")
    expect(classifySendError(new Error("SMTP connection closed unexpectedly."))).toBe("unknown")
    expect(classifySendError(new Error("Sending the email timed out."))).toBe("unknown")
  })
})
