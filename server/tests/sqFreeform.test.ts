import { describe, it, expect, vi } from 'vitest'
import { selectChunks } from '../src/sportquery/freeform/catalog'
import { rankExamples } from '../src/sportquery/freeform/examples'
import { runFreeform } from '../src/sportquery/freeform'
import { emptyContext, type LlmUsage, type Plan, type Trace } from '../src/sportquery/types'

const plan: Plan = { intent: 'leaders', playbook: null, stat: 'pts', line: null, window: null, needsSql: true }
const usage = (): LlmUsage => ({ calls: 0, promptTokens: 0, completionTokens: 0 })
const trace = (): Trace => ({ context: emptyContext(), plan, sqlAttempts: [], llmCalls: 0, promptTokens: 0, completionTokens: 0, timings: [] })

describe('selectChunks', () => {
  it('selects league chunks first', () => {
    const text = selectChunks({ ...emptyContext(), league: 'nfl' }, plan, 'most receiving yards this season')
    expect(text).toContain('sq_nfl_game_log')
    expect(text).not.toContain('sq_nba_game_log')
  })

  it('includes prop lines when the question is about lines', () => {
    expect(selectChunks({ ...emptyContext(), league: 'nba' }, plan, 'who has the highest points line tonight')).toContain('sq_prop_lines')
  })
})

describe('rankExamples', () => {
  const ex = [
    { question: 'Which players put up the most rebounds against Boston?', sql: 'A', league_id: 1 },
    { question: "What's Ohtani's home run trend over the last 10 games?", sql: 'B', league_id: 2 },
    { question: 'Show me the top trending scorers over the last 10 games.', sql: 'C', league_id: 1 },
  ]

  it('retrieves example by overlap', () => {
    expect(rankExamples('most rebounds against the celtics', 'nba', ex, 1).map((e) => e.sql)).toEqual(['A'])
    expect(rankExamples('trending scorers lately', 'nba', ex, 1).map((e) => e.sql)).toEqual(['C'])
  })
})

describe('runFreeform', () => {
  const base = (chat: ReturnType<typeof vi.fn>, run: ReturnType<typeof vi.fn>, t = trace()) => ({
    chat,
    usage: usage(),
    validate: vi.fn(async (sql: string) => (sql.includes('DROP') ? { ok: false as const, reason: 'not a SELECT' } : { ok: true as const, rewritten: sql })),
    run,
    examples: vi.fn(async () => []),
    trace: t,
  })

  it('returns rows on the first good query', async () => {
    const chat = vi.fn().mockResolvedValue({ sql: 'SELECT 1', reason: 'r' })
    const run = vi.fn().mockResolvedValue([{ a: 1 }])
    const out = await runFreeform('q', emptyContext(), plan, base(chat, run))
    expect(out).toEqual({ rows: [{ a: 1 }], sql: 'SELECT 1', error: null })
    expect(chat.mock.calls[0]![0].effort).toBe('medium')
  })

  it('repairs after sql error with the error text', async () => {
    const chat = vi.fn().mockResolvedValueOnce({ sql: 'SELECT bad', reason: '' }).mockResolvedValueOnce({ sql: 'SELECT good', reason: '' })
    const run = vi.fn().mockRejectedValueOnce(new Error('column "bad" does not exist')).mockResolvedValueOnce([{ ok: 1 }])
    const t = trace()
    const out = await runFreeform('q', emptyContext(), plan, base(chat, run, t))
    expect(out.rows).toEqual([{ ok: 1 }])
    expect(chat.mock.calls[1]![0].messages.at(-1).content).toContain('column "bad" does not exist')
    expect(t.sqlAttempts).toEqual([
      { sql: 'SELECT bad', error: 'column "bad" does not exist', rows: 0 },
      { sql: 'SELECT good', rows: 1 },
    ])
  })

  it('repairs once on zero rows then stops', async () => {
    const chat = vi.fn().mockResolvedValue({ sql: 'SELECT none', reason: '' })
    const run = vi.fn().mockResolvedValue([])
    const out = await runFreeform('q', emptyContext(), plan, base(chat, run))
    expect(chat).toHaveBeenCalledTimes(2)
    expect(chat.mock.calls[1]![0].messages.at(-1).content).toMatch(/0 rows/)
    expect(out).toMatchObject({ rows: [], error: null })
  })

  it('never more than 2 attempts, and a validator rejection counts', async () => {
    const chat = vi.fn().mockResolvedValue({ sql: 'DROP TABLE x', reason: '' })
    const run = vi.fn()
    const out = await runFreeform('q', emptyContext(), plan, base(chat, run))
    expect(chat).toHaveBeenCalledTimes(2)
    expect(run).not.toHaveBeenCalled()
    expect(out.error).toMatch(/not a SELECT/)
  })

  it('a null sql means the model declined; no run, no repair', async () => {
    const chat = vi.fn().mockResolvedValue({ sql: null, reason: 'needs salary data we do not have' })
    const run = vi.fn()
    const out = await runFreeform('q', emptyContext(), plan, base(chat, run))
    expect(chat).toHaveBeenCalledTimes(1)
    expect(out).toEqual({ rows: [], sql: null, error: null, declined: 'needs salary data we do not have' })
  })
})
