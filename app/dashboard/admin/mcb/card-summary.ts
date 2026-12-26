// Only these fields may leave the parser. Monetary values are signed integer
// cents. A card's available credit can reflect holds, so use the reported value.
export type CardSummary = {
  last4: string | null
  currency: string
  limit: number
  used: number
  available: number
}

const columns = ['card number', 'account number', 'name', 'product name', 'ccy', 'credit limit', 'utilised amount', 'available to spend']
const currencies = new Set(['MUR', 'USD', 'EUR', 'GBP', 'ZAR'])
const mask = /^(?:\d{1,8})?[*xX•]{2,15}(\d{4})$/
const sensitive = /\b(?:password|passcode|login|otp|mPIN|PIN|CVC2?|CVV2?|token|verification code|security code|secret|authorization)\b/i

function cents(field: string): number | null {
  const match = /^(-?)(0|[1-9]\d{0,11}|[1-9]\d{0,2}(?:,\d{3}){1,3})(?:\.(\d{1,2}))?$/.exec(field)
  if (!match) return null
  const value = Number(match[2].replaceAll(',', '') + (match[3] ?? '').padEnd(2, '0'))
  return match[1] && value ? -value : value
}

// Accept a single, simple CSV record. Commas inside amounts must be quoted.
// Never try to reconstruct missing columns from a malformed line.
function csvFields(line: string): string[] | null {
  const comma = line.includes(';') ? ';' : ','
  const parts = line.match(comma === ';' ? /"[^"]*"|[^";]+/g : /"[^"]*"|[^",]+/g)
  if (!parts || parts.join(comma) !== line) return null
  return parts.map(part => (part.startsWith('"') ? part.slice(1, -1) : part).trim())
}

function overviewFields(text: string): string[] | null {
  // Retain the cell and record boundaries supplied by the clipboard. A
  // partial first row must never borrow the figures on the next line.
  if (text.includes('\t')) {
    const lines = text.split('\n')
    if (lines.length > 2) return null
    const cells = lines[lines.length - 1].split('\t').map(cell => cell.trim())
    if (cells.length !== 8 && cells.length !== 4) return null
    if (lines.length === 2) {
      const header = lines[0].split('\t').map(cell => cell.trim().toLowerCase())
      if (header.length !== cells.length || header.some((cell, i) => cell !== columns[8 - cells.length + i])) return null
    }
    return cells
  }
  if (/^"?(?:[\d*xX• -]+|[a-z]{3}|card number)"?[,;]/i.test(text)) {
    const lines = text.split('\n')
    if (lines.length > 2) return null
    const fields = csvFields(lines[lines.length - 1])
    if (!fields || (fields.length !== 8 && fields.length !== 4)) return null
    if (lines.length === 2 && csvFields(lines[0])?.join(' ').toLowerCase() !== columns.slice(-fields.length).join(' ')) return null
    return fields
  }

  // Browsers copy tables as tabs, line breaks or a flat selection.
  const compact = text.replace(/\s+/g, ' ')
  const header = [columns.join(' '), columns.slice(4).join(' ')].find(h => compact.toLowerCase().startsWith(h + ' '))
  const row = header ? compact.slice(header.length + 1) : compact
  const values = row.split(' ')
  const figures = values.slice(-4)
  if (values.length === 4) return header === columns.join(' ') ? null : figures
  if (values.length < 8 || header === columns.slice(4).join(' ')) return null
  const prefix = values.slice(0, -4).join(' ')
  const found = /^([\d -]{0,13}[*xX• -]{2,20}\d{4}) (\d{1,12}) (.+)$/.exec(prefix)
  if (!found) return null
  const nameAndProduct = found[3].split(' ')
  return [found[1], found[2], nameAndProduct[0], nameAndProduct.slice(1).join(' '), ...figures]
}

export function parseCardSummary(raw: string): CardSummary | null {
  if (typeof raw !== 'string' || raw.length > 2048 || sensitive.test(raw)) return null
  const fields = overviewFields(raw.trim().replace(/\r\n?/g, '\n').replace(/[\u00a0\u202f]/g, ' ').replace(/\u2212/g, '-'))
  if (!fields) return null
  let last4: string | null = null
  if (fields.length === 8) {
    const [card, account, name, product] = fields
    const masked = mask.exec(card.replace(/[ -]/g, ''))
    if (!masked || !/^\d{1,12}$/.test(account)) return null
    if (![name, product].every(s => /^[\p{L}\p{M} .,'’&()/+-]{1,180}$/u.test(s) && /\p{L}/u.test(s))) return null
    if ((name + ' ' + product).toUpperCase().split(/\s+/).some(word => currencies.has(word))) return null
    last4 = masked[1]
  }
  const [ccy, limitText, usedText, availableText] = fields.slice(-4)
  const currency = ccy.toUpperCase()
  if (!currencies.has(currency)) return null
  const limit = cents(limitText), used = cents(usedText), available = cents(availableText)
  if (limit === null || limit < 0 || used === null || available === null) return null
  return { last4, currency, limit, used, available }
}
