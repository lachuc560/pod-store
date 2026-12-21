"use client"

import { usePathname } from "next/navigation"
import { useEffect, type ReactNode } from "react"

const NEWSLETTER_HIDDEN_PREFIXES = [
  "/support",
  "/account",
  "/checkout",
  "/cart",
  "/track-order",
  "/unsubscribe",
  "/recover-cart",
]

export function shouldHideFooterNewsletter(pathname: string | null): boolean {
  if (!pathname) return false
  return NEWSLETTER_HIDDEN_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  )
}

export function FooterNewsletterSlot({ children }: { children: ReactNode }) {
  const pathname = usePathname()
  useEffect(() => {
    if (typeof window === "undefined") return
    const mq = window.matchMedia("(min-width: 768px)")
    const sync = () => {
      if (!mq.matches) return
      document.querySelectorAll<HTMLDetailsElement>("details[data-footer-group]").forEach((el) => {
        el.open = true
      })
    }
    sync()
    mq.addEventListener("change", sync)
    return () => mq.removeEventListener("change", sync)
  }, [])
  if (shouldHideFooterNewsletter(pathname)) return null
  return <>{children}</>
}
