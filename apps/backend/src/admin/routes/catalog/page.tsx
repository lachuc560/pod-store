import { defineRouteConfig } from "@medusajs/admin-sdk"
import { SquaresPlus } from "@medusajs/icons"
import { Badge, Button, StatusBadge, toast, usePrompt } from "@medusajs/ui"
import { useEffect, useState } from "react"
import {
  Cell,
  DataTable,
  EmptyNote,
  ErrorNote,
  LoadingRows,
  PageHeader,
  Pager,
  Panel,
  SearchBox,
  Segmented,
} from "../../components/kit"
import { adminApi, errorText, useAdminData, useDebounced } from "../../lib/api"
import { count, money } from "../../lib/format"
import { BulkImportPanel } from "./bulk-import-panel"
import {
  EMPTY_FACETS,
  resolvePreviewUrl,
  type CatalogDesignItem,
  type CatalogFacets,
  type CatalogTemplate,
} from "./catalog-types"
import { DesignEditor } from "./design-editor"

export const config = defineRouteConfig({
  label: "Catalog",
  icon: SquaresPlus,
  rank: 2,
})

type ViewMode = "list" | "editor" | "import"
type SourceFilter = "all" | "admin" | "bulk_import" | "repo_seed"

const PAGE_LIMIT = 25

const SOURCE_LABEL = {
  repo_seed: "Repo seed",
  admin: "Admin",
  bulk_import: "Bulk import",
} as const

function formatTemplateSummary(handles: string[]): { shown: string; extra: number } {
  if (handles.length === 0) return { shown: "-", extra: 0 }
  if (handles.length <= 2) return { shown: handles.join(", "), extra: 0 }
  return { shown: handles.slice(0, 2).join(", "), extra: handles.length - 2 }
}

function formatDesignPrice(
  design: CatalogDesignItem,
  templatesByHandle: Map<string, CatalogTemplate>
): string {
  if (design.price_override !== null && Number.isFinite(Number(design.price_override))) {
    return money(design.price_override)
  }
  const prices = design.template_handles
    .map((h) => templatesByHandle.get(h)?.base_price ?? null)
    .filter((p): p is number => typeof p === "number" && Number.isFinite(p) && p > 0)
  if (prices.length === 0) return "-"
  const min = Math.min(...prices)
  const max = Math.max(...prices)
  return min === max ? money(min) : `${money(min)} - ${money(max)}`
}

export default function CatalogPage() {
  const [view, setView] = useState<ViewMode>("list")
  const [editingId, setEditingId] = useState<string | null>(null)
  const [search, setSearch] = useState("")
  const [statusFilter, setStatusFilter] = useState<"all" | "ready" | "draft">("all")
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>("all")
  const [page, setPage] = useState(1)
  const debouncedSearch = useDebounced(search)
  const prompt = usePrompt()

  useEffect(() => {
    setPage(1)
  }, [debouncedSearch, statusFilter, sourceFilter])

  const query = new URLSearchParams()
  query.set("page", String(page))
  query.set("limit", String(PAGE_LIMIT))
  if (debouncedSearch) query.set("q", debouncedSearch)
  if (statusFilter !== "all") query.set("status", statusFilter)
  if (sourceFilter !== "all") query.set("source", sourceFilter)

  const {
    data: designsData,
    error: designsError,
    reload: reloadDesigns,
  } = useAdminData<{ designs: CatalogDesignItem[]; total: number }>(
    `/admin/pod/catalog/designs?${query.toString()}`
  )
  const { data: tplData } = useAdminData<{
    templates: CatalogTemplate[]
    facets?: CatalogFacets
  }>("/admin/pod/catalog/templates")

  const designs = designsData?.designs
  const templates = tplData?.templates ?? []
  const facets = tplData?.facets ?? EMPTY_FACETS
  const templatesByHandle = new Map(templates.map((t) => [t.handle, t]))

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
    <div className="flex flex-col gap-3 pb-12">
      <PageHeader
        title="POD Catalog"
        actions={
          view === "editor" ? undefined : (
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
          )
        }
      >
        Create and manage POD designs, mockups, 300 DPI print files, and bulk imports safely alongside
        repo templates.
      </PageHeader>

      {view === "editor" ? (
        <DesignEditor
          designId={editingId}
          templates={templates}
          facets={facets}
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
                <div className="rounded-lg border border-ui-border-base bg-ui-bg-subtle p-0.5">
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
                <div className="rounded-lg border border-ui-border-base bg-ui-bg-subtle p-0.5">
                  <Segmented
                    label="Source filter"
                    value={sourceFilter}
                    options={[
                      { value: "all", label: "All sources" },
                      { value: "admin", label: "Admin" },
                      { value: "bulk_import", label: "Bulk import" },
                      { value: "repo_seed", label: "Repo seed" },
                    ]}
                    onChange={setSourceFilter}
                  />
                </div>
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
              <>
                <DataTable
                  head={[
                    { label: "Design" },
                    { label: "Source" },
                    { label: "Templates" },
                    { label: "Price" },
                    { label: "Print Files" },
                    { label: "Status" },
                    { label: "Actions", right: true },
                  ]}
                >
                  {designs.map((d) => {
                    const tplSummary = formatTemplateSummary(d.template_handles)
                    return (
                      <tr key={d.id}>
                        <Cell>
                          <div className="flex items-center gap-2.5">
                            {d.art_image_paths[0] ? (
                              <img
                                src={resolvePreviewUrl(d.art_image_paths[0])}
                                alt={d.title}
                                className="h-10 w-10 shrink-0 rounded border border-ui-border-base bg-ui-bg-subtle object-contain"
                              />
                            ) : (
                              <div className="h-10 w-10 shrink-0 rounded border border-ui-border-base bg-ui-bg-subtle" />
                            )}
                            <div className="min-w-0">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingId(d.id)
                                  setView("editor")
                                }}
                                className="text-left font-medium text-ui-fg-base hover:text-ui-fg-interactive hover:underline"
                              >
                                {d.title}
                              </button>
                              <div className="txt-compact-xsmall font-mono text-ui-fg-subtle">
                                {d.uid}
                              </div>
                            </div>
                          </div>
                        </Cell>
                        <Cell>{SOURCE_LABEL[d.source] || d.source}</Cell>
                        <Cell>
                          <div className="flex flex-wrap items-center gap-1">
                            <span>{tplSummary.shown}</span>
                            {tplSummary.extra > 0 && (
                              <Badge color="grey" size="small">
                                +{tplSummary.extra}
                              </Badge>
                            )}
                          </div>
                          <div className="txt-compact-xsmall text-ui-fg-muted">
                            {count(d.products.length)} product(s)
                          </div>
                        </Cell>
                        <Cell className="whitespace-nowrap tabular-nums">
                          {formatDesignPrice(d, templatesByHandle)}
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
                    )
                  })}
                </DataTable>
                <Pager
                  page={page}
                  limit={PAGE_LIMIT}
                  total={designsData?.total ?? 0}
                  onPage={setPage}
                />
              </>
            )}
          </Panel>
        </>
      )}
    </div>
  )
}
