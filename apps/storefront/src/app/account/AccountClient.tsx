"use client"

import { formatOrderDate } from "@pod-store/personalizer"
import {
  AlertCircle,
  CheckCircle2,
  LogOut,
  MapPin,
  Package,
  Pencil,
  RefreshCw,
  Trash2,
  Truck,
  User,
} from "lucide-react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useRef, useState, type FormEvent } from "react"
import { useOptionalCart } from "@/components/CartContext"
import type { AccountOrderItem, CustomerAddress, CustomerProfile } from "@/lib/account-server"
import { productHref } from "@/lib/filters"
import { formatCurrencyAmount } from "@/lib/format"
import { US_STATES } from "@/lib/us-states"
import { writeLocalWishlistIds } from "@/lib/wishlist"
import { Button, LinkButton } from "@/ui/Button"
import { EmptyState } from "@/ui/EmptyState"
import { Listbox } from "@/ui/Listbox"
import { StoreImage } from "@/ui/StoreImage"
import { LoginForm } from "./AuthFormsClient"
import styles from "./account.module.css"

type AccountTab = "orders" | "profile" | "addresses"

type AddressFieldKey = "first_name" | "last_name" | "address_1" | "address_2" | "city" | "postal_code"

const ADDRESS_FIELD_KEYS: readonly AddressFieldKey[] = [
  "first_name",
  "last_name",
  "address_1",
  "address_2",
  "city",
  "postal_code",
]

/** The state code to show when editing; a value outside the list shows the placeholder instead. */
export function editableProvince(province: string): string {
  const code = (province || "").trim().toUpperCase()
  return US_STATES.some((s) => s.value === code) ? code : ""
}

function asAddressField(value: unknown): AddressFieldKey | null {
  return typeof value === "string" && (ADDRESS_FIELD_KEYS as readonly string[]).includes(value)
    ? (value as AddressFieldKey)
    : null
}

export function truncateEmailMiddle(email: string, maxLen = 26): string {
  const clean = (email || "").trim()
  if (clean.length <= maxLen) return clean
  const atIdx = clean.indexOf("@")
  if (atIdx <= 3 || atIdx >= clean.length - 3) {
    const half = Math.max(4, Math.floor((maxLen - 3) / 2))
    return `${clean.slice(0, half)}...${clean.slice(-half)}`
  }
  const local = clean.slice(0, atIdx)
  const domain = clean.slice(atIdx)
  const availableLocal = maxLen - domain.length - 3
  if (availableLocal >= 4) {
    const lead = Math.ceil(availableLocal / 2)
    const tail = Math.floor(availableLocal / 2)
    return `${local.slice(0, lead)}...${tail > 0 ? local.slice(-tail) : ""}${domain}`
  }
  const lead = Math.max(4, Math.floor((maxLen - 3) / 2))
  const tail = Math.max(4, maxLen - 3 - lead)
  return `${clean.slice(0, lead)}...${clean.slice(-tail)}`
}

export function AccountClient({
  initialCustomer,
  initialOrders,
  storeTimezone = "America/Chicago",
}: {
  initialCustomer: CustomerProfile | null
  initialOrders: AccountOrderItem[]
  storeTimezone?: string
}) {
  const router = useRouter()
  const cartCtx = useOptionalCart()
  const [customer, setCustomer] = useState<CustomerProfile | null>(initialCustomer)
  const [orders, setOrders] = useState<AccountOrderItem[]>(initialOrders)
  const [activeTab, setActiveTab] = useState<AccountTab>("orders")

  // Profile state
  const [firstName, setFirstName] = useState(initialCustomer?.first_name || "")
  const [lastName, setLastName] = useState(initialCustomer?.last_name || "")
  const [phone, setPhone] = useState(initialCustomer?.phone || "")
  const [profileSaving, setProfileSaving] = useState(false)
  const [profileStatus, setProfileStatus] = useState<{ kind: "ok" | "err"; text: string } | null>(
    null
  )

  // New address state
  const [addrFirst, setAddrFirst] = useState(initialCustomer?.first_name || "")
  const [addrLast, setAddrLast] = useState(initialCustomer?.last_name || "")
  const [addrLine1, setAddrLine1] = useState("")
  const [addrLine2, setAddrLine2] = useState("")
  const [addrCity, setAddrCity] = useState("")
  const [addrProvince, setAddrProvince] = useState("CA")
  const [addrPostal, setAddrPostal] = useState("")
  const [addrSaving, setAddrSaving] = useState(false)
  const [addrStatus, setAddrStatus] = useState<{ kind: "ok" | "err"; text: string } | null>(null)
  const [deletingAddrId, setDeletingAddrId] = useState<string | null>(null)
  const [editingAddrId, setEditingAddrId] = useState<string | null>(null)
  const [defaultingAddrId, setDefaultingAddrId] = useState<string | null>(null)
  const [addrErrorField, setAddrErrorField] = useState<AddressFieldKey | null>(null)
  const addrFormHeadingRef = useRef<HTMLHeadingElement>(null)

  // Reorder & sign out state
  const [reorderingId, setReorderingId] = useState<string | null>(null)
  const [reorderMessage, setReorderMessage] = useState<{ kind: "ok" | "err"; text: string } | null>(
    null
  )
  const [signingOut, setSigningOut] = useState(false)

  async function refreshOrders() {
    const res = await fetch("/api/account/orders", { cache: "no-store" })
    if (res.ok) {
      const data = (await res.json()) as { orders?: AccountOrderItem[] }
      if (Array.isArray(data.orders)) setOrders(data.orders)
    }
  }

  async function handleSignedIn(nextCustomer: CustomerProfile) {
    setCustomer(nextCustomer)
    setFirstName(nextCustomer.first_name)
    setLastName(nextCustomer.last_name)
    setPhone(nextCustomer.phone)
    setAddrFirst(nextCustomer.first_name)
    setAddrLast(nextCustomer.last_name)
    writeLocalWishlistIds(nextCustomer.wishlist_ids)
    await refreshOrders()
    router.refresh()
  }

  async function handleSignOut() {
    setSigningOut(true)
    try {
      await fetch("/api/account/logout", { method: "POST" })
      if (typeof document !== "undefined") {
        document.documentElement.dataset.signedIn = "0"
      }
      setCustomer(null)
      setOrders([])
      router.refresh()
    } finally {
      setSigningOut(false)
    }
  }

  async function handleSaveProfile(e: FormEvent) {
    e.preventDefault()
    setProfileStatus(null)
    setProfileSaving(true)
    try {
      const res = await fetch("/api/account/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          first_name: firstName,
          last_name: lastName,
          phone,
        }),
      })
      const data = (await res.json().catch(() => ({}))) as {
        customer?: CustomerProfile
        error?: string
      }
      if (!res.ok || !data.customer) {
        setProfileStatus({ kind: "err", text: data.error || "Could not update your profile." })
        return
      }
      setCustomer(data.customer)
      setProfileStatus({ kind: "ok", text: "Profile details saved." })
      router.refresh()
    } catch {
      setProfileStatus({ kind: "err", text: "Could not save right now. Try again." })
    } finally {
      setProfileSaving(false)
    }
  }

  function resetAddressForm() {
    setEditingAddrId(null)
    setAddrErrorField(null)
    setAddrFirst(customer?.first_name || "")
    setAddrLast(customer?.last_name || "")
    setAddrLine1("")
    setAddrLine2("")
    setAddrCity("")
    setAddrProvince("CA")
    setAddrPostal("")
  }

  function startEditAddress(addr: CustomerAddress) {
    setAddrStatus(null)
    setAddrErrorField(null)
    setEditingAddrId(addr.id)
    setAddrFirst(addr.first_name)
    setAddrLast(addr.last_name)
    setAddrLine1(addr.address_1)
    setAddrLine2(addr.address_2)
    setAddrCity(addr.city)
    setAddrProvince(editableProvince(addr.province))
    setAddrPostal(addr.postal_code)
    // The form sits below the saved cards; move focus to its heading so keyboard and screen
    // reader users land on the form they just opened.
    window.setTimeout(() => {
      addrFormHeadingRef.current?.scrollIntoView({ block: "start" })
      addrFormHeadingRef.current?.focus()
    }, 0)
  }

  function cancelEditAddress() {
    const editedId = editingAddrId
    resetAddressForm()
    setAddrStatus(null)
    if (editedId) {
      window.setTimeout(() => {
        document.getElementById(`edit-address-${editedId}`)?.focus()
      }, 0)
    }
  }

  async function handleSaveAddress(e: FormEvent) {
    e.preventDefault()
    setAddrStatus(null)
    setAddrErrorField(null)
    setAddrSaving(true)
    const editing = editingAddrId
    try {
      const res = await fetch(
        editing ? `/api/account/addresses/${encodeURIComponent(editing)}` : "/api/account/addresses",
        {
          method: editing ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            first_name: addrFirst,
            last_name: addrLast,
            address_1: addrLine1,
            address_2: addrLine2,
            city: addrCity,
            province: addrProvince,
            postal_code: addrPostal,
            country_code: "us",
          }),
        }
      )
      const data = (await res.json().catch(() => ({}))) as {
        customer?: CustomerProfile
        error?: string
        field?: string | null
      }
      if (!res.ok || !data.customer) {
        setAddrErrorField(asAddressField(data.field))
        setAddrStatus({
          kind: "err",
          text: data.error || (editing ? "Could not update this address." : "Could not save this address."),
        })
        return
      }
      setCustomer(data.customer)
      resetAddressForm()
      setAddrStatus({
        kind: "ok",
        text: editing ? "Address updated." : "Address saved to your account.",
      })
    } catch {
      setAddrStatus({ kind: "err", text: "Could not save address right now. Try again." })
    } finally {
      setAddrSaving(false)
    }
  }

  async function handleSetDefaultAddress(addressId: string) {
    setAddrStatus(null)
    setDefaultingAddrId(addressId)
    try {
      const res = await fetch(`/api/account/addresses/${encodeURIComponent(addressId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ is_default_shipping: true }),
      })
      const data = (await res.json().catch(() => ({}))) as {
        customer?: CustomerProfile
        error?: string
      }
      if (!res.ok || !data.customer) {
        setAddrStatus({ kind: "err", text: data.error || "Could not change your default address." })
        return
      }
      setCustomer(data.customer)
      setAddrStatus({ kind: "ok", text: "Default shipping address updated." })
    } catch {
      setAddrStatus({ kind: "err", text: "Could not change your default address right now." })
    } finally {
      setDefaultingAddrId(null)
    }
  }

  async function handleRemoveAddress(addressId: string) {
    setAddrStatus(null)
    setDeletingAddrId(addressId)
    try {
      const res = await fetch(`/api/account/addresses/${encodeURIComponent(addressId)}`, {
        method: "DELETE",
      })
      const data = (await res.json().catch(() => ({}))) as {
        customer?: CustomerProfile
        error?: string
      }
      if (!res.ok || !data.customer) {
        setAddrStatus({ kind: "err", text: data.error || "Could not remove that address." })
        return
      }
      setCustomer(data.customer)
      if (editingAddrId === addressId) resetAddressForm()
      setAddrStatus({ kind: "ok", text: "Address removed." })
    } catch {
      setAddrStatus({ kind: "err", text: "Could not remove address right now." })
    } finally {
      setDeletingAddrId(null)
    }
  }

  async function handleReorderLine(line: {
    id: string
    variant_id: string | null
    quantity: number
    title: string
    is_personalised?: boolean
  }) {
    if (line.is_personalised || !line.variant_id || !cartCtx) return
    setReorderMessage(null)
    setReorderingId(line.id)
    try {
      const result = await cartCtx.addItems(
        [{ variant_id: line.variant_id, quantity: Math.max(1, line.quantity) }],
        { openDrawer: true }
      )
      if (!result.ok) {
        setReorderMessage({ kind: "err", text: result.error })
      } else {
        setReorderMessage({ kind: "ok", text: `Added ${line.title} to your cart.` })
      }
    } finally {
      setReorderingId(null)
    }
  }

  function handleReorderPersonalised(line: {
    id: string
    product_id: string | null
    product_handle: string | null
    personalisation_data?: Record<string, unknown> | null
  }) {
    if (!line.product_id || !line.product_handle) return
    const baseHref = productHref({ id: line.product_id, handle: line.product_handle })
    if (line.personalisation_data && typeof window !== "undefined") {
      const key = `${line.id.replace(/[^a-z0-9_-]/gi, "").slice(0, 24)}_${Date.now().toString(36)}`
      try {
        window.sessionStorage.setItem(
          `pod_reorder_${key}`,
          JSON.stringify({ data: line.personalisation_data })
        )
        router.push(`${baseHref}?reorder=${encodeURIComponent(key)}`)
        return
      } catch {
        // Fallback to plain product page if sessionStorage is blocked
      }
    }
    router.push(baseHref)
  }

  if (!customer) {
    return (
      <div className={styles.authPage} data-testid="account-signed-out">
        <div className={styles.headerRow}>
          <div>
            <h1 className={styles.heading}>Your account</h1>
            <p className={styles.subheading}>
              Sign in to view order history, manage saved addresses, and sync saved items across
              devices. Guest checkout is always available without an account.
            </p>
          </div>
        </div>
        <LoginForm onSuccess={handleSignedIn} />
      </div>
    )
  }

  const truncatedEmail = truncateEmailMiddle(customer.email)

  return (
    <div className={styles.page} data-testid="account-dashboard">
      <header className={styles.headerRow}>
        <div className={styles.headerCopy}>
          <h1 className={styles.heading}>Your account</h1>
          <p className={styles.subheading} title={customer.email} data-testid="account-email">
            Signed in as <span className={styles.emailValue}>{truncatedEmail}</span>
          </p>
        </div>
        <Button
          variant="secondary"
          size="md"
          iconLeft={<LogOut size={16} aria-hidden="true" />}
          loading={signingOut}
          onClick={handleSignOut}
          data-testid="account-sign-out"
        >
          Sign out
        </Button>
      </header>

      <nav className={styles.tabBar} aria-label="Account sections">
        <button
          type="button"
          className={`${styles.tabBtn} ${activeTab === "orders" ? styles.tabBtnActive : ""}`}
          aria-pressed={activeTab === "orders"}
          data-selected={activeTab === "orders" ? "true" : undefined}
          onClick={() => setActiveTab("orders")}
          data-testid="account-tab-orders"
        >
          <Package size={16} aria-hidden="true" />
          <span>Orders ({orders.length})</span>
        </button>
        <button
          type="button"
          className={`${styles.tabBtn} ${activeTab === "profile" ? styles.tabBtnActive : ""}`}
          aria-pressed={activeTab === "profile"}
          data-selected={activeTab === "profile" ? "true" : undefined}
          onClick={() => setActiveTab("profile")}
          data-testid="account-tab-profile"
        >
          <User size={16} aria-hidden="true" />
          <span>Profile</span>
        </button>
        <button
          type="button"
          className={`${styles.tabBtn} ${activeTab === "addresses" ? styles.tabBtnActive : ""}`}
          aria-pressed={activeTab === "addresses"}
          data-selected={activeTab === "addresses" ? "true" : undefined}
          onClick={() => setActiveTab("addresses")}
          data-testid="account-tab-addresses"
        >
          <MapPin size={16} aria-hidden="true" />
          <span>Addresses ({customer.addresses.length})</span>
        </button>
      </nav>

      {activeTab === "orders" && (
        <section className={styles.stack} aria-labelledby="orders-section-heading" data-testid="account-orders-panel">
          <h2 id="orders-section-heading" className="sr-only">
            Order history
          </h2>
          {reorderMessage && (
            <div
              className={reorderMessage.kind === "ok" ? styles.alertSuccess : styles.alertError}
              role={reorderMessage.kind === "ok" ? "status" : "alert"}
              data-testid="reorder-feedback"
            >
              {reorderMessage.kind === "ok" ? (
                <CheckCircle2 size={18} className={styles.alertIcon} aria-hidden="true" />
              ) : (
                <AlertCircle size={18} className={styles.alertIcon} aria-hidden="true" />
              )}
              <span>{reorderMessage.text}</span>
            </div>
          )}

          {orders.length === 0 ? (
            <EmptyState
              icon={<Package size={36} aria-hidden="true" />}
              title="No orders on this account yet"
              description="Orders you placed as a guest before creating this account are not shown here. Track them with your order number and email address."
            >
              <LinkButton href="/track-order" variant="primary" size="lg">
                Track a guest order
              </LinkButton>
              <LinkButton href="/shop/personalized-gifts" variant="secondary" size="lg">
                Browse personalized gifts
              </LinkButton>
            </EmptyState>
          ) : (
            orders.map((order) => (
              <article key={order.id} className={styles.orderCard} data-testid="account-order-card">
                <div className={styles.orderHeader}>
                  <div className={styles.orderMetaGroup}>
                    <span className={styles.orderNumber} data-testid="account-order-number">
                      Order {order.order_number}
                    </span>
                    <span className={styles.orderDate} data-testid="account-order-date">
                      {formatOrderDate(order.placed_at, storeTimezone)}
                    </span>
                    <span className={styles.statusPill} data-testid="account-order-status">
                      {order.status_label}
                    </span>
                  </div>
                  <div className={styles.orderMetaGroup}>
                    <span className={styles.orderTotal}>
                      {formatCurrencyAmount(order.total, order.currency)}
                    </span>
                    <div className={styles.orderActionLinks}>
                      <Link
                        href={`/order/${order.id}`}
                        className={styles.inlineLink}
                        data-testid="account-view-order"
                      >
                        View order
                      </Link>
                      <Link
                        href={`/track-order?order=${encodeURIComponent(order.order_number)}`}
                        className={styles.inlineLink}
                        data-testid="account-track-order"
                      >
                        Track order
                      </Link>
                    </div>
                  </div>
                </div>

                {order.tracking && (
                  <div className={styles.trackingRow} data-testid="account-order-tracking">
                    <Truck size={16} aria-hidden="true" />
                    <span>
                      {order.tracking.carrier ? `${order.tracking.carrier}: ` : "Tracking: "}
                      <strong>{order.tracking.tracking_number}</strong>
                    </span>
                    {order.tracking.tracking_url && (
                      <a
                        href={order.tracking.tracking_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={styles.inlineLink}
                      >
                        Open carrier tracking
                      </a>
                    )}
                  </div>
                )}

                <ul className={styles.orderItemList}>
                  {order.items.map((item) => (
                    <li key={item.id} className={styles.orderItem}>
                      <div className={styles.orderItemMain}>
                        {item.thumbnail && (
                          <StoreImage
                            src={item.thumbnail}
                            alt={item.title}
                            width={64}
                            height={64}
                            className={styles.orderThumb}
                          />
                        )}
                        <div className={styles.orderItemInfo}>
                          <p className={styles.orderItemTitle}>{item.title}</p>
                          {item.variant_title && (
                            <p className={styles.orderItemMeta}>{item.variant_title}</p>
                          )}
                          <p className={styles.orderItemMeta}>
                            Qty {item.quantity} at {formatCurrencyAmount(item.unit_price, order.currency)}
                          </p>
                        </div>
                      </div>
                      <div className={styles.orderItemAction}>
                        {item.can_reorder && !item.is_personalised ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            iconLeft={<RefreshCw size={14} aria-hidden="true" />}
                            loading={reorderingId === item.id}
                            onClick={() => handleReorderLine(item)}
                            data-testid="reorder-line-btn"
                          >
                            Reorder
                          </Button>
                        ) : item.is_personalised ? (
                          item.product_id && item.product_handle ? (
                            <Button
                              variant="secondary"
                              size="sm"
                              iconLeft={<RefreshCw size={14} aria-hidden="true" />}
                              onClick={() => handleReorderPersonalised(item)}
                              data-testid="reorder-personalised-btn"
                            >
                              Reorder
                            </Button>
                          ) : (
                            <span className={styles.personalisedNote}>Personalized item</span>
                          )
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ul>
              </article>
            ))
          )}
        </section>
      )}

      {activeTab === "profile" && (
        <section className={styles.card} aria-labelledby="profile-section-heading" data-testid="account-profile-panel">
          <h2 id="profile-section-heading" className={styles.sectionTitle}>
            Profile details
          </h2>
          <form onSubmit={handleSaveProfile} className={styles.form}>
            {profileStatus && (
              <div
                className={profileStatus.kind === "ok" ? styles.alertSuccess : styles.alertError}
                role={profileStatus.kind === "ok" ? "status" : "alert"}
              >
                {profileStatus.kind === "ok" ? (
                  <CheckCircle2 size={18} className={styles.alertIcon} aria-hidden="true" />
                ) : (
                  <AlertCircle size={18} className={styles.alertIcon} aria-hidden="true" />
                )}
                <span>{profileStatus.text}</span>
              </div>
            )}
            <div className={styles.field}>
              <label htmlFor="profile-email" className={styles.label}>
                Email address
              </label>
              <input
                id="profile-email"
                type="email"
                value={customer.email}
                readOnly
                className={styles.input}
              />
            </div>
            <div className={styles.fieldRow}>
              <div className={styles.field}>
                <label htmlFor="profile-first-name" className={styles.label}>
                  First name
                </label>
                <input
                  id="profile-first-name"
                  type="text"
                  value={firstName}
                  onChange={(e) => setFirstName(e.target.value)}
                  className={styles.input}
                />
              </div>
              <div className={styles.field}>
                <label htmlFor="profile-last-name" className={styles.label}>
                  Last name
                </label>
                <input
                  id="profile-last-name"
                  type="text"
                  value={lastName}
                  onChange={(e) => setLastName(e.target.value)}
                  className={styles.input}
                />
              </div>
            </div>
            <div className={styles.field}>
              <label htmlFor="profile-phone" className={styles.label}>
                Phone (optional)
              </label>
              <input
                id="profile-phone"
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className={styles.input}
              />
            </div>
            <div>
              <Button type="submit" variant="primary" size="md" loading={profileSaving}>
                Save profile
              </Button>
            </div>
          </form>
        </section>
      )}

      {activeTab === "addresses" && (
        <section className={styles.stack} aria-labelledby="addresses-section-heading" data-testid="account-addresses-panel">
          <h2 id="addresses-section-heading" className="sr-only">
            Saved addresses
          </h2>
          {addrStatus && (
            <div
              className={addrStatus.kind === "ok" ? styles.alertSuccess : styles.alertError}
              role={addrStatus.kind === "ok" ? "status" : "alert"}
            >
              {addrStatus.kind === "ok" ? (
                <CheckCircle2 size={18} className={styles.alertIcon} aria-hidden="true" />
              ) : (
                <AlertCircle size={18} className={styles.alertIcon} aria-hidden="true" />
              )}
              <span>{addrStatus.text}</span>
            </div>
          )}

          {customer.addresses.length > 0 && (
            <div className={styles.addressGrid}>
              {customer.addresses.map((addr) => (
                <div key={addr.id} className={styles.addressCard} data-testid="saved-address-card">
                  <address className={styles.addressLines}>
                    <p className={styles.addressName}>
                      {addr.first_name} {addr.last_name}
                    </p>
                    <div>{addr.address_1}</div>
                    {addr.address_2 && <div>{addr.address_2}</div>}
                    <div>
                      {addr.city}
                      {addr.province ? `, ${addr.province}` : ""} {addr.postal_code}
                    </div>
                    <div>{addr.country_code.toUpperCase()}</div>
                  </address>
                  <div className={styles.addressCardActions}>
                    {addr.is_default_shipping ? (
                      <span className={styles.defaultBadge} data-testid="address-default-badge">
                        Default shipping
                      </span>
                    ) : (
                      <Button
                        variant="secondary"
                        size="sm"
                        iconLeft={<CheckCircle2 size={14} aria-hidden="true" />}
                        loading={defaultingAddrId === addr.id}
                        onClick={() => handleSetDefaultAddress(addr.id)}
                        data-testid="address-set-default"
                      >
                        Set as default
                      </Button>
                    )}
                    <div className={styles.addressCardButtons}>
                      <Button
                        id={`edit-address-${addr.id}`}
                        variant="secondary"
                        size="sm"
                        iconLeft={<Pencil size={14} aria-hidden="true" />}
                        aria-pressed={editingAddrId === addr.id}
                        onClick={() => startEditAddress(addr)}
                        data-testid="address-edit"
                      >
                        Edit
                      </Button>
                      <Button
                        variant="destructive"
                        size="sm"
                        iconLeft={<Trash2 size={14} aria-hidden="true" />}
                        loading={deletingAddrId === addr.id}
                        onClick={() => handleRemoveAddress(addr.id)}
                      >
                        Remove address
                      </Button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className={styles.card}>
            <h3 ref={addrFormHeadingRef} tabIndex={-1} className={styles.sectionTitle}>
              {editingAddrId ? "Edit address" : "Add a shipping address"}
            </h3>
            <form
              onSubmit={handleSaveAddress}
              className={styles.form}
              data-testid={editingAddrId ? "edit-address-form" : "add-address-form"}
            >
              <div className={styles.fieldRow}>
                <div className={styles.field}>
                  <label htmlFor="addr-first" className={styles.label}>
                    First name
                  </label>
                  <input
                    id="addr-first"
                    type="text"
                    required
                    value={addrFirst}
                    onChange={(e) => setAddrFirst(e.target.value)}
                    className={`${styles.input} ${addrErrorField === "first_name" ? styles.inputError : ""}`}
                    aria-invalid={addrErrorField === "first_name" || undefined}
                  />
                </div>
                <div className={styles.field}>
                  <label htmlFor="addr-last" className={styles.label}>
                    Last name
                  </label>
                  <input
                    id="addr-last"
                    type="text"
                    required
                    value={addrLast}
                    onChange={(e) => setAddrLast(e.target.value)}
                    className={`${styles.input} ${addrErrorField === "last_name" ? styles.inputError : ""}`}
                    aria-invalid={addrErrorField === "last_name" || undefined}
                  />
                </div>
              </div>
              <div className={styles.field}>
                <label htmlFor="addr-line1" className={styles.label}>
                  Street address
                </label>
                <input
                  id="addr-line1"
                  type="text"
                  required
                  value={addrLine1}
                  onChange={(e) => setAddrLine1(e.target.value)}
                  className={`${styles.input} ${addrErrorField === "address_1" ? styles.inputError : ""}`}
                    aria-invalid={addrErrorField === "address_1" || undefined}
                />
              </div>
              <div className={styles.field}>
                <label htmlFor="addr-line2" className={styles.label}>
                  Apartment, suite, or unit (optional)
                </label>
                <input
                  id="addr-line2"
                  type="text"
                  value={addrLine2}
                  onChange={(e) => setAddrLine2(e.target.value)}
                  className={`${styles.input} ${addrErrorField === "address_2" ? styles.inputError : ""}`}
                    aria-invalid={addrErrorField === "address_2" || undefined}
                />
              </div>
              <div className={styles.fieldRow}>
                <div className={styles.field}>
                  <label htmlFor="addr-city" className={styles.label}>
                    City
                  </label>
                  <input
                    id="addr-city"
                    type="text"
                    required
                    value={addrCity}
                    onChange={(e) => setAddrCity(e.target.value)}
                    className={`${styles.input} ${addrErrorField === "city" ? styles.inputError : ""}`}
                    aria-invalid={addrErrorField === "city" || undefined}
                  />
                </div>
                <div className={styles.field}>
                  <Listbox
                    label="State"
                    options={US_STATES}
                    value={addrProvince}
                    onChange={setAddrProvince}
                    placeholder="Choose a state"
                    testId="addr-state-listbox"
                  />
                </div>
              </div>
              <div className={styles.fieldRow}>
                <div className={styles.field}>
                  <label htmlFor="addr-postal" className={styles.label}>
                    ZIP code
                  </label>
                  <input
                    id="addr-postal"
                    type="text"
                    required
                    value={addrPostal}
                    onChange={(e) => setAddrPostal(e.target.value)}
                    className={`${styles.input} ${addrErrorField === "postal_code" ? styles.inputError : ""}`}
                    aria-invalid={addrErrorField === "postal_code" || undefined}
                  />
                </div>
                <div className={styles.field}>
                  <label htmlFor="addr-country" className={styles.label}>
                    Country
                  </label>
                  <input
                    id="addr-country"
                    type="text"
                    value="United States"
                    readOnly
                    className={styles.input}
                  />
                </div>
              </div>
              <div className={styles.addressCardButtons}>
                <Button type="submit" variant="primary" size="md" loading={addrSaving}>
                  {editingAddrId ? "Save changes" : "Save address"}
                </Button>
                {editingAddrId && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="md"
                    disabled={addrSaving}
                    onClick={cancelEditAddress}
                    data-testid="address-edit-cancel"
                  >
                    Cancel
                  </Button>
                )}
              </div>
            </form>
          </div>
        </section>
      )}
    </div>
  )
}
