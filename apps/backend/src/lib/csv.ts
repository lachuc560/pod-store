/**
 * One CSV cell. A value that starts with = + - @ tab or carriage return runs as a formula in
 * Excel and Google Sheets, so it gets a leading apostrophe, also when spaces come first.
 */
export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? "" : String(value)
  if (/^[\s ﻿]*[=+\-@＝＋－＠]/.test(text) || /^[\t\r\n]/.test(text)) text = `'${text}`
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export function csvRow(values: unknown[]): string {
  return `${values.map(csvCell).join(",")}\r\n`
}
