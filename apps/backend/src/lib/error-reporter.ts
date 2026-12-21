import { createStructuredLogger, type LogLevel, type StructuredLogger } from "./logger"

export interface ErrorReportContext {
  scope?: string
  requestId?: string
  route?: string
  tags?: Record<string, string>
  extra?: Record<string, unknown>
}

/**
 * Vendor-neutral error reporting interface.
 * No third-party vendor SDK is bundled or enabled by default.
 * An adapter (for example Sentry, Bugsnag, or OpenTelemetry) can implement this
 * interface and be registered via `setErrorReporter()` when chosen by the owner.
 */
export interface ErrorReporter {
  readonly name: string
  readonly enabled: boolean
  captureException(error: unknown, context?: ErrorReportContext): void
  captureMessage(message: string, level?: LogLevel, context?: ErrorReportContext): void
  flush(timeoutMs?: number): Promise<void>
}

export class NoopErrorReporter implements ErrorReporter {
  readonly name = "none"
  readonly enabled = false

  captureException(_error: unknown, _context?: ErrorReportContext): void {
    // Intentionally disabled until a reporting provider is chosen.
  }

  captureMessage(_message: string, _level?: LogLevel, _context?: ErrorReportContext): void {
    // Intentionally disabled until a reporting provider is chosen.
  }

  async flush(_timeoutMs?: number): Promise<void> {
    // Nothing buffered.
  }
}

export class StructuredLogErrorReporter implements ErrorReporter {
  readonly name = "log"
  readonly enabled = true
  private readonly logger: StructuredLogger

  constructor(logger?: StructuredLogger) {
    this.logger = logger ?? createStructuredLogger("error-reporter")
  }

  captureException(error: unknown, context?: ErrorReportContext): void {
    const err = error instanceof Error ? error : new Error(String(error))
    this.logger.error(err.message, {
      event: "captured_exception",
      error: err,
      ...(context ? { context } : {}),
    })
  }

  captureMessage(message: string, level: LogLevel = "error", context?: ErrorReportContext): void {
    const method = level === "debug" ? "debug" : level === "info" ? "info" : level === "warn" ? "warn" : "error"
    this.logger[method](message, {
      event: "captured_message",
      ...(context ? { context } : {}),
    })
  }

  async flush(_timeoutMs?: number): Promise<void> {
    // Synchronous stdout/stderr writer requires no remote flush.
  }
}

let customReporter: ErrorReporter | null = null

export function setErrorReporter(reporter: ErrorReporter | null): void {
  customReporter = reporter
}

export function getErrorReporter(
  env: Record<string, string | undefined> = process.env
): ErrorReporter {
  if (customReporter) {
    return customReporter
  }
  const mode = (env.ERROR_REPORTER || "none").trim().toLowerCase()
  if (mode === "log") {
    return new StructuredLogErrorReporter()
  }
  return new NoopErrorReporter()
}
