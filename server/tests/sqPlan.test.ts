import { describe, it, expect, vi } from 'vitest'
import { planTurn } from '../src/sportquery/plan'
import { emptyContext, type LlmUsage, type ResolvedContext } from '../src/sportquery/types'

const luka = { id: 1, name: 'Luka Dončić', league: 'nba' as const, team: 'LAL', position: 'G' }
const pitts = { id: 4, name: 'Kyle Pitts', league: 'nfl' as const, team: 'ATL', position: 'TE' }
const usage = (): LlmUsage => ({ calls: 0, promptTokens: 0, completionTokens: 0 })
const ctx = (over: Partial<ResolvedContext>): ResolvedContext => ({ ...emptyContext(), ...over })

describe('planTurn', () => {
  it("routes 'could the bucks win tonight' to the game preview without llm", async () => {
    const chat = vi.fn()
    const mil = { id: 13, abbr: 'MIL', name: 'Milwaukee Bucks', league: 'nba' as const }
    const game = { id: 32990, date: '2026-11-30', homeTeamId: 13, awayTeamId: 24, time: null }
    const plan = await planTurn('could the bucks win tonight', ctx({ league: 'nba', teams: [mil], game }), [], { chat, usage: usage() })
    expect(plan).toMatchObject({ intent: 'game_lookup', playbook: 'game_preview' })
    expect(chat).not.toHaveBeenCalled()
  })

  it('routes luka points line to nba_prop without llm', async () => {
    const chat = vi.fn()
    const plan = await planTurn(
      'any factors that favor luka over 50.5 points tonight',
      ctx({ league: 'nba', players: [luka], stat: 'pts', line: 50.5 }),
      [],
      { chat, usage: usage() }
    )
    expect(plan).toMatchObject({ intent: 'prop_research', playbook: 'nba_prop', stat: 'pts', line: 50.5 })
    expect(chat).not.toHaveBeenCalled()
  })

  it('routes pitts receptions to nfl_prop', async () => {
    const plan = await planTurn(
      'kyle pitts over 4 catches',
      ctx({ league: 'nfl', players: [pitts], stat: 'rec', line: 4 }),
      [],
      { chat: vi.fn(), usage: usage() }
    )
    expect(plan).toMatchObject({ intent: 'prop_research', playbook: 'nfl_prop', stat: 'rec', line: 4 })
  })

  it('routes a two-player prop comparison to the playbook', async () => {
    const other = { ...luka, id: 2, name: 'Austin Reaves' }
    const plan = await planTurn(
      'who is the safer play for 6 rebounds, luka or reaves',
      ctx({ league: 'nba', players: [luka, other], stat: 'reb', line: 6 }),
      [],
      { chat: vi.fn(), usage: usage() }
    )
    expect(plan).toMatchObject({ intent: 'prop_research', playbook: 'nba_prop' })
  })

  it('a follow-up to prop research stays on the playbook', async () => {
    const chat = vi.fn()
    const prev = { intent: 'prop_research' as const, playbook: 'nba_prop' as const, stat: 'pts', line: 30.5, window: null, needsSql: false }
    const plan = await planTurn('what about his rebounds', ctx({ league: 'nba', players: [luka], stat: 'reb' }), [], { chat, usage: usage() }, prev)
    expect(plan).toMatchObject({ intent: 'prop_research', playbook: 'nba_prop', stat: 'reb' })
    expect(chat).not.toHaveBeenCalled()
  })

  it('ambiguity short-circuits', async () => {
    const chat = vi.fn()
    const plan = await planTurn(
      'williams rebounds',
      ctx({ ambiguity: { prompt: 'Which Williams do you mean?', candidates: ['A', 'B'] } }),
      [],
      { chat, usage: usage() }
    )
    expect(plan).toMatchObject({ intent: 'chat', reply: 'Which Williams do you mean?', needsSql: false })
    expect(chat).not.toHaveBeenCalled()
  })

  it('answers a greeting without llm', async () => {
    const chat = vi.fn()
    const plan = await planTurn('hello', emptyContext(), [], { chat, usage: usage() })
    expect(plan.intent).toBe('chat')
    expect(plan.reply).toBeTruthy()
    expect(chat).not.toHaveBeenCalled()
  })

  it('routes streak questions to the streaks playbook', async () => {
    const plan = await planTurn('who has the longest active points streak in the nba', ctx({ league: 'nba', stat: 'pts' }), [], {
      chat: vi.fn(),
      usage: usage(),
    })
    expect(plan).toMatchObject({ intent: 'streaks', playbook: 'streaks' })
  })

  it("uses llm for 'who scored most last night' and returns freeform", async () => {
    const chat = vi.fn().mockResolvedValue({ intent: 'leaders', playbook: null, stat: 'pts', line: null, window: null, needsSql: true })
    const u = usage()
    const plan = await planTurn('who scored the most points in the nba last night', ctx({ league: 'nba', stat: 'pts' }), ['Q: hi', 'A: hey'], {
      chat,
      usage: u,
    })
    expect(plan).toMatchObject({ intent: 'leaders', playbook: null, needsSql: true })
    const opts = chat.mock.calls[0]![0]
    expect(opts.effort).toBe('low')
    expect(opts.usage).toBe(u)
    // Static instructions first, dynamic context last (prefix caching).
    expect(opts.messages.at(-1).content).toContain('who scored the most points')
    expect(opts.system).not.toContain('last night')
  })

  it('coerces mismatched playbook', async () => {
    const chat = vi.fn().mockResolvedValue({ intent: 'prop_research', playbook: 'nfl_prop', stat: 'pts', line: null, window: null, needsSql: false })
    const plan = await planTurn('how is jokic doing', ctx({ league: 'nba', players: [luka] }), [], { chat, usage: usage() })
    expect(plan.playbook).toBeNull()
    expect(plan.intent).toBe('freeform')
    expect(plan.needsSql).toBe(true)
  })
})
