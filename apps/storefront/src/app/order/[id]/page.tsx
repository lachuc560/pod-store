import { buildOrderConfirmationViewModel } from "@pod-store/personalizer"
import { CheckCircle2, Mail, Package, Truck } from "lucide-react"
import type { Metadata } from "next"
import { GuestOrderCreateAccount } from "@/components/GuestOrderCreateAccount"
import { getCurrentCustomerServer } from "@/lib/account-server"
import { fetchOrderConfirmationServer } from "@/lib/checkout-server"
import { normaliseDateRangeText } from "@/lib/dates"
import { getStoreTimezone } from "@/lib/site-data"
import { EmptyState } from "@/ui/EmptyState"
import { LinkButton } from "@/ui/Button"
import { StoreImage } from "@/ui/StoreImage"
import { OrderTimeline, type OrderTimelineStep } from "../../track-order/OrderTimeline"
import styles from "./page.module.css"

const SHORT_DATE = "(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \\d{1,2}"
const ARRIVAL_RE = new RegExp(`${SHORT_DATE}(?: to ${SHORT_DATE})?`)

/** "Estimated arrival Dec 11 - Dec 18" -> "Estimated Dec 11 to Dec 18"; null when no date. */
function estimatedArrivalDetail(label: string | null | undefined): string | null {
  if (!label) return null
  const match = ARRIVAL_RE.exec(normaliseDateRangeText(label))
  return match ? `Estimated ${match[0]}` : null
}

/** What happens after checkout. Only dates we hold are shown; the rest say how we tell you. */
function buildNextSteps(placedLabel: string, estimateLabel: string | null | undefined) {
  const steps: OrderTimelineStep[] = [
    { id: "placed", label: "Order placed", completed: true, current: true, detail: placedLabel },
    {
      id: "in_production",
      label: "In production",
      completed: false,
      current: false,
      detail: "Printed to order. We email you when it starts.",
    },
    {
      id: "shipped",
      label: "Shipped",
      completed: false,
      current: false,
      detail: "We email the tracking link.",
    },
    {
      id: "delivered",
      label: "Delivered",
      completed: false,
      current: false,
      detail: estimatedArrivalDetail(estimateLabel),
    },
  ]
  return steps
}

export const dynamic = "force-dynamic"

export const metadata: Metadata = {
  title: "Order confirmation",
  robots: { index: false, follow: false },
}

export default async function OrderConfirmationPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const [order, customer] = await Promise.all([
    fetchOrderConfirmationServer(id),
    getCurrentCustomerServer(),
  ])

  if (!order) {
    return (
      <div className={styles.page}>
        <h1 className={styles.heading}>Order confirmation</h1>
        <EmptyState
          icon={<Package size={36} aria-hidden="true" />}
          title="We could not open this order confirmation"
          description="Use your order number and email address on the order tracking page to view status and details."
        >
          <LinkButton href="/track-order" variant="primary" size="lg">
            Track your order
          </LinkButton>
        </EmptyState>
      </div>
    )
  }

  const storeTimezone = order.store_timezone || getStoreTimezone()
  const vm = buildOrderConfirmationViewModel({ ...order, store_timezone: storeTimezone })

  return (
    <div className={styles.page} data-testid="order-confirmation-page">
      <header className={styles.heroCard}>
        <div className={styles.heroIcon}>
          <CheckCircle2 size={28} aria-hidden="true" />
        </div>
        <div className={styles.heroText}>
          <p className={styles.orderTag} data-testid="confirmation-order-number">
            Order {vm.order_number_label}
          </p>
          <h1 className={styles.heading}>{vm.heading}</h1>
          <p className={styles.subheading}>{vm.subheading}</p>
        </div>
      </header>

      <div className={styles.metaStrip}>
        <div>
          <span className={styles.metaLabel}>Placed</span>
          <span className={styles.metaValue}>{vm.placed_date_label}</span>
        </div>
        <div>
          <span className={styles.metaLabel}>Confirmation email</span>
          <span className={styles.metaValue} data-testid="confirmation-email">
            <Mail size={14} aria-hidden="true" />
            <span>{order.email}</span>
          </span>
        </div>
        <div>
          <span className={styles.metaLabel}>Payment</span>
          <span className={styles.metaValue}>{order.payment_method_label}</span>
        </div>
      </div>

      <section className={styles.card} aria-labelledby="order-next-heading">
        <h2 id="order-next-heading" className={styles.sectionTitle}>
          What happens next
        </h2>
        <OrderTimeline
          steps={buildNextSteps(vm.placed_date_label, order.delivery?.estimate_label)}
          label="What happens next"
          testId="confirmation-timeline"
        />
      </section>

      <div className={styles.grid}>
        <section className={styles.card} aria-labelledby="order-items-heading">
          <h2 id="order-items-heading" className={styles.sectionTitle}>
            Items in your order
          </h2>
          <ul className={styles.itemList}>
            {vm.items.map((item) => (
              <li key={item.id} className={styles.itemRow} data-testid="confirmation-line-item">
                <div className={styles.itemMedia}>
                  {item.preview_svg ? (
                    <div
                      className={styles.itemPreviewSvg}
                      data-testid="confirmation-item-preview"
                      aria-label={`${item.title} personalized preview`}
                      dangerouslySetInnerHTML={{ __html: item.preview_svg }}
                    />
                  ) : item.thumbnail ? (
                    <StoreImage
                      src={item.thumbnail}
                      alt={item.title}
                      width={88}
                      height={88}
                      className={styles.itemThumb}
                    />
                  ) : (
                    <div className={styles.itemThumbFallback} aria-hidden="true">
                      Item
                    </div>
                  )}
                </div>

                <div className={styles.itemBody}>
                  <p className={styles.itemTitle}>{item.title}</p>
                  {item.variant_title && (
                    <p className={styles.itemMeta}>{item.variant_title}</p>
                  )}
                  <p className={styles.itemMeta}>
                    Qty {item.quantity} x {item.unit_price_formatted}
                  </p>
                </div>

                {item.answers.length > 0 && (
                  <dl className={styles.answersList} data-testid="confirmation-item-answers">
                    {item.answers.map((ans) => (
                      <div key={`${item.id}-${ans.fieldId}`} className={styles.answerRow}>
                        <dt>{ans.label}:</dt>
                        <dd>{ans.value}</dd>
                      </div>
                    ))}
                  </dl>
                )}

                <div className={styles.itemTotal}>{item.line_total_formatted}</div>
              </li>
            ))}
          </ul>
        </section>

        <aside className={styles.sideColumn}>
          <section className={styles.card} aria-labelledby="order-totals-heading">
            <h2 id="order-totals-heading" className={styles.sectionTitle}>
              Order totals
            </h2>
            <dl className={styles.totalsList}>
              {vm.total_rows.map((row) => (
                <div
                  key={row.id}
                  className={`${styles.totalRow} ${row.emphasis ? styles.totalFinal : ""}`}
                >
                  <dt>
                    {row.label}
                    {row.note && <span className={styles.mutedNote}> ({row.note})</span>}
                  </dt>
                  <dd data-testid={`confirmation-total-${row.id}`}>{row.value}</dd>
                </div>
              ))}
            </dl>
          </section>

          <section className={styles.card} aria-labelledby="order-shipping-heading">
            <h2 id="order-shipping-heading" className={styles.sectionTitle}>
              Shipping and delivery
            </h2>
            {vm.address_lines.length > 0 && (
              <address className={styles.addressBlock}>
                {vm.address_lines.map((line, i) => (
                  <span key={`${line}-${i}`}>{line}</span>
                ))}
              </address>
            )}
            {order.delivery && (
              <div className={styles.deliveryRow}>
                <Truck size={16} aria-hidden="true" />
                <div>
                  <p className={styles.deliveryMethod}>{order.delivery.method_name}</p>
                  {order.delivery.estimate_label && (
                    <p className={styles.deliveryEstimate}>
                      {normaliseDateRangeText(order.delivery.estimate_label)}
                    </p>
                  )}
                </div>
              </div>
            )}
            {order.returns_statement?.text && (
              <p className={styles.policyNote}>{order.returns_statement.text}</p>
            )}
          </section>

          <div className={styles.actions}>
            <LinkButton
              href={`/track-order?order=${encodeURIComponent(order.order_number)}`}
              variant="primary"
              size="lg"
              fullWidth
              data-testid="confirmation-track-link"
            >
              Track your order
            </LinkButton>
            <LinkButton href="/shop/ornament" variant="secondary" size="md" fullWidth>
              Continue shopping
            </LinkButton>
          </div>

          {!customer && order.email && <GuestOrderCreateAccount email={order.email} />}
        </aside>
      </div>
    </div>
  )
}
