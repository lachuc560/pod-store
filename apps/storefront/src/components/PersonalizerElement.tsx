"use client"

import "@pod-store/personalizer/styles.css"
import {
  registerPodPersonalizer,
  type PersonaliserChangeDetail,
  type PersonaliserConfig,
  type PersonaliserData,
  type PhotoUploadResult,
  type PodPersonalizer,
  type PrintArea,
} from "@pod-store/personalizer"
import {
  useEffect,
  useImperativeHandle,
  useRef,
  type Ref,
} from "react"

export interface PersonalizerHandle {
  validate: (showErrors?: boolean) => PersonaliserChangeDetail & { errors: Record<string, string> }
  getState: () => PersonaliserChangeDetail
  focusFirstMissing: () => void
  clonePreviewSvg: () => SVGSVGElement | null
}

export interface PersonalizerElementProps {
  config: PersonaliserConfig
  printArea?: PrintArea | null
  initialData?: PersonaliserData | null
  sampleValues?: Record<string, unknown> | null
  variantOptions?: Record<string, string> | null
  baseImage?: string | null
  hideStage?: boolean
  integrated?: boolean
  onChange?: (detail: PersonaliserChangeDetail) => void
  onReady?: () => void
  ref?: Ref<PersonalizerHandle>
}

async function uploadPhotoToApi(file: File): Promise<PhotoUploadResult> {
  const formData = new FormData()
  formData.append("file", file, file.name)
  const res = await fetch("/api/uploads", {
    method: "POST",
    body: formData,
  })
  const payload = (await res.json().catch(() => ({}))) as Partial<PhotoUploadResult> & {
    error?: string
  }
  if (!res.ok || !payload.id) {
    throw new Error(payload.error || "Photo upload failed.")
  }
  return {
    id: payload.id,
    url: payload.url || `/api/uploads/${encodeURIComponent(payload.id)}`,
    width: payload.width ?? 0,
    height: payload.height ?? 0,
    mime_type: payload.mime_type,
  }
}

export function PersonalizerElement({
  config,
  printArea = null,
  initialData = null,
  sampleValues = null,
  variantOptions = null,
  baseImage = null,
  hideStage = false,
  integrated = false,
  onChange,
  onReady,
  ref,
}: PersonalizerElementProps) {
  const elRef = useRef<PodPersonalizer | null>(null)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const onReadyRef = useRef(onReady)
  onReadyRef.current = onReady

  useImperativeHandle(
    ref,
    () => ({
      validate(showErrors = true) {
        if (!elRef.current) {
          return { valid: false, data: {}, fingerprint: "", errors: { _root: "Not ready" } }
        }
        return elRef.current.validate(showErrors)
      },
      getState() {
        if (!elRef.current) {
          return { valid: false, data: {}, fingerprint: "" }
        }
        return elRef.current.getState()
      },
      focusFirstMissing() {
        elRef.current?.focusFirstMissing()
      },
      clonePreviewSvg() {
        return elRef.current?.clonePreviewSvg() ?? null
      },
    }),
    []
  )

  useEffect(() => {
    registerPodPersonalizer()
    const el = elRef.current
    if (!el) return

    const handleChange = (evt: Event) => {
      const custom = evt as CustomEvent<PersonaliserChangeDetail>
      if (custom.detail) {
        onChangeRef.current?.(custom.detail)
      }
    }

    el.addEventListener("change", handleChange)
    let cancelled = false
    const frameId = window.requestAnimationFrame(() => {
      if (cancelled) return
      el.uploadHandler = uploadPhotoToApi
      el.photoUrlResolver = (id: string) => `/api/uploads/${encodeURIComponent(id)}`
      el.hideStage = hideStage
      el.integrated = integrated
      el.baseImage = baseImage || ""
      el.printArea = printArea
      el.sampleValues = sampleValues
      el.variantOptions = variantOptions
      el.config = config
      if (initialData) {
        el.initialData = initialData
      }
      onReadyRef.current?.()
    })

    return () => {
      cancelled = true
      window.cancelAnimationFrame(frameId)
      el.removeEventListener("change", handleChange)
    }
  }, [config, printArea, initialData, sampleValues, baseImage, hideStage, integrated])

  // Update variant stage image without resetting user answers
  useEffect(() => {
    const el = elRef.current
    if (!el) return
    el.variantOptions = variantOptions
  }, [variantOptions])

  // @ts-expect-error custom element <pod-personalizer> is registered at runtime
  return <pod-personalizer ref={elRef} />
}
