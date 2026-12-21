import { Alert, Badge, Button, Input, Label, StatusBadge, Textarea, toast } from "@medusajs/ui"
import { useEffect, useState } from "react"
import { Panel, Segmented } from "../../components/kit"
import { adminApi, adminUpload, errorText } from "../../lib/api"
import type { CatalogDesignItem, CatalogTemplate } from "./catalog-types"

interface PrintBox {
  x: number
  y: number
  w: number
  h: number
}

interface DesignEditorProps {
  designId: string | null
  templates: CatalogTemplate[]
  onSaved: () => void
  onCancel: () => void
}

function csvTokens(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
}

function resolvePreviewUrl(raw: string): string {
  const trimmed = String(raw || "").trim()
  if (!trimmed) return ""
  if (trimmed.startsWith("/") || /^https?:\/\//i.test(trimmed)) return trimmed
  return `/${trimmed}`
}

export function DesignEditor({ designId, templates, onSaved, onCancel }: DesignEditorProps) {
  const isNew = !designId
  const [loading, setLoading] = useState(!isNew)
  const [saving, setSaving] = useState(false)
  const [uploadingMockup, setUploadingMockup] = useState(false)
  const [uploadingPrintFor, setUploadingPrintFor] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const [uid, setUid] = useState("")
  const [title, setTitle] = useState("")
  const [pitch, setPitch] = useState("")
  const [selectedTemplates, setSelectedTemplates] = useState<string[]>(
    templates[0] ? [templates[0].handle] : []
  )
  const [printMode, setPrintMode] = useState<"art-and-text" | "text-only">("art-and-text")
  const [status, setStatus] = useState<"draft" | "ready">("draft")
  const [priceOverride, setPriceOverride] = useState("")
  const [compareAtOverride, setCompareAtOverride] = useState("")
  const [externalRef, setExternalRef] = useState("")
  const [recipientTags, setRecipientTags] = useState("")
  const [occasionTags, setOccasionTags] = useState("")
  const [interestTags, setInterestTags] = useState("")
  const [styleTags, setStyleTags] = useState("")
  const [mockups, setMockups] = useState<string[]>([])
  const [printArt, setPrintArt] = useState<Record<string, string>>({})
  const [printBox, setPrintBox] = useState<PrintBox>({ x: 15, y: 15, w: 70, h: 70 })
  const [blockers, setBlockers] = useState<string[]>([])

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
        setRecipientTags((d.tags?.recipient || []).join(", "))
        setOccasionTags((d.tags?.occasion || []).join(", "))
        setInterestTags((d.tags?.interest || []).join(", "))
        setStyleTags((d.tags?.style || []).join(", "))
        setMockups(d.art_image_paths || [])
        setPrintArt(d.print_art || {})
        const stage = (d.overrides as { stage?: { print_box?: PrintBox } } | null)?.stage
        if (stage?.print_box) {
          setPrintBox(stage.print_box)
        }
        setBlockers(d.publishability?.blockers || [])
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

  function toggleTemplate(handle: string) {
    setSelectedTemplates((prev) =>
      prev.includes(handle) ? prev.filter((h) => h !== handle) : [...prev, handle]
    )
  }

  async function handleMockupUpload(file: File | null) {
    if (!file) return
    setUploadingMockup(true)
    setError(null)
    try {
      const fd = new FormData()
      fd.append("file", file)
      const res = await adminUpload<{ url: string }>("/admin/pod/catalog/media?kind=mockup", fd)
      setMockups((prev) => [...prev, res.url])
      toast.success("Mockup uploaded")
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
        tags: {
          recipient: csvTokens(recipientTags),
          occasion: csvTokens(occasionTags),
          interest: csvTokens(interestTags),
          style: csvTokens(styleTags),
        },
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

  return (
    <div className="flex flex-col gap-3">
      {error && <Alert variant="error">{error}</Alert>}
      {blockers.length > 0 && (
        <Alert variant="warning">
          Publish checklist ({blockers.length} item(s) missing):
          <ul className="mt-1 list-disc pl-4">
            {blockers.map((b, idx) => (
              <li key={idx}>{b}</li>
            ))}
          </ul>
        </Alert>
      )}

      <Panel
        title={isNew ? "New POD Design" : `Edit Design: ${uid}`}
        aside={
          <StatusBadge color={status === "ready" ? "green" : "orange"}>
            {status === "ready" ? "Published" : "Draft"}
          </StatusBadge>
        }
      >
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="cat-title">Title (max 70 chars)</Label>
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
              placeholder="Auto-generated from title if left blank"
            />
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
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="cat-price">Selling Price Override (USD, optional)</Label>
            <Input
              id="cat-price"
              type="number"
              step="0.01"
              value={priceOverride}
              onChange={(e) => setPriceOverride(e.target.value)}
              placeholder="Uses template base price if blank"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="cat-compare">Compare-at Price (USD, optional)</Label>
            <Input
              id="cat-compare"
              type="number"
              step="0.01"
              value={compareAtOverride}
              onChange={(e) => setCompareAtOverride(e.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label>Print Mode</Label>
            <Segmented
              label="Print mode"
              value={printMode}
              options={[
                { value: "art-and-text", label: "Artwork + Text (300 DPI PNG)" },
                { value: "text-only", label: "Text Only" },
              ]}
              onChange={setPrintMode}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="cat-extref">External Reference / Shop Listing ID (optional)</Label>
            <Input
              id="cat-extref"
              value={externalRef}
              onChange={(e) => setExternalRef(e.target.value)}
              placeholder="e.g. etsy:1234567890"
            />
          </div>
        </div>
      </Panel>

      <Panel title="Product Templates (1 Design x N Products)">
        <div className="flex flex-wrap gap-2">
          {templates.map((tpl) => {
            const active = selectedTemplates.includes(tpl.handle)
            return (
              <button
                key={tpl.handle}
                type="button"
                aria-pressed={active}
                onClick={() => toggleTemplate(tpl.handle)}
                className={`txt-compact-small rounded-md border px-3 py-1.5 text-left transition-fg ${
                  active
                    ? "border-ui-border-interactive bg-ui-bg-interactive text-ui-fg-on-color"
                    : "border-ui-border-base bg-ui-bg-base text-ui-fg-base hover:bg-ui-bg-base-hover"
                }`}
              >
                <span className="font-medium">{tpl.name}</span>
                {tpl.print_requirement && (
                  <span className="ml-1.5 opacity-80">
                    ({tpl.print_requirement.widthPx}x{tpl.print_requirement.heightPx}px)
                  </span>
                )}
              </button>
            )
          })}
        </div>
      </Panel>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <Panel
          title="Mockup Images (Storefront)"
          aside={
            <label className="txt-compact-small cursor-pointer rounded-md border border-ui-border-base px-2.5 py-1 hover:bg-ui-bg-base-hover">
              {uploadingMockup ? "Uploading..." : "Upload mockup"}
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="sr-only"
                disabled={uploadingMockup}
                onChange={(e) => void handleMockupUpload(e.target.files?.[0] || null)}
              />
            </label>
          }
        >
          {mockups.length === 0 ? (
            <p className="txt-small text-ui-fg-subtle">
              Upload at least one JPEG, PNG, or WebP mockup image for shoppers.
            </p>
          ) : (
            <div className="flex flex-wrap gap-3">
              {mockups.map((url, idx) => (
                <div key={url + idx} className="flex flex-col items-start gap-1">
                  <img
                    src={resolvePreviewUrl(url)}
                    alt={`Mockup ${idx + 1}`}
                    className="h-24 w-24 rounded-md border border-ui-border-base object-cover"
                  />
                  <Button
                    size="small"
                    variant="secondary"
                    onClick={() => setMockups((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    Remove
                  </Button>
                </div>
              ))}
            </div>
          )}

          {mockups[0] && (
            <div className="mt-4 border-t border-ui-border-base pt-3">
              <p className="txt-compact-small-plus mb-2 text-ui-fg-base">
                Print Box Overlay (%)
              </p>
              <div className="flex flex-wrap items-start gap-4">
                <div className="relative h-40 w-40 overflow-hidden rounded-md border border-ui-border-base">
                  <img
                    src={resolvePreviewUrl(mockups[0])}
                    alt="Print box preview"
                    className="h-full w-full object-cover"
                  />
                  <div
                    className="pointer-events-none absolute border-2 border-dashed border-ui-tag-blue-text bg-ui-tag-blue-bg/20"
                    style={{
                      left: `${printBox.x}%`,
                      top: `${printBox.y}%`,
                      width: `${printBox.w}%`,
                      height: `${printBox.h}%`,
                    }}
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {(["x", "y", "w", "h"] as const).map((axis) => (
                    <div key={axis} className="flex flex-col gap-1">
                      <Label htmlFor={`pb-${axis}`}>{axis.toUpperCase()} %</Label>
                      <Input
                        id={`pb-${axis}`}
                        type="number"
                        min={0}
                        max={100}
                        value={printBox[axis]}
                        onChange={(e) =>
                          setPrintBox((prev) => ({
                            ...prev,
                            [axis]: Math.max(0, Math.min(100, Number(e.target.value) || 0)),
                          }))
                        }
                      />
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </Panel>

        <Panel title="300 DPI Print Files (Fulfilment)">
          {printMode === "text-only" ? (
            <p className="txt-small text-ui-fg-subtle">
              Text-only mode is selected. Print files are generated directly from shopper text.
            </p>
          ) : selectedTemplates.length === 0 ? (
            <p className="txt-small text-ui-fg-subtle">Select at least one template first.</p>
          ) : (
            <div className="flex flex-col gap-3">
              {selectedTemplates.map((handle) => {
                const tpl = templates.find((t) => t.handle === handle)
                const attached = printArt[handle]
                return (
                  <div
                    key={handle}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-ui-border-base p-2.5"
                  >
                    <div className="min-w-0">
                      <div className="txt-compact-small-plus text-ui-fg-base">
                        {tpl?.name || handle}
                      </div>
                      <div className="txt-compact-xsmall text-ui-fg-subtle">
                        {tpl?.print_requirement
                          ? `Requires transparent PNG >= ${tpl.print_requirement.widthPx}x${tpl.print_requirement.heightPx}px`
                          : "Requires transparent PNG"}
                      </div>
                      {attached && (
                        <Badge color="green" size="small" className="mt-1">
                          Attached: {attached}
                        </Badge>
                      )}
                    </div>
                    <label className="txt-compact-small cursor-pointer rounded-md border border-ui-border-base px-2.5 py-1 hover:bg-ui-bg-base-hover">
                      {uploadingPrintFor === handle ? "Validating..." : attached ? "Replace PNG" : "Upload PNG"}
                      <input
                        type="file"
                        accept="image/png"
                        className="sr-only"
                        disabled={uploadingPrintFor !== null}
                        onChange={(e) =>
                          void handlePrintArtUpload(handle, e.target.files?.[0] || null)
                        }
                      />
                    </label>
                  </div>
                )
              })}
            </div>
          )}
        </Panel>
      </div>

      <Panel title="Discovery Tags (comma-separated)">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
          <div className="flex flex-col gap-1">
            <Label htmlFor="tag-recipient">Recipient</Label>
            <Input
              id="tag-recipient"
              value={recipientTags}
              onChange={(e) => setRecipientTags(e.target.value)}
              placeholder="her, mom, couples"
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="tag-occasion">Occasion</Label>
            <Input
              id="tag-occasion"
              value={occasionTags}
              onChange={(e) => setOccasionTags(e.target.value)}
              placeholder="birthday, christmas"
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="tag-interest">Interest</Label>
            <Input
              id="tag-interest"
              value={interestTags}
              onChange={(e) => setInterestTags(e.target.value)}
              placeholder="dogs, coffee"
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="tag-style">Style</Label>
            <Input
              id="tag-style"
              value={styleTags}
              onChange={(e) => setStyleTags(e.target.value)}
              placeholder="minimalist, rustic"
            />
          </div>
        </div>
      </Panel>

      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button variant="secondary" disabled={saving} onClick={onCancel}>
          Back to list
        </Button>
        <Button variant="secondary" isLoading={saving} onClick={() => void save("draft")}>
          Save as Draft
        </Button>
        <Button isLoading={saving} onClick={() => void save("ready")}>
          Publish to Storefront
        </Button>
      </div>
    </div>
  )
}
