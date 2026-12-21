import { defineRouteConfig } from "@medusajs/admin-sdk"
import { BuildingStorefront } from "@medusajs/icons"
import { Alert, Button, StatusBadge, toast, usePrompt } from "@medusajs/ui"
import { useState } from "react"
import { Cell, DataTable, EmptyNote, ErrorNote, LoadingRows, PageHeader, Panel } from "../../components/kit"
import { adminApi, ApiError, errorText, useAdminData } from "../../lib/api"
import { count } from "../../lib/format"

interface Supplier {
  id: string
  code: string
  name: string
  mode: "dry-run" | "manual" | "live"
  active: boolean
  submissions_paused: boolean
  consecutive_poll_failures: number
  supplier_unreachable: boolean
  last_poll_error: string | null
  ship_from_countries: string[]
  adapter_key: string
  effective_adapter_key: string
  key_status: "set" | "not_set" | "not_required"
  required_env_vars: string[]
  source_counts: { total: number; active: number; placeholder: number }
}
interface Diff {
  ok: boolean
  applied: boolean
  errors: string[]
  summary: Record<string, number>
  changes: Array<{ entity: "supplier" | "supply_source"; action: "create" | "update" | "deactivate"; identity: string; detail: string }>
}

export const config = defineRouteConfig({ label: "Suppliers", icon: BuildingStorefront, rank: 5 })

const MODE = {
  live: { label: "Live", color: "green", help: "Real orders are sent." },
  manual: { label: "By hand", color: "blue", help: "You download a file and upload it at the supplier." },
  "dry-run": { label: "Dry run", color: "orange", help: "Simulated. Nothing is printed." },
} as const

export default function SuppliersPage() {
  const { data, error, reload } = useAdminData<{ suppliers: Supplier[] }>("/admin/fulfil/suppliers")
  const suppliers = data?.suppliers
  const active = (suppliers ?? []).filter((s) => s.active)
  const real = active.filter((s) => s.mode !== "dry-run")
  const placeholders = active.reduce((sum, s) => sum + s.source_counts.placeholder, 0)

  return (
    <div className="flex flex-col gap-3">
      <PageHeader title="Suppliers">Who prints and ships each order, and whether the connection is real.</PageHeader>
      {error && <ErrorNote message={error} onRetry={() => void reload()} />}
      {suppliers && active.length > 0 && real.length === 0 && (
        <Alert variant="warning">
          Every active supplier is in dry-run mode, so no order is really being printed. Set a supplier to live or manual in
          data/suppliers/suppliers.json, then import it below.
        </Alert>
      )}
      {placeholders > 0 && (
        <Alert variant="warning">
          {count(placeholders)} supply rows still have sample costs and SKUs. Margins are not real until you import the supplier's own price list.
        </Alert>
      )}
      <Panel flush>
        {!suppliers ? (
          error ? null : <LoadingRows rows={3} />
        ) : suppliers.length === 0 ? (
          <EmptyNote title="No suppliers yet">Import them from the data files below.</EmptyNote>
        ) : (
          <DataTable
            head={[{ label: "Supplier" }, { label: "Mode" }, { label: "API key" }, { label: "Connection" }, { label: "Ships from" }, { label: "Supply rows", right: true }]}
          >
            {suppliers.map((s) => (
              <tr key={s.id}>
                <Cell>
                  <span className="block font-medium text-ui-fg-base">{s.name}</span>
                  {s.code}
                  {!s.active && ", inactive"}
                  {s.submissions_paused && <span className="block text-ui-tag-orange-text">Submissions paused</span>}
                </Cell>
                <Cell>
                  <StatusBadge color={MODE[s.mode].color}>{MODE[s.mode].label}</StatusBadge>
                  <span className="mt-1 block">{MODE[s.mode].help}</span>
                </Cell>
                <Cell>
                  {s.key_status === "set" ? (
                    "Set"
                  ) : s.key_status === "not_required" ? (
                    "Not needed"
                  ) : (
                    <>
                      <span className={s.mode === "live" ? "text-ui-tag-red-text" : undefined}>
                        Missing{s.mode === "live" ? ", orders are blocked" : ""}
                      </span>
                      {s.required_env_vars.length > 0 && (
                        <span className="txt-compact-xsmall block break-all text-ui-fg-muted">{s.required_env_vars.join(", ")}</span>
                      )}
                    </>
                  )}
                </Cell>
                <Cell>
                  {s.mode !== "live" ? (
                    "Not connected"
                  ) : s.supplier_unreachable ? (
                    <>
                      <StatusBadge color="red">Not responding</StatusBadge>
                      <span className="mt-1 block max-w-64 break-words">
                        {s.consecutive_poll_failures} failed checks. {s.last_poll_error}
                      </span>
                    </>
                  ) : (
                    <StatusBadge color="green">Working</StatusBadge>
                  )}
                </Cell>
                <Cell>{s.ship_from_countries.join(", ") || "-"}</Cell>
                <Cell right>
                  <span className="text-ui-fg-base">{count(s.source_counts.active)}</span>
                  {s.source_counts.total !== s.source_counts.active && ` of ${count(s.source_counts.total)}`}
                  {s.source_counts.placeholder > 0 && (
                    <span className="block text-ui-tag-orange-text">{count(s.source_counts.placeholder)} with sample data</span>
                  )}
                </Cell>
              </tr>
            ))}
          </DataTable>
        )}
      </Panel>
      <SupplierImport onApplied={reload} />
    </div>
  )
}

function SupplierImport({ onApplied }: { onApplied: () => Promise<void> }) {
  const [busy, setBusy] = useState<"check" | "apply" | null>(null)
  const [diff, setDiff] = useState<Diff | null>(null)
  const [error, setError] = useState<string | null>(null)
  const prompt = usePrompt()

  async function run(apply: boolean) {
    if (apply) {
      const ok = await prompt({
        title: `Apply ${diff?.changes.length ?? 0} changes?`,
        description: "New orders use the new suppliers, costs, and SKUs right away.",
        confirmText: "Apply changes",
        cancelText: "Not yet",
        variant: "confirmation",
      })
      if (!ok) return
    }
    setBusy(apply ? "apply" : "check")
    setError(null)
    try {
      const res = await adminApi<{ diff: Diff }>("/admin/fulfil/suppliers/import", { method: "POST", body: { apply } })
      setDiff(res.diff)
      if (apply && res.diff.applied) {
        toast.success("Supplier data updated")
        await onApplied()
      }
    } catch (err) {
      // A file with mistakes comes back as an error that still carries the list of mistakes.
      const failed = err instanceof ApiError ? (err.body.diff as Diff | undefined) : undefined
      if (failed) setDiff(failed)
      else setError(errorText(err))
    } finally {
      setBusy(null)
    }
  }

  const canApply = Boolean(diff?.ok && !diff.applied && diff.changes.length > 0)
  return (
    <Panel
      title="Update supplier data"
      aside={
        <div className="flex gap-2">
          <Button size="small" variant="secondary" isLoading={busy === "check"} disabled={busy !== null} onClick={() => void run(false)}>
            Check for changes
          </Button>
          {canApply && (
            <Button size="small" isLoading={busy === "apply"} disabled={busy !== null} onClick={() => void run(true)}>
              Apply {count(diff!.changes.length)} changes
            </Button>
          )}
        </div>
      }
      flush
    >
      <div className="txt-small flex flex-col gap-2 px-4 py-3 text-ui-fg-subtle">
        <p>
          Reads data/suppliers/suppliers.json and data/suppliers/sources/*.csv on the server. Checking changes nothing.
        </p>
        {error && <ErrorNote message={error} />}
        {diff && diff.errors.length > 0 && (
          <Alert variant="error">
            The files have mistakes, so nothing was imported.
            <ul className="mt-1 list-disc pl-4">
              {diff.errors.slice(0, 50).map((e, i) => (
                <li key={i}>{e}</li>
              ))}
            </ul>
          </Alert>
        )}
        {diff?.ok && diff.changes.length === 0 && <p className="text-ui-fg-base">The database already matches the files.</p>}
        {diff?.applied && diff.changes.length > 0 && <p className="text-ui-fg-base">{count(diff.changes.length)} changes applied.</p>}
      </div>
      {diff?.ok && diff.changes.length > 0 && (
        <div className="max-h-80 overflow-auto border-t border-ui-border-base">
          <DataTable head={[{ label: "Change" }, { label: "What" }, { label: "Detail" }]}>
            {diff.changes.map((c, i) => (
              <tr key={i}>
                <Cell className="whitespace-nowrap text-ui-fg-base">
                  {{ create: "Add", update: "Update", deactivate: "Turn off" }[c.action]} {c.entity === "supplier" ? "supplier" : "supply row"}
                </Cell>
                <Cell className="break-all">{c.identity}</Cell>
                <Cell>{c.detail}</Cell>
              </tr>
            ))}
          </DataTable>
        </div>
      )}
    </Panel>
  )
}
