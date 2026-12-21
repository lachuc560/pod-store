import { Alert, Badge, Button, StatusBadge, Textarea, toast } from "@medusajs/ui"
import { useState } from "react"
import { Cell, DataTable, Panel, Segmented } from "../../components/kit"
import { adminApi, adminUpload, errorText } from "../../lib/api"
import type { BulkImportResponse } from "./catalog-types"

const SAMPLE_CSV = [
  "uid,title,pitch,templates,price,compare_at_price,print_mode,recipient,occasion,interest,style,mockup_urls,external_ref",
  "mountain-coffee-mug,Mountain Morning Coffee Mug,Custom mountain line-art ceramic mug for campers.,mug,16.95,21.95,art-and-text,him|friends,birthday,coffee|camping,minimalist,,internal:batch-1",
].join("\n")

export function BulkImportPanel({ onImported }: { onImported: () => void }) {
  const [format, setFormat] = useState<"csv" | "json">("csv")
  const [content, setContent] = useState(SAMPLE_CSV)
  const [printArtMap, setPrintArtMap] = useState<Record<string, string>>({})
  const [uploadingPngs, setUploadingPngs] = useState(false)
  const [busy, setBusy] = useState<"validate" | "import" | null>(null)
  const [preview, setPreview] = useState<BulkImportResponse | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function handleBatchPrintPngs(files: FileList | null) {
    if (!files || files.length === 0) return
    setUploadingPngs(true)
    setError(null)
    const added: Record<string, string> = {}
    try {
      for (const file of Array.from(files)) {
        const stem = file.name.replace(/\.png$/i, "").trim().toLowerCase()
        const templateHint = stem.includes("__") ? stem.split("__")[1] || "" : ""
        const fd = new FormData()
        fd.append("file", file)
        const query = templateHint
          ? `?kind=print_art&template_handle=${encodeURIComponent(templateHint)}`
          : "?kind=print_art"
        const res = await adminUpload<{ storage_key: string }>(`/admin/pod/catalog/media${query}`, fd)
        added[stem] = res.storage_key
      }
      setPrintArtMap((prev) => ({ ...prev, ...added }))
      toast.success(`Uploaded ${Object.keys(added).length} print PNG(s)`)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setUploadingPngs(false)
    }
  }

  async function runImport(dryRun: boolean) {
    setBusy(dryRun ? "validate" : "import")
    setError(null)
    try {
      const res = await adminApi<BulkImportResponse>("/admin/pod/catalog/import", {
        method: "POST",
        body: {
          format,
          content,
          dry_run: dryRun,
          print_art_map: printArtMap,
        },
      })
      setPreview(res)
      if (!dryRun) {
        toast.success(`Imported ${res.created ?? 0} created, ${res.updated ?? 0} updated as Drafts`)
        onImported()
      }
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {error && <Alert variant="error">{error}</Alert>}

      <Panel
        title="Bulk Catalog Import (Draft Queue)"
        aside={
          <Segmented
            label="Import format"
            value={format}
            options={[
              { value: "csv", label: "CSV" },
              { value: "json", label: "JSON" },
            ]}
            onChange={(next) => {
              setFormat(next)
              setPreview(null)
            }}
          />
        }
      >
        <div className="flex flex-col gap-3">
          <p className="txt-small text-ui-fg-subtle">
            Import rows as Drafts, then attach mockups and review before publishing. Name 300 DPI PNG
            files as <code>uid__template.png</code> or <code>uid.png</code> to auto-match rows.
          </p>

          <div className="flex flex-wrap items-center gap-2">
            <label className="txt-compact-small cursor-pointer rounded-md border border-ui-border-base px-3 py-1.5 hover:bg-ui-bg-base-hover">
              {uploadingPngs ? "Uploading PNGs..." : "1. Upload 300 DPI PNG batch"}
              <input
                type="file"
                accept="image/png"
                multiple
                className="sr-only"
                disabled={uploadingPngs}
                onChange={(e) => void handleBatchPrintPngs(e.target.files)}
              />
            </label>
            <label className="txt-compact-small cursor-pointer rounded-md border border-ui-border-base px-3 py-1.5 hover:bg-ui-bg-base-hover">
              Load CSV/JSON file
              <input
                type="file"
                accept=".csv,.json,text/csv,application/json"
                className="sr-only"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (!file) return
                  void file.text().then((txt) => {
                    setFormat(file.name.toLowerCase().endsWith(".json") ? "json" : "csv")
                    setContent(txt)
                    setPreview(null)
                  })
                }}
              />
            </label>
            {Object.keys(printArtMap).length > 0 && (
              <Badge color="blue" size="small">
                {Object.keys(printArtMap).length} PNG(s) staged
              </Badge>
            )}
          </div>

          <Textarea
            rows={10}
            value={content}
            onChange={(e) => {
              setContent(e.target.value)
              setPreview(null)
            }}
            className="font-mono text-xs"
          />

          <div className="flex flex-wrap justify-end gap-2">
            <Button
              variant="secondary"
              isLoading={busy === "validate"}
              disabled={busy !== null}
              onClick={() => void runImport(true)}
            >
              Validate & Preview
            </Button>
            <Button
              isLoading={busy === "import"}
              disabled={busy !== null || !preview?.valid_count}
              onClick={() => void runImport(false)}
            >
              Import {preview?.valid_count ?? 0} Valid Row(s) as Drafts
            </Button>
          </div>
        </div>
      </Panel>

      {preview && (
        <Panel
          title={`Preview (${preview.total} row(s))`}
          aside={
            <span className="txt-compact-small text-ui-fg-subtle">
              Valid: {preview.valid_count ?? (preview.created ?? 0) + (preview.updated ?? 0)} | Errors:{" "}
              {preview.error_count ?? preview.skipped ?? 0}
            </span>
          }
          flush
        >
          <DataTable head={[{ label: "Row" }, { label: "UID" }, { label: "Title" }, { label: "Status" }, { label: "Notes" }]}>
            {preview.rows.map((r) => (
              <tr key={r.row_number}>
                <Cell>{r.row_number}</Cell>
                <Cell className="font-mono">{r.uid}</Cell>
                <Cell>{r.title || "-"}</Cell>
                <Cell>
                  <StatusBadge color={r.ok ? "green" : "red"}>{r.ok ? "Valid" : "Error"}</StatusBadge>
                </Cell>
                <Cell>
                  {r.errors.length > 0 ? (
                    <span className="text-ui-tag-red-text">{r.errors.join("; ")}</span>
                  ) : r.warnings.length > 0 ? (
                    <span className="text-ui-tag-orange-text">{r.warnings.join("; ")}</span>
                  ) : (
                    "Ready"
                  )}
                </Cell>
              </tr>
            ))}
          </DataTable>
        </Panel>
      )}
    </div>
  )
}
