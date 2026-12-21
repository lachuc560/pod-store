import { Button, Label, Prompt, RadioGroup, Text, toast } from "@medusajs/ui"
import { useState } from "react"
import { ApiError, adminApi, errorText } from "../lib/api"
import { money } from "../lib/format"
import { ErrorNote } from "./kit"

export interface CommerceInfo {
  order_cancelled: boolean
  blocked_reason: string | null
  currency: string
  captured: number
  refunded: number
  refund_due: number
  uncaptured_payments: number
}

type Mode = "cancel_and_refund" | "production_only"

interface CancelResponse {
  refund: { refunded: number; currency: string } | null
  email: "sent" | "already_sent" | "no_address" | "failed" | "not_applicable"
}

/** What the money part of a cancellation would do right now. Null when there is nothing left to do. */
function moneyAction(commerce: CommerceInfo | null): { title: string; detail: string; button: string } | null {
  if (!commerce) return null
  const due = money(commerce.refund_due, commerce.currency)
  if (commerce.refund_due > 0) {
    return {
      title: "Cancel and refund the customer",
      detail: `${due} goes back to the original payment method. The order is canceled and the customer gets one email about it.`,
      button: `Cancel order and refund ${due}`,
    }
  }
  if (commerce.uncaptured_payments > 0) {
    return {
      title: "Cancel and release the payment",
      detail: "No money was taken yet, so the hold on the customer's card is released. The order is canceled and the customer gets one email about it.",
      button: "Cancel order and release the payment",
    }
  }
  if (commerce.order_cancelled) return null
  return {
    title: "Cancel the order",
    detail: "There is no payment left to refund. The order is canceled and the customer gets one email about it.",
    button: "Cancel order",
  }
}

export function hasMoneyAction(commerce: CommerceInfo | null): boolean {
  return moneyAction(commerce) !== null
}

export function CancelOrderDialog({
  orderId,
  orderNumber,
  customerEmail,
  commerce,
  productionCancelled,
  open,
  onOpenChange,
  onDone,
}: {
  orderId: string
  orderNumber: string
  customerEmail: string | null
  commerce: CommerceInfo | null
  productionCancelled: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  onDone: (cancelled: boolean) => Promise<void>
}) {
  const action = moneyAction(commerce)
  const [picked, setPicked] = useState<Mode>("cancel_and_refund")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const mode: Mode = action ? (productionCancelled ? "cancel_and_refund" : picked) : "production_only"
  const blocked = mode === "cancel_and_refund" ? (commerce?.blocked_reason ?? null) : null
  const kept = money((commerce?.captured ?? 0) - (commerce?.refunded ?? 0), commerce?.currency)

  async function confirm() {
    setBusy(true)
    setError(null)
    try {
      const res = await adminApi<CancelResponse>(`/admin/fulfil/orders/${encodeURIComponent(orderId)}/cancel`, {
        method: "POST",
        body: { mode, reason: "Canceled by operator in admin" },
      })
      if (mode === "production_only") {
        toast.success("Production canceled", { description: "The order and payment were not changed." })
      } else {
        toast.success(
          res.refund && res.refund.refunded > 0
            ? `Order canceled, ${money(res.refund.refunded, res.refund.currency)} refunded`
            : "Order canceled",
          { description: res.email === "sent" ? "The customer was emailed." : undefined }
        )
        if (res.email === "failed" || res.email === "no_address") {
          toast.warning("The customer was not emailed", {
            description:
              res.email === "failed"
                ? "The cancellation email did not send. Send it again from Problems, Emails."
                : "This order has no email address.",
            duration: Infinity,
            dismissable: true,
          })
        }
      }
      onOpenChange(false)
      await onDone(true)
    } catch (err) {
      setError(errorText(err))
      // The supplier side may have changed even when the refund failed, so show the new state.
      if (err instanceof ApiError && err.status !== 0) await onDone(false)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Prompt
      open={open}
      onOpenChange={(next) => {
        if (busy) return
        if (!next) setError(null)
        onOpenChange(next)
      }}
    >
      <Prompt.Content className="max-w-[520px]">
        <Prompt.Header>
          <Prompt.Title>
            {productionCancelled ? `Refund order #${orderNumber}?` : `Cancel order #${orderNumber}?`}
          </Prompt.Title>
          <Prompt.Description>
            {customerEmail ? `Customer: ${customerEmail}. ` : ""}
            {productionCancelled
              ? action?.detail
              : action
                ? "Choose what happens to the payment."
                : "The order is already canceled and settled. This stops the supplier."}
          </Prompt.Description>
        </Prompt.Header>
        <div className="flex flex-col gap-3 px-6 pt-4">
          {action && !productionCancelled && (
            <RadioGroup value={picked} onValueChange={(v) => setPicked(v as Mode)} aria-label="What happens to the payment" disabled={busy}>
              <Choice value="cancel_and_refund" title={action.title} detail={action.detail} />
              <Choice
                value="production_only"
                title="Cancel production only, keep the payment"
                detail={`Stops the supplier. The order stays open${commerce && commerce.captured > 0 ? ` and the shop keeps ${kept}` : ""}. The customer is not emailed.`}
              />
            </RadioGroup>
          )}
          {blocked && <ErrorNote message={blocked} />}
          {error && <ErrorNote message={error} />}
        </div>
        <Prompt.Footer>
          <Button size="small" variant="secondary" disabled={busy} onClick={() => onOpenChange(false)}>
            Keep order
          </Button>
          <Button size="small" variant="danger" isLoading={busy} disabled={busy || Boolean(blocked)} onClick={() => void confirm()}>
            {mode === "production_only" ? "Cancel production, keep payment" : (action?.button ?? "Cancel order")}
          </Button>
        </Prompt.Footer>
      </Prompt.Content>
    </Prompt>
  )
}

function Choice({ value, title, detail }: { value: Mode; title: string; detail: string }) {
  const id = `cancel-mode-${value}`
  return (
    <div className="flex items-start gap-3 rounded-lg border border-ui-border-base px-3 py-2.5 has-[[data-state=checked]]:border-ui-border-interactive">
      <RadioGroup.Item value={value} id={id} aria-describedby={`${id}-detail`} />
      <Label htmlFor={id} className="flex-1 cursor-pointer">
        <span className="txt-compact-small-plus block text-ui-fg-base">{title}</span>
        <Text as="span" size="small" id={`${id}-detail`} className="mt-0.5 block text-ui-fg-subtle">
          {detail}
        </Text>
      </Label>
    </div>
  )
}
