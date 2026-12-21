import { describe, expect, it } from "vitest"
import {
  AUTH_MESSAGES,
  hasAuthErrors,
  mapAuthApiError,
  validateLoginInput,
  validateRegisterInput,
} from "../auth-errors"

describe("registration validation before submit", () => {
  it("an empty email gets a friendly message on the email field", () => {
    const e = validateRegisterInput({ email: "   ", password: "longenough" })
    expect(e.fields.email).toBe("Enter your email address.")
    expect(e.form).toBeNull()
  })

  it("flags a malformed email and a short password per field", () => {
    const e = validateRegisterInput({ email: "ana@", password: "short" })
    expect(e.fields.email).toBe(AUTH_MESSAGES.emailInvalid)
    expect(e.fields.password).toBe(AUTH_MESSAGES.passwordShort)
  })

  it("passes valid input", () => {
    expect(hasAuthErrors(validateRegisterInput({ email: "ana@example.com", password: "12345678" }))).toBe(false)
  })

  it("login needs both fields", () => {
    const e = validateLoginInput({ email: "", password: "" })
    expect(e.fields.email).toBe(AUTH_MESSAGES.emailMissing)
    expect(e.fields.password).toBe(AUTH_MESSAGES.loginPasswordMissing)
  })
})

describe("mapping API errors to shopper wording", () => {
  it('maps the raw schema text `Field "email" is too short.` to the email field', () => {
    const e = mapAuthApiError('Field "email" is too short.', 400)
    expect(e.fields.email).toBe("Enter your email address.")
    expect(e.form).toBeNull()
  })

  it("maps other schema shapes per field and never echoes them", () => {
    expect(mapAuthApiError('Field "email" exceeds maximum length.', 400).fields.email).toBe(
      AUTH_MESSAGES.emailTooLong
    )
    expect(mapAuthApiError('Field "password" is required.', 400).fields.password).toBe(
      AUTH_MESSAGES.passwordMissing
    )
    expect(mapAuthApiError('Field "last_name" exceeds maximum length.', 400).fields.last_name).toBe(
      AUTH_MESSAGES.nameTooLong
    )
    const unknown = mapAuthApiError('Field "guest_wishlist_ids[0]" has an invalid type.', 400)
    expect(unknown.form).toBe(AUTH_MESSAGES.registerGeneric)
    expect(JSON.stringify(unknown)).not.toContain("Field")
  })

  it("maps known server outcomes", () => {
    expect(mapAuthApiError("An account with that email already exists. Try signing in instead.", 409).fields.email).toBe(
      AUTH_MESSAGES.accountExists
    )
    expect(mapAuthApiError("anything", 429).form).toBe(AUTH_MESSAGES.tooManyAttempts)
    expect(mapAuthApiError("Enter a valid email address.", 400).fields.email).toBe(AUTH_MESSAGES.emailInvalid)
    expect(mapAuthApiError("Your account was created, but sign-in failed.", 502).form).toBe(
      AUTH_MESSAGES.createdButNotSignedIn
    )
    expect(mapAuthApiError("Upstream exploded: ECONNRESET", 502).form).toBe(AUTH_MESSAGES.registerUnavailable)
  })

  it("unknown text falls back to the generic line, never the raw text", () => {
    const e = mapAuthApiError("Provider emailpass rejected the identity payload", 400)
    expect(e.form).toBe(AUTH_MESSAGES.registerGeneric)
    expect(mapAuthApiError(undefined, 400).form).toBe(AUTH_MESSAGES.registerGeneric)
    expect(mapAuthApiError("weird", 401, "login").form).toBe(AUTH_MESSAGES.loginGeneric)
  })
})
