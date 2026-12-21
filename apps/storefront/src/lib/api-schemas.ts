import type { JsonObjectSchema } from "@/lib/api-guard"

export const ACCOUNT_ADDRESS_SCHEMA: JsonObjectSchema = {
  fields: {
    first_name: { type: "string", required: true, minLength: 1, maxLength: 80 },
    last_name: { type: "string", required: true, minLength: 1, maxLength: 80 },
    address_1: { type: "string", required: true, minLength: 1, maxLength: 140 },
    address_2: { type: "string", nullable: true, maxLength: 140 },
    city: { type: "string", required: true, minLength: 1, maxLength: 80 },
    province: { type: "string", nullable: true, maxLength: 80 },
    postal_code: { type: "string", required: true, minLength: 1, maxLength: 30 },
    country_code: { type: "string", nullable: true, maxLength: 8 },
    phone: { type: "string", nullable: true, maxLength: 40 },
    is_default_shipping: { type: "boolean" },
  },
}

/**
 * PATCH /api/account/addresses/[id]: either a full address (then checked again against
 * ACCOUNT_ADDRESS_SCHEMA, exactly like create) or only `is_default_shipping: true`.
 */
export const ACCOUNT_ADDRESS_UPDATE_SCHEMA: JsonObjectSchema = {
  fields: {
    first_name: { type: "string", maxLength: 80 },
    last_name: { type: "string", maxLength: 80 },
    address_1: { type: "string", maxLength: 140 },
    address_2: { type: "string", nullable: true, maxLength: 140 },
    city: { type: "string", maxLength: 80 },
    province: { type: "string", nullable: true, maxLength: 80 },
    postal_code: { type: "string", maxLength: 30 },
    country_code: { type: "string", nullable: true, maxLength: 8 },
    phone: { type: "string", nullable: true, maxLength: 40 },
    is_default_shipping: { type: "boolean" },
  },
}

export const ACCOUNT_FORGOT_PASSWORD_SCHEMA: JsonObjectSchema = {
  fields: {
    email: { type: "string", required: true, minLength: 3, maxLength: 254 },
  },
}

export const ACCOUNT_LOGIN_SCHEMA: JsonObjectSchema = {
  fields: {
    email: { type: "string", required: true, minLength: 3, maxLength: 254 },
    password: { type: "string", required: true, minLength: 1, maxLength: 256 },
    guest_wishlist_ids: { type: "array", maxItems: 200, itemType: "string" },
  },
}

export const ACCOUNT_ME_PATCH_SCHEMA: JsonObjectSchema = {
  fields: {
    first_name: { type: "string", nullable: true, maxLength: 80 },
    last_name: { type: "string", nullable: true, maxLength: 80 },
    phone: { type: "string", nullable: true, maxLength: 40 },
  },
}

export const ACCOUNT_REGISTER_SCHEMA: JsonObjectSchema = {
  fields: {
    email: { type: "string", required: true, minLength: 3, maxLength: 254 },
    password: { type: "string", required: true, minLength: 1, maxLength: 256 },
    first_name: { type: "string", nullable: true, maxLength: 80 },
    last_name: { type: "string", nullable: true, maxLength: 80 },
    guest_wishlist_ids: { type: "array", maxItems: 200, itemType: "string" },
  },
}

export const ACCOUNT_RESET_PASSWORD_SCHEMA: JsonObjectSchema = {
  fields: {
    token: { type: "string", required: true, minLength: 10, maxLength: 4096 },
    email: { type: "string", required: true, minLength: 3, maxLength: 254 },
    password: { type: "string", required: true, minLength: 1, maxLength: 256 },
  },
}

export const ACCOUNT_WISHLIST_SCHEMA: JsonObjectSchema = {
  fields: {
    ids: { type: "array", required: true, maxItems: 200, itemType: "string" },
    mode: { type: "string", enum: ["merge", "replace"] },
  },
}

export const CART_ADD_ITEMS_SCHEMA: JsonObjectSchema = {
  fields: {
    items: { type: "array", maxItems: 50, itemType: "object" },
    variant_id: { type: "string", minLength: 1, maxLength: 120 },
    quantity: { type: "integer", min: 1, max: 99 },
    metadata: { type: "object", nullable: true },
    preferred_shipping_code: { type: "string", nullable: true, enum: ["standard", "premium"] },
  },
}

export const CART_PATCH_LINE_SCHEMA: JsonObjectSchema = {
  fields: {
    quantity: { type: "integer", min: 0, max: 99 },
    metadata: { type: "object", nullable: true },
  },
}

export const CART_REFRESH_SCHEMA: JsonObjectSchema = {
  fields: {},
}

export const CHECKOUT_COMPLETE_SCHEMA: JsonObjectSchema = {
  fields: {
    provider_id: { type: "string", nullable: true, maxLength: 120 },
    idempotency_key: { type: "string", nullable: true, maxLength: 128 },
    expected_total: { type: "number", nullable: true },
  },
  allowUnknown: true, // backend rejects raw card fields with explicit 400 message
}

export const CHECKOUT_CONTACT_ADDRESS_SCHEMA: JsonObjectSchema = {
  fields: {
    email: { type: "string", required: true, minLength: 3, maxLength: 254 },
    shipping_address: { type: "object", required: true },
    billing_address: { type: "object", nullable: true },
    same_as_shipping: { type: "boolean" },
    marketing_consent: { type: "boolean" },
    marketing_opt_in: { type: "boolean" },
    gift_note: { type: "string", nullable: true, maxLength: 500 },
  },
}

export const CHECKOUT_PAYMENT_SESSION_SCHEMA: JsonObjectSchema = {
  fields: {
    provider_id: { type: "string", nullable: true, minLength: 1, maxLength: 120 },
    idempotency_key: { type: "string", nullable: true, maxLength: 128 },
    expected_total: { type: "number", nullable: true },
  },
  allowUnknown: true, // backend explicitly checks and rejects raw card fields
}

export const CHECKOUT_PROMOTIONS_SCHEMA: JsonObjectSchema = {
  fields: {
    code: { type: "string", required: true, minLength: 1, maxLength: 80 },
    action: { type: "string", enum: ["add", "apply", "remove"] },
  },
}

export const CHECKOUT_SHIPPING_SCHEMA: JsonObjectSchema = {
  fields: {
    option_id: { type: "string", required: true, minLength: 1, maxLength: 120 },
  },
}

export const EVENTS_SCHEMA: JsonObjectSchema = {
  fields: {
    event_name: { type: "string", maxLength: 80 },
    event: { type: "string", maxLength: 80 },
    name: { type: "string", maxLength: 80 },
    path: { type: "string", nullable: true, maxLength: 500 },
    session_id: { type: "string", nullable: true, maxLength: 128 },
    product_id: { type: "string", nullable: true, maxLength: 120 },
    product_handle: { type: "string", nullable: true, maxLength: 160 },
    properties: { type: "object", nullable: true },
    payload: { type: "object", nullable: true },
  },
  allowUnknown: true,
}

export const NEWSLETTER_SCHEMA: JsonObjectSchema = {
  fields: {
    email: { type: "string", required: true, minLength: 3, maxLength: 254 },
    source: { type: "string", nullable: true, maxLength: 64 },
  },
}

/** The signed token from a marketing email; the action is always chosen by the person. */
export const EMAIL_PREFERENCES_SCHEMA: JsonObjectSchema = {
  fields: {
    token: { type: "string", required: true, minLength: 20, maxLength: 300 },
    action: { type: "string", required: true, enum: ["unsubscribe", "resubscribe"] },
  },
}

/** `replace` is sent only after the shopper agrees to swap out the cart on this device. */
export const CART_RECOVER_SCHEMA: JsonObjectSchema = {
  fields: {
    token: { type: "string", required: true, minLength: 20, maxLength: 300 },
    replace: { type: "boolean" },
  },
}

/** Cancelling needs the signed order token or a signed-in owner; email alone proves nothing. */
export const ORDERS_CANCEL_SCHEMA: JsonObjectSchema = {
  fields: {
    order_number: { type: "string", required: true, minLength: 1, maxLength: 64 },
    email: { type: "string", nullable: true, maxLength: 254 },
    reason: { type: "string", nullable: true, maxLength: 500 },
    access_token: { type: "string", nullable: true, maxLength: 200 },
  },
}

/** Email is optional when the shopper arrived from the emailed link with a signed token. */
export const ORDERS_TRACK_SCHEMA: JsonObjectSchema = {
  fields: {
    order_number: { type: "string", required: true, minLength: 1, maxLength: 64 },
    email: { type: "string", nullable: true, maxLength: 254 },
    access_token: { type: "string", nullable: true, maxLength: 200 },
  },
}

export const REGION_SCHEMA: JsonObjectSchema = {
  fields: {
    region_id: { type: "string", nullable: true, maxLength: 120 },
    country_code: { type: "string", nullable: true, maxLength: 8 },
  },
}

export const REVALIDATE_SCHEMA: JsonObjectSchema = {
  fields: {
    tags: { type: "array", maxItems: 50, itemType: "string" },
    paths: { type: "array", maxItems: 50, itemType: "string" },
  },
}

export const REVIEWS_CHECK_ELIGIBILITY_SCHEMA: JsonObjectSchema = {
  fields: {
    order_number: { type: "string", required: true, minLength: 1, maxLength: 64 },
    email: { type: "string", nullable: true, maxLength: 254 },
    product_handle: { type: "string", nullable: true, maxLength: 160 },
    product_id: { type: "string", nullable: true, maxLength: 120 },
  },
}

export const REVIEWS_SUBMIT_SCHEMA: JsonObjectSchema = {
  fields: {
    token: { type: "string", required: true, minLength: 10, maxLength: 4096 },
    author_name: { type: "string", required: true, minLength: 1, maxLength: 120 },
    rating: { type: "integer", required: true, min: 1, max: 5 },
    title: { type: "string", nullable: true, maxLength: 200 },
    body: { type: "string", required: true, minLength: 1, maxLength: 4000 },
    photo_ids: { type: "array", maxItems: 5, itemType: "string" },
    photos: { type: "array", maxItems: 5, itemType: "string" },
  },
}

export const SUPPORT_TICKET_SCHEMA: JsonObjectSchema = {
  fields: {
    topic: { type: "string", required: true, minLength: 1, maxLength: 64 },
    email: { type: "string", required: true, minLength: 3, maxLength: 254 },
    message: { type: "string", required: true, minLength: 1, maxLength: 3000 },
    order_number: { type: "string", nullable: true, maxLength: 64 },
    product_handle: { type: "string", nullable: true, maxLength: 160 },
    product_title: { type: "string", nullable: true, maxLength: 200 },
    photo_upload_id: { type: "string", nullable: true, maxLength: 120 },
    photo_url: { type: "string", nullable: true, maxLength: 500 },
    submission_key: { type: "string", nullable: true, maxLength: 128 },
    idempotency_key: { type: "string", nullable: true, maxLength: 128 },
  },
}
