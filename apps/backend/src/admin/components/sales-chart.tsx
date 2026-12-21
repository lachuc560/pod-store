import { useState } from "react"
import { count, money } from "../lib/format"
import { Panel, Segmented } from "./kit"

export interface DailyPoint {
  day: string
  revenue: number
  orders: number
  refunds: number
  previous_revenue: number
}

const W = 1000
const H = 200
const TOP = 8

/** Round step for three gridlines: 1, 2, 2.5 or 5 times a power of ten. */
function niceMax(value: number): number {
  if (value <= 0) return 3
  const raw = value / 3
  const power = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].find((m) => m * power >= raw)! * power
  return step * 3
}

const dayLabel = (day: string, long = false) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    ...(long ? { weekday: "short" } : {}),
  })

export function SalesChart({ points, currency, days }: { points: DailyPoint[]; currency: string; days: number }) {
  const [measure, setMeasure] = useState<"revenue" | "orders" | "refunds">("revenue")
  const [hover, setHover] = useState<number | null>(null)
  const [showTable, setShowTable] = useState(false)

  const value = (p: DailyPoint) => p[measure]
  const withPrevious = measure === "revenue" && points.some((p) => p.previous_revenue > 0)
  const max = niceMax(Math.max(0, ...points.map((p) => Math.max(value(p), withPrevious ? p.previous_revenue : 0))))
  const slot = W / Math.max(1, points.length)
  const barWidth = Math.min(28, slot * 0.7)
  const y = (v: number) => TOP + (H - TOP) * (1 - v / max)
  const format = (v: number) => (measure === "orders" ? count(Math.round(v)) : money(v, currency, true))
  const active = hover === null ? null : points[hover]
  const labelEvery = Math.ceil(points.length / 7)

  return (
    <Panel
      title="Daily sales"
      aside={
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <Segmented
            label="Measure"
            value={measure}
            options={[
              { value: "revenue", label: "Revenue" },
              { value: "orders", label: "Orders" },
              { value: "refunds", label: "Refunds" },
            ]}
            onChange={setMeasure}
          />
          <Segmented
            label="View"
            value={showTable ? "table" : "chart"}
            options={[
              { value: "chart", label: "Chart" },
              { value: "table", label: "Table" },
            ]}
            onChange={(v) => setShowTable(v === "table")}
          />
        </div>
      }
    >
      {showTable ? (
        <div className="max-h-[252px] overflow-auto">
          <table className="txt-compact-small w-full text-left">
            <thead className="sticky top-0 bg-ui-bg-base text-ui-fg-subtle">
              <tr>
                <th className="py-1.5 font-medium">Day</th>
                <th className="py-1.5 text-right font-medium">Revenue</th>
                <th className="py-1.5 text-right font-medium">{days} days earlier</th>
                <th className="py-1.5 text-right font-medium">Orders</th>
                <th className="py-1.5 text-right font-medium">Refunds</th>
              </tr>
            </thead>
            <tbody>
              {[...points].reverse().map((p) => (
                <tr key={p.day} className="border-t border-ui-border-base">
                  <td className="py-1.5 text-ui-fg-base">{dayLabel(p.day, true)}</td>
                  <td className="py-1.5 text-right tabular-nums">{money(p.revenue, currency)}</td>
                  <td className="py-1.5 text-right tabular-nums text-ui-fg-subtle">{money(p.previous_revenue, currency)}</td>
                  <td className="py-1.5 text-right tabular-nums">{count(p.orders)}</td>
                  <td className="py-1.5 text-right tabular-nums">{money(p.refunds, currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <>
          <p className="txt-compact-small min-h-5 text-ui-fg-subtle" aria-live="polite">
            {active ? (
              <>
                <span className="text-ui-fg-base">{dayLabel(active.day, true)}</span>: {money(active.revenue, currency)} from{" "}
                {count(active.orders)} {active.orders === 1 ? "order" : "orders"}, {money(active.refunds, currency)} refunded,{" "}
                {money(active.previous_revenue, currency)} {days} days earlier
              </>
            ) : points.every((p) => value(p) === 0) ? (
              `No ${measure} in this period.`
            ) : withPrevious ? (
              <span className="inline-flex items-center gap-3">
                <span className="inline-flex items-center gap-1.5">
                  <span className="size-2.5 rounded-sm bg-ui-fg-interactive" /> This period
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-0.5 w-3 bg-ui-fg-muted" /> {days} days earlier
                </span>
              </span>
            ) : (
              "Point at a day for its figures."
            )}
          </p>
          <div className="mt-2 flex gap-2">
            <div className="txt-compact-xsmall relative w-12 shrink-0 text-right tabular-nums text-ui-fg-muted" style={{ height: H }}>
              {[3, 2, 1, 0].map((i) => (
                <span key={i} className="absolute right-0 -translate-y-1/2" style={{ top: y((max / 3) * i) }}>
                  {format((max / 3) * i)}
                </span>
              ))}
            </div>
            <div className="min-w-0 flex-1">
              <svg
                viewBox={`0 0 ${W} ${H}`}
                preserveAspectRatio="none"
                className="block w-full"
                style={{ height: H }}
                role="img"
                aria-label={`Daily ${measure} for the last ${days} days. Switch to Table for every value.`}
                onMouseLeave={() => setHover(null)}
              >
                {[1, 2, 3, 0].map((i) => (
                  <line
                    key={i}
                    x1={0}
                    x2={W}
                    y1={y((max / 3) * i)}
                    y2={y((max / 3) * i)}
                    stroke={i === 0 ? "var(--border-strong)" : "var(--border-base)"}
                    vectorEffect="non-scaling-stroke"
                  />
                ))}
                {points.map((p, i) => {
                  const x = i * slot + (slot - barWidth) / 2
                  const v = value(p)
                  return (
                    <g key={p.day}>
                      {v > 0 && (
                        <rect
                          x={x}
                          width={barWidth}
                          y={y(v)}
                          height={H - y(v)}
                          rx={Math.min(3, barWidth / 4)}
                          fill="var(--fg-interactive)"
                          opacity={hover === null || hover === i ? 1 : 0.45}
                        />
                      )}
                      {withPrevious && p.previous_revenue > 0 && (
                        <line
                          x1={i * slot + slot * 0.08}
                          x2={(i + 1) * slot - slot * 0.08}
                          y1={y(p.previous_revenue)}
                          y2={y(p.previous_revenue)}
                          stroke="var(--fg-muted)"
                          strokeWidth={2}
                          vectorEffect="non-scaling-stroke"
                        />
                      )}
                      <rect x={i * slot} y={0} width={slot} height={H} fill="transparent" onMouseEnter={() => setHover(i)} />
                    </g>
                  )
                })}
              </svg>
              <div className="txt-compact-xsmall relative mt-1 h-4 text-ui-fg-muted">
                {points.map((p, i) => {
                  const fromEnd = points.length - 1 - i
                  if (fromEnd % labelEvery !== 0) return null
                  return (
                    <span
                      key={p.day}
                      className="absolute -translate-x-1/2 whitespace-nowrap"
                      style={{ left: `${((i + 0.5) / points.length) * 100}%` }}
                    >
                      {fromEnd === 0 ? "Today" : dayLabel(p.day)}
                    </span>
                  )
                })}
              </div>
            </div>
          </div>
        </>
      )}
    </Panel>
  )
}
