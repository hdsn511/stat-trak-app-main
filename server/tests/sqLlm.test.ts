import { describe, it, expect, vi, beforeEach } from 'vitest'

const create = vi.fn()
vi.mock('../src/config/cerebras', () => ({
  llm: { chat: { completions: { create: (...a: unknown[]) => create(...a) } } },
  SPORTQUERY_MODEL: 'gpt-oss-120b',
}))

import { chatJson, LlmBudgetError, MAX_CALLS_PER_TURN } from '../src/sportquery/llm'
import type { LlmUsage } from '../src/sportquery/types'

const schema = {
  name: 'answer',
  schema: {
    type: 'object',
    properties: { answer: { type: 'string' } },
    required: ['answer'],
    additionalProperties: false,
  },
}

const reply = (content: string, usage = { prompt_tokens: 100, completion_tokens: 20 }) => ({
  choices: [{ message: { content } }],
  usage,
})

const usage = (): LlmUsage => ({ calls: 0, promptTokens: 0, completionTokens: 0 })

beforeEach(() => create.mockReset())

describe('chatJson', () => {
  it('sends reasoning_effort and a strict json_schema', async () => {
    create.mockResolvedValue(reply('{"answer":"hi"}'))
    const out = await chatJson<{ answer: string }>({
      system: 'sys',
      messages: [{ role: 'user', content: 'q' }],
      schema,
      effort: 'low',
      usage: usage(),
    })
    expect(out).toEqual({ answer: 'hi' })
    const req = create.mock.calls[0]![0]
    expect(req.reasoning_effort).toBe('low')
    expect(req.response_format).toEqual({ type: 'json_schema', json_schema: { name: 'answer', strict: true, schema: schema.schema } })
    expect(req.messages[0]).toEqual({ role: 'system', content: 'sys' })
    expect(req.model).toBe('gpt-oss-120b')
  })

  it('accumulates usage', async () => {
    create.mockResolvedValue(reply('{"answer":"x"}', { prompt_tokens: 50, completion_tokens: 5 }))
    const u = usage()
    await chatJson({ system: 's', messages: [], schema, effort: 'low', usage: u })
    await chatJson({ system: 's', messages: [], schema, effort: 'medium', usage: u })
    expect(u).toEqual({ calls: 2, promptTokens: 100, completionTokens: 10 })
  })

  it('throws LlmBudgetError once the per-turn budget is spent', async () => {
    create.mockResolvedValue(reply('{"answer":"x"}'))
    const u = { calls: MAX_CALLS_PER_TURN, promptTokens: 0, completionTokens: 0 }
    await expect(chatJson({ system: 's', messages: [], schema, effort: 'low', usage: u })).rejects.toBeInstanceOf(LlmBudgetError)
    expect(create).not.toHaveBeenCalled()
  })

  it('falls back to json_object once when json_schema is rejected', async () => {
    const err = Object.assign(new Error('response_format json_schema is not supported'), { status: 400 })
    create.mockRejectedValueOnce(err).mockResolvedValueOnce(reply('{"answer":"fallback"}'))
    const u = usage()
    const out = await chatJson<{ answer: string }>({ system: 's', messages: [], schema, effort: 'low', usage: u })
    expect(out.answer).toBe('fallback')
    expect(create.mock.calls[1]![0].response_format).toEqual({ type: 'json_object' })
    expect(u.calls).toBe(2)
  })

  it('rejects a fallback reply missing required keys', async () => {
    const err = Object.assign(new Error('json_schema unsupported'), { status: 400 })
    create.mockRejectedValueOnce(err).mockResolvedValueOnce(reply('{"other":1}'))
    await expect(chatJson({ system: 's', messages: [], schema, effort: 'low', usage: usage() })).rejects.toThrow(/answer/)
  })
})
