import { describe, it, expect, vi } from 'vitest'
import { runTurn, type PipelineDeps } from '../src/sportquery/pipeline'
import { LlmBudgetError } from '../src/sportquery/llm'
import { emptyContext, type FactorBundle, type Plan, type ResolvedContext, type Trace, type TurnEvent } from '../src/sportquery/types'

const luka = { id: 1, name: 'Luka Dončić', league: 'nba' as const, team: 'LAL', position: 'G' }
const hou = { id: 102, abbr: 'HOU', name: 'Houston Rockets', league: 'nba' as const }
const lukaCtx: ResolvedContext = { ...emptyContext(), league: 'nba', players: [luka], opponent: hou, stat: 'pts', line: 30.5 }
const propPlan: Plan = { intent: 'prop_research', playbook: 'nba_prop', stat: 'pts', line: 30.5, window: null, needsSql: false }
const bundle: FactorBundle = { kind: 'nba_prop', title: 'Luka · PTS 30.5 @ HOU', asOf: {}, stale: [], data: { player: { name: 'Luka Dončić' } } }

function deps(over: Partial<PipelineDeps> = {}): PipelineDeps {
  return {
    resolveCtx: vi.fn(async () => lukaCtx),
    plan: vi.fn(async () => propPlan),
    playbook: vi.fn(async () => bundle),
    freeform: vi.fn(async () => ({ rows: [{ player_name: 'X', pts: 40 }], sql: 'SELECT 1', error: null })),
    answer: vi.fn(async () => ({ text: 'Over in **7 of 10**.', followUps: ['Rebounds?'] })),
    decorateRows: vi.fn(async (rows) => ({ rows, shape: 'generic' })),
    chat: vi.fn(),
    ...over,
  }
}

async function collect(d: PipelineDeps, text = 'luka over 30.5 tonight?', history: { role: 'user' | 'assistant'; content: string; trace: Trace | null }[] = []) {
  const events: TurnEvent[] = []
  const out = await runTurn({ text, history }, d, (e) => events.push(e))
  return { out, events }
}

describe('runTurn', () => {
  it('emits status→context→answer→results in order', async () => {
    const { events, out } = await collect(deps())
    const types = events.map((e) => (e.type === 'status' ? `status:${e.stage}` : e.type))
    expect(types).toEqual(['status:resolve', 'context', 'status:plan', 'status:fetch', 'status:answer', 'answer', 'results'])
    const fetch = events.find((e) => e.type === 'status' && e.stage === 'fetch') as { label: string }
    expect(fetch.label).toContain('Luka Dončić')
    expect(fetch.label).toContain('HOU')
    expect(out.trace.intent).toBe('prop_research')
  })

  it('playbook path sets shape prop_research and carries the bundles', async () => {
    const { events } = await collect(deps())
    const results = events.find((e) => e.type === 'results') as Extract<TurnEvent, { type: 'results' }>
    expect(results.shape).toBe('prop_research')
    expect(results.factors).toEqual([bundle])
  })

  it('runs one bundle per compared player', async () => {
    const two = { ...lukaCtx, players: [luka, { ...luka, id: 2, name: 'Austin Reaves' }] }
    const d = deps({ resolveCtx: vi.fn(async () => two) })
    const { out } = await collect(d)
    expect(d.playbook).toHaveBeenCalledTimes(2)
    expect(out.factors).toHaveLength(2)
  })

  it('chat intent makes no fetch', async () => {
    const d = deps({
      resolveCtx: vi.fn(async () => ({ ...emptyContext(), ambiguity: { prompt: 'Which Williams?', candidates: ['A (OKC, NBA)', 'B (ARI, NFL)'] } })),
      plan: vi.fn(async () => ({ intent: 'chat' as const, playbook: null, stat: null, line: null, window: null, needsSql: false, reply: 'Which Williams?' })),
    })
    const { events, out } = await collect(d)
    expect(d.playbook).not.toHaveBeenCalled()
    expect(d.freeform).not.toHaveBeenCalled()
    expect(d.answer).not.toHaveBeenCalled()
    expect(out.answer).toBe('Which Williams?')
    const results = events.find((e) => e.type === 'results') as Extract<TurnEvent, { type: 'results' }>
    expect(results.disambiguation?.candidates).toHaveLength(2)
  })

  it('follow-up uses lastGoodContext', async () => {
    const d = deps()
    const good: Trace = { context: lukaCtx, plan: propPlan, sqlAttempts: [], llmCalls: 1, promptTokens: 0, completionTokens: 0, timings: [] }
    const failed: Trace = { ...good, context: emptyContext() }
    await collect(d, 'per game?', [
      { role: 'user', content: 'luka over 30.5?', trace: null },
      { role: 'assistant', content: 'Over in 7 of 10.', trace: good },
      { role: 'user', content: 'who is it', trace: null },
      { role: 'assistant', content: 'Not sure.', trace: failed },
    ])
    expect(d.resolveCtx).toHaveBeenCalledWith('per game?', lukaCtx)
  })

  it('freeform path returns decorated rows', async () => {
    const d = deps({ plan: vi.fn(async () => ({ intent: 'leaders' as const, playbook: null, stat: 'pts', line: null, window: null, needsSql: true })) })
    const { out } = await collect(d)
    expect(d.freeform).toHaveBeenCalled()
    expect(out.rows).toEqual([{ player_name: 'X', pts: 40 }])
    expect(out.sql).toBe('SELECT 1')
  })

  it('budget error yields template answer not crash', async () => {
    const d = deps({ answer: vi.fn(async () => { throw new LlmBudgetError() }) })
    const { out, events } = await collect(d)
    expect(out.answer).toContain('Luka')
    expect(events.some((e) => e.type === 'results')).toBe(true)
  })

  it('passes the previous plan to the planner', async () => {
    const d = deps()
    const good: Trace = { context: lukaCtx, plan: propPlan, sqlAttempts: [], llmCalls: 1, promptTokens: 0, completionTokens: 0, timings: [] }
    await collect(d, 'what about rebounds', [
      { role: 'user', content: 'luka over 30.5?', trace: null },
      { role: 'assistant', content: 'Over in 7 of 10.', trace: good },
    ])
    expect((d.plan as ReturnType<typeof vi.fn>).mock.calls[0]![4]).toEqual(propPlan)
  })

  it('internal errors never reach the user as notices', async () => {
    const d = deps({
      plan: vi.fn(async () => ({ intent: 'leaders' as const, playbook: null, stat: 'pts', line: null, window: null, needsSql: true })),
      freeform: vi.fn(async () => { throw new Error('401 status code (no body)') }),
    })
    const { events } = await collect(d)
    const results = events.find((e) => e.type === 'results') as Extract<TurnEvent, { type: 'results' }>
    expect(results.notice).not.toContain('401')
    expect(results.notice).toMatch(/couldn't/i)
  })

  it("a model's decline reason is shown as the notice", async () => {
    const d = deps({
      plan: vi.fn(async () => ({ intent: 'freeform' as const, playbook: null, stat: null, line: null, window: null, needsSql: true })),
      freeform: vi.fn(async () => ({ rows: [], sql: null, error: null, declined: 'StatTrak has no salary data.' })),
    })
    const { events } = await collect(d)
    const results = events.find((e) => e.type === 'results') as Extract<TurnEvent, { type: 'results' }>
    expect(results.notice).toBe('StatTrak has no salary data.')
  })

  it('a failing playbook becomes a notice, not an error', async () => {
    const d = deps({ playbook: vi.fn(async () => { throw new Error('db down') }) })
    const { events } = await collect(d)
    const results = events.find((e) => e.type === 'results') as Extract<TurnEvent, { type: 'results' }>
    expect(results.notice).toMatch(/couldn't load/i)
  })
})
