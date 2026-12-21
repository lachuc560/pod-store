import net from "node:net"
import tls from "node:tls"
import {
  buildMimeMessage,
  extractAddress,
  htmlToText,
  type InlineImage,
} from "./message"

export interface SmtpConfig {
  host: string
  port: number
  secure?: boolean
  user?: string
  pass?: string
  from: string
  timeoutMs?: number
  /** Extra trusted certificate, for a relay with a private CA. */
  ca?: string
}

export interface SmtpMessage {
  to: string
  subject: string
  html: string
  /** Plain-text part. Derived from the HTML when omitted. */
  text?: string
  headers?: Record<string, string>
  inlineImages?: InlineImage[]
  from?: string
}

function dotStuffBody(body: string): string {
  return body.replace(/\r?\n/g, "\r\n").replace(/(^|\r\n)\./g, "$1..")
}

function isLoopbackHost(host: string): boolean {
  return ["localhost", "127.0.0.1", "::1"].includes(host.trim().toLowerCase())
}

function createLineReader(socket: net.Socket) {
  let buffer = ""
  const queue: Array<(line: string) => void> = []
  const pendingLines: string[] = []
  let closedErr: Error | null = null

  socket.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8")
    let idx = buffer.indexOf("\n")
    while (idx !== -1) {
      const line = buffer.slice(0, idx).replace(/\r$/, "")
      buffer = buffer.slice(idx + 1)
      const waiter = queue.shift()
      if (waiter) waiter(line)
      else pendingLines.push(line)
      idx = buffer.indexOf("\n")
    }
  })

  socket.on("error", (err) => {
    closedErr = err
  })

  async function nextLine(): Promise<string> {
    if (pendingLines.length > 0) return pendingLines.shift()!
    if (closedErr) throw closedErr
    return new Promise<string>((resolve, reject) => {
      const onErr = (err: Error) => reject(err)
      const onClose = () => reject(new Error("SMTP connection closed unexpectedly."))
      socket.once("error", onErr)
      socket.once("close", onClose)
      queue.push((line) => {
        socket.off("error", onErr)
        socket.off("close", onClose)
        resolve(line)
      })
    })
  }

  async function readResponse(): Promise<{ code: number; lines: string[] }> {
    const lines: string[] = []
    while (true) {
      const line = await nextLine()
      lines.push(line)
      if (line.length >= 4 && line[3] === "-") {
        continue
      }
      const code = Number.parseInt(line.slice(0, 3), 10)
      return { code, lines }
    }
  }

  return { readResponse }
}

/**
 * Minimal zero-dependency SMTP sender used only when SMTP_HOST is set in env.
 */
export async function sendViaSmtp(
  config: SmtpConfig,
  message: SmtpMessage
): Promise<{ messageId: string }> {
  const timeoutMs = config.timeoutMs ?? 15000
  const fromHeader = message.from || config.from
  const fromAddr = extractAddress(fromHeader)
  const toAddr = extractAddress(message.to)
  const messageId = `<${Date.now()}.${Math.random().toString(36).slice(2)}@${config.host}>`

  let socket: net.Socket = config.secure
    ? tls.connect({ host: config.host, port: config.port, servername: config.host, ca: config.ca })
    : net.createConnection({ host: config.host, port: config.port })

  const armTimeout = () =>
    socket.setTimeout(timeoutMs, () => {
      socket.destroy(new Error("SMTP connection timed out."))
    })
  armTimeout()

  let { readResponse } = createLineReader(socket)

  const sendCommand = async (cmd: string, expectedCodes: number[]) => {
    socket.write(`${cmd}\r\n`)
    const res = await readResponse()
    if (!expectedCodes.includes(res.code)) {
      throw new Error(`SMTP command failed (${res.code}): ${res.lines.join(" | ")}`)
    }
    return res
  }

  try {
    const greeting = await readResponse()
    if (greeting.code !== 220) {
      throw new Error(`Unexpected SMTP greeting (${greeting.code})`)
    }

    const ehlo = await sendCommand("EHLO pod-store.local", [250])
    let encrypted = Boolean(config.secure)

    // Port 587 starts in the clear; switch to TLS before any password or message is sent.
    if (!encrypted && ehlo.lines.some((l) => /^250[ -]STARTTLS\b/i.test(l))) {
      await sendCommand("STARTTLS", [220])
      const plain = socket
      plain.removeAllListeners("data")
      plain.setTimeout(0)
      const secured = tls.connect({ socket: plain, servername: config.host, ca: config.ca })
      await new Promise<void>((resolve, reject) => {
        secured.once("secureConnect", () => {
          secured.off("error", reject)
          resolve()
        })
        secured.once("error", reject)
        secured.setTimeout(timeoutMs, () => reject(new Error("SMTP TLS handshake timed out.")))
      })
      secured.removeAllListeners("timeout")
      socket = secured
      armTimeout()
      ;({ readResponse } = createLineReader(socket))
      await sendCommand("EHLO pod-store.local", [250])
      encrypted = true
    }

    if (config.user && config.pass) {
      if (!encrypted && !isLoopbackHost(config.host)) {
        throw new Error("SMTP server does not offer TLS; refusing to send the password in clear text.")
      }
      const token = Buffer.from(`\u0000${config.user}\u0000${config.pass}`, "utf8").toString("base64")
      await sendCommand(`AUTH PLAIN ${token}`, [235])
    }

    await sendCommand(`MAIL FROM:<${fromAddr}>`, [250])
    await sendCommand(`RCPT TO:<${toAddr}>`, [250, 251])
    await sendCommand("DATA", [354])

    const mime = buildMimeMessage({
      from: fromHeader,
      to: message.to,
      subject: message.subject,
      html: message.html,
      text: message.text?.trim() || htmlToText(message.html),
      headers: message.headers,
      inlineImages: message.inlineImages,
      messageId,
    })
    const payload = `${dotStuffBody(mime)}\r\n.`

    await sendCommand(payload, [250])
    try {
      await sendCommand("QUIT", [221, 250])
    } catch {
      // Ignore QUIT close race after 250 accept
    }
    return { messageId }
  } finally {
    socket.end()
  }
}
