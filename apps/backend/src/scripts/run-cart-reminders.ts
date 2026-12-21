import type { ExecArgs } from "@medusajs/framework/types"
import { sendDueCartReminders } from "../lib/cart-reminder"

/**
 * Runs the cart reminder once by hand. An optional ISO date is used as "now":
 *   medusa exec ./src/scripts/run-cart-reminders.ts 2026-12-16T09:00:00Z
 */
export default async function runCartReminders({ container, args }: ExecArgs) {
  const raw = args?.[0]
  const nowMs = raw ? Date.parse(raw) : Date.now()
  if (!Number.isFinite(nowMs)) throw new Error(`Not a date: ${raw}`)
  const res = await sendDueCartReminders(container, { nowMs })
  console.log(`CART_REMINDERS: ${JSON.stringify(res)}`)
}
