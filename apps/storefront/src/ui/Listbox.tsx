"use client"

import { Check, ChevronDown, Loader2 } from "lucide-react"
import { useEffect, useId, useRef, useState } from "react"
import styles from "./Listbox.module.css"

export interface ListboxOption {
  value: string
  label: string
  disabled?: boolean
}

export interface ListboxProps {
  label: string
  hideLabel?: boolean
  options: readonly ListboxOption[]
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  loading?: boolean
  error?: string
  placeholder?: string
  size?: "sm" | "md"
  fullWidth?: boolean
  alignRight?: boolean
  testId?: string
  className?: string
}

export function Listbox({
  label,
  hideLabel = false,
  options,
  value,
  onChange,
  disabled = false,
  loading = false,
  error,
  placeholder = "Choose an option",
  size = "md",
  fullWidth = false,
  alignRight = false,
  testId,
  className,
}: ListboxProps) {
  const uid = useId()
  const labelId = `${uid}-label`
  const listId = `${uid}-listbox`
  const errorId = `${uid}-error`

  const [open, setOpen] = useState(false)
  const selectedIndex = Math.max(
    0,
    options.findIndex((opt) => opt.value === value)
  )
  const [activeIndex, setActiveIndex] = useState(selectedIndex)

  const wrapperRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const typeaheadRef = useRef("")
  const typeaheadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const selectedOption = options.find((opt) => opt.value === value)
  const isDisabled = disabled || loading

  useEffect(() => {
    setActiveIndex(Math.max(0, options.findIndex((opt) => opt.value === value)))
  }, [value, options])

  useEffect(() => {
    if (!open || !listRef.current) return
    const activeEl = listRef.current.querySelector<HTMLElement>(
      `#${CSS.escape(`${uid}-opt-${activeIndex}`)}`
    )
    activeEl?.scrollIntoView?.({ block: "nearest" })
  }, [open, activeIndex, uid])

  useEffect(() => {
    if (!open) return
    function onDocPointerDown(e: MouseEvent) {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    document.addEventListener("mousedown", onDocPointerDown)
    return () => document.removeEventListener("mousedown", onDocPointerDown)
  }, [open])

  function findNextEnabled(start: number, delta: 1 | -1): number {
    if (options.length === 0) return 0
    let idx = start
    for (let step = 0; step < options.length; step++) {
      idx = (idx + delta + options.length) % options.length
      if (!options[idx]?.disabled) return idx
    }
    return start
  }

  function findFirstEnabled(): number {
    const idx = options.findIndex((o) => !o.disabled)
    return idx >= 0 ? idx : 0
  }

  function findLastEnabled(): number {
    for (let i = options.length - 1; i >= 0; i--) {
      if (!options[i]?.disabled) return i
    }
    return 0
  }

  function selectByIndex(idx: number) {
    const opt = options[idx]
    if (!opt || opt.disabled) return
    onChange(opt.value)
    setOpen(false)
    triggerRef.current?.focus()
  }

  function handleTypeahead(key: string) {
    typeaheadRef.current += key.toLowerCase()
    if (typeaheadTimerRef.current) clearTimeout(typeaheadTimerRef.current)
    typeaheadTimerRef.current = setTimeout(() => {
      typeaheadRef.current = ""
    }, 700)

    const matchIdx = options.findIndex(
      (o) => !o.disabled && o.label.toLowerCase().startsWith(typeaheadRef.current)
    )
    if (matchIdx >= 0) {
      setActiveIndex(matchIdx)
      if (!open) {
        onChange(options[matchIdx].value)
      }
    }
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLButtonElement>) {
    if (isDisabled) return

    switch (e.key) {
      case "ArrowDown": {
        e.preventDefault()
        if (!open) {
          setOpen(true)
          setActiveIndex(selectedIndex)
        } else {
          setActiveIndex((prev) => findNextEnabled(prev, 1))
        }
        return
      }
      case "ArrowUp": {
        e.preventDefault()
        if (!open) {
          setOpen(true)
          setActiveIndex(selectedIndex)
        } else {
          setActiveIndex((prev) => findNextEnabled(prev, -1))
        }
        return
      }
      case "Home": {
        e.preventDefault()
        if (!open) setOpen(true)
        setActiveIndex(findFirstEnabled())
        return
      }
      case "End": {
        e.preventDefault()
        if (!open) setOpen(true)
        setActiveIndex(findLastEnabled())
        return
      }
      case "Enter": {
        e.preventDefault()
        if (!open) {
          setOpen(true)
          setActiveIndex(selectedIndex)
        } else {
          selectByIndex(activeIndex)
        }
        return
      }
      case " ": {
        e.preventDefault()
        if (!open) {
          setOpen(true)
          setActiveIndex(selectedIndex)
        } else if (typeaheadRef.current.length > 0) {
          handleTypeahead(" ")
        } else {
          selectByIndex(activeIndex)
        }
        return
      }
      case "Escape": {
        if (open) {
          e.preventDefault()
          setOpen(false)
        }
        return
      }
      case "Tab": {
        if (open) setOpen(false)
        return
      }
      default: {
        if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault()
          handleTypeahead(e.key)
        }
      }
    }
  }

  const activeOptionId = open && options[activeIndex] ? `${uid}-opt-${activeIndex}` : undefined

  return (
    <div
      ref={wrapperRef}
      className={[styles.wrapper, fullWidth ? styles.fullWidth : "", className || ""]
        .filter(Boolean)
        .join(" ")}
      data-testid={testId}
    >
      <span id={labelId} className={hideLabel ? "sr-only" : styles.label}>
        {label}
      </span>

      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-labelledby={labelId}
        aria-activedescendant={activeOptionId}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        aria-busy={loading || undefined}
        disabled={isDisabled}
        className={[
          styles.trigger,
          size === "sm" ? styles.sm : "",
          open ? styles.triggerOpen : "",
          error ? styles.triggerError : "",
        ]
          .filter(Boolean)
          .join(" ")}
        onClick={() => {
          if (isDisabled) return
          setOpen((prev) => {
            const next = !prev
            if (next) setActiveIndex(selectedIndex)
            return next
          })
        }}
        onKeyDown={handleKeyDown}
      >
        <span className={styles.valueText}>{selectedOption?.label ?? placeholder}</span>
        {loading ? (
          <Loader2 size={16} className={styles.chevron} aria-hidden="true" />
        ) : (
          <ChevronDown
            size={16}
            className={[styles.chevron, open ? styles.chevronOpen : ""].filter(Boolean).join(" ")}
            aria-hidden="true"
          />
        )}
      </button>

      {open && (
        <ul
          ref={listRef}
          id={listId}
          role="listbox"
          aria-labelledby={labelId}
          className={[styles.list, alignRight ? styles.alignRight : ""].filter(Boolean).join(" ")}
        >
          {options.map((opt, idx) => {
            const isSelected = opt.value === value
            const isActive = idx === activeIndex
            return (
              <li
                key={opt.value}
                id={`${uid}-opt-${idx}`}
                role="option"
                aria-selected={isSelected}
                aria-disabled={opt.disabled || undefined}
                className={[
                  styles.option,
                  isActive ? styles.optionActive : "",
                  isSelected ? styles.optionSelected : "",
                  opt.disabled ? styles.optionDisabled : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                onMouseEnter={() => {
                  if (!opt.disabled) setActiveIndex(idx)
                }}
                onMouseDown={(e) => {
                  e.preventDefault()
                  selectByIndex(idx)
                }}
              >
                <span>{opt.label}</span>
                {isSelected && <Check size={16} aria-hidden="true" />}
              </li>
            )
          })}
        </ul>
      )}

      {error && (
        <p id={errorId} className={styles.errorText} role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
