import type { MedusaContainer } from "@medusajs/framework/types"
import { cleanupDeliveredOrderUploads } from "../lib/delivered-upload-retention"

export default async function cleanupDeliveredOrderUploadsJob(container: MedusaContainer) {
  return cleanupDeliveredOrderUploads(container)
}

export const config = {
  name: "cleanup-delivered-order-uploads",
  schedule: "30 3 * * *",
}
