import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { validateJsonObjectSchema } from "@/lib/api-guard"
import { ACCOUNT_ADDRESS_UPDATE_SCHEMA } from "@/lib/api-schemas"
import {
  friendlyAddressSchemaError,
  isSetDefaultOnly,
  parseAccountAddressInput,
  toMedusaCreatePayload,
  toMedusaUpdatePayload,
} from "../address-input"

const FULL = {
  first_name: "  Ana ",
  last_name: "Lopez",
  address_1: "12 Elm St",
  address_2: "",
  city: "Austin",
  province: "TX",
  postal_code: "78701",
  country_code: "US",
}

describe("saved address validation (shared by create and edit)", () => {
  it("accepts a full address and normalises it", () => {
    const r = parseAccountAddressInput(FULL)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.address.first_name).toBe("Ana")
    expect(r.address.country_code).toBe("us")
    expect(r.address.is_default_shipping).toBe(false)
  })

  it("rejects blank required fields with shopper wording and names the field", () => {
    const r = parseAccountAddressInput({ ...FULL, city: "   " })
    expect(r).toEqual({ ok: false, error: "Enter a city.", field: "city" })
    const missing = parseAccountAddressInput({ ...FULL, postal_code: undefined })
    expect(missing).toEqual({ ok: false, error: "Enter a ZIP code.", field: "postal_code" })
  })

  it("never returns raw schema text", () => {
    for (const body of [
      { ...FULL, first_name: "" },
      { ...FULL, address_1: "x".repeat(141) },
      { ...FULL, city: 42 },
      { ...FULL, extra: "nope" },
    ]) {
      const r = parseAccountAddressInput(body as Record<string, unknown>)
      expect(r.ok).toBe(false)
      if (r.ok) continue
      expect(r.error).not.toMatch(/Field "/)
    }
    expect(friendlyAddressSchemaError('Field "address_1" exceeds maximum length.')).toEqual({
      error: "Street address is too long.",
      field: "address_1",
    })
    expect(friendlyAddressSchemaError("Invalid JSON body.").field).toBeNull()
  })

  it("is_default_shipping is only true for a real boolean true", () => {
    const r = parseAccountAddressInput({ ...FULL, is_default_shipping: true })
    expect(r.ok && r.address.is_default_shipping).toBe(true)
    const s = parseAccountAddressInput({ ...FULL, is_default_shipping: "true" })
    expect(s.ok).toBe(false)
  })

  it("recognises a set-default-only update and nothing else", () => {
    expect(isSetDefaultOnly({ is_default_shipping: true })).toBe(true)
    expect(isSetDefaultOnly({ is_default_shipping: false })).toBe(false)
    expect(isSetDefaultOnly({ is_default_shipping: true, city: "X" })).toBe(false)
    expect(isSetDefaultOnly({})).toBe(false)
  })

  it("update schema admits a partial body, which then must pass the full create check", () => {
    expect(validateJsonObjectSchema({ is_default_shipping: true }, ACCOUNT_ADDRESS_UPDATE_SCHEMA).ok).toBe(true)
    expect(validateJsonObjectSchema({ city: "Austin" }, ACCOUNT_ADDRESS_UPDATE_SCHEMA).ok).toBe(true)
    expect(parseAccountAddressInput({ city: "Austin" }).ok).toBe(false)
    expect(validateJsonObjectSchema({ customer_id: "cus_x" }, ACCOUNT_ADDRESS_UPDATE_SCHEMA).ok).toBe(false)
  })

  it("update clears blank optional fields that were sent and keeps ones that were not", () => {
    const r = parseAccountAddressInput(FULL)
    if (!r.ok) throw new Error("expected ok")
    const update = toMedusaUpdatePayload(r.address, FULL)
    expect(update.address_2).toBeNull()
    expect(update.province).toBe("TX")
    expect("phone" in update).toBe(false)
    expect("is_default_shipping" in update).toBe(false)
    const create = toMedusaCreatePayload(r.address)
    expect("address_2" in create).toBe(false)
  })
})

describe("address PATCH route", () => {
  const src = readFileSync(resolve(__dirname, "../[id]/route.ts"), "utf8")
  const patch = src.slice(src.indexOf("export async function PATCH"))

  it("is guarded, schema-checked and owner-checked before forwarding", () => {
    expect(patch).toContain('guardMutatingRequest(req, { expectedContentType: "json" })')
    expect(patch).toContain("schema: ACCOUNT_ADDRESS_UPDATE_SCHEMA")
    expect(patch).toContain("parseAccountAddressInput(body)")
    const ownerCheck = patch.indexOf("current.addresses.some((addr) => addr.id === id)")
    const forward = patch.indexOf("medusaCustomerFetch(")
    expect(ownerCheck).toBeGreaterThan(0)
    expect(forward).toBeGreaterThan(ownerCheck)
  })

  it("does not pass upstream error text to the shopper", () => {
    expect(patch).toContain('"Could not update this address."')
    expect(patch).not.toMatch(/await res\.text\(\)/)
  })
})
