import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import {
  focusTrapTarget,
  inertOutside,
  type InertNode,
  listNavTarget,
  megaPanelKeyAction,
  megaTriggerKeyAction,
} from "../nav-a11y"

class FakeEl implements InertNode {
  parentElement: FakeEl | null = null
  children: FakeEl[] = []
  attrs = new Map<string, string>()
  constructor(public name: string) {}
  append(...kids: FakeEl[]): this {
    for (const k of kids) {
      k.parentElement = this
      this.children.push(k)
    }
    return this
  }
  hasAttribute(n: string) {
    return this.attrs.has(n)
  }
  setAttribute(n: string, v: string) {
    this.attrs.set(n, v)
  }
  removeAttribute(n: string) {
    this.attrs.delete(n)
  }
}

describe("mobile menu focus trap", () => {
  it("wraps Tab from the last item to the first and Shift+Tab from the first to the last", () => {
    expect(focusTrapTarget(5, 4, false)).toBe(0)
    expect(focusTrapTarget(5, 0, true)).toBe(4)
  })

  it("leaves Tab alone between items inside the trap", () => {
    expect(focusTrapTarget(5, 2, false)).toBeNull()
    expect(focusTrapTarget(5, 2, true)).toBeNull()
    expect(focusTrapTarget(5, 0, false)).toBeNull()
  })

  it("pulls focus back in when it is outside the dialog", () => {
    expect(focusTrapTarget(5, -1, false)).toBe(0)
    expect(focusTrapTarget(5, -1, true)).toBe(4)
    expect(focusTrapTarget(0, -1, false)).toBeNull()
  })

  it("a single focusable keeps focus on itself", () => {
    expect(focusTrapTarget(1, 0, false)).toBe(0)
    expect(focusTrapTarget(1, 0, true)).toBe(0)
  })

  it("makes every sibling on the path to body inert and restores only what it changed", () => {
    const html = new FakeEl("html")
    const body = new FakeEl("body")
    const header = new FakeEl("header")
    const main = new FakeEl("main")
    const footer = new FakeEl("footer")
    const trust = new FakeEl("trust")
    const bar = new FakeEl("bar")
    const backdrop = new FakeEl("backdrop")
    const alreadyInert = new FakeEl("already")
    alreadyInert.setAttribute("inert", "")
    html.append(body)
    body.append(header, main, footer, alreadyInert)
    header.append(trust, bar, backdrop)

    const restore = inertOutside(backdrop, html)
    for (const el of [main, footer, trust, bar]) expect(el.hasAttribute("inert")).toBe(true)
    for (const el of [backdrop, header, body, html]) expect(el.hasAttribute("inert")).toBe(false)

    restore()
    for (const el of [main, footer, trust, bar]) expect(el.hasAttribute("inert")).toBe(false)
    expect(alreadyInert.hasAttribute("inert")).toBe(true)
  })

  it("is wired into the mobile menu drawer with a capture-phase Tab handler", () => {
    const src = readFileSync(resolve(__dirname, "../MobileMenuDrawer.tsx"), "utf8")
    expect(src).toContain("inertOutside(")
    expect(src).toContain("focusTrapTarget(")
    expect(src).toMatch(/useLayoutEffect\(/)
  })
})

describe("mega menu disclosure navigation", () => {
  it("ArrowDown on a closed trigger opens and moves into the panel", () => {
    expect(megaTriggerKeyAction("ArrowDown", false, false, true)).toEqual({
      kind: "open-and-focus-first",
    })
  })

  it("ArrowDown or Tab on an open trigger moves to the first panel link", () => {
    expect(megaTriggerKeyAction("ArrowDown", false, true, true)).toEqual({ kind: "focus-first" })
    expect(megaTriggerKeyAction("Tab", false, true, true)).toEqual({ kind: "focus-first" })
  })

  it("leaves Tab on a closed trigger, Shift+Tab, Enter and plain links to the browser", () => {
    expect(megaTriggerKeyAction("Tab", false, false, true)).toEqual({ kind: "none" })
    expect(megaTriggerKeyAction("Tab", true, true, true)).toEqual({ kind: "none" })
    expect(megaTriggerKeyAction("Enter", false, false, true)).toEqual({ kind: "none" })
    expect(megaTriggerKeyAction("ArrowDown", false, false, false)).toEqual({ kind: "none" })
  })

  it("arrows, Home and End move within the panel and wrap", () => {
    expect(megaPanelKeyAction("ArrowDown", false, 0, 4)).toEqual({ kind: "focus-index", index: 1 })
    expect(megaPanelKeyAction("ArrowDown", false, 3, 4)).toEqual({ kind: "focus-index", index: 0 })
    expect(megaPanelKeyAction("ArrowUp", false, 0, 4)).toEqual({ kind: "focus-index", index: 3 })
    expect(megaPanelKeyAction("Home", false, 2, 4)).toEqual({ kind: "focus-index", index: 0 })
    expect(megaPanelKeyAction("End", false, 1, 4)).toEqual({ kind: "focus-index", index: 3 })
    expect(listNavTarget("x", 1, 4)).toBeNull()
  })

  it("Shift+Tab on the first link returns to the trigger, Tab on the last link leaves forward", () => {
    expect(megaPanelKeyAction("Tab", true, 0, 4)).toEqual({ kind: "back-to-trigger" })
    expect(megaPanelKeyAction("Tab", false, 3, 4)).toEqual({ kind: "leave-forward" })
    expect(megaPanelKeyAction("Tab", false, 1, 4)).toEqual({ kind: "none" })
    expect(megaPanelKeyAction("ArrowDown", false, -1, 4)).toEqual({ kind: "none" })
  })
})
