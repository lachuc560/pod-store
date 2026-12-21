import { defineRouteConfig } from "@medusajs/admin-sdk"
import { SquaresPlus } from "@medusajs/icons"
import { Button, StatusBadge, toast, usePrompt } from "@medusajs/ui"
import { useState } from "react"
import {
  Cell,
  DataTable,
  EmptyNote,
  ErrorNote,
  LoadingRows,
  PageHeader,
  Panel,
  SearchBox,
  Segmented,
} from "../../components/kit"
import { adminApi, errorText, useAdminData, useDebounced } from "../../lib/api"
import { count } from "../../lib/format"
import { BulkImportPanel } from "./bulk-import-panel"
import type { CatalogDesignItem, CatalogTemplate } from "./catalog-types"
import { DesignEditor } from "./design-editor"

export const config = defineRouteConfig({
  label: "Catalog",
  icon: SquaresPlus,
  rank: 2,
})

type ViewMode = "list" | "editor" | "import"

const SOURCE_LABEL = {
  repo_seed: "Repo seed",
  admin: "Admin",
  bulk_import: "Bulk import",
} as const

function resolvePreviewUrl(raw: string): string {
  const trimmed = String(raw || "").trim()
  if (!trimmed) return ""
  if (trimmed.startsWith("/") || /^https?:\/\//i.test(trimmed)) return trimmed
  return `/${trimmed}`
}

export default function CatalogPage() {
  const [view, setView] = useState<ViewMode>("list")
  const [editingId, setEditingId] = useState<string | null>(null)
  const [search, setSearch] = useState("")
  const [statusFilter, setStatusFilter] = useState<"all" | "ready" | "draft">("all")
  const debouncedSearch = useDebounced(search)
  const prompt = usePrompt()

  const query = new URLSearchParams()
  if (debouncedSearch) query.set("q", debouncedSearch)
  if (statusFilter !== "all") query.set("status", statusFilter)

  const {
    data: designsData,
    error: designsError,
    reload: reloadDesigns,
  } = useAdminData<{ designs: CatalogDesignItem[]; total: number }>(
    `/admin/pod/catalog/designs?${query.toString()}`
  )
  const { data: tplData } = useAdminData<{ templates: CatalogTemplate[] }>(
    "/admin/pod/catalog/templates"
  )

  const designs = designsData?.designs
  const templates = tplData?.templates ?? []

  async function unpublishDesign(item: CatalogDesignItem) {
    const ok = await prompt({
      title: `Move "${item.title}" to Draft?`,
      description: "Linked storefront products will be hidden until republished.",
      confirmText: "Move to Draft",
      cancelText: "Keep Published",
      variant: "confirmation",
    })
    if (!ok) return
    try {
      await adminApi(`/admin/pod/catalog/designs/${item.id}`, { method: "DELETE" })
      toast.success("Design moved to Draft")
      await reloadDesigns()
    } catch (err) {
      toast.error(errorText(err))
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <PageHeader
        title="POD Catalog"
        actions={
          <div className="flex flex-wrap gap-2">
            <Button
              variant={view === "import" ? "primary" : "secondary"}
              onClick={() => setView(view === "import" ? "list" : "import")}
            >
              {view === "import" ? "Back to Catalog" : "Bulk Import"}
            </Button>
            <Button
              onClick={() => {
                setEditingId(null)
                setView("editor")
              }}
            >
              New Design
            </Button>
          </div>
        }
      >
        Create and manage POD designs, mockups, 300 DPI print files, and bulk imports safely alongside
        repo templates.
      </PageHeader>

      {view === "editor" ? (
        <DesignEditor
          designId={editingId}
          templates={templates}
          onSaved={() => {
            setView("list")
            void reloadDesigns()
          }}
          onCancel={() => setView("list")}
        />
      ) : view === "import" ? (
        <BulkImportPanel
          onImported={() => {
            setView("list")
            void reloadDesigns()
          }}
        />
      ) : (
        <>
          {designsError && <ErrorNote message={designsError} onRetry={() => void reloadDesigns()} />}

          <Panel
            title={`Designs (${count(designsData?.total ?? 0)})`}
            aside={
              <div className="flex flex-wrap items-center gap-2">
                <SearchBox value={search} onChange={setSearch} label="Search title or UID" />
                <Segmented
                  label="Status filter"
                  value={statusFilter}
                  options={[
                    { value: "all", label: "All" },
                    { value: "ready", label: "Published" },
                    { value: "draft", label: "Draft" },
                  ]}
                  onChange={setStatusFilter}
                />
              </div>
            }
            flush
          >
            {!designs ? (
              designsError ? null : <LoadingRows rows={6} />
            ) : designs.length === 0 ? (
              <EmptyNote title="No matching designs">
                Create a new design or run Bulk Import to add products.
              </EmptyNote>
            ) : (
              <DataTable
                head={[
                  { label: "Design" },
                  { label: "Source" },
                  { label: "Templates" },
                  { label: "Print Files" },
                  { label: "Status" },
                  { label: "Actions", right: true },
                ]}
              >
                {designs.map((d) => (
                  <tr key={d.id}>
                    <Cell>
                      <div className="flex items-center gap-2.5">
                        {d.art_image_paths[0] ? (
                          <img
                            src={resolvePreviewUrl(d.art_image_paths[0])}
                            alt={d.title}
                            className="h-10 w-10 rounded border border-ui-border-base object-cover"
                          />
                        ) : (
                          <div className="h-10 w-10 rounded border border-ui-border-base bg-ui-bg-subtle" />
                        )}
                        <div className="min-w-0">
                          <div className="font-medium text-ui-fg-base">{d.title}</div>
                          <div className="txt-compact-xsmall font-mono text-ui-fg-subtle">
                            {d.uid}
                          </div>
                        </div>
                      </div>
                    </Cell>
                    <Cell>{SOURCE_LABEL[d.source] || d.source}</Cell>
                    <Cell>
                      {d.template_handles.length > 0 ? d.template_handles.join(", ") : "-"}
                    </Cell>
                    <Cell>
                      {d.print_mode === "text-only"
                        ? "Text only"
                        : `${Object.keys(d.print_art || {}).length} file(s)`}
                    </Cell>
                    <Cell>
                      <StatusBadge color={d.status === "ready" ? "green" : "orange"}>
                        {d.status === "ready" ? "Published" : "Draft"}
                      </StatusBadge>
                      {!d.publishability.publishable && d.status === "draft" && (
                        <span className="txt-compact-xsmall mt-0.5 block text-ui-fg-muted">
                          {d.publishability.blockers.length} blocker(s)
                        </span>
                      )}
                    </Cell>
                    <Cell right>
                      <div className="flex justify-end gap-1.5">
                        <Button
                          size="small"
                          variant="secondary"
                          onClick={() => {
                            setEditingId(d.id)
                            setView("editor")
                          }}
                        >
                          Edit
                        </Button>
                        {d.status === "ready" && (
                          <Button
                            size="small"
                            variant="secondary"
                            onClick={() => void unpublishDesign(d)}
                          >
                            Unpublish
                          </Button>
                        )}
                      </div>
                    </Cell>
                  </tr>
                ))}
              </DataTable>
            )}
          </Panel>
        </>
      )}
    </div>
  )
}
