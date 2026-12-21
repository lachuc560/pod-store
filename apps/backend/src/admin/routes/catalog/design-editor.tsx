import { Alert, Badge, Button, Input, Label, StatusBadge, Textarea, clx, toast } from "@medusajs/ui"
import { useEffect, useMemo, useRef, useState } from "react"
import { Panel } from "../../components/kit"
import { adminApi, adminUpload, errorText } from "../../lib/api"
import { money } from "../../lib/format"
import {
  resolvePreviewUrl,
  type CatalogDesignItem,
  type CatalogFacets,
  type CatalogTemplate,
  type PrintBox,
} from "./catalog-types"
import { PrintBoxEditor } from "./print-box-editor"

interface DesignEditorProps {
  designId: string | null
  templates: CatalogTemplate[]
  facets: CatalogFacets
  onSaved: () => void
  onCancel: () => void
}

type FacetGroup = keyof CatalogFacets

const FACET_GROUPS: Array<{ key: FacetGroup; label: string }> = [
  { key: "recipient", label: "Recipient" },
  { key: "occasion", label: "Occasion" },
  { key: "interest", label: "Interest" },
  { key: "style", label: "Style" },
]

function deriveSlug(raw: string): string {
  const s = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 62)
    .replace(/-+$/g, "")
  return s.length >= 2 ? s : ""
}

export function DesignEditor({
  designId,
  templates,
  facets,
  onSaved,
  onCancel,
}: DesignEditorProps) {
  const isNew = !designId
  const didInitDefaultTemplate = useRef(false)

  const [loading, setLoading] = useState(!isNew)
  const [saving, setSaving] = useState(false)
  const [uploadingMockup, setUploadingMockup] = useState(false)
  const [mockupDragOver, setMockupDragOver] = useState(false)
  const [uploadingPrintFor, setUploadingPrintFor] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const [uid, setUid] = useState("")
  const [title, setTitle] = useState("")
  const [pitch, setPitch] = useState("")
  const [templateFilter, setTemplateFilter] = useState("")
  const [selectedTemplates, setSelectedTemplates] = useState<string[]>([])
  const [printMode, setPrintMode] = useState<"art-and-text" | "text-only">("art-and-text")
  const [status, setStatus] = useState<"draft" | "ready">("draft")
  const [priceOverride, setPriceOverride] = useState("")
  const [compareAtOverride, setCompareAtOverride] = useState("")
  const [externalRef, setExternalRef] = useState("")
  const [tags, setTags] = useState<CatalogFacets>({
    recipient: [],
    occasion: [],
    interest: [],
    style: [],
  })
  const [mockups, setMockups] = useState<string[]>([])
  const [printArt, setPrintArt] = useState<Record<string, string>>({})
  const [printBox, setPrintBox] = useState<PrintBox>({ x: 15, y: 15, w: 70, h: 70 })
  const [serverBlockers, setServerBlockers] = useState<string[]>([])

  useEffect(() => {
    if (!isNew || didInitDefaultTemplate.current || templates.length === 0) return
    const firstUs = templates.find((t) => t.us_supply_count > 0) || templates[0]
    if (firstUs) {
      setSelectedTemplates([firstUs.handle])
      didInitDefaultTemplate.current = true
    }
  }, [isNew, templates])

  useEffect(() => {
    if (!designId) return
    let active = true
    setLoading(true)
    adminApi<{ design: CatalogDesignItem }>(`/admin/pod/catalog/designs/${designId}`)
      .then((res) => {
        if (!active) return
        const d = res.design
        setUid(d.uid)
        setTitle(d.title)
        setPitch(d.pitch)
        setSelectedTemplates(d.template_handles || [])
        setPrintMode(d.print_mode || "art-and-text")
        setStatus(d.status || "draft")
        setPriceOverride(d.price_override !== null ? String(d.price_override) : "")
        setCompareAtOverride(
          d.compare_at_price_override !== null ? String(d.compare_at_price_override) : ""
        )
        setExternalRef(d.external_ref || "")
        setTags({
          recipient: d.tags?.recipient || [],
          occasion: d.tags?.occasion || [],
          interest: d.tags?.interest || [],
          style: d.tags?.style || [],
        })
        setMockups(d.art_image_paths || [])
        setPrintArt(d.print_art || {})
        const stage = (d.overrides as { stage?: { print_box?: PrintBox } } | null)?.stage
        if (stage?.print_box) {
          setPrintBox(stage.print_box)
        }
        setServerBlockers(d.publishability?.blockers || [])
        setLoading(false)
      })
      .catch((err) => {
        if (!active) return
        setError(errorText(err))
        setLoading(false)
      })
    return () => {
      active = false
    }
  }, [designId])

  const effectiveUid = (uid.trim() || deriveSlug(title)).toLowerCase()

  const selectedTemplateRecords = useMemo(
    () =>
      selectedTemplates
        .map((h) => templates.find((t) => t.handle === h))
        .filter((t): t is CatalogTemplate => Boolean(t)),
    [selectedTemplates, templates]
  )

  const filteredTemplates = useMemo(() => {
    const q = templateFilter.trim().toLowerCase()
    if (!q) return templates
    return templates.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.handle.toLowerCase().includes(q) ||
        t.product_type.toLowerCase().includes(q)
    )
  }, [templates, templateFilter])

  const priceRangeText = useMemo(() => {
    const parsedOverride = priceOverride.trim() ? Number(priceOverride) : null
    if (parsedOverride !== null && Number.isFinite(parsedOverride) && parsedOverride > 0) {
      return money(parsedOverride)
    }
    const basePrices = selectedTemplateRecords
      .map((t) => t.base_price)
      .filter((p): p is number => typeof p === "number" && Number.isFinite(p) && p > 0)
    if (basePrices.length === 0) return "N/A"
    const min = Math.min(...basePrices)
    const max = Math.max(...basePrices)
    return min === max ? money(min) : `${money(min)} - ${money(max)}`
  }, [priceOverride, selectedTemplateRecords])

  const pricingError = useMemo(() => {
    const pRaw = priceOverride.trim()
    const cRaw = compareAtOverride.trim()
    const parsedPrice = pRaw ? Number(pRaw) : null
    if (pRaw && (!Number.isFinite(parsedPrice) || (parsedPrice ?? 0) <= 0)) {
      return "Selling price override must be greater than 0."
    }
    const parsedCompare = cRaw ? Number(cRaw) : null
    if (cRaw && (!Number.isFinite(parsedCompare) || (parsedCompare ?? 0) <= 0)) {
      return "Compare-at price must be greater than 0."
    }
    if (parsedCompare !== null) {
      const basePrices = selectedTemplateRecords
        .map((t) => t.base_price)
        .filter((p): p is number => typeof p === "number" && p > 0)
      const floorPrice =
        parsedPrice !== null ? parsedPrice : basePrices.length > 0 ? Math.min(...basePrices) : 0
      if (floorPrice > 0 && parsedCompare <= floorPrice) {
        return `Compare-at price must be greater than selling price (${money(floorPrice)}).`
      }
    }
    return null
  }, [priceOverride, compareAtOverride, selectedTemplateRecords])

  const readinessItems = useMemo(() => {
    const hasTitle = title.trim().length > 0 && title.trim().length <= 70
    const hasPitch = pitch.trim().length > 0
    const hasTemplates = selectedTemplates.length > 0
    const missingSupply = selectedTemplateRecords.filter((t) => t.us_supply_count === 0)
    const hasUsSupply = hasTemplates && missingSupply.length === 0
    const hasMockup = mockups.length > 0
    const missingPrintPngs =
      printMode === "art-and-text"
        ? selectedTemplates.filter((h) => !printArt[h]?.trim() && !printArt.default?.trim())
        : []
    const hasPrintFiles = printMode === "text-only" || (hasTemplates && missingPrintPngs.length === 0)
    const hasValidPricing = !pricingError

    return [
      {
        id: "sec-basic",
        label: "Title (1-70 chars)",
        ok: hasTitle,
        detail: hasTitle ? `${title.trim().length}/70 chars` : "Required",
      },
      {
        id: "sec-basic",
        label: "Short description",
        ok: hasPitch,
        detail: hasPitch ? "Ready" : "Required",
      },
      {
        id: "sec-templates",
        label: "Product templates & US supply",
        ok: hasTemplates && hasUsSupply,
        detail: !hasTemplates
          ? "Select at least 1"
          : !hasUsSupply
            ? `${missingSupply.map((t) => t.name).join(", ")} missing US supply`
            : `${selectedTemplates.length} selected`,
      },
      {
        id: "sec-mockups",
        label: "Mockup image",
        ok: hasMockup,
        detail: hasMockup ? `${mockups.length} uploaded` : "Upload at least 1",
      },
      {
        id: "sec-print-files",
        label: printMode === "text-only" ? "Print mode (Text only)" : "300 DPI PNG files",
        ok: hasPrintFiles,
        detail:
          printMode === "text-only"
            ? "Generated at checkout"
            : hasPrintFiles
              ? `${selectedTemplates.length}/${selectedTemplates.length} attached`
              : `${missingPrintPngs.length} missing`,
      },
      {
        id: "sec-pricing",
        label: "Pricing",
        ok: hasValidPricing,
        detail: pricingError || priceRangeText,
      },
    ]
  }, [
    title,
    pitch,
    selectedTemplates,
    selectedTemplateRecords,
    mockups,
    printMode,
    printArt,
    pricingError,
    priceRangeText,
  ])

  const clientBlockers = readinessItems.filter((item) => !item.ok)
  const canSaveDraft =
    !saving &&
    title.trim().length > 0 &&
    title.trim().length <= 70 &&
    pitch.trim().length > 0 &&
    selectedTemplates.length > 0 &&
    !pricingError
  const canPublish = canSaveDraft && clientBlockers.length === 0

  function scrollToSection(id: string) {
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" })
  }

  function toggleTemplate(handle: string) {
    setSelectedTemplates((prev) =>
      prev.includes(handle) ? prev.filter((h) => h !== handle) : [...prev, handle]
    )
  }

  function toggleTag(group: FacetGroup, value: string) {
    setTags((prev) => {
      const current = prev[group]
      const next = current.includes(value)
        ? current.filter((v) => v !== value)
        : [...current, value]
      return { ...prev, [group]: next }
    })
  }

  function setPrimaryMockup(index: number) {
    if (index <= 0 || index >= mockups.length) return
    setMockups((prev) => {
      const target = prev[index]
      if (!target) return prev
      return [target, ...prev.filter((_, i) => i !== index)]
    })
  }

  async function handleMockupFiles(files: FileList | File[] | null) {
    const list = files ? Array.from(files).filter((f) => f.type.startsWith("image/")) : []
    if (list.length === 0) return
    setUploadingMockup(true)
    setError(null)
    try {
      const uploaded: string[] = []
      for (const file of list) {
        const fd = new FormData()
        fd.append("file", file)
        const res = await adminUpload<{ url: string }>("/admin/pod/catalog/media?kind=mockup", fd)
        uploaded.push(res.url)
      }
      setMockups((prev) => [...prev, ...uploaded])
      toast.success(
        uploaded.length === 1 ? "Mockup uploaded" : `${uploaded.length} mockups uploaded`
      )
    } catch (err) {
      setError(errorText(err))
    } finally {
      setUploadingMockup(false)
    }
  }

  async function handlePrintArtUpload(templateHandle: string, file: File | null) {
    if (!file) return
    setUploadingPrintFor(templateHandle)
    setError(null)
    try {
      const fd = new FormData()
      fd.append("file", file)
      const res = await adminUpload<{ storage_key: string; width: number; height: number }>(
        `/admin/pod/catalog/media?kind=print_art&template_handle=${encodeURIComponent(templateHandle)}`,
        fd
      )
      setPrintArt((prev) => ({ ...prev, [templateHandle]: res.storage_key }))
      toast.success(`300 DPI PNG attached (${res.width}x${res.height}px)`)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setUploadingPrintFor(null)
    }
  }

  async function save(nextStatus: "draft" | "ready") {
    setSaving(true)
    setError(null)
    try {
      const payload = {
        ...(isNew && uid.trim() ? { uid: uid.trim() } : {}),
        title: title.trim(),
        pitch: pitch.trim(),
        templates: selectedTemplates,
        print_mode: printMode,
        status: nextStatus,
        art_image_paths: mockups,
        print_art: Object.keys(printArt).length > 0 ? printArt : null,
        price_override: priceOverride.trim() ? Number(priceOverride) : null,
        compare_at_price_override: compareAtOverride.trim() ? Number(compareAtOverride) : null,
        external_ref: externalRef.trim() || null,
        tags,
        overrides:
          mockups[0] !== undefined
            ? {
                stage: {
                  image: mockups[0],
                  ratio: 1,
                  area: { x: 0, y: 0, w: 100, h: 100 },
                  print_box: printBox,
                },
              }
            : null,
      }

      if (isNew) {
        await adminApi("/admin/pod/catalog/designs", { method: "POST", body: payload })
        toast.success(nextStatus === "ready" ? "Design published to storefront" : "Draft saved")
      } else {
        await adminApi(`/admin/pod/catalog/designs/${designId}`, {
          method: "PATCH",
          body: payload,
        })
        toast.success(nextStatus === "ready" ? "Design published" : "Draft updated")
      }
      onSaved()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return (
      <Panel title="Loading design">
        <p className="txt-small text-ui-fg-subtle">Loading catalog item...</p>
      </Panel>
    )
  }

  const attachedCount = selectedTemplates.filter(
    (h) => Boolean(printArt[h]?.trim() || printArt.default?.trim())
  ).length

  return (
    <div className="flex flex-col gap-4 pb-12">
      {/* Top quick action bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-ui-border-base bg-ui-bg-base px-4 py-3 shadow-borders-base">
        <div className="flex flex-wrap items-center gap-2.5">
          <Button size="small" variant="secondary" disabled={saving} onClick={onCancel}>
            Back to catalog
          </Button>
          <span className="txt-compact-medium-plus text-ui-fg-base">
            {isNew ? "New POD Design" : title || uid}
          </span>
          <StatusBadge color={status === "ready" ? "green" : "orange"}>
            {status === "ready" ? "Published" : "Draft"}
          </StatusBadge>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="small"
            variant="secondary"
            disabled={!canSaveDraft}
            isLoading={saving}
            onClick={() => void save("draft")}
          >
            Save Draft
          </Button>
          <Button
            size="small"
            disabled={!canPublish}
            isLoading={saving}
            onClick={() => void save("ready")}
          >
            Publish
          </Button>
        </div>
      </div>

      {error && <Alert variant="error">{error}</Alert>}

      {serverBlockers.length > 0 && status === "draft" && (
        <Alert variant="warning">
          Server publish check ({serverBlockers.length} item(s)):
          <ul className="mt-1 list-disc pl-4">
            {serverBlockers.map((b, idx) => (
              <li key={idx}>{b}</li>
            ))}
          </ul>
        </Alert>
      )}

      {/* Two-column workbench */}
      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
        {/* Main left column */}
        <div className="flex min-w-0 flex-col gap-4">
          <div id="sec-basic">
            <Panel title="Basic Details">
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <Label htmlFor="cat-title">Title</Label>
                    <span
                      className={clx(
                        "txt-compact-xsmall tabular-nums",
                        title.length >= 65 ? "text-ui-tag-orange-text" : "text-ui-fg-subtle"
                      )}
                    >
                      {title.length}/70
                    </span>
                  </div>
                  <Input
                    id="cat-title"
                    value={title}
                    maxLength={70}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="e.g. Custom Mountain Dog Ceramic Mug"
                  />
                </div>

                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="cat-uid">URL Handle / UID</Label>
                  <Input
                    id="cat-uid"
                    value={uid}
                    disabled={!isNew}
                    onChange={(e) => setUid(e.target.value)}
                    placeholder="Auto-generated from title if blank"
                  />
                  {effectiveUid && (
                    <span className="txt-compact-xsmall font-mono text-ui-fg-subtle">
                      Slug: {effectiveUid}
                    </span>
                  )}
                </div>

                <div className="flex flex-col gap-1.5 md:col-span-2">
                  <Label htmlFor="cat-pitch">Short Description / Pitch</Label>
                  <Textarea
                    id="cat-pitch"
                    rows={2}
                    value={pitch}
                    onChange={(e) => setPitch(e.target.value)}
                    placeholder="Describe the design and personalization options for shoppers."
                  />
                </div>

                <div className="flex flex-col gap-1.5 md:col-span-2">
                  <Label>Print Mode</Label>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <button
                      type="button"
                      aria-pressed={printMode === "art-and-text"}
                      onClick={() => setPrintMode("art-and-text")}
                      className={clx(
                        "flex flex-col items-start gap-1 rounded-lg border p-3 text-left transition-fg",
                        printMode === "art-and-text"
                          ? "border-ui-border-interactive bg-ui-bg-interactive/5 ring-1 ring-ui-border-interactive"
                          : "border-ui-border-base bg-ui-bg-base hover:bg-ui-bg-base-hover"
                      )}
                    >
                      <div className="flex w-full items-center justify-between gap-2">
                        <span className="txt-compact-small-plus text-ui-fg-base">
                          Artwork + Text
                        </span>
                        {printMode === "art-and-text" && (
                          <Badge color="blue" size="small">
                            Active
                          </Badge>
                        )}
                      </div>
                      <span className="txt-compact-xsmall text-ui-fg-subtle">
                        Upload a 300 DPI transparent PNG for each selected template.
                      </span>
                    </button>

                    <button
                      type="button"
                      aria-pressed={printMode === "text-only"}
                      onClick={() => setPrintMode("text-only")}
                      className={clx(
                        "flex flex-col items-start gap-1 rounded-lg border p-3 text-left transition-fg",
                        printMode === "text-only"
                          ? "border-ui-border-interactive bg-ui-bg-interactive/5 ring-1 ring-ui-border-interactive"
                          : "border-ui-border-base bg-ui-bg-base hover:bg-ui-bg-base-hover"
                      )}
                    >
                      <div className="flex w-full items-center justify-between gap-2">
                        <span className="txt-compact-small-plus text-ui-fg-base">Text Only</span>
                        {printMode === "text-only" && (
                          <Badge color="blue" size="small">
                            Active
                          </Badge>
                        )}
                      </div>
                      <span className="txt-compact-xsmall text-ui-fg-subtle">
                        Generated from shopper text at checkout. No print PNG required.
                      </span>
                    </button>
                  </div>
                </div>
              </div>
            </Panel>
          </div>

          <div id="sec-templates">
            <Panel
              title="Product Templates (1 Design x N Products)"
              aside={
                <div className="flex items-center gap-2">
                  <Badge color={selectedTemplates.length > 0 ? "blue" : "grey"} size="small">
                    {selectedTemplates.length} selected
                  </Badge>
                  {selectedTemplates.length > 0 && (
                    <Button
                      size="small"
                      variant="transparent"
                      onClick={() => setSelectedTemplates([])}
                    >
                      Clear
                    </Button>
                  )}
                </div>
              }
            >
              <div className="flex flex-col gap-3">
                <Input
                  type="search"
                  size="small"
                  aria-label="Filter templates"
                  placeholder="Filter templates by name or type..."
                  value={templateFilter}
                  onChange={(e) => setTemplateFilter(e.target.value)}
                />

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {filteredTemplates.map((tpl) => {
                    const active = selectedTemplates.includes(tpl.handle)
                    return (
                      <button
                        key={tpl.handle}
                        type="button"
                        aria-pressed={active}
                        onClick={() => toggleTemplate(tpl.handle)}
                        className={clx(
                          "flex flex-col gap-1 rounded-lg border p-2.5 text-left transition-fg",
                          active
                            ? "border-ui-border-interactive bg-ui-bg-interactive/5 ring-1 ring-ui-border-interactive"
                            : "border-ui-border-base bg-ui-bg-base hover:bg-ui-bg-base-hover"
                        )}
                      >
                        <div className="flex w-full items-start justify-between gap-2">
                          <span className="txt-compact-small-plus text-ui-fg-base">
                            {tpl.name}
                          </span>
                          {active && (
                            <Badge color="blue" size="small">
                              Selected
                            </Badge>
                          )}
                        </div>
                        <div className="txt-compact-xsmall flex flex-wrap items-center gap-x-2 gap-y-0.5 text-ui-fg-subtle">
                          <span>{money(tpl.base_price)}</span>
                          {tpl.print_requirement && (
                            <span>
                              {tpl.print_requirement.widthPx}x{tpl.print_requirement.heightPx}px
                            </span>
                          )}
                          {tpl.us_supply_count === 0 && (
                            <span className="text-ui-tag-orange-text">No US supply</span>
                          )}
                        </div>
                      </button>
                    )
                  })}
                </div>
              </div>
            </Panel>
          </div>

          <div id="sec-mockups">
            <Panel
              title="Mockup Images & Print Box"
              aside={
                <span className="txt-compact-xsmall text-ui-fg-subtle">
                  {mockups.length} image(s)
                </span>
              }
            >
              <div className="flex flex-col gap-4">
                <label
                  onDragOver={(e) => {
                    e.preventDefault()
                    setMockupDragOver(true)
                  }}
                  onDragLeave={() => setMockupDragOver(false)}
                  onDrop={(e) => {
                    e.preventDefault()
                    setMockupDragOver(false)
                    void handleMockupFiles(e.dataTransfer.files)
                  }}
                  className={clx(
                    "flex cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border border-dashed px-4 py-5 text-center transition-fg",
                    mockupDragOver
                      ? "border-ui-border-interactive bg-ui-bg-interactive/5"
                      : "border-ui-border-strong bg-ui-bg-subtle hover:bg-ui-bg-base-hover"
                  )}
                >
                  <span className="txt-compact-small-plus text-ui-fg-base">
                    {uploadingMockup
                      ? "Uploading mockup image(s)..."
                      : "Drag and drop mockups here, or click to browse"}
                  </span>
                  <span className="txt-compact-xsmall text-ui-fg-subtle">
                    JPEG, PNG, or WebP. First image is the primary storefront photo.
                  </span>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    multiple
                    className="sr-only"
                    disabled={uploadingMockup}
                    onChange={(e) => {
                      const files = e.target.files
                      void handleMockupFiles(files)
                      e.target.value = ""
                    }}
                  />
                </label>

                {mockups.length > 0 && (
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
                    {mockups.map((url, idx) => (
                      <div
                        key={`${url}-${idx}`}
                        className="flex flex-col gap-1.5 rounded-lg border border-ui-border-base bg-ui-bg-base p-2"
                      >
                        <div className="relative aspect-square w-full overflow-hidden rounded border border-ui-border-base bg-ui-bg-subtle">
                          <img
                            src={resolvePreviewUrl(url)}
                            alt={`Mockup ${idx + 1}`}
                            className="h-full w-full object-contain"
                          />
                          {idx === 0 && (
                            <div className="absolute left-1.5 top-1.5">
                              <Badge color="green" size="small">
                                Primary
                              </Badge>
                            </div>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-1">
                          {idx > 0 ? (
                            <Button
                              size="small"
                              variant="secondary"
                              onClick={() => setPrimaryMockup(idx)}
                            >
                              Set primary
                            </Button>
                          ) : (
                            <span className="txt-compact-xsmall text-ui-fg-subtle">Hero image</span>
                          )}
                          <Button
                            size="small"
                            variant="transparent"
                            onClick={() => setMockups((prev) => prev.filter((_, i) => i !== idx))}
                          >
                            Remove
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {mockups[0] && (
                  <div className="border-t border-ui-border-base pt-4">
                    <PrintBoxEditor
                      imageUrl={mockups[0]}
                      value={printBox}
                      onChange={setPrintBox}
                    />
                  </div>
                )}
              </div>
            </Panel>
          </div>

          <div id="sec-print-files">
            <Panel
              title="300 DPI Print Files (Fulfilment)"
              aside={
                printMode === "art-and-text" && selectedTemplates.length > 0 ? (
                  <Badge
                    color={attachedCount === selectedTemplates.length ? "green" : "orange"}
                    size="small"
                  >
                    {attachedCount}/{selectedTemplates.length} attached
                  </Badge>
                ) : undefined
              }
            >
              {printMode === "text-only" ? (
                <p className="txt-compact-small text-ui-fg-subtle">
                  Text-only mode is active. Print files are generated directly from shopper text at
                  checkout.
                </p>
              ) : selectedTemplates.length === 0 ? (
                <p className="txt-small text-ui-fg-subtle">
                  Select at least one product template above to upload print artwork.
                </p>
              ) : (
                <div className="flex flex-col gap-2.5">
                  {selectedTemplates.map((handle) => {
                    const tpl = templates.find((t) => t.handle === handle)
                    const attached = printArt[handle] || printArt.default
                    return (
                      <div
                        key={handle}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-ui-border-base p-3"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="txt-compact-small-plus text-ui-fg-base">
                              {tpl?.name || handle}
                            </span>
                            <StatusBadge color={attached ? "green" : "orange"}>
                              {attached ? "Attached" : "Missing"}
                            </StatusBadge>
                          </div>
                          <div className="txt-compact-xsmall mt-0.5 text-ui-fg-subtle">
                            {tpl?.print_requirement
                              ? `Transparent PNG >= ${tpl.print_requirement.widthPx}x${tpl.print_requirement.heightPx}px`
                              : "Transparent 300 DPI PNG required"}
                          </div>
                          {attached && (
                            <div className="txt-compact-xsmall mt-0.5 truncate font-mono text-ui-fg-muted">
                              {attached}
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <label className="txt-compact-small cursor-pointer rounded-md border border-ui-border-base bg-ui-bg-base px-2.5 py-1.5 hover:bg-ui-bg-base-hover">
                            {uploadingPrintFor === handle
                              ? "Validating..."
                              : attached
                                ? "Replace PNG"
                                : "Upload PNG"}
                            <input
                              type="file"
                              accept="image/png"
                              className="sr-only"
                              disabled={uploadingPrintFor !== null}
                              onChange={(e) => {
                                const file = e.target.files?.[0] || null
                                void handlePrintArtUpload(handle, file)
                                e.target.value = ""
                              }}
                            />
                          </label>
                          {printArt[handle] && (
                            <Button
                              size="small"
                              variant="transparent"
                              onClick={() =>
                                setPrintArt((prev) => {
                                  const next = { ...prev }
                                  delete next[handle]
                                  return next
                                })
                              }
                            >
                              Remove
                            </Button>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </Panel>
          </div>

          <div id="sec-tags">
            <Panel title="Discovery Tags (Storefront Filters)">
              <div className="flex flex-col gap-4">
                {FACET_GROUPS.map(({ key, label }) => {
                  const selected = tags[key]
                  const options = [...new Set([...facets[key], ...selected])]
                  return (
                    <div key={key} className="flex flex-col gap-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="txt-compact-small-plus text-ui-fg-base">
                          {label}
                          {selected.length > 0 && (
                            <span className="ml-1.5 text-ui-fg-subtle">({selected.length})</span>
                          )}
                        </span>
                        {selected.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setTags((prev) => ({ ...prev, [key]: [] }))}
                            className="txt-compact-xsmall text-ui-fg-interactive hover:underline"
                          >
                            Clear
                          </button>
                        )}
                      </div>
                      {options.length === 0 ? (
                        <span className="txt-compact-xsmall text-ui-fg-subtle">
                          No facet tags loaded.
                        </span>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {options.map((value) => {
                            const active = selected.includes(value)
                            return (
                              <button
                                key={value}
                                type="button"
                                aria-pressed={active}
                                onClick={() => toggleTag(key, value)}
                                className={clx(
                                  "txt-compact-xsmall rounded-full border px-2.5 py-1 transition-fg",
                                  active
                                    ? "border-ui-border-interactive bg-ui-bg-interactive text-ui-fg-on-color"
                                    : "border-ui-border-base bg-ui-bg-base text-ui-fg-subtle hover:bg-ui-bg-base-hover hover:text-ui-fg-base"
                                )}
                              >
                                {value}
                              </button>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </Panel>
          </div>
        </div>

        {/* Right sticky sidebar */}
        <aside className="flex flex-col gap-4 xl:sticky xl:top-3">
          <Panel
            title="Publish Readiness"
            aside={
              <StatusBadge color={clientBlockers.length === 0 ? "green" : "orange"}>
                {clientBlockers.length === 0
                  ? "Ready"
                  : `${clientBlockers.length} needed`}
              </StatusBadge>
            }
          >
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-1.5">
                {readinessItems.map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    onClick={() => scrollToSection(item.id)}
                    className="flex items-start justify-between gap-2 rounded-md px-2 py-1.5 text-left transition-fg hover:bg-ui-bg-base-hover"
                  >
                    <div className="min-w-0">
                      <div className="txt-compact-small-plus text-ui-fg-base">{item.label}</div>
                      <div className="txt-compact-xsmall truncate text-ui-fg-subtle">
                        {item.detail}
                      </div>
                    </div>
                    <StatusBadge color={item.ok ? "green" : "orange"}>
                      {item.ok ? "OK" : "Need"}
                    </StatusBadge>
                  </button>
                ))}
              </div>

              <div className="border-t border-ui-border-base pt-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="txt-compact-small text-ui-fg-subtle">Estimated Price</span>
                  <span className="txt-compact-small-plus tabular-nums text-ui-fg-base">
                    {priceRangeText}
                  </span>
                </div>
                {effectiveUid && selectedTemplates.length > 0 && (
                  <div className="mt-2 flex flex-col gap-0.5">
                    <span className="txt-compact-xsmall text-ui-fg-subtle">
                      Storefront handle preview
                    </span>
                    {selectedTemplates.slice(0, 2).map((handle) => (
                      <span
                        key={handle}
                        className="txt-compact-xsmall truncate font-mono text-ui-fg-muted"
                      >
                        /shop/{effectiveUid}-{handle}
                      </span>
                    ))}
                    {selectedTemplates.length > 2 && (
                      <span className="txt-compact-xsmall text-ui-fg-subtle">
                        +{selectedTemplates.length - 2} more product handle(s)
                      </span>
                    )}
                  </div>
                )}
              </div>
            </div>
          </Panel>

          <div id="sec-pricing">
            <Panel title="Pricing & Reference">
              <div className="flex flex-col gap-3">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="cat-price">Selling Price Override (USD)</Label>
                  <Input
                    id="cat-price"
                    type="number"
                    step="0.01"
                    value={priceOverride}
                    onChange={(e) => setPriceOverride(e.target.value)}
                    placeholder="Uses template base price if blank"
                  />
                  {!priceOverride.trim() && selectedTemplates.length > 0 && (
                    <span className="txt-compact-xsmall text-ui-fg-subtle">
                      Default template range: {priceRangeText}
                    </span>
                  )}
                </div>

                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="cat-compare">Compare-at Price (USD)</Label>
                  <Input
                    id="cat-compare"
                    type="number"
                    step="0.01"
                    value={compareAtOverride}
                    onChange={(e) => setCompareAtOverride(e.target.value)}
                    placeholder="Optional strikethrough price"
                  />
                  {pricingError && (
                    <span className="txt-compact-xsmall text-ui-tag-red-text">{pricingError}</span>
                  )}
                </div>

                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="cat-extref">External Reference (optional)</Label>
                  <Input
                    id="cat-extref"
                    value={externalRef}
                    onChange={(e) => setExternalRef(e.target.value)}
                    placeholder="e.g. etsy:1234567890"
                  />
                </div>
              </div>
            </Panel>
          </div>
        </aside>
      </div>

      {/* Sticky bottom action bar with solid background */}
      <div className="sticky bottom-0 z-10 -mx-1 mt-2 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-ui-border-base bg-ui-bg-base px-4 py-3 shadow-elevation-card-rest">
        <div className="txt-compact-small text-ui-fg-subtle">
          {canPublish
            ? "All checks passed. Ready to publish to storefront."
            : `${clientBlockers.length} item(s) needed before publishing.`}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" disabled={saving} onClick={onCancel}>
            Back to list
          </Button>
          <Button
            variant="secondary"
            disabled={!canSaveDraft}
            isLoading={saving}
            onClick={() => void save("draft")}
          >
            Save as Draft
          </Button>
          <Button
            disabled={!canPublish}
            isLoading={saving}
            onClick={() => void save("ready")}
          >
            Publish to Storefront
          </Button>
        </div>
      </div>
    </div>
  )
}
