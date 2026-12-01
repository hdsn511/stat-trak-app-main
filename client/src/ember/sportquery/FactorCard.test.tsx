import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import FactorCard from './FactorCard'
import type { FactorBundle } from '@/services/sportqueryApi'

const prop: FactorBundle = {
  kind: 'nba_prop',
  title: 'Luka Dončić · PTS 30.5 @ HOU',
  asOf: { line: '2026-11-01T17:57:00Z' },
  stale: ['line'],
  data: {
    player: { id: 1, name: 'Luka Dončić', team: 'LAL' },
    stat: { key: 'pts', label: 'PTS', side: 'over' },
    opponent: { id: 9, abbr: 'HOU', name: 'Houston Rockets', league: 'nba' },
    game: { id: 1, date: '2026-11-30', time: null, isHome: false, isNextGame: false },
    line: { value: 30.5, source: 'espn', observedAt: '2026-11-01T17:57:00Z' },
    recent: Array.from({ length: 10 }, (_, i) => ({ date: `2026-11-${10 + i}`, opp: 'XXX', home: true, value: 25 + i })),
    hitRates: [
      { label: 'L5', games: 5, hits: 2, pct: 0.4, avg: 30.2 },
      { label: 'L10', games: 10, hits: 7, pct: 0.7, avg: 34.7 },
      { label: 'Season', games: 18, hits: 13, pct: 0.722, avg: 36.4 },
    ],
    vsOpponent: { opponent: 'HOU', games: 6, hits: 3, pct: 0.5, avg: 31.5 },
    homeAway: { side: 'away', games: 8, hits: 8, pct: 1, avg: 38.1 },
    rest: { days: 0, backToBack: true, gamesOnSameRest: 2, avgOnSameRest: 35.5, hitsOnSameRest: 1 },
    minutes: { l5Avg: 36.2, seasonAvg: 36.3 },
    oppDefense: { positionGroup: 'F', allowedPerGame: 41.6, rank: 8, of: 30, asOf: '2026-11-30' },
    availability: {
      player: null,
      teammatesOut: [{ name: 'Austin Reaves', status: 'Out', detail: 'hamstring', observedAt: '2026-11-30T14:00:00Z', withoutGames: 3, withoutAvg: 38 }],
      opponentsOut: [{ name: 'Fred VanVleet', status: 'Questionable', detail: 'knee', observedAt: '2026-11-30T13:00:00Z' }],
    },
    odds: null,
    news: [],
  },
}

describe('FactorCard', () => {
  it('opens the player view on the card stat and line', () => {
    const open = vi.fn()
    render(<FactorCard bundle={prop} onOpenPlayer={open} />)
    fireEvent.click(screen.getByRole('button', { name: /Luka Dončić/ }))
    expect(open).toHaveBeenCalledWith({ id: 1, name: 'Luka Dončić', league: 'nba', stat: 'points', line: 30.5 })
  })

  it('renders hit-rate cells and stale badge', () => {
    render(<FactorCard bundle={prop} />)
    expect(screen.getByText('Luka Dončić')).toBeInTheDocument()
    expect(screen.getByText('7/10')).toBeInTheDocument()
    expect(screen.getByText('13/18')).toBeInTheDocument()
    expect(screen.getByText('72%')).toBeInTheDocument()
    expect(screen.getByText(/Line last updated Nov 1/)).toBeInTheDocument()
    expect(screen.getByRole('img', { name: /cleared 30.5 in 4 of the last 10 games/i })).toBeInTheDocument()
  })

  it('lists the matchup factors and availability', () => {
    render(<FactorCard bundle={prop} />)
    expect(screen.getByText('3 of 6')).toBeInTheDocument() // vs HOU
    expect(screen.getByText(/#8 of 30/)).toBeInTheDocument()
    expect(screen.getByText(/Back-to-back/)).toBeInTheDocument()
    expect(screen.getByText('Austin Reaves')).toBeInTheDocument()
    expect(screen.getByText(/avg 38 in 3 games without him/)).toBeInTheDocument()
    expect(screen.getByText('Fred VanVleet')).toBeInTheDocument()
  })

  it('shows the reason for an empty bundle', () => {
    render(<FactorCard bundle={{ ...prop, stale: [], data: { player: { name: 'X' }, empty: true, reason: 'No games found for X.' } }} />)
    expect(screen.getByText('No games found for X.')).toBeInTheDocument()
  })

  it('renders a streak list', () => {
    render(
      <FactorCard
        bundle={{
          kind: 'streaks',
          title: 'NBA active streaks',
          asOf: { slate: '2026-11-30' },
          stale: [],
          data: { league: 'nba', slate: '2026-11-30', rows: [{ player_id: 1, name: 'Walker Kessler', team: 'LAL', opponent: 'HOU', stat: 'pts', rung: 10, depth: 15, l10_avg: 12.9, last10: [16, 12, 21, 10, 14, 10, 15, 10, 10, 11] }] },
        }}
      />
    )
    expect(screen.getByText('Walker Kessler')).toBeInTheDocument()
    expect(screen.getByText(/15 straight/)).toBeInTheDocument()
  })
})

describe('contextParts', () => {
  it('reads like the question was understood', async () => {
    const { contextParts } = await import('./contextParts')
    expect(
      contextParts({
        league: 'nba',
        players: [{ id: 1, name: 'Luka Dončić', league: 'nba', team: 'LAL' }],
        teams: [],
        opponent: { id: 9, abbr: 'HOU', name: 'Houston Rockets', league: 'nba' },
        game: null,
        nextGame: null,
        date: '2026-11-30',
        dateWord: 'tonight',
        stat: 'pts',
        line: 30.5,
        overUnder: 'over',
        ambiguity: null,
      })
    ).toEqual(['Luka Dončić', 'vs HOU', 'tonight', 'points over 30.5'])
  })
})

describe('FactorCard game preview', () => {
  it('shows both sides and links to the game view', async () => {
    const { MemoryRouter } = await import('react-router-dom')
    const game: FactorBundle = {
      kind: 'game_preview',
      title: 'SAS @ MIL',
      asOf: {},
      stale: [],
      data: {
        league: 'nba',
        game: { id: 32990, date: '2026-11-30', time: null, isNextGame: false },
        away: { team: 'SAS', record: { w: 17, l: 5, t: 0 }, last10: { games: 10, wins: 8, losses: 2 }, onRoad: { games: 11, wins: 8, losses: 3 }, injuries: [{ name: 'Victor Wembanyama', status: 'OUT' }] },
        home: { team: 'MIL', record: { w: 4, l: 18, t: 0 }, last10: { games: 10, wins: 2, losses: 8 }, atHome: { games: 13, wins: 2, losses: 11 }, injuries: [] },
        headToHead: { games: 0, homeWins: 0, awayWins: 0 },
        odds: { spreadHome: 8.5, total: 228.5, homeMl: 281, awayMl: -351 },
        offense: [{ stat: 'PTS', better: 'higher', away: { value: 116.8, rank: 6 }, home: { value: 109, rank: 26 } }],
        defense: [],
      },
    }
    render(<MemoryRouter><FactorCard bundle={game} /></MemoryRouter>)
    expect(screen.getByText('17-5')).toBeTruthy()
    expect(screen.getByText('-8.5')).toBeTruthy()
    expect(screen.getByRole('link', { name: /GAME VIEW/ }).getAttribute('href')).toBe('/game/nba/32990')
    expect(screen.getByText(/Victor Wembanyama \(SAS\)/)).toBeTruthy()
  })
})
