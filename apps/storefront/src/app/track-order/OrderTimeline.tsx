import { Check } from "lucide-react"
import styles from "./OrderTimeline.module.css"

export interface OrderTimelineStep {
  id: "placed" | "in_production" | "shipped" | "delivered"
  label: string
  completed: boolean
  current: boolean
  /** Already formatted: an actual date, an estimate ("Estimated Dec 11 to Dec 18") or a note. */
  detail: string | null
}

/**
 * The four-step order progress (Order placed, In production, Shipped, Delivered).
 * Shared by the track-order result and the order confirmation page.
 */
export function OrderTimeline({
  steps,
  label = "Order progress",
  testId = "track-timeline",
}: {
  steps: OrderTimelineStep[]
  label?: string
  testId?: string
}) {
  return (
    <ol className={styles.timeline} aria-label={label} data-testid={testId}>
      {steps.map((step) => (
        <li
          key={step.id}
          className={[
            styles.step,
            step.completed ? styles.stepDone : "",
            step.current ? styles.stepCurrent : "",
          ]
            .filter(Boolean)
            .join(" ")}
          aria-current={step.current ? "step" : undefined}
          data-testid={`timeline-step-${step.id}`}
        >
          <span className={styles.dot} aria-hidden="true">
            {step.completed ? <Check size={14} /> : null}
          </span>
          <div className={styles.text}>
            <span className={styles.label}>{step.label}</span>
            {step.detail && <span className={styles.detail}>{step.detail}</span>}
          </div>
        </li>
      ))}
    </ol>
  )
}
