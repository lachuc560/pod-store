export type LogLevel = "debug" | "info" | "warn" | "error"

export interface StructuredLogEntry {
  timestamp: string
  level: LogLevel
  service: string
  scope?: string
  message: string
  [key: string]: unknown
}

const REDACT_KEY_RE =
  /(?:pass(?:word)?|secret|token|authorization|cookie|api[-_]?key|private[-_]?key|client[-_]?secret)/i

function sanitizeValue(value: unknown, depth = 0): unknown {
  if (depth > 5) return "[truncated]"
  if (value === null || value === undefined) return value
  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message,
    }
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => sanitizeValue(item, depth + 1))
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = REDACT_KEY_RE.test(k) ? "[redacted]" : sanitizeValue(v, depth + 1)
    }
    return out
  }
  return value
}

export function formatStructuredLog(
  level: LogLevel,
  message: string,
  meta?: Record<string, unknown>,
  options?: { service?: string; scope?: string; now?: Date }
): StructuredLogEntry {
  const safeMeta = meta ? (sanitizeValue(meta) as Record<string, unknown>) : {}
  return {
    timestamp: (options?.now ?? new Date()).toISOString(),
    level,
    service: options?.service ?? "pod-store-storefront",
    ...(options?.scope ? { scope: options.scope } : {}),
    message,
    ...safeMeta,
  }
}

export interface StructuredLogger {
  debug: (message: string, meta?: Record<string, unknown>) => void
  info: (message: string, meta?: Record<string, unknown>) => void
  warn: (message: string, meta?: Record<string, unknown>) => void
  error: (message: string, meta?: Record<string, unknown>) => void
}

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
}

export function createStructuredLogger(
  scope?: string,
  options?: {
    service?: string
    minLevel?: LogLevel
    write?: (line: string, level: LogLevel) => void
  }
): StructuredLogger {
  const service = options?.service ?? "pod-store-storefront"
  const minLevel: LogLevel =
    options?.minLevel ?? (process.env.NODE_ENV === "production" ? "info" : "debug")
  const writer =
    options?.write ??
    ((line: string, level: LogLevel) => {
      if (level === "error" || level === "warn") {
        console.error(line)
      } else {
        console.log(line)
      }
    })

  const emit = (level: LogLevel, message: string, meta?: Record<string, unknown>) => {
    if (LEVEL_PRIORITY[level] < LEVEL_PRIORITY[minLevel]) return
    writer(JSON.stringify(formatStructuredLog(level, message, meta, { service, scope })), level)
  }

  return {
    debug: (message, meta) => emit("debug", message, meta),
    info: (message, meta) => emit("info", message, meta),
    warn: (message, meta) => emit("warn", message, meta),
    error: (message, meta) => emit("error", message, meta),
  }
}
