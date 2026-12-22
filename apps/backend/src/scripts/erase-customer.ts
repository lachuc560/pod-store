import type { ExecArgs, IFileModuleService } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import {
  eraseCustomerData,
  findOpenOrders,
  listPrintFileKeys,
  listReviewedProducts,
  normaliseErasureEmail,
} from "../lib/customer-erasure"
import { revalidateStorefrontTags } from "../lib/storefront-revalidate"
import { isMissingStorageFileError, type KnexQueryLike } from "../lib/upload-attachments"

class DryRun extends Error {}

/**
 * Deletes one shopper's personal data. Shows what it would do unless ERASE_CONFIRM repeats the email:
 *   CUSTOMER_EMAIL=a@b.com pnpm --filter backend run customer:erase
 *   CUSTOMER_EMAIL=a@b.com ERASE_CONFIRM=a@b.com pnpm --filter backend run customer:erase
 */
export default async function eraseCustomer({ container }: ExecArgs) {
  const email = normaliseErasureEmail(process.env.CUSTOMER_EMAIL)
  const confirmed = (process.env.ERASE_CONFIRM || "").trim().toLowerCase() === email
  const pg = container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as unknown as KnexQueryLike & {
    transaction<T>(fn: (trx: KnexQueryLike) => Promise<T>): Promise<T>
  }

  const open = await findOpenOrders(pg, email)
  if (open.length > 0) {
    const list = open.map((o) => `#${o.display_id} (${o.status})`).join(", ")
    throw new Error(
      `Nothing was erased. These orders are unfinished or inside the 30-day reprint window: ${list}. Finish or cancel them, or run this again later.`
    )
  }

  let counts: Record<string, number> = {}
  let keys: string[] = []
  let products: string[] = []
  try {
    await pg.transaction(async (trx) => {
      keys = await listPrintFileKeys(trx, email)
      products = await listReviewedProducts(trx, email)
      counts = await eraseCustomerData(trx, email)
      if (!confirmed) throw new DryRun()
    })
  } catch (err) {
    if (!(err instanceof DryRun)) throw err
  }

  console.log(`CUSTOMER_ERASE: ${JSON.stringify({ erased: confirmed, print_files: keys.length, rows: counts })}`)
  if (!confirmed) {
    console.log("Nothing was changed. Set ERASE_CONFIRM to the same email to erase.")
    return
  }

  // Files go last, because a rolled-back transaction cannot bring them back. The rows no longer
  // name them, so the list is printed before the first delete in case this process stops halfway.
  if (keys.length > 0) console.log(`Deleting print files: ${keys.join(", ")}`)
  const files = container.resolve(Modules.FILE) as IFileModuleService
  const failed: string[] = []
  for (const key of keys) {
    try {
      await files.deleteFiles([key])
    } catch (err) {
      if (!isMissingStorageFileError(err)) failed.push(key)
    }
  }

  if (products.length > 0) {
    await revalidateStorefrontTags(
      ["products", "reviews", "home", ...products.flatMap((h) => [`product:${h}`, `reviews:${h}`])],
      container.resolve(ContainerRegistrationKeys.LOGGER)
    )
  }

  if (failed.length > 0) {
    throw new Error(
      `The customer's data was erased, but these print files are still in storage. Delete them by hand: ${failed.join(", ")}`
    )
  }
  console.log(
    "Done. Also delete the person in the Stripe and PayPal dashboards and in the supplier portal if they asked for it. Backups expire on their own schedule."
  )
}
