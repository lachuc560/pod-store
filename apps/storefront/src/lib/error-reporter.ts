import { createStructuredLogger, type LogLevel, type StructuredLogger } from "./logger"

export interface ErrorReportContext {
  scope?: string
  route?: string
  tags?: Record<string, string>
  extra?: Record<string, unknown>
}

/**
 * Vendor-neutral error reporting interface for the storefront.
 * Defaults to a no-op implementation with no third-party SDK bundled or enabled.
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

  captureException(_error: unknown, _context?: ErrorReportContext): void {}
  captureMessage(_message: string, _level?: LogLevel, _context?: ErrorReportContext): void {}
  async flush(_timeoutMs?: number): Promise<void> {}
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
    this.logger[level](message, {
      event: "captured_message",
      ...(context ? { context } : {}),
    })
  }

  async flush(_timeoutMs?: number): Promise<void> {}
}

let customReporter: ErrorReporter | null = null

export function setErrorReporter(reporter: ErrorReporter | null): void {
  customReporter = reporter
}

export function getErrorReporter(
  env: Record<string, string | undefined> = process.env
): ErrorReporter {
  if (customReporter) return customReporter
  const mode = (env.ERROR_REPORTER || "none").trim().toLowerCase()
  if (mode === "log") {
    return new StructuredLogErrorReporter()
  }
  return new NoopErrorReporter()
}
