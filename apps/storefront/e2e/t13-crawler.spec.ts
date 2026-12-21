import { expect, test, type APIRequestContext, type Page } from "@playwright/test"

const BASE_URL = process.env.STOREFRONT_URL || "http://localhost:58000"

interface PageAuditResult {
  url: string
  status: number
  consoleErrors: string[]
  pageErrors: string[]
  horizontalOverflowPx: number
  brokenImages: string[]
  unnamedButtons: string[]
}

function toLocalPath(rawHref: string): string | null {
  if (!rawHref) return null
  const trimmed = rawHref.trim()
  if (
    !trimmed ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("mailto:") ||
    trimmed.startsWith("tel:") ||
    trimmed.startsWith("javascript:")
  ) {
    return null
  }
  try {
    const u = new URL(trimmed, BASE_URL)
    const base = new URL(BASE_URL)
    if (u.origin !== base.origin) return null
    return `${u.pathname}${u.search}`
  } catch {
    return null
  }
}

async function collectSitemapPaths(api: APIRequestContext): Promise<string[]> {
  const paths = new Set<string>()
  const indexRes = await api.get("/sitemap.xml")
  expect(indexRes.status(), "/sitemap.xml must return 200").toBe(200)
  const indexXml = await indexRes.text()
  const locs = Array.from(indexXml.matchAll(/<loc>([^<]+)<\/loc>/g)).map((m) => m[1])
  for (const loc of locs) {
    const local = toLocalPath(loc)
    if (!local) continue
    if (local.includes("/sitemaps/") || local.endsWith(".xml")) {
      const childRes = await api.get(local)
      expect(childRes.status(), `Child sitemap ${local} must return 200`).toBe(200)
      const childXml = await childRes.text()
      for (const cm of childXml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
        const childLocal = toLocalPath(cm[1])
        if (childLocal) paths.add(childLocal)
      }
    } else {
      paths.add(local)
    }
  }
  return Array.from(paths)
}

async function collectNavigationPaths(page: Page, viewportWidth: number): Promise<string[]> {
  const found = new Set<string>()
  await page.setViewportSize({ width: viewportWidth, height: 844 })
  await page.goto("/", { waitUntil: "networkidle" })

  // 1. All header + footer links visible on initial load
  const initialLinks = await page.evaluate(() => {
    const anchors = Array.from(document.querySelectorAll("header a[href], footer a[href]"))
    return anchors.map((a) => a.getAttribute("href") || "")
  })
  for (const h of initialLinks) {
    const p = toLocalPath(h)
    if (p) found.add(p)
  }

  if (viewportWidth >= 1024) {
    // 2. Open every mega menu category trigger and collect all links inside its panel
    const navTriggers = page.locator('header button[aria-controls^="mega-"]')
    const triggerCount = await navTriggers.count()
    expect(triggerCount, "Expected desktop mega-menu category triggers").toBeGreaterThan(0)
    let megaLinkCount = 0
    for (let i = 0; i < triggerCount; i += 1) {
      const btn = navTriggers.nth(i)
      if (!(await btn.isVisible())) continue
      await btn.click()
      const panel = page.getByTestId("mega-menu")
      await expect(panel).toBeVisible({ timeout: 5_000 })
      const panelLinks = await panel
        .locator("a[href]")
        .evaluateAll((els) => els.map((a) => a.getAttribute("href") || ""))
      for (const h of panelLinks) {
        const p = toLocalPath(h)
        if (p) {
          found.add(p)
          megaLinkCount += 1
        }
      }
    }
    expect(megaLinkCount, "Expected links inside desktop mega-menu panels").toBeGreaterThan(0)
    await page.keyboard.press("Escape")
  } else {
    // 3. Mobile drawer: open menu drawer, expand every group, collect every link
    const drawerBtn = page.getByTestId("menu-open")
    await expect(drawerBtn, "Expected mobile menu-open button at 375px").toBeVisible()
    await drawerBtn.click()
    const drawerDialog = page.locator('[role="dialog"]').first()
    await expect(drawerDialog).toBeVisible({ timeout: 5_000 })
    const accordions = drawerDialog.locator('[data-testid^="drawer-accordion-"]')
    const expCount = await accordions.count()
    expect(expCount, "Expected mobile drawer category accordions").toBeGreaterThan(0)
    for (let i = 0; i < expCount; i += 1) {
      const b = accordions.nth(i)
      if (await b.isVisible()) {
        const expanded = await b.getAttribute("aria-expanded")
        if (expanded !== "true") {
          await b.click()
          await page.waitForTimeout(100)
        }
      }
    }
    const drawerLinks = await drawerDialog
      .locator("a[href]")
      .evaluateAll((els) => els.map((a) => a.getAttribute("href") || ""))
    expect(drawerLinks.length, "Expected links inside mobile menu drawer").toBeGreaterThan(5)
    for (const h of drawerLinks) {
      const p = toLocalPath(h)
      if (p) found.add(p)
    }
  }

  return Array.from(found)
}

async function auditUrl(page: Page, path: string): Promise<PageAuditResult> {
  const consoleErrors: string[] = []
  const pageErrors: string[] = []
  const failedImgResponses: string[] = []
  const onConsole = (msg: { type: () => string; text: () => string }) => {
    if (msg.type() === "error") consoleErrors.push(msg.text())
  }
  const onPageError = (err: Error) => {
    pageErrors.push(err.message)
  }
  const onResponse = (resp: { status: () => number; url: () => string; request: () => { resourceType: () => string } }) => {
    if (resp.request().resourceType() === "image" && resp.status() >= 400) {
      failedImgResponses.push(`${resp.status()} ${resp.url()}`)
    }
  }
  page.on("console", onConsole)
  page.on("pageerror", onPageError)
  page.on("response", onResponse)

  try {
    const res = await page.goto(path, { waitUntil: "load", timeout: 25_000 })
    const status = res?.status() ?? 0

    // Scroll the page to bottom and back so lazy images load, then verify every visible <img>
    // (probing offscreen horizontal carousel lazy slides with a real Image decode in the browser)
    const audit = await page.evaluate(async () => {
      const h = document.documentElement.scrollHeight
      window.scrollTo(0, h)
      await new Promise((r) => setTimeout(r, 80))
      window.scrollTo(0, 0)

      const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth

      const visibleImgs = Array.from(document.querySelectorAll("img")).filter((img) => {
        const style = getComputedStyle(img)
        const rect = img.getBoundingClientRect()
        return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0
      })

      const brokenImages: string[] = []
      await Promise.all(
        visibleImgs.map(async (img) => {
          if (img.complete && img.naturalWidth > 0) return
          const targetUrl = img.currentSrc || img.getAttribute("src") || ""
          if (!targetUrl) {
            brokenImages.push(img.alt || "<no-src>")
            return
          }
          const ok = await new Promise<boolean>((resolve) => {
            const probe = new Image()
            const timer = setTimeout(() => resolve(false), 6000)
            probe.onload = () => {
              clearTimeout(timer)
              resolve(probe.naturalWidth > 0)
            }
            probe.onerror = () => {
              clearTimeout(timer)
              resolve(false)
            }
            probe.src = targetUrl
          })
          if (!ok) {
            brokenImages.push(targetUrl)
          }
        })
      )

      const unnamedButtons: string[] = []
      const buttons = Array.from(document.querySelectorAll('button, [role="button"]'))
      for (const btn of buttons) {
        const el = btn as HTMLElement
        const style = getComputedStyle(el)
        if (style.display === "none" || style.visibility === "hidden") continue
        if (el.closest('[aria-hidden="true"]')) continue
        const rect = el.getBoundingClientRect()
        if (rect.width === 0 && rect.height === 0) continue

        const ariaLabel = (el.getAttribute("aria-label") || "").trim()
        const labelledBy = (el.getAttribute("aria-labelledby") || "").trim()
        const title = (el.getAttribute("title") || "").trim()
        const text = (el.textContent || "").replace(/\s+/g, " ").trim()
        let labelledText = ""
        if (labelledBy) {
          labelledText = labelledBy
            .split(/\s+/)
            .map((id) => document.getElementById(id)?.textContent?.trim() || "")
            .join(" ")
            .trim()
        }
        if (!ariaLabel && !labelledText && !text && !title) {
          unnamedButtons.push(el.outerHTML.slice(0, 140))
        }
      }

      return {
        horizontalOverflowPx: overflow,
        brokenImages,
        unnamedButtons,
      }
    })

    return {
      url: path,
      status,
      consoleErrors,
      pageErrors,
      horizontalOverflowPx: audit.horizontalOverflowPx,
      brokenImages: [...failedImgResponses, ...audit.brokenImages],
      unnamedButtons: audit.unnamedButtons,
    }
  } finally {
    page.off("console", onConsole)
    page.off("pageerror", onPageError)
    page.off("response", onResponse)
  }
}

test.describe.serial("Item 14: full site navigation and sitemap crawl", () => {
  for (const width of [375, 1280]) {
    test(`crawls all navigation and sitemap pages at ${width}px with zero 404/500, console errors, horizontal scroll, broken images, or unnamed buttons`, async ({
      browser,
      page,
      playwright,
    }) => {
      test.setTimeout(180_000)
      const api = await playwright.request.newContext({ baseURL: BASE_URL })
      let allUrls: string[] = []
      try {
        const [sitemapUrls, navUrls] = await Promise.all([
          collectSitemapPaths(api),
          collectNavigationPaths(page, width),
        ])
        const combined = new Set<string>(["/", ...navUrls, ...sitemapUrls])
        allUrls = Array.from(combined).sort()
      } finally {
        await api.dispose()
      }

      expect(allUrls.length, `Expected crawled URLs at ${width}px to be non-empty`).toBeGreaterThan(20)

      const failures: string[] = []
      const workerCount = 1
      let cursor = 0
      const ctx = await browser.newContext({
        baseURL: BASE_URL,
        viewport: { width, height: 844 },
      })

      try {
        const workers = Array.from({ length: workerCount }, async () => {
          const workerPage = await ctx.newPage()
          try {
            while (cursor < allUrls.length) {
              const idx = cursor
              cursor += 1
              const url = allUrls[idx]
              const res = await auditUrl(workerPage, url)
              if (res.status >= 400 || res.status === 0) {
                failures.push(`[${width}px] ${url}: HTTP ${res.status}`)
              }
              if (res.consoleErrors.length > 0) {
                failures.push(`[${width}px] ${url}: console.error: ${res.consoleErrors.join(" | ")}`)
              }
              if (res.pageErrors.length > 0) {
                failures.push(`[${width}px] ${url}: pageerror: ${res.pageErrors.join(" | ")}`)
              }
              if (res.horizontalOverflowPx > 1) {
                failures.push(`[${width}px] ${url}: horizontal overflow ${res.horizontalOverflowPx}px`)
              }
              if (res.brokenImages.length > 0) {
                failures.push(`[${width}px] ${url}: broken images: ${res.brokenImages.join(", ")}`)
              }
              if (res.unnamedButtons.length > 0) {
                failures.push(`[${width}px] ${url}: unnamed buttons: ${res.unnamedButtons.join(" | ")}`)
              }
            }
          } finally {
            await workerPage.close()
          }
        })
        await Promise.all(workers)
      } finally {
        await ctx.close()
      }

      expect(
        failures,
        `Crawler found ${failures.length} issue(s) across ${allUrls.length} URLs at ${width}px:\n${failures.join("\n")}`
      ).toEqual([])
    })
  }
})
