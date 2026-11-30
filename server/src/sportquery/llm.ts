import { llm, SPORTQUERY_MODEL } from '../config/cerebras'
import type { LlmUsage } from './types'

/**
 * The one way the pipeline talks to the model.
 *
 * - Strict json_schema (constrained decoding on Cerebras) instead of
 *   json_object + "please return JSON" + retry-on-parse-failure.
 * - reasoning_effort per call: `low` for planning and answering, `medium` for
 *   SQL. gpt-oss-120b defaults to medium on every call otherwise.
 * - A hard per-turn call budget, counted in the caller's `usage`.
 * - The static system prompt goes first so Cerebras' automatic prefix cache
 *   can reuse it; callers put dynamic content (date, context, history) last.
 */

export const MAX_CALLS_PER_TURN = 5

export class LlmBudgetError extends Error {
  constructor() {
    super(`SportQuery LLM budget of ${MAX_CALLS_PER_TURN} calls per turn exhausted`)
    this.name = 'LlmBudgetError'
  }
}

export interface JsonSchemaSpec {
  name: string
  schema: { required?: string[] } & Record<string, unknown>
}

export interface ChatJsonOptions {
  system: string
  messages: { role: 'user' | 'assistant' | 'system'; content: string }[]
  schema: JsonSchemaSpec
  effort: 'low' | 'medium'
  usage: LlmUsage
  maxTokens?: number
}

const DEFAULT_MAX_TOKENS = 2500

function isSchemaUnsupported(err: unknown): boolean {
  const e = err as { status?: number; message?: string }
  return e?.status === 400 && /json_schema|response_format|schema/i.test(e.message ?? '')
}

async function call(opts: ChatJsonOptions, responseFormat: unknown): Promise<string> {
  if (opts.usage.calls >= MAX_CALLS_PER_TURN) throw new LlmBudgetError()
  opts.usage.calls += 1
  const completion: any = await llm.chat.completions.create({
    model: SPORTQUERY_MODEL,
    temperature: 0.1,
    max_tokens: opts.maxTokens ?? DEFAULT_MAX_TOKENS,
    reasoning_effort: opts.effort,
    response_format: responseFormat,
    messages: [{ role: 'system', content: opts.system }, ...opts.messages],
  } as any)
  opts.usage.promptTokens += completion?.usage?.prompt_tokens ?? 0
  opts.usage.completionTokens += completion?.usage?.completion_tokens ?? 0
  return completion?.choices?.[0]?.message?.content ?? ''
}

function parse<T>(raw: string, required: string[]): T {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '')
  const obj = JSON.parse(cleaned)
  if (typeof obj !== 'object' || obj === null) throw new Error('LLM reply is not a JSON object')
  const missing = required.filter((k) => !(k in obj))
  if (missing.length) throw new Error(`LLM reply missing keys: ${missing.join(', ')}`)
  return obj as T
}

export async function chatJson<T>(opts: ChatJsonOptions): Promise<T> {
  const required = opts.schema.schema.required ?? []
  try {
    const raw = await call(opts, {
      type: 'json_schema',
      json_schema: { name: opts.schema.name, strict: true, schema: opts.schema.schema },
    })
    return parse<T>(raw, required)
  } catch (err) {
    if (!isSchemaUnsupported(err)) throw err
    // A model/provider change that drops json_schema should degrade, not break.
    const raw = await call(opts, { type: 'json_object' })
    return parse<T>(raw, required)
  }
}
