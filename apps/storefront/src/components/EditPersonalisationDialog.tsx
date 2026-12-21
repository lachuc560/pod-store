"use client"

import type { PersonaliserData } from "@pod-store/personalizer"
import { X } from "lucide-react"
import { useEffect, useId, useRef, useState } from "react"
import { Button } from "@/ui/Button"
import { IconButton } from "@/ui/IconButton"
import { useCart } from "./CartContext"
import styles from "./EditPersonalisationDialog.module.css"
import { PersonalizerElement, type PersonalizerHandle } from "./PersonalizerElement"

export function EditPersonalisationDialog() {
  const { editingItem, closeEditing, updateItem } = useCart()
  const titleId = useId()
  const pzRef = useRef<PersonalizerHandle>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  useEffect(() => {
    if (!editingItem) return
    setSaveError(null)
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault()
        closeEditing()
      }
    }
    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [editingItem, closeEditing])

  if (!editingItem || !editingItem.personaliser_config) return null

  const savedData =
    editingItem.metadata?._data &&
    typeof editingItem.metadata._data === "object" &&
    !Array.isArray(editingItem.metadata._data)
      ? (editingItem.metadata._data as PersonaliserData)
      : null

  async function handleSave() {
    if (!editingItem || !pzRef.current) return
    const check = pzRef.current.validate(true)
    if (!check.valid) return

    setSaving(true)
    setSaveError(null)
    const nextMetadata: Record<string, unknown> = {
      _template:
        editingItem.template_ref ||
        (typeof editingItem.metadata?._template === "string"
          ? editingItem.metadata._template
          : ""),
      _config: check.fingerprint,
      _data: check.data,
    }
    const res = await updateItem(editingItem.id, {
      quantity: editingItem.quantity,
      metadata: nextMetadata,
    })
    setSaving(false)
    if (res.ok) {
      closeEditing()
    } else {
      setSaveError(res.error)
    }
  }

  return (
    <div
      className={styles.backdrop}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeEditing()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={styles.dialog}
        data-testid="edit-personalisation-dialog"
      >
        <div className={styles.header}>
          <h2 id={titleId} className={styles.title}>
            Edit personalization: {editingItem.title}
          </h2>
          <IconButton label="Close personalization editor" variant="ghost" onClick={closeEditing}>
            <X size={20} aria-hidden="true" />
          </IconButton>
        </div>

        <div className={styles.body}>
          {saveError && (
            <p className={styles.errorBox} role="alert">
              {saveError}
            </p>
          )}
          <PersonalizerElement
            ref={pzRef}
            config={editingItem.personaliser_config}
            printArea={editingItem.print_area}
            initialData={savedData}
            baseImage={editingItem.base_image}
          />
        </div>

        <div className={styles.footer}>
          <Button variant="secondary" onClick={closeEditing} disabled={saving}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={handleSave}
            loading={saving}
            data-testid="save-personalisation-edit"
          >
            Save changes
          </Button>
        </div>
      </div>
    </div>
  )
}
