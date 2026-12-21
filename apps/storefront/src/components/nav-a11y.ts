/**
 * Keyboard and focus helpers for the site navigation (mobile menu drawer and desktop mega menu).
 * The decisions are pure functions so they can be unit tested without a DOM; the DOM helpers
 * only touch the small element surface they need, so tests can pass plain stand-in objects.
 */

export const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",")

/**
 * Where Tab or Shift+Tab should go inside a focus trap. Returns the index of the element to
 * focus, or null when the browser's own Tab order already stays inside the trap.
 * `activeIndex` is -1 when focus is outside the trap (or on the dialog container itself).
 */
export function focusTrapTarget(
  count: number,
  activeIndex: number,
  shiftKey: boolean
): number | null {
  if (count <= 0) return null
  if (activeIndex < 0) return shiftKey ? count - 1 : 0
  if (shiftKey && activeIndex === 0) return count - 1
  if (!shiftKey && activeIndex === count - 1) return 0
  return null
}

export interface InertNode {
  parentElement: InertNode | null
  children: ArrayLike<InertNode>
  hasAttribute(name: string): boolean
  setAttribute(name: string, value: string): void
  removeAttribute(name: string): void
}

/**
 * Make everything outside `keep` inert: walks from `keep` up to (but not including) `stopAt`
 * (normally document.body's parent, so body's other children are covered) and marks every
 * sibling at each level. Elements that were already inert are left alone. Returns a function
 * that restores exactly what was changed.
 */
export function inertOutside(keep: InertNode, stopAt: InertNode | null = null): () => void {
  const changed: InertNode[] = []
  let node: InertNode | null = keep
  while (node && node.parentElement && node.parentElement !== stopAt) {
    const parent: InertNode = node.parentElement
    const siblings = Array.from(parent.children)
    for (const sibling of siblings) {
      if (sibling === node) continue
      if (sibling.hasAttribute("inert")) continue
      sibling.setAttribute("inert", "")
      changed.push(sibling)
    }
    node = parent
  }
  return () => {
    for (const el of changed) el.removeAttribute("inert")
  }
}

/** Arrow-key movement inside a list of links. Returns the next index or null for other keys. */
export function listNavTarget(key: string, index: number, count: number): number | null {
  if (count <= 0) return null
  switch (key) {
    case "ArrowDown":
    case "ArrowRight":
      return index < 0 ? 0 : (index + 1) % count
    case "ArrowUp":
    case "ArrowLeft":
      return index < 0 ? count - 1 : (index - 1 + count) % count
    case "Home":
      return 0
    case "End":
      return count - 1
    default:
      return null
  }
}

export type MegaTriggerAction =
  | { kind: "none" }
  | { kind: "open-and-focus-first" }
  | { kind: "focus-first" }

/**
 * Disclosure-navigation pattern for a top-level trigger that owns a panel.
 * - ArrowDown opens the panel (if closed) and moves focus to its first link.
 * - Tab (without Shift) on an open trigger moves into the panel, which sits later in the DOM.
 * Enter and Space keep the native button click (toggle without moving focus).
 */
export function megaTriggerKeyAction(
  key: string,
  shiftKey: boolean,
  isOpen: boolean,
  hasPanel: boolean
): MegaTriggerAction {
  if (!hasPanel) return { kind: "none" }
  if (key === "ArrowDown") return isOpen ? { kind: "focus-first" } : { kind: "open-and-focus-first" }
  if (key === "Tab" && !shiftKey && isOpen) return { kind: "focus-first" }
  return { kind: "none" }
}

export type MegaPanelAction =
  | { kind: "none" }
  | { kind: "focus-index"; index: number }
  | { kind: "back-to-trigger" }
  | { kind: "leave-forward" }

/**
 * Keys pressed while focus is on a link inside the open mega menu panel.
 * Shift+Tab on the first link returns to the trigger; Tab on the last link leaves the panel
 * and continues with the next top-level item, as if the panel sat right after its trigger.
 */
export function megaPanelKeyAction(
  key: string,
  shiftKey: boolean,
  index: number,
  count: number
): MegaPanelAction {
  if (count <= 0 || index < 0) return { kind: "none" }
  if (key === "Tab") {
    if (shiftKey && index === 0) return { kind: "back-to-trigger" }
    if (!shiftKey && index === count - 1) return { kind: "leave-forward" }
    return { kind: "none" }
  }
  const next = listNavTarget(key, index, count)
  return next === null ? { kind: "none" } : { kind: "focus-index", index: next }
}
