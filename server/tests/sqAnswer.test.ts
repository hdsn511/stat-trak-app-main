import { describe, it, expect, vi } from 'vitest'
import { writeAnswer, templateAnswer } from '../src/sportquery/answer'
import { emptyContext, type FactorBundle, type LlmUsage, type Plan, type Trace } from '../src/sportquery/types'

const plan: Plan = { intent: 'prop_research', playbook: 'nba_prop', stat: 'pts', line: 30.5, window: null, needsSql: false }
const usage = (): LlmUsage => ({ calls: 0, promptTokens: 0, completionTokens: 0 })
const trace = (): Trace => ({ context: emptyContext(), plan, sqlAttempts: [], llmCalls: 0, promptTokens: 0, completionTokens: 0, timings: [] })

const bundle: FactorBundle = {
  kind: 'nba_prop',
  title: 'Luka Dončić · PTS 30.5 @ HOU',
  asOf: { line: '2026-11-01T17:57:00Z' },
  stale: ['line'],
  data: {
    player: { id: 1, name: 'Luka Dončić', team: 'LAL' },
    stat: { key: 'pts', label: 'PTS', side: 'over' },
    line: { value: 30.5, source: 'espn', observedAt: '2026-11-01T17:57:00Z' },
    hitRates: [
      { label: 'L5', games: 5, hits: 2, pct: 0.4, avg: 30.2 },
      { label: 'L10', games: 10, hits: 7, pct: 0.7, avg: 34.7 },
      { label: 'Season', games: 18, hits: 13, pct: 0.722, avg: 36.4 },
    ],
    vsOpponent: { opponent: 'HOU', games: 6, hits: 3, pct: 0.5, avg: 31.5 },
    oppDefense: { positionGroup: 'F', allowedPerGame: 41.6, rank: 8, of: 30 },
  },
}

const input = (over = {}) => ({
  text: 'luka over 30.5 points tonight?',
  ctx: { ...emptyContext(), league: 'nba' as const, stat: 'pts', line: 30.5 },
  plan,
  rows: [],
  factors: [bundle],
  notice: null,
  ...over,
})

describe('writeAnswer', () => {
  it('grounded draft passes through', async () => {
    const chat = vi.fn().mockResolvedValue({ answer: 'Over in **7 of 10** (70%), averaging **34.7**.', follow_ups: ['What about rebounds?'] })
    const t = trace()
    const out = await writeAnswer(input(), { chat, usage: usage(), trace: t })
    expect(out.text).toBe('Over in **7 of 10** (70%), averaging **34.7**.')
    expect(out.followUps).toEqual(['What about rebounds?'])
    expect(t.verifier).toEqual({ ok: true, ungrounded: [], regenerated: false, fallback: false })
    const opts = chat.mock.calls[0]![0]
    expect(opts.effort).toBe('low')
    expect(opts.messages.at(-1).content).toContain('"hitRates"')
  })

  it('ungrounded draft regenerates once', async () => {
    const chat = vi
      .fn()
      .mockResolvedValueOnce({ answer: 'He averages **28.4**.', follow_ups: [] })
      .mockResolvedValueOnce({ answer: 'He averages **34.7** over his last 10.', follow_ups: [] })
    const t = trace()
    const out = await writeAnswer(input(), { chat, usage: usage(), trace: t })
    expect(out.text).toContain('34.7')
    expect(chat.mock.calls[1]![0].messages.at(-1).content).toContain('28.4')
    expect(t.verifier).toMatchObject({ ok: true, regenerated: true, fallback: false })
  })

  it('second failure falls back to template', async () => {
    const chat = vi.fn().mockResolvedValue({ answer: 'He averages **28.4**.', follow_ups: [] })
    const t = trace()
    const out = await writeAnswer(input(), { chat, usage: usage(), trace: t })
    expect(out.text).toBe(templateAnswer(input()))
    expect(t.verifier).toMatchObject({ ok: false, ungrounded: ['28.4'], regenerated: true, fallback: true })
  })

  it('placeholder triggers regenerate', async () => {
    const chat = vi
      .fn()
      .mockResolvedValueOnce({ answer: 'Avg {avg_pts_last_10} points.', follow_ups: [] })
      .mockResolvedValueOnce({ answer: 'Averaging **34.7** over L10.', follow_ups: [] })
    const out = await writeAnswer(input(), { chat, usage: usage(), trace: trace() })
    expect(out.text).toBe('Averaging **34.7** over L10.')
  })

  it('empty data skips llm and names next game', async () => {
    const chat = vi.fn()
    const out = await writeAnswer(
      input({
        factors: [],
        rows: [],
        plan: { ...plan, intent: 'player_stats', playbook: null },
        ctx: {
          ...emptyContext(),
          league: 'nba',
          players: [{ id: 7, name: 'Cedric Coward', league: 'nba', team: 'MEM' }],
          nextGame: { id: 1, date: '2026-12-01', homeTeamId: 1, awayTeamId: 2, time: null },
        },
      }),
      { chat, usage: usage(), trace: trace() }
    )
    expect(chat).not.toHaveBeenCalled()
    expect(out.text).toContain('Cedric Coward')
    expect(out.text).toContain('2026-12-01')
  })

  it('drops follow-ups the product cannot answer', async () => {
    const chat = vi.fn().mockResolvedValue({
      answer: 'Over in **7 of 10**.',
      follow_ups: ['What is his salary?', 'Show his play-by-play', 'How about rebounds?', 'And assists?', 'And threes?'],
    })
    const out = await writeAnswer(input(), { chat, usage: usage(), trace: trace() })
    expect(out.followUps).toEqual(['How about rebounds?', 'And assists?', 'And threes?'])
  })
})

describe('templateAnswer', () => {
  it('is a short verdict for a prop, not a copy of the card', () => {
    const text = templateAnswer(input())
    expect(text.split(/\n/).length).toBeLessThanOrEqual(4)
    expect(text).not.toMatch(/^- L5/m)
    expect(text).toContain('**7 of 10**')
  })

  it('is fully grounded in the bundle', async () => {
    const { checkGrounded } = await import('../src/sportquery/verify')
    const text = templateAnswer(input())
    expect(text).toContain('Luka Dončić')
    expect(checkGrounded(text, [bundle, input().text]).ok).toBe(true)
  })
})
