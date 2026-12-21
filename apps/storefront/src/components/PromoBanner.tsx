"use client"

import { Check, Copy, Tag } from "lucide-react"
import { useState } from "react"
import { Button } from "@/ui/Button"
import styles from "./PromoBanner.module.css"

export interface PromoBannerProps {
  code: string
  text: string
}

export function PromoBanner({ code, text }: PromoBannerProps) {
  const [copied, setCopied] = useState(false)

  async function handleCopy() {
    let ok = false
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      try {
        await navigator.clipboard.writeText(code)
        ok = true
      } catch {
        ok = false
      }
    }
    if (!ok) {
      try {
        const ta = document.createElement("textarea")
        ta.value = code
        ta.setAttribute("readonly", "")
        ta.style.position = "fixed"
        ta.style.opacity = "0"
        document.body.appendChild(ta)
        ta.select()
        ok = document.execCommand("copy")
        document.body.removeChild(ta)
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
    <aside
      className={styles.banner}
      aria-label="Active promotion"
      data-testid="promo-banner"
    >
      <div className={styles.left}>
        <Tag size={18} className={styles.icon} aria-hidden="true" />
        <p className={styles.text}>{text}</p>
      </div>
      <div className={styles.right}>
        <span className={styles.codePill} data-testid="promo-code">
          {code}
        </span>
        <Button
          variant="secondary"
          size="sm"
          iconLeft={copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
          onClick={handleCopy}
          data-testid="promo-copy-btn"
        >
          {copied ? "Copied" : "Copy code"}
        </Button>
        <span className={styles.statusSr} role="status" aria-live="polite">
          {copied ? `Code ${code} copied to clipboard` : ""}
        </span>
      </div>
    </aside>
  )
}
