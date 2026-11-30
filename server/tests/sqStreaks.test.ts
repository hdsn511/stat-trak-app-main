import { describe, it, expect, vi } from 'vitest'

const row = (player_id: number, name: string, team: string, stat: string, depth: number) => ({
  player_id, name, team, ext_id: null, opponent: 'OPP', stat, rung: 20, depth, margin: 1, l10_avg: 25,
  last10: [20, 21, 22, 23, 24, 25, 26, 27, 28, 29], price: 0.6, matchup: null,
})

vi.mock('../src/services/nbaWatch', () => ({
  buildStreakWatch: vi.fn(async () => ({
    date: '2026-11-30',
    rows: [row(1, 'Luka Dončić', 'LAL', 'pts', 9), row(2, 'Nikola Jokić', 'DEN', 'reb', 12), row(3, 'Austin Reaves', 'LAL', 'ast', 5)],
  })),
}))

import { streakBundle } from '../src/sportquery/playbooks/streaks'
import { emptyContext } from '../src/sportquery/types'

describe('streakBundle', () => {
  it('lists the slate streaks, deepest first', async () => {
    const b = await streakBundle({ ...emptyContext(), league: 'nba' })
    expect(b.kind).toBe('streaks')
    const rows = b.data.rows as { name: string; depth: number }[]
    expect(rows.map((r) => r.name)).toEqual(['Nikola Jokić', 'Luka Dončić', 'Austin Reaves'])
    expect(b.asOf.slate).toBe('2026-11-30')
  })

  it('filters to the players, team and stat in context', async () => {
    const luka = { id: 1, name: 'Luka Dončić', league: 'nba' as const, team: 'LAL' }
    expect(((await streakBundle({ ...emptyContext(), league: 'nba', players: [luka] })).data.rows as unknown[]).length).toBe(1)
    const lal = { id: 101, abbr: 'LAL', name: 'Lakers', league: 'nba' as const }
    expect(((await streakBundle({ ...emptyContext(), league: 'nba', teams: [lal] })).data.rows as unknown[]).length).toBe(2)
    expect(((await streakBundle({ ...emptyContext(), league: 'nba', stat: 'reb' })).data.rows as { name: string }[])[0]!.name).toBe('Nikola Jokić')
  })
})
