import { validateJsonObjectSchema } from "@/lib/api-guard"
import { ACCOUNT_ADDRESS_SCHEMA } from "@/lib/api-schemas"

/**
 * One validation path for saved addresses, shared by create (POST) and edit (PATCH), so an edit
 * can never store something a new address would have been refused for.
 * Error text is written for shoppers; schema wording ("Field ... is too short") never leaves here.
 */

export type AddressField =
  | "first_name"
  | "last_name"
  | "address_1"
  | "address_2"
  | "city"
  | "province"
  | "postal_code"
  | "phone"

export interface AccountAddressInput {
  first_name: string
  last_name: string
  address_1: string
  address_2: string
  city: string
  province: string
  postal_code: string
  country_code: string
  phone: string
  is_default_shipping: boolean
}

export type ParseAddressResult =
  | { ok: true; address: AccountAddressInput }
  | { ok: false; error: string; field: AddressField | null }

const REQUIRED_MESSAGES: Array<[AddressField, string]> = [
  ["first_name", "Enter a first name."],
  ["last_name", "Enter a last name."],
  ["address_1", "Enter a street address."],
  ["city", "Enter a city."],
  ["postal_code", "Enter a ZIP code."],
]

const TOO_LONG_MESSAGES: Record<string, string> = {
  first_name: "First name is too long.",
  last_name: "Last name is too long.",
  address_1: "Street address is too long.",
  address_2: "Apartment, suite, or unit is too long.",
  city: "City is too long.",
  province: "State is too long.",
  postal_code: "ZIP code is too long.",
  phone: "Phone number is too long.",
}

const GENERIC_ADDRESS_ERROR = "Check the address details and try again."

function str(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : ""
}

/** Turns a schema rejection into shopper wording for the field it names. */
export function friendlyAddressSchemaError(raw: string): { error: string; field: AddressField | null } {
  const m = /^Field "([a-z0-9_]+)"\s+(.*)$/i.exec(raw)
  if (!m) return { error: GENERIC_ADDRESS_ERROR, field: null }
  const key = m[1]
  const rest = m[2]
  const required = REQUIRED_MESSAGES.find(([f]) => f === key)
  if (/exceeds maximum length/.test(rest) && TOO_LONG_MESSAGES[key]) {
    return { error: TOO_LONG_MESSAGES[key], field: key as AddressField }
  }
  if (required && /(is required|is too short|cannot be null)/.test(rest)) {
    return { error: required[1], field: required[0] }
  }
  return { error: GENERIC_ADDRESS_ERROR, field: null }
}

export function parseAccountAddressInput(body: Record<string, unknown>): ParseAddressResult {
  const schemaCheck = validateJsonObjectSchema(body, ACCOUNT_ADDRESS_SCHEMA)
  if (!schemaCheck.ok) {
    return { ok: false, ...friendlyAddressSchemaError(schemaCheck.error) }
  }

  const address: AccountAddressInput = {
    first_name: str(body.first_name, 80),
    last_name: str(body.last_name, 80),
    address_1: str(body.address_1, 140),
    address_2: str(body.address_2, 140),
    city: str(body.city, 80),
    province: str(body.province, 80),
    postal_code: str(body.postal_code, 30),
    country_code:
      typeof body.country_code === "string" && /^[a-zA-Z]{2}$/.test(body.country_code.trim())
        ? body.country_code.trim().toLowerCase()
        : "us",
    phone: str(body.phone, 40),
    is_default_shipping: body.is_default_shipping === true,
  }

  for (const [field, message] of REQUIRED_MESSAGES) {
    if (!address[field]) return { ok: false, error: message, field }
  }

  return { ok: true, address }
}

/** A PATCH that only asks to make the address the default shipping address. */
export function isSetDefaultOnly(body: Record<string, unknown>): boolean {
  const keys = Object.keys(body)
  return keys.length === 1 && keys[0] === "is_default_shipping" && body.is_default_shipping === true
}

/** Medusa create payload: optional fields that are blank are left out. */
export function toMedusaCreatePayload(a: AccountAddressInput): Record<string, unknown> {
  return {
    first_name: a.first_name,
    last_name: a.last_name,
    address_1: a.address_1,
    ...(a.address_2 ? { address_2: a.address_2 } : {}),
    city: a.city,
    ...(a.province ? { province: a.province } : {}),
    postal_code: a.postal_code,
    country_code: a.country_code,
    ...(a.phone ? { phone: a.phone } : {}),
    is_default_shipping: a.is_default_shipping,
  }
}

/**
 * Medusa update payload. An optional field the request sent blank is cleared (null), so emptying
 * "Apartment" really empties it; an optional field the request did not send at all is left as
 * stored (the edit form has no phone field, so a phone saved at checkout survives an edit).
 * The default flag is only sent when it is being turned on; it moves by choosing another default.
 */
export function toMedusaUpdatePayload(
  a: AccountAddressInput,
  body: Record<string, unknown>
): Record<string, unknown> {
  const optional = (key: "address_2" | "province" | "phone") =>
    key in body ? { [key]: a[key] || null } : {}
  return {
    first_name: a.first_name,
    last_name: a.last_name,
    address_1: a.address_1,
    ...optional("address_2"),
    city: a.city,
    ...optional("province"),
    postal_code: a.postal_code,
    country_code: a.country_code,
    ...optional("phone"),
    ...(a.is_default_shipping ? { is_default_shipping: true } : {}),
  }
}
