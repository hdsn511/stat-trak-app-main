import { describe, it, expect } from 'vitest'
import { mergeContext, lastGoodContext } from '../src/sportquery/state'
import { emptyContext, type ResolvedContext, type Trace } from '../src/sportquery/types'

const luka = { id: 1, name: 'Luka Dončić', league: 'nba' as const, team: 'LAL', position: 'G' }
const jokic = { id: 2, name: 'Nikola Jokić', league: 'nba' as const, team: 'DEN', position: 'C' }
const hou = { id: 102, abbr: 'HOU', name: 'Houston Rockets', league: 'nba' as const }
const game = { id: 9001, date: '2026-11-30', homeTeamId: 102, awayTeamId: 101, time: null }

const prev: ResolvedContext = {
  ...emptyContext(),
  league: 'nba',
  players: [luka],
  opponent: hou,
  game,
  date: '2026-11-30',
  dateWord: 'tonight',
  stat: 'pts',
  line: 50.5,
  overUnder: 'over',
}

describe('mergeContext', () => {
  it('pronoun follow-up inherits player and game', () => {
    const m = mergeContext(prev, emptyContext(), 'and how many minutes does he play')
    expect(m.players).toEqual([luka])
    expect(m.game).toEqual(game)
    expect(m.opponent).toEqual(hou)
    expect(m.stat).toBe('pts')
  })

  it('a new stat drops the old line', () => {
    const m = mergeContext(prev, { ...emptyContext(), league: 'nba', stat: 'reb' }, 'what about his rebounds')
    expect(m.stat).toBe('reb')
    expect(m.line).toBeNull()
    expect(m.players).toEqual([luka])
  })

  it('new player resets line and game', () => {
    const m = mergeContext(prev, { ...emptyContext(), league: 'nba', players: [jokic] }, 'and jokic?')
    expect(m.players).toEqual([jokic])
    expect(m.game).toBeNull()
    expect(m.opponent).toBeNull()
    expect(m.line).toBeNull()
    expect(m.stat).toBe('pts')
  })

  it('naming another league starts fresh', () => {
    const cur = { ...emptyContext(), league: 'nfl' as const }
    const m = mergeContext(prev, cur, 'who leads the nfl in rushing yards')
    expect(m.players).toEqual([])
    expect(m.league).toBe('nfl')
    expect(m.stat).toBeNull()
  })

  it('a fresh leaders question does not inherit the previous subject', () => {
    const cur = { ...emptyContext(), league: 'nba' as const, stat: 'pts', date: '2026-11-29', dateWord: 'last night' }
    const m = mergeContext(prev, cur, 'who scored the most points in the nba last night')
    expect(m.players).toEqual([])
    expect(m.game).toBeNull()
    expect(m.opponent).toBeNull()
    expect(m.line).toBeNull()
    expect(m.stat).toBe('pts')
  })

  it('a short follow-up still inherits', () => {
    expect(mergeContext(prev, emptyContext(), 'per game?').players).toEqual([luka])
    expect(mergeContext(prev, emptyContext(), 'who is it').players).toEqual([luka])
  })

  it('works with no previous context', () => {
    const cur = { ...emptyContext(), players: [luka] }
    expect(mergeContext(null, cur, 'luka')).toEqual(cur)
  })
})

describe('lastGoodContext', () => {
  const trace = (context: ResolvedContext): Trace => ({
    context, plan: null, sqlAttempts: [], llmCalls: 0, promptTokens: 0, completionTokens: 0, timings: [],
  })

  it('carries context across a zero-row turn', () => {
    const msgs = [
      { trace: trace(prev) },
      { trace: null },
      { trace: trace(emptyContext()) }, // the failed "who is it" turn
    ]
    expect(lastGoodContext(msgs)).toEqual(prev)
  })

  it('returns null when nothing was ever resolved', () => {
    expect(lastGoodContext([{ trace: null }])).toBeNull()
  })
})
