import { defineRouteConfig } from "@medusajs/admin-sdk"
import { Star, StarSolid } from "@medusajs/icons"
import { Button, StatusBadge, toast } from "@medusajs/ui"
import { useState } from "react"
import { Link, useSearchParams } from "react-router-dom"
import { EmptyNote, ErrorNote, LoadingRows, PageHeader, Pager, Panel, Segmented, linkClass } from "../../components/kit"
import { adminApi, errorText, useAdminData } from "../../lib/api"
import { shortDate } from "../../lib/format"

type Status = "pending" | "approved" | "rejected"
interface Review {
  id: string
  product_id: string
  product_handle: string
  order_id: string
  author_name: string
  author_email: string
  rating: number
  title: string
  body: string
  photos: string[]
  photo_urls?: string[]
  provenance?: "verified_order" | "imported" | "demo"
  source?: string | null
  status: Status
  moderation_note: string | null
  moderated_at: string | null
  reviewed_at: string | null
  created_at: string
}
interface Data {
  reviews: Review[]
  counts: Record<Status, number>
  total: number
  page: number
  limit: number
}

export const config = defineRouteConfig({ label: "Reviews", icon: Star, rank: 4 })

const EMPTY: Record<Status, string> = {
  pending: "No reviews are waiting",
  approved: "No approved reviews yet",
  rejected: "No rejected reviews",
}

export default function ReviewsPage() {
  const [params, setParams] = useSearchParams()
  const raw = params.get("status")
  const status: Status = raw === "approved" || raw === "rejected" ? raw : "pending"
  const page = Math.max(1, Number(params.get("page")) || 1)
  const { data, error, reload } = useAdminData<Data>(`/admin/reviews?status=${status}&page=${page}&limit=20`)
  const [busy, setBusy] = useState<string | null>(null)

  async function moderate(review: Review, next: "approved" | "rejected") {
    setBusy(`${review.id}:${next}`)
    try {
      await adminApi(`/admin/reviews/${encodeURIComponent(review.id)}/moderate`, { method: "POST", body: { status: next } })
      toast.success(next === "approved" ? "Review is now on the product page" : "Review rejected")
      // The last review on a page was handled: step back instead of showing an empty page.
      if (data?.reviews.length === 1 && page > 1) setParams({ status, page: String(page - 1) })
      else await reload()
    } catch (err) {
      toast.error("The review was not changed", { description: errorText(err) })
    } finally {
      setBusy(null)
    }
  }

  const shown = data && data.reviews.every((r) => r.status === status) ? data : null
  return (
    <div className="flex flex-col gap-3">
      <PageHeader title="Reviews">Approved reviews appear on the product page. Shoppers never see pending or rejected ones.</PageHeader>
      <Segmented
        label="Review status"
        value={status}
        options={(["pending", "approved", "rejected"] as const).map((s) => ({
          value: s,
          label: { pending: "Waiting", approved: "Approved", rejected: "Rejected" }[s],
          count: data?.counts[s],
        }))}
        onChange={(s) => setParams({ status: s })}
      />
      {error && <ErrorNote message={error} onRetry={() => void reload()} />}
      <Panel flush>
        {!shown ? (
          error ? null : <LoadingRows />
        ) : shown.reviews.length === 0 ? (
          <EmptyNote title={EMPTY[status]}>{status === "pending" && "Customers are invited to review after delivery."}</EmptyNote>
        ) : (
          <ul>
            {shown.reviews.map((r) => (
              <li key={r.id} className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2 border-b border-ui-border-base px-4 py-3 last:border-b-0">
                <div className="min-w-0 flex-1 basis-96">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <Stars rating={r.rating} />
                    <span className="txt-compact-small-plus break-words text-ui-fg-base">{r.title}</span>
                    <Origin review={r} />
                  </div>
                  <p className="txt-small mt-1 max-w-[75ch] whitespace-pre-wrap break-words text-ui-fg-base">{r.body}</p>
                  {r.photo_urls && r.photo_urls.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {r.photo_urls.map((url, i) => (
                        <a key={url} href={url} target="_blank" rel="noreferrer" className="rounded-md outline-none focus-visible:shadow-borders-focus">
                          <img src={url} alt={`Photo ${i + 1} from ${r.author_name}`} width={80} height={80} loading="lazy" className="size-20 rounded-md border border-ui-border-base object-cover" />
                        </a>
                      ))}
                    </div>
                  )}
                  <p className="txt-compact-xsmall mt-1.5 break-words text-ui-fg-muted">
                    {r.author_name} ({r.author_email}), {shortDate(r.reviewed_at ?? r.created_at)}, for{" "}
                    <Link className={linkClass} to={`/products/${r.product_id}`}>
                      {r.product_handle}
                    </Link>
                    {r.order_id.startsWith("order_") && (
                      <>
                        ,{" "}
                        <Link className={linkClass} to={`/orders/${r.order_id}`}>
                          open order
                        </Link>
                      </>
                    )}
                    {r.moderation_note && `. Note: ${r.moderation_note}`}
                  </p>
                </div>
                <div className="flex gap-1">
                  {r.status !== "rejected" && (
                    <Button size="small" variant={r.status === "pending" ? "secondary" : "transparent"} disabled={busy !== null} isLoading={busy === `${r.id}:rejected`} onClick={() => void moderate(r, "rejected")}>
                      {r.status === "approved" ? "Take down" : "Reject"}
                    </Button>
                  )}
                  {r.status !== "approved" && (
                    <Button size="small" variant={r.status === "pending" ? "primary" : "secondary"} disabled={busy !== null} isLoading={busy === `${r.id}:approved`} onClick={() => void moderate(r, "approved")}>
                      Approve
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
        {shown && <Pager page={page} limit={shown.limit} total={shown.total} onPage={(n) => setParams({ status, page: String(n) })} />}
      </Panel>
    </div>
  )
}

function Stars({ rating }: { rating: number }) {
  return (
    <span role="img" aria-label={`${rating} out of 5 stars`} className="inline-flex text-ui-fg-base">
      {Array.from({ length: 5 }, (_, i) => (i < rating ? <StarSolid key={i} /> : <Star key={i} className="text-ui-fg-muted" />))}
    </span>
  )
}

function Origin({ review }: { review: Review }) {
  if (review.provenance === "verified_order") return <StatusBadge color="green">Verified purchase</StatusBadge>
  if (review.provenance === "imported") {
    return <StatusBadge color="grey">{review.source ? `Imported from ${review.source}` : "Imported"}</StatusBadge>
  }
  return <StatusBadge color="orange">Demo</StatusBadge>
}
