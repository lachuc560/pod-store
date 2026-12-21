import { Button, Input, Label, clx } from "@medusajs/ui"
import { useRef, useState } from "react"
import { resolvePreviewUrl, type PrintBox } from "./catalog-types"

interface PrintBoxEditorProps {
  imageUrl: string
  value: PrintBox
  onChange: (next: PrintBox) => void
}

interface DragState {
  mode: "move" | "resize"
  startClientX: number
  startClientY: number
  origin: PrintBox
}

const PRESETS: Array<{ label: string; box: PrintBox }> = [
  { label: "Chest", box: { x: 30, y: 22, w: 40, h: 42 } },
  { label: "Center", box: { x: 15, y: 15, w: 70, h: 70 } },
  { label: "Wide", box: { x: 10, y: 20, w: 80, h: 60 } },
  { label: "Full", box: { x: 0, y: 0, w: 100, h: 100 } },
]

function clampBox(box: PrintBox): PrintBox {
  const w = Math.max(10, Math.min(100, Math.round(box.w)))
  const h = Math.max(10, Math.min(100, Math.round(box.h)))
  const x = Math.max(0, Math.min(100 - w, Math.round(box.x)))
  const y = Math.max(0, Math.min(100 - h, Math.round(box.y)))
  return { x, y, w, h }
}

function sameBox(a: PrintBox, b: PrintBox): boolean {
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h
}

export function PrintBoxEditor({ imageUrl, value, onChange }: PrintBoxEditorProps) {
  const stageRef = useRef<HTMLDivElement | null>(null)
  const [drag, setDrag] = useState<DragState | null>(null)

  function beginDrag(mode: "move" | "resize", e: React.PointerEvent<HTMLElement>) {
    e.preventDefault()
    e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)
    setDrag({
      mode,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origin: value,
    })
  }

  function handlePointerMove(e: React.PointerEvent<HTMLElement>) {
    if (!drag || !stageRef.current) return
    const rect = stageRef.current.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    const dxPct = ((e.clientX - drag.startClientX) / rect.width) * 100
    const dyPct = ((e.clientY - drag.startClientY) / rect.height) * 100

    if (drag.mode === "move") {
      onChange(
        clampBox({
          x: drag.origin.x + dxPct,
          y: drag.origin.y + dyPct,
          w: drag.origin.w,
          h: drag.origin.h,
        })
      )
    } else {
      const nextW = Math.max(10, Math.min(100 - drag.origin.x, Math.round(drag.origin.w + dxPct)))
      const nextH = Math.max(10, Math.min(100 - drag.origin.y, Math.round(drag.origin.h + dyPct)))
      onChange({
        x: drag.origin.x,
        y: drag.origin.y,
        w: nextW,
        h: nextH,
      })
    }
  }

  function endDrag(e: React.PointerEvent<HTMLElement>) {
    if (!drag) return
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    setDrag(null)
  }

  function updateAxis(axis: keyof PrintBox, rawValue: string) {
    const num = Math.max(0, Math.min(100, Number(rawValue) || 0))
    if (axis === "x") {
      onChange(clampBox({ ...value, x: Math.min(num, 100 - value.w) }))
    } else if (axis === "y") {
      onChange(clampBox({ ...value, y: Math.min(num, 100 - value.h) }))
    } else if (axis === "w") {
      onChange(clampBox({ ...value, w: Math.max(10, Math.min(num, 100 - value.x)) }))
    } else {
      onChange(clampBox({ ...value, h: Math.max(10, Math.min(num, 100 - value.y)) }))
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="txt-compact-small-plus text-ui-fg-base">Print Box Overlay (%)</p>
          <p className="txt-compact-xsmall text-ui-fg-subtle">
            Drag box to move, drag corner to resize, or choose a preset.
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {PRESETS.map((preset) => {
            const active = sameBox(value, preset.box)
            return (
              <Button
                key={preset.label}
                type="button"
                size="small"
                variant={active ? "primary" : "secondary"}
                onClick={() => onChange(preset.box)}
              >
                {preset.label}
              </Button>
            )
          })}
        </div>
      </div>

      <div className="flex flex-col items-start gap-4 sm:flex-row">
        <div
          ref={stageRef}
          className="relative aspect-square w-full max-w-[280px] shrink-0 touch-none select-none overflow-hidden rounded-lg border border-ui-border-base bg-ui-bg-subtle"
        >
          <img
            src={resolvePreviewUrl(imageUrl)}
            alt="Print box preview"
            draggable={false}
            className="pointer-events-none h-full w-full select-none object-contain"
          />
          <div
            role="presentation"
            onPointerDown={(e) => beginDrag("move", e)}
            onPointerMove={handlePointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            className={clx(
              "absolute flex cursor-move items-center justify-center border-2 border-dashed border-ui-fg-interactive bg-ui-bg-interactive/15 transition-colors",
              drag && "bg-ui-bg-interactive/25"
            )}
            style={{
              left: `${value.x}%`,
              top: `${value.y}%`,
              width: `${value.w}%`,
              height: `${value.h}%`,
            }}
          >
            <span className="txt-compact-xsmall pointer-events-none rounded bg-ui-bg-base/90 px-1.5 py-0.5 font-mono text-ui-fg-base shadow-borders-base">
              {value.w}% x {value.h}%
            </span>
            <div
              role="presentation"
              aria-label="Resize print box"
              onPointerDown={(e) => beginDrag("resize", e)}
              onPointerMove={handlePointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              className="absolute -bottom-2 -right-2 size-4 cursor-nwse-resize rounded-sm border-2 border-ui-fg-interactive bg-ui-bg-base shadow-borders-base"
            />
          </div>
        </div>

        <div className="grid w-full max-w-[220px] grid-cols-2 gap-2.5">
          {(["x", "y", "w", "h"] as const).map((axis) => (
            <div key={axis} className="flex flex-col gap-1">
              <Label htmlFor={`pb-${axis}`}>{axis.toUpperCase()} %</Label>
              <Input
                id={`pb-${axis}`}
                type="number"
                min={axis === "w" || axis === "h" ? 10 : 0}
                max={100}
                value={value[axis]}
                onChange={(e) => updateAxis(axis, e.target.value)}
              />
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
