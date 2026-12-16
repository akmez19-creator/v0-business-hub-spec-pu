// Only use a hostname verified on the production project. Already-issued links
// remain valid on their original host for the lifetime of the reply token.
export const CUSTOMER_ORIGIN = 'https://madebymoris.vercel.app'

export function customerReplyUrl(token: string) {
  return CUSTOMER_ORIGIN + '/reply/' + encodeURIComponent(token)
}

// Brand the outgoing message without rewriting saved templates or customer names.
export function deliveryMessage(template: string, customer?: string) {
  const text = template.trim()
    .replace(/(^|\s)(?:https?:\/\/)?(?:www\.)?akmez\.tech(?=\/|\s|$)/gi, '$1' + CUSTOMER_ORIGIN)
    .replace(/(^|\s)akmez(?!\s+group\b)(?=[\s,:!]|\.(?:\s|$)|$)/gi, '$1Made by Moris')
  const body = customer ? 'Hi ' + customer + ', ' + text.replace(/^Hi\b,?\s*/i, '') : text
  return /\bmade by moris\b/i.test(text) ? body : 'Made by Moris - ' + body
}
