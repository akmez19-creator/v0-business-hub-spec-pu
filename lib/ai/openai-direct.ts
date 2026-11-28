import { createOpenAI } from '@ai-sdk/openai'

/**
 * Models billed to the owner's own OpenAI account (`OPENAI_API_KEY`).
 *
 * The shared AI Gateway has no credit on this team, so every `'openai/...'` gateway model id fails with
 * "A positive credit balance is required" - which surfaced as "screenshot could not be read" on the juice
 * proof. Everything user-facing goes through here instead; the inbox already does via lib/ai/standby.ts.
 */
export function openaiDirect(modelId: string) {
  return createOpenAI({ apiKey: process.env.OPENAI_API_KEY }).chat(modelId.replace(/^openai\//, ''))
}
