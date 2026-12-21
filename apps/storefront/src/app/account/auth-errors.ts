/**
 * Shopper-facing wording for sign-in and registration errors.
 * The browser never shows text it did not write itself: anything the API returns is matched
 * against known shapes and mapped to our own copy, and unknown text falls back to a generic line.
 */

export type AuthField = "email" | "password" | "first_name" | "last_name"

export interface AuthErrors {
  form: string | null
  fields: Partial<Record<AuthField, string>>
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export const AUTH_MESSAGES = {
  emailMissing: "Enter your email address.",
  emailInvalid: "Enter a valid email address, like name@example.com.",
  emailTooLong: "That email address is too long.",
  passwordMissing: "Enter a password.",
  passwordShort: "Use at least 8 characters for your password.",
  passwordTooLong: "That password is too long. Use 256 characters or fewer.",
  nameTooLong: "Use 80 characters or fewer.",
  accountExists: "An account with that email already exists. Sign in instead.",
  tooManyAttempts: "Too many attempts. Wait a minute and try again.",
  registerGeneric: "Could not create your account. Try again.",
  loginGeneric: "Incorrect email address or password.",
  loginPasswordMissing: "Enter your password.",
  registerUnavailable: "Could not create your account right now. Try again in a minute.",
  loginUnavailable: "Could not sign you in right now. Try again in a minute.",
  createdButNotSignedIn: "Your account was created, but we could not sign you in. Sign in to continue.",
} as const

export function emptyAuthErrors(): AuthErrors {
  return { form: null, fields: {} }
}

export function hasAuthErrors(e: AuthErrors): boolean {
  return Boolean(e.form) || Object.keys(e.fields).length > 0
}

/** Checks run before anything is sent, so an empty email never reaches the API. */
export function validateRegisterInput(input: {
  email: string
  password: string
  firstName?: string
  lastName?: string
}): AuthErrors {
  const errors = emptyAuthErrors()
  const email = input.email.trim()
  if (!email) errors.fields.email = AUTH_MESSAGES.emailMissing
  else if (email.length > 254) errors.fields.email = AUTH_MESSAGES.emailTooLong
  else if (!EMAIL_RE.test(email)) errors.fields.email = AUTH_MESSAGES.emailInvalid

  if (!input.password) errors.fields.password = AUTH_MESSAGES.passwordMissing
  else if (input.password.length < 8) errors.fields.password = AUTH_MESSAGES.passwordShort
  else if (input.password.length > 256) errors.fields.password = AUTH_MESSAGES.passwordTooLong

  if ((input.firstName ?? "").length > 80) errors.fields.first_name = AUTH_MESSAGES.nameTooLong
  if ((input.lastName ?? "").length > 80) errors.fields.last_name = AUTH_MESSAGES.nameTooLong
  return errors
}

export function validateLoginInput(input: { email: string; password: string }): AuthErrors {
  const errors = emptyAuthErrors()
  const email = input.email.trim()
  if (!email) errors.fields.email = AUTH_MESSAGES.emailMissing
  else if (!EMAIL_RE.test(email)) errors.fields.email = AUTH_MESSAGES.emailInvalid
  if (!input.password) errors.fields.password = AUTH_MESSAGES.loginPasswordMissing
  return errors
}

const KNOWN_FIELDS: readonly AuthField[] = ["email", "password", "first_name", "last_name"]

function schemaFieldMessage(field: AuthField, problem: string): string {
  const missing = /(is required|is too short|cannot be null)/.test(problem)
  const tooLong = /exceeds maximum length/.test(problem)
  switch (field) {
    case "email":
      if (missing) return AUTH_MESSAGES.emailMissing
      if (tooLong) return AUTH_MESSAGES.emailTooLong
      return AUTH_MESSAGES.emailInvalid
    case "password":
      if (missing) return AUTH_MESSAGES.passwordMissing
      if (tooLong) return AUTH_MESSAGES.passwordTooLong
      return AUTH_MESSAGES.passwordShort
    case "first_name":
    case "last_name":
      return tooLong ? AUTH_MESSAGES.nameTooLong : "Check this name and try again."
  }
}

/**
 * Map an API error to per-field and form messages. Only shapes we recognise get a specific
 * message; anything else (including upstream text) becomes the generic line for that flow.
 */
export function mapAuthApiError(
  raw: unknown,
  status: number,
  flow: "register" | "login" = "register"
): AuthErrors {
  const errors = emptyAuthErrors()
  const text = typeof raw === "string" ? raw.trim() : ""
  const generic = flow === "register" ? AUTH_MESSAGES.registerGeneric : AUTH_MESSAGES.loginGeneric

  const schema = /^Field "([a-z_]+)"\s+(.+)$/i.exec(text)
  if (schema) {
    const field = schema[1].toLowerCase() as AuthField
    if (KNOWN_FIELDS.includes(field)) {
      errors.fields[field] = schemaFieldMessage(field, schema[2])
      return errors
    }
    errors.form = generic
    return errors
  }

  if (flow === "register" && /account was created/i.test(text)) {
    errors.form = AUTH_MESSAGES.createdButNotSignedIn
    return errors
  }
  if (status >= 500) {
    errors.form =
      flow === "register" ? AUTH_MESSAGES.registerUnavailable : AUTH_MESSAGES.loginUnavailable
    return errors
  }
  if (status === 429 || /too many/i.test(text)) {
    errors.form = AUTH_MESSAGES.tooManyAttempts
    return errors
  }
  if (flow === "register" && (status === 409 || /already exists/i.test(text))) {
    errors.fields.email = AUTH_MESSAGES.accountExists
    return errors
  }
  if (/valid email/i.test(text)) {
    errors.fields.email = AUTH_MESSAGES.emailInvalid
    return errors
  }
  if (/at least 8 characters/i.test(text)) {
    errors.fields.password = AUTH_MESSAGES.passwordShort
    return errors
  }

  errors.form = generic
  return errors
}
