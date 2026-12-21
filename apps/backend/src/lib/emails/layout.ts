import { escapeHtml } from "@pod-store/personalizer"

/**
 * One frame for every email the shop sends. Mail clients ignore CSS variables and many strip
 * <style>, so the values are inline; they mirror packages/tokens/brand.css.
 */
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"

export function emailParagraph(html: string): string {
  return `<p style="margin:0 0 16px;font-size:16px;line-height:1.5;color:#374151;">${html}</p>`
}

export function emailNote(html: string): string {
  return `<p style="margin:0 0 12px;font-size:14px;line-height:1.5;color:#4b5563;">${html}</p>`
}

export function emailHeading(text: string): string {
  return `<h2 style="margin:24px 0 8px;font-size:17px;line-height:1.3;color:#111827;">${escapeHtml(text)}</h2>`
}

export function emailLink(href: string, label: string): string {
  return `<a href="${escapeHtml(href)}" style="color:#c2163f;text-decoration:underline;">${escapeHtml(label)}</a>`
}

export function emailButton(href: string, label: string): string {
  return `<p style="margin:20px 0 12px;"><a href="${escapeHtml(href)}" style="display:inline-block;padding:14px 22px;background:#d81e4a;color:#ffffff;text-decoration:none;border-radius:10px;font-size:16px;line-height:1.25;font-weight:600;">${escapeHtml(label)}</a></p>`
}

export function emailPanel(html: string): string {
  return `<div style="margin:16px 0;padding:16px;background:#f5f6f8;border:1px solid #e3e5e9;border-radius:10px;font-size:15px;line-height:1.5;color:#374151;">${html}</div>`
}

/** Two-column rows: description on the left, short value on the right. Values are HTML. */
export function emailRows(rows: ReadonlyArray<{ left: string; right: string }>): string {
  return `<table role="presentation" width="100%" style="width:100%;border-collapse:collapse;"><tbody>${rows
    .map(
      (r) =>
        `<tr><td style="padding:10px 12px 10px 0;border-bottom:1px solid #e3e5e9;font-size:15px;line-height:1.4;color:#14161a;vertical-align:top;">${r.left}</td><td style="padding:10px 0;border-bottom:1px solid #e3e5e9;font-size:15px;line-height:1.4;color:#14161a;text-align:right;vertical-align:top;white-space:nowrap;">${r.right}</td></tr>`
    )
    .join("")}</tbody></table>`
}

export function renderEmailLayout(input: {
  storeName: string
  title: string
  heading: string
  /** Trusted HTML built from the helpers above. */
  bodyHtml: string
  /** Trusted HTML shown small under the card. */
  footerHtml?: string
}): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(input.title)}</title>
</head>
<body style="margin:0;padding:24px 12px;background:#f9fafb;font-family:${FONT};color:#14161a;">
  <div style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #e3e5e9;border-radius:12px;overflow-wrap:anywhere;">
    <div style="padding:28px 24px;">
      <p style="margin:0 0 8px;font-size:14px;font-weight:700;letter-spacing:0.04em;text-transform:uppercase;color:#d81e4a;">${escapeHtml(input.storeName)}</p>
      <h1 style="margin:0 0 16px;font-size:26px;line-height:1.25;color:#14161a;">${escapeHtml(input.heading)}</h1>
      ${input.bodyHtml}
    </div>
  </div>
  <div style="max-width:600px;margin:0 auto;padding:16px 24px;font-size:13px;line-height:1.5;color:#6b7078;overflow-wrap:anywhere;">${
    input.footerHtml || `Sent by ${escapeHtml(input.storeName)}.`
  }</div>
</body>
</html>`
}
