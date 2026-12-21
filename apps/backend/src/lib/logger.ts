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
  /(?:pass(?:word)?|secret|token|authorization|cookie|api[-_]?key|private[-_]?key|client[-_]?secret|webhook[-_]?secret|card[-_]?number|cvv|cvc)/i

function sanitizeValue(value: unknown, depth = 0): unknown {
  if (depth > 5) return "[truncated]"
  if (value === null || value === undefined) return value
  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message,
      ...(process.env.NODE_ENV !== "production" && value.stack ? { stack: value.stack } : {}),
    }
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => sanitizeValue(item, depth + 1))
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (REDACT_KEY_RE.test(k)) {
        out[k] = "[redacted]"
      } else {
        out[k] = sanitizeValue(v, depth + 1)
      }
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
    service: options?.service ?? "pod-store-backend",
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

function getMinLevel(env: Record<string, string | undefined> = process.env): LogLevel {
  const raw = (env.LOG_LEVEL || "").trim().toLowerCase()
  if (raw === "debug" || raw === "info" || raw === "warn" || raw === "error") {
    return raw
  }
  return env.NODE_ENV === "production" ? "info" : "debug"
}

export function createStructuredLogger(
  scope?: string,
  options?: {
    service?: string
    env?: Record<string, string | undefined>
    write?: (line: string, level: LogLevel) => void
  }
): StructuredLogger {
  const env = options?.env ?? process.env
  const service = options?.service ?? "pod-store-backend"
  const writer =
    options?.write ??
    ((line: string, level: LogLevel) => {
      if (level === "error" || level === "warn") {
        process.stderr.write(`${line}\n`)
      } else {
        process.stdout.write(`${line}\n`)
      }
    })

  const emit = (level: LogLevel, message: string, meta?: Record<string, unknown>) => {
    if (LEVEL_PRIORITY[level] < LEVEL_PRIORITY[getMinLevel(env)]) {
      return
    }
    const entry = formatStructuredLog(level, message, meta, { service, scope })
    writer(JSON.stringify(entry), level)
  }

  return {
    debug: (message, meta) => emit("debug", message, meta),
    info: (message, meta) => emit("info", message, meta),
    warn: (message, meta) => emit("warn", message, meta),
    error: (message, meta) => emit("error", message, meta),
  }
}
