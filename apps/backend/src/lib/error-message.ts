/**
 * The Redis workflow engine hands step failures back as plain objects
 * (`{ message, name, ... }`, sometimes wrapped as `{ error: { message } }`), so
 * `instanceof Error` is not enough to read what went wrong.
 */
export function errorMessage(err: unknown, depth = 0): string {
  if (err instanceof Error) return err.message
  if (typeof err === "string") return err
  if (err && typeof err === "object" && depth < 3) {
    const e = err as { message?: unknown; error?: unknown }
    if (typeof e.message === "string" && e.message) return e.message
    if (e.error) return errorMessage(e.error, depth + 1)
    try {
      return JSON.stringify(err).slice(0, 500)
    } catch {
      return "Unknown error"
    }
  }
  return String(err)
}
