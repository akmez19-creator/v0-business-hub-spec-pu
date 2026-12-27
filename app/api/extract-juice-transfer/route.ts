import { generateText, Output } from 'ai'
import { openaiDirect } from '@/lib/ai/openai-direct'
import { type NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'

// Schema for extracted MCB Juice transfer details
const transferSchema = z.object({
  transactionReference: z.string().nullable().describe('The transaction reference number (e.g., FT25342DSH15\\BNK)'),
  amount: z.number().nullable().describe('The transaction amount in MUR (absolute value, without negative sign)'),
  recipientName: z.string().nullable().describe('The recipient name or business name'),
  transactionDate: z.string().nullable().describe('The transaction date in YYYY-MM-DD format'),
  transactionType: z.string().nullable().describe('The transaction type (e.g., Outgoing, Incoming)'),
})

export async function POST(request: NextRequest) {
  try {
    const formData = await request.formData()
    const file = formData.get('screenshot') as File

    if (!file) {
      return NextResponse.json({ error: 'No screenshot provided' }, { status: 400 })
    }

    // Convert file to Uint8Array for AI SDK
    const bytes = await file.arrayBuffer()
    const uint8Array = new Uint8Array(bytes)

    // Use AI to extract transaction details from the screenshot
    const { output } = await generateText({
      // Same key the inbox AI runs on (the owner's OpenAI account) - the shared gateway has no credit and
      // silently failed every read, which is what "could not be read automatically" was.
      model: openaiDirect('gpt-4o'),
      output: Output.object({ schema: transferSchema }),
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image',
              image: uint8Array,
              mediaType: file.type || 'image/jpeg',
            },
            {
              type: 'text',
              text: `This is a payment proof from MCB (Mauritius Commercial Bank): either an MCB Juice app screen, an MCB
transfer receipt / e-receipt ("Issued on ...", "The Mauritius Commercial Bank Limited"), or a bank statement line.
Read it carefully, including small print and the top of the document, and extract:

1. Transaction reference - the bank reference, usually starting with "FT" followed by letters/digits
   (e.g. "FT25342DSH15\\BNK", "FT26308T7T13"); the "\\BNK" suffix may be absent. Also accept labels like
   "Reference", "Transaction ref", "Ref No". Return it exactly as printed (uppercase, no spaces).
2. Transaction amount - the MUR amount transferred (e.g. "MUR -14,174.00" or "Rs 6,296.00" -> 14174 / 6296).
3. Recipient name - the beneficiary / payee (e.g. "HOT SALES MARKETING LTD").
4. Transaction date - convert to YYYY-MM-DD ("04 November 2026" -> 2026-11-04).
5. Transaction type - "Outgoing" or "Incoming" if shown.

IMPORTANT:
- The amount MUST be a positive number without commas.
- If a field is genuinely not visible, return null for that field only - never invent a value.`,
            },
          ],
        },
      ],
    })

    // Get the extracted data
    const extractedData = output
    
    if (!extractedData) {
      return NextResponse.json({
        success: true,
        data: {
          transactionReference: null,
          amount: null,
          recipientName: null,
          transactionDate: null,
          transactionType: null,
        },
      })
    }

    // Ensure amount is always positive (outgoing transfers show as negative)
    if (extractedData.amount !== null && extractedData.amount !== undefined) {
      extractedData.amount = Math.abs(extractedData.amount)
    }

    return NextResponse.json({
      success: true,
      data: extractedData,
    })
  } catch (error) {
    console.error('Error extracting transfer details:', error)
    // Tell the client WHY (model down, no credit, unreadable) so the screen can say so instead of a bare "could not read".
    return NextResponse.json(
      { success: false, error: (error as Error).message || 'Failed to extract transfer details' },
      { status: 200 }
    )
  }
}
