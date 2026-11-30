import { describe, it, expect, vi } from 'vitest'
import { nbaPropResearch } from '../src/sportquery/playbooks/nbaProp'
import type { PlaybookDeps } from '../src/sportquery/playbooks/data'
import type { GameRow } from '../src/sportquery/playbooks/stats'
import { emptyContext, type Plan, type ResolvedContext, type TeamRef } from '../src/sportquery/types'

const TODAY = '2026-11-30'
const LAL: TeamRef = { id: 101, abbr: 'LAL', name: 'Los Angeles Lakers', league: 'nba' }
const HOU: TeamRef = { id: 102, abbr: 'HOU', name: 'Houston Rockets', league: 'nba' }
const luka = { id: 1, name: 'Luka Dončić', league: 'nba' as const, team: 'LAL', position: 'PG' }
const game = { id: 9001, date: TODAY, homeTeamId: 102, awayTeamId: 101, time: null }

/** 20 games, newest first, every other day back from 2026-11-29; pts 20..39 (newest = 39). */
function log(): GameRow[] {
  return Array.from({ length: 20 }, (_, i) => {
    const d = new Date(Date.parse('2026-11-29T12:00:00Z') - i * 2 * 86_400_000).toISOString().slice(0, 10)
    return {
      game_id: 500 + i,
      game_date: d,
      season: 2026,
      is_home: i % 2 === 0,
      opponent_team_id: i % 5 === 0 ? 102 : 110 + i,
      opponent: i % 5 === 0 ? 'HOU' : 'XXX',
      minutes: 36,
      pts: 39 - i,
      reb: 8,
      ast: 9,
      fg3m: 3,
    }
  })
}

const reavesLog = (): GameRow[] => log().filter((_, i) => i >= 3).map((r) => ({ ...r, minutes: 32 })) // missed the 3 newest
const benchLog = (): GameRow[] => log().map((r) => ({ ...r, minutes: 8 }))

function deps(over: Partial<PlaybookDeps> = {}): PlaybookDeps {
  return {
    todayEt: TODAY,
    playerLog: vi.fn(async (_lg, id: number) => (id === 1 ? log() : id === 50 ? reavesLog() : id === 51 ? benchLog() : [])),
    propLine: vi.fn(async () => ({ line: 31.5, source: 'kalshi' as const, observedAt: '2026-11-30T15:00:00Z' })),
    nbaOppDefense: vi.fn(async () => ({ positionGroup: 'G', allowedPerGame: 27.4, rank: 25, of: 30, asOf: '2026-11-30' })),
    nflOppAllowed: vi.fn(async () => null),
    teamStatus: vi.fn(async () => [
      { player_id: 50, name: 'Austin Reaves', position: 'G', team: 'LAL', team_id: 101, status: 'Out', detail: 'hamstring', observed_at: '2026-11-30T14:00:00Z' },
      { player_id: 51, name: 'Bench Guy', position: 'F', team: 'LAL', team_id: 101, status: 'Out', detail: 'illness', observed_at: '2026-11-30T14:00:00Z' },
      { player_id: 60, name: 'Fred VanVleet', position: 'G', team: 'HOU', team_id: 102, status: 'Questionable', detail: 'knee', observed_at: '2026-11-30T13:00:00Z' },
    ]),
    gameOdds: vi.fn(async () => ({ spreadHome: 2.5, total: 231.5, observedAt: '2026-11-30T12:00:00Z' })),
    news: vi.fn(async () => [{ headline: 'Reaves out vs Rockets', published: '2026-11-30T10:00:00Z' }]),
    findGame: vi.fn(async (teamId: number, date: string) => (teamId === 101 && date === TODAY ? game : null)),
    findNextGame: vi.fn(async () => ({ id: 9100, date: '2026-12-02', homeTeamId: 101, awayTeamId: 102, time: null })),
    teamById: (id: number) => ({ 101: LAL, 102: HOU })[id],
    teamByAbbr: (_lg, abbr: string) => ({ LAL, HOU })[abbr as 'LAL' | 'HOU'],
    ...over,
  }
}

const ctx = (over: Partial<ResolvedContext> = {}): ResolvedContext => ({
  ...emptyContext(),
  league: 'nba',
  players: [luka],
  opponent: HOU,
  game,
  date: TODAY,
  dateWord: 'tonight',
  stat: 'pts',
  overUnder: 'over',
  ...over,
})
const plan: Plan = { intent: 'prop_research', playbook: 'nba_prop', stat: 'pts', line: null, window: null, needsSql: false }

describe('nbaPropResearch', () => {
  it('builds all keys', async () => {
    const b = await nbaPropResearch(luka, ctx(), plan, deps())
    expect(b.kind).toBe('nba_prop')
    expect(Object.keys(b.data).sort()).toEqual(
      ['availability', 'game', 'homeAway', 'hitRates', 'line', 'minutes', 'news', 'odds', 'oppDefense', 'opponent', 'player', 'recent', 'rest', 'stat', 'vsOpponent'].sort()
    )
    const hr = b.data.hitRates as { label: string; games: number; hits: number; avg: number }[]
    expect(hr.map((h) => h.label)).toEqual(['L5', 'L10', 'L20', 'Season'])
    // L5 pts = 39,38,37,36,35 vs 31.5 → 5/5, avg 37
    expect(hr[0]).toMatchObject({ games: 5, hits: 5, avg: 37 })
    // Last 10 games for the strip, oldest first: pts 30..39
    const recent = b.data.recent as { date: string; opp: string; value: number }[]
    expect(recent).toHaveLength(10)
    expect(recent[0]).toMatchObject({ value: 30 })
    expect(recent[9]).toMatchObject({ date: '2026-11-29', opp: 'HOU', value: 39 })
    expect(b.data.line).toEqual({ value: 31.5, source: 'kalshi', observedAt: '2026-11-30T15:00:00Z' })
    expect(b.data.game).toMatchObject({ date: TODAY, isHome: false, isNextGame: false })
    // vs HOU: games i=0,5,10,15 → pts 39,34,29,24 → 2 over 31.5
    expect(b.data.vsOpponent).toMatchObject({ games: 4, hits: 2 })
    expect(b.data.rest).toMatchObject({ days: 0, backToBack: true })
    expect(b.data.oppDefense).toMatchObject({ rank: 25, of: 30, positionGroup: 'G' })
    // Lakers are away, home spread +2.5 → Lakers -2.5
    expect(b.data.odds).toMatchObject({ spread: -2.5, total: 231.5 })
  })

  it('user line overrides market line', async () => {
    const d = deps()
    const b = await nbaPropResearch(luka, ctx({ line: 50.5 }), { ...plan, line: 50.5 }, d)
    expect(b.data.line).toEqual({ value: 50.5, source: 'user', observedAt: null })
    expect(d.propLine).not.toHaveBeenCalled()
    expect((b.data.hitRates as { hits: number }[])[0]!.hits).toBe(0)
  })

  it('no game today uses next game', async () => {
    const b = await nbaPropResearch(luka, ctx({ game: null, opponent: null }), plan, deps({ findGame: vi.fn(async () => null) }))
    expect(b.data.game).toMatchObject({ date: '2026-12-02', isHome: true, isNextGame: true })
    expect((b.data.opponent as TeamRef).abbr).toBe('HOU')
  })

  it('flags stale sources', async () => {
    const b = await nbaPropResearch(
      luka,
      ctx(),
      plan,
      deps({ propLine: vi.fn(async () => ({ line: 31.5, source: 'espn' as const, observedAt: '2026-11-01T17:57:00Z' })) })
    )
    expect(b.stale).toEqual(['line'])
    expect(b.asOf.line).toBe('2026-11-01T17:57:00Z')
  })

  it('withoutAvg only for teammates >= 20 min', async () => {
    const b = await nbaPropResearch(luka, ctx(), plan, deps())
    const av = b.data.availability as { teammatesOut: { name: string; withoutAvg: number; withoutGames: number }[]; opponentsOut: { name: string }[] }
    expect(av.teammatesOut.map((t) => t.name)).toEqual(['Austin Reaves'])
    // Reaves missed the 3 newest games: pts 39,38,37 → 38
    expect(av.teammatesOut[0]).toMatchObject({ withoutGames: 3, withoutAvg: 38 })
    expect(av.opponentsOut.map((o) => o.name)).toEqual(['Fred VanVleet'])
  })

  it('returns an empty bundle when the player has no games', async () => {
    const b = await nbaPropResearch(luka, ctx(), plan, deps({ playerLog: vi.fn(async () => []) }))
    expect(b.data.empty).toBe(true)
  })
})
