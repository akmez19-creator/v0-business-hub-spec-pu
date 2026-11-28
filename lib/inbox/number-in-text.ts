/** "230 5788 8786", "+23057888786", "57888786" -> "57888786"; fixed lines keep their 7-8 digits. */
export const localDigits = (value: string | null | undefined) => (value ?? '').replace(/\D/g, '').replace(/^230(?=\d{7,8}$)/, '')

const NUMBER = /(?<!\d)(?:\+?230\s?)?(?:5\d(?:[\s.-]?\d){6}|[2-4]\d(?:[\s.-]?\d){5,6})(?!\d)/g

/** The last Mauritian number the customer wrote, newest message first, local form. */
export function lastCustomerNumber(messages: ReadonlyArray<{ fromBusiness: boolean; text: string | null }>): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.fromBusiness) continue
    const hits = (m.text ?? '').match(NUMBER)
    if (hits?.length) return localDigits(hits[hits.length - 1])
  }
  return null
}
