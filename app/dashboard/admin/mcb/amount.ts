// Keep cents as text. Reject malformed grouping instead of silently changing
// the amount when removing separators, rounding, or interpreting an exponent.
export function mcbAmount(input: string): string | null {
  const value = input.trim().replace(/[\u00a0\u202f]/g, ' ')
  const match = /^(\d+|[1-9]\d{0,2}(?:,\d{3})+|[1-9]\d{0,2}(?: \d{3})+)(?:\.(\d{1,2}))?$/.exec(value)
    ?? /^(\d+|[1-9]\d{0,2}(?: \d{3})+),(\d{1,2})$/.exec(value)
  if (!match) return null
  const digits = match[1].replace(/[ ,]/g, '')
  if (digits.length > 12) return null
  const whole = digits.replace(/^0+(?=\d)/, '')
  const cents = (match[2] ?? '').padEnd(2, '0')
  return whole === '0' && cents === '00' ? null : whole + '.' + cents
}
