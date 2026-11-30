import { describe, it, expect, vi } from 'vitest'
import { nflPropResearch } from '../src/sportquery/playbooks/nflProp'
import type { PlaybookDeps } from '../src/sportquery/playbooks/data'
import type { GameRow } from '../src/sportquery/playbooks/stats'
import { emptyContext, type TeamRef } from '../src/sportquery/types'

const ATL: TeamRef = { id: 201, abbr: 'ATL', name: 'Atlanta Falcons', league: 'nfl' }
const DET: TeamRef = { id: 210, abbr: 'DET', name: 'Detroit Lions', league: 'nfl' }
const pitts = { id: 4, name: 'Kyle Pitts', league: 'nfl' as const, team: 'ATL', position: 'TE' }

const log = (): GameRow[] =>
  [70, 40, 55, 20, 90, 30].map((y, i) => ({
    game_id: 700 + i,
    game_date: `2026-11-${String(23 - i * 3).padStart(2, '0')}`,
    season: 2026,
    is_home: i % 2 === 0,
    opponent_team_id: 220 + i,
    opponent: 'OPP',
    receiving_yards: y,
    receptions: [6, 3, 5, 2, 7, 3][i],
    targets: [9, 5, 7, 4, 10, 5][i],
    carries: 0,
    attempts: 0,
  }))

const deps = (): PlaybookDeps => ({
  todayEt: '2026-11-30',
  playerLog: vi.fn(async () => log()),
  propLine: vi.fn(async () => ({ line: 45.5, source: 'espn' as const, observedAt: '2026-11-29T12:00:00Z' })),
  nbaOppDefense: vi.fn(async () => null),
  nflOppAllowed: vi.fn(async () => ({ positionGroup: 'TE', allowedPerGame: 61.2, rank: 28, of: 32, asOf: '2026-11-23' })),
  teamStatus: vi.fn(async () => []),
  gameOdds: vi.fn(async () => null),
  news: vi.fn(async () => []),
  findGame: vi.fn(async () => null),
  findNextGame: vi.fn(async () => ({ id: 9500, date: '2026-12-06', homeTeamId: 210, awayTeamId: 201, time: null })),
  teamById: (id: number) => ({ 201: ATL, 210: DET })[id],
  teamByAbbr: () => ATL,
})

describe('nflPropResearch', () => {
  it('maps recyds and computes L3 targets', async () => {
    const d = deps()
    const b = await nflPropResearch(
      pitts,
      { ...emptyContext(), league: 'nfl', players: [pitts], stat: 'recyds' },
      { intent: 'prop_research', playbook: 'nfl_prop', stat: 'recyds', line: null, window: null, needsSql: false },
      d
    )
    expect(b.kind).toBe('nfl_prop')
    const hr = b.data.hitRates as { label: string; games: number; hits: number; avg: number }[]
    expect(hr.map((h) => h.label)).toEqual(['L3', 'L5', 'Season'])
    // L3 yards 70,40,55 vs 45.5 → 2/3, avg 55
    expect(hr[0]).toMatchObject({ games: 3, hits: 2, avg: 55 })
    // targets L3 = 9,5,7 → 7; season = 40/6 → 6.7
    expect(b.data.usage).toMatchObject({ l3Targets: 7, seasonTargets: 6.7 })
    expect((b.data.recent as { value: number }[]).map((r) => r.value)).toEqual([30, 90, 20, 55, 40, 70])
    expect(b.data.oppDefense).toMatchObject({ rank: 28, of: 32 })
    expect(d.nflOppAllowed).toHaveBeenCalledWith(210, 'TE', 'recyds', 2026)
    expect(b.data.game).toMatchObject({ date: '2026-12-06', isHome: false, isNextGame: true })
  })
})
