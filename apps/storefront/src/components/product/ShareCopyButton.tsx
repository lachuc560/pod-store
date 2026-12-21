"use client"

import { useState } from "react"

export function ShareCopyButton({ url, className }: { url: string; className?: string }) {
  const [copied, setCopied] = useState(false)

  async function handleCopy() {
    const target =
      !/^https?:\/\//i.test(url)
        ? `${window.location.origin}${url.startsWith("/") ? url : `/${url}`}`
        : url

    let ok = false
    try {
      await navigator.clipboard.writeText(target)
      ok = true
    } catch {
      try {
        const area = document.createElement("textarea")
        area.value = target
        area.style.position = "fixed"
        area.style.opacity = "0"
        document.body.appendChild(area)
        area.select()
        ok = document.execCommand("copy")
        document.body.removeChild(area)
      } catch {
        ok = false
      }
    }
    if (ok) {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2500)
    }
  }

  return (
    <button
      type="button"
      className={className}
      onClick={() => void handleCopy()}
      data-testid="share-copy-link"
      aria-live="polite"
    >
      {copied ? "Link copied" : "Copy link"}
    </button>
  )
}
