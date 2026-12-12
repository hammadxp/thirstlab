/**
 * Minimal RFC 4180 CSV parser: quoted fields, escaped quotes ("") and line
 * breaks inside quotes, which WooCommerce uses for HTML descriptions.
 * Returns one object per row, keyed by the header row.
 */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false

  // Strip a UTF-8 BOM, which WooCommerce adds to its exports.
  const input = text.replace(/^﻿/, '')

  for (let i = 0; i < input.length; i++) {
    const char = input[i]

    if (inQuotes) {
      if (char === '"' && input[i + 1] === '"') {
        field += '"'
        i++
      } else if (char === '"') {
        inQuotes = false
      } else {
        field += char
      }
      continue
    }

    if (char === '"') {
      inQuotes = true
    } else if (char === ',') {
      row.push(field)
      field = ''
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && input[i + 1] === '\n') {
        i++
      }
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else {
      field += char
    }
  }

  if (field !== '' || row.length) {
    row.push(field)
    rows.push(row)
  }

  const [header, ...body] = rows.filter((r) => r.some((cell) => cell.trim() !== ''))

  if (!header) {
    return []
  }

  const keys = header.map((key) => key.trim())

  return body.map((cells) =>
    Object.fromEntries(keys.map((key, index) => [key, cells[index] ?? '']))
  )
}
