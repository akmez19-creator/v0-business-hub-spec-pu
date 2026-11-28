export type WaApiError = { message?: string; code?: number; error_subcode?: number; error_data?: { details?: string }; fbtrace_id?: string }

/** Meta's generic "Something went wrong" - documented as transient, the fix is to send again. */
export const WA_TRANSIENT_CODE = 131000

/**
 * The agent-facing sentence for a refused send. Meta's bare `message` ("(#131000)
 * Something went wrong") says nothing an agent can act on, so the known codes
 * get the real situation and every code keeps the details and trace for support.
 */
export function describeWaError(error: WaApiError | undefined): string {
  const details = error?.error_data?.details && error.error_data.details !== error.message ? ` ${error.error_data.details}` : ''
  const trace = error?.code ? ` (Meta code ${error.code}${error.error_subcode ? `; subcode ${error.error_subcode}` : ''}${error.fbtrace_id ? `; trace ${error.fbtrace_id}` : ''})` : ''
  switch (error?.code) {
    case WA_TRANSIENT_CODE:
      return `Meta could not take this message twice in a row (#131000, its own "something went wrong" - not the customer, not the 24-hour window, not our number). Wait a minute and press Send again; if it keeps failing, reply from the phone this once.${trace}`
    case 131047:
      return `More than 24 hours since the customer last wrote, so WhatsApp allows only a template message now. Wait for their next message, or reply from the phone.${trace}`
    case 131026:
      return `WhatsApp cannot deliver to this number: it is not on WhatsApp, has blocked us, or has not accepted the new terms.${details}${trace}`
    case 130429:
    case 131056:
      return `WhatsApp is rate-limiting this business number right now. Wait a minute and press Send again.${trace}`
    case 131053:
      return `WhatsApp refused the photo or video.${details} Try a smaller file, or send the text alone.${trace}`
    default:
      return `${error?.message || 'WhatsApp send failed'}${details}${trace}`
  }
}
