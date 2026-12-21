import { defineWidgetConfig } from "@medusajs/admin-sdk"
import { FulfilOrderPanel } from "../components/fulfil-order-panel"

interface OrderWidgetProps {
  data?: { id?: string; display_id?: number }
}

export const config = defineWidgetConfig({ zone: "order.details.after" })

export default function OrderFulfilmentWidget({ data }: OrderWidgetProps) {
  if (!data?.id) return null
  return (
    <FulfilOrderPanel
      orderId={data.id}
      orderNumber={data.display_id ? String(data.display_id) : undefined}
      // The rest of this page is Medusa's and does not know the order changed. The short wait
      // leaves time to read the result message.
      onCancelled={() => setTimeout(() => window.location.reload(), 2500)}
    />
  )
}
