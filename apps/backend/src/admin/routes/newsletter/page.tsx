import { defineRouteConfig } from "@medusajs/admin-sdk"
import { ArrowDownTray, Envelope } from "@medusajs/icons"
import { Button, StatusBadge } from "@medusajs/ui"
import { useState } from "react"
import { Cell, DataTable, EmptyNote, ErrorNote, LoadingRows, PageHeader, Pager, Panel, SearchBox, Segmented } from "../../components/kit"
import { useAdminData, useDebounced } from "../../lib/api"
import { count, dateTime } from "../../lib/format"

type Status = "subscribed" | "unsubscribed" | "all"
interface Data {
  subscribers: Array<{ id: string; email: string; source: string; consented_at: string; unsubscribed_at: string | null }>
  counts: Record<Status | "last_30_days", number>
  total: number
  limit: number
}

export const config = defineRouteConfig({ label: "Newsletter", icon: Envelope, rank: 6 })

const SOURCE: Record<string, string> = { "storefront-footer": "Website footer", checkout: "Checkout" }

export default function NewsletterPage() {
  const [status, setStatus] = useState<Status>("subscribed")
  const [search, setSearch] = useState("")
  const [page, setPage] = useState(1)
  const q = useDebounced(search).trim()
  const filter = new URLSearchParams({ status, ...(q ? { q } : {}) })
  const { data, error, reload } = useAdminData<Data>(`/admin/newsletter?${filter}&page=${page}`)

  return (
    <div className="flex flex-col gap-3">
      <PageHeader
        title="Newsletter"
        actions={
          <Button size="small" variant="secondary" asChild>
            <a href={`/admin/newsletter/export?${filter}`} download>
              <ArrowDownTray /> Export {data ? count(data.total) : ""} as CSV
            </a>
          </Button>
        }
      >
        {data && `${count(data.counts.last_30_days)} signed up in the last 30 days. `}
        The export contains the list below. People who unsubscribed are only included if you pick them.
      </PageHeader>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Segmented
          label="Subscriber status"
          value={status}
          options={[
            { value: "subscribed", label: "Subscribed", count: data?.counts.subscribed },
            { value: "unsubscribed", label: "Unsubscribed", count: data?.counts.unsubscribed },
            { value: "all", label: "All", count: data?.counts.all },
          ]}
          onChange={(v) => {
            setStatus(v)
            setPage(1)
          }}
        />
        <SearchBox
          label="Search by email"
          value={search}
          onChange={(v) => {
            setSearch(v)
            setPage(1)
          }}
        />
      </div>
      {status !== "subscribed" && (data?.counts.unsubscribed ?? 0) > 0 && (
        <p className="txt-small px-1 text-ui-tag-orange-text">
          This list includes people who asked to stop. Do not send them marketing email.
        </p>
      )}
      {error && <ErrorNote message={error} onRetry={() => void reload()} />}
      <Panel flush>
        {!data ? (
          error ? null : <LoadingRows />
        ) : data.subscribers.length === 0 ? (
          <EmptyNote title={q ? "No address matches your search" : "Nobody here yet"}>
            {!q && status === "subscribed" && "People who sign up in the website footer appear here."}
          </EmptyNote>
        ) : (
          <DataTable head={[{ label: "Email" }, { label: "Signed up" }, { label: "Where" }, { label: "Status" }]}>
            {data.subscribers.map((s) => (
              <tr key={s.id}>
                <Cell className="break-all text-ui-fg-base">{s.email}</Cell>
                <Cell className="whitespace-nowrap">{dateTime(s.consented_at)}</Cell>
                <Cell>{SOURCE[s.source] ?? s.source}</Cell>
                <Cell>
                  <StatusBadge color={s.unsubscribed_at ? "grey" : "green"}>
                    {s.unsubscribed_at ? `Unsubscribed ${dateTime(s.unsubscribed_at)}` : "Subscribed"}
                  </StatusBadge>
                </Cell>
              </tr>
            ))}
          </DataTable>
        )}
        {data && <Pager page={page} limit={data.limit} total={data.total} onPage={setPage} />}
      </Panel>
    </div>
  )
}
