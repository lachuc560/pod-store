"use client"

import { useEffect, useState, type ComponentType } from "react"
import { useCart } from "./CartContext"
// Bundling hint, no runtime effect: the root error boundaries (app/error.tsx and
// app/global-error.tsx) are client entries that every route loads at startup. Importing them
// here puts their few hundred bytes in the layout chunk, so a first page load makes two fewer
// script requests (measured with scripts/lighthouse.sh: about 75 ms of simulated LCP on / and
// /shop/<type>). Neither module has side effects; nothing here renders them.
import "@/app/error"
import "@/app/global-error"

export function ClientOverlays() {
  const { drawerOpen, editingItem } = useCart()
  const [CartDrawerComp, setCartDrawerComp] = useState<ComponentType | null>(null)
  const [EditDialogComp, setEditDialogComp] = useState<ComponentType | null>(null)

  useEffect(() => {
    if (!drawerOpen || CartDrawerComp) return
    let active = true
    void import("./CartDrawer").then((m) => {
      if (active) setCartDrawerComp(() => m.CartDrawer)
    })
    return () => {
      active = false
    }
  }, [drawerOpen, CartDrawerComp])

  useEffect(() => {
    if (!editingItem || EditDialogComp) return
    let active = true
    void import("./EditPersonalisationDialog").then((m) => {
      if (active) setEditDialogComp(() => m.EditPersonalisationDialog)
    })
    return () => {
      active = false
    }
  }, [editingItem, EditDialogComp])

  return (
    <>
      {drawerOpen && CartDrawerComp ? <CartDrawerComp /> : null}
      {editingItem && EditDialogComp ? <EditDialogComp /> : null}
    </>
  )
}
