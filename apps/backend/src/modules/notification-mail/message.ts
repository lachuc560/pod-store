import { randomBytes } from "node:crypto"

export interface InlineImage {
  cid: string
  content_type: string
  content_base64: string
}

export interface MimeMessageInput {
  from: string
  to: string
  subject: string
  html: string
  text: string
  headers?: Record<string, string>
  inlineImages?: InlineImage[]
  messageId: string
  date?: Date
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  nbsp: " ",
  middot: "-",
}

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m
    }
    return ENTITIES[e.toLowerCase()] ?? m
  })
}

/** Plain-text part for our own templates: links keep their address, table rows become lines. */
export function htmlToText(html: string): string {
  const text = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(head|style|script|svg)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/\s+/g, " ")
    .replace(/<a\b[^>]*?href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, label: string) => {
      const clean = label.replace(/<[^>]+>/g, "").trim()
      return !clean || clean === href ? href : `${clean}: ${href}`
    })
    .replace(/<\/(td|th|dt)>/gi, "  ")
    .replace(/<\/(h1|h2|h3|p|dl|ul|ol|table)>/gi, "\n\n")
    .replace(/<(br|div|tr|li|p|h1|h2|h3|table)\b[^>]*>/gi, "\n")
    .replace(/<\/(div|tr|li|dd)>/gi, " ")
    .replace(/<[^>]+>/g, "")
  return decodeEntities(text)
    .split("\n")
    .map((line) => line.replace(/[ \t\u00a0]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

export function sanitizeHeaderValue(val: string): string {
  return val.replace(/[\r\n\0]+/g, " ").trim()
}

/** `Store Name <orders@shop.com>` or a bare address: the part SMTP wants in MAIL FROM / RCPT TO. */
export function extractAddress(raw: string): string {
  const clean = sanitizeHeaderValue(raw)
  const m = /<([^<>\s]+)>\s*$/.exec(clean)
  return (m ? m[1] : clean).replace(/[<>\s]/g, "")
}

function encodeWords(value: string): string {
  // eslint-disable-next-line no-control-regex -- header text must be checked for non-ASCII
  if (/^[\x20-\x7e]*$/.test(value)) return value
  const chunks: string[] = []
  let chunk = ""
  for (const ch of value) {
    if (Buffer.byteLength(chunk + ch, "utf8") > 42) {
      chunks.push(chunk)
      chunk = ""
    }
    chunk += ch
  }
  if (chunk) chunks.push(chunk)
  return chunks.map((c) => `=?UTF-8?B?${Buffer.from(c, "utf8").toString("base64")}?=`).join("\r\n ")
}

function encodeMailbox(raw: string): string {
  const clean = sanitizeHeaderValue(raw)
  const m = /^(.*?)\s*<([^<>\s]+)>$/.exec(clean)
  if (!m) return clean
  const name = m[1].replace(/^"|"$/g, "").trim()
  if (!name) return `<${m[2]}>`
  const encoded = encodeWords(name)
  return `${encoded === name ? `"${name.replace(/["\\]/g, "")}"` : encoded} <${m[2]}>`
}

function base64Lines(content: Buffer): string {
  return content.toString("base64").replace(/.{1,76}/g, "$&\r\n").trimEnd()
}

function part(headers: string[], body: string): string {
  return [...headers, "", body].join("\r\n")
}

function multipart(subtype: string, parts: string[]): { header: string; body: string } {
  const boundary = `pod-${randomBytes(12).toString("hex")}`
  return {
    header: `Content-Type: multipart/${subtype}; boundary="${boundary}"`,
    body: [...parts.map((p) => `--${boundary}\r\n${p}`), `--${boundary}--`].join("\r\n"),
  }
}

/** Headers a caller may add. Anything else (From, Bcc, Content-Type) is ignored. */
const ALLOWED_EXTRA_HEADERS = new Set(["list-unsubscribe", "list-unsubscribe-post", "reply-to"])

export function pickExtraHeaders(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== "string" || !ALLOWED_EXTRA_HEADERS.has(k.toLowerCase())) continue
    const clean = sanitizeHeaderValue(v)
    if (clean) out[k] = clean
  }
  return out
}

/** Full RFC 5322 message with CRLF line ends: text and HTML alternatives, images by cid. */
export function buildMimeMessage(input: MimeMessageInput): string {
  const textPart = part(
    ["Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64"],
    base64Lines(Buffer.from(input.text.replace(/\r?\n/g, "\r\n"), "utf8"))
  )
  const htmlPart = part(
    ["Content-Type: text/html; charset=utf-8", "Content-Transfer-Encoding: base64"],
    base64Lines(Buffer.from(input.html, "utf8"))
  )
  const images = (input.inlineImages || []).map((img) =>
    part(
      [
        `Content-Type: ${sanitizeHeaderValue(img.content_type)}`,
        "Content-Transfer-Encoding: base64",
        `Content-ID: <${sanitizeHeaderValue(img.cid)}>`,
        "Content-Disposition: inline",
      ],
      base64Lines(Buffer.from(img.content_base64, "base64"))
    )
  )
  let richPart = htmlPart
  if (images.length > 0) {
    const related = multipart("related", [htmlPart, ...images])
    richPart = part([related.header], related.body)
  }
  const body = multipart("alternative", [textPart, richPart])
  return [
    `Date: ${(input.date ?? new Date()).toUTCString().replace("GMT", "+0000")}`,
    `From: ${encodeMailbox(input.from)}`,
    `To: ${encodeMailbox(input.to)}`,
    `Subject: ${encodeWords(sanitizeHeaderValue(input.subject))}`,
    `Message-ID: ${input.messageId}`,
    ...Object.entries(input.headers || {}).map(([k, v]) => `${k}: ${v}`),
    "MIME-Version: 1.0",
    body.header,
    "",
    body.body,
    "",
  ].join("\r\n")
}

/** HTML with the inline images embedded, for the mail files written in development. */
export function inlineImagesAsDataUris(html: string, images: InlineImage[]): string {
  return images.reduce(
    (acc, img) =>
      acc.split(`cid:${img.cid}`).join(`data:${img.content_type};base64,${img.content_base64}`),
    html
  )
}

export function pickInlineImages(raw: unknown): InlineImage[] {
  if (!Array.isArray(raw)) return []
  return raw.filter(
    (i): i is InlineImage =>
      Boolean(i) &&
      typeof i.cid === "string" &&
      typeof i.content_base64 === "string" &&
      /^image\/(png|jpeg)$/.test(String(i.content_type))
  )
}
