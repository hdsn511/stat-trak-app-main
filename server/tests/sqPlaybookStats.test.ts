import { describe, it, expect } from 'vitest'
import { hitRate, restDays, statValue, windowed, positionGroup } from '../src/sportquery/playbooks/stats'

describe('hitRate', () => {
  it('counts overs strictly above the line', () => {
    expect(hitRate([31, 29, 30.5, 40], 30.5, 'over')).toEqual({ games: 4, hits: 2, pct: 0.5, avg: 32.6 })
  })

  it('counts unders strictly below the line', () => {
    expect(hitRate([3, 6, 7], 6, 'under')).toEqual({ games: 3, hits: 1, pct: 0.333, avg: 5.3 })
  })

  it('reports no hits without a line and handles empty input', () => {
    expect(hitRate([10, 20], null, 'over')).toEqual({ games: 2, hits: null, pct: null, avg: 15 })
    expect(hitRate([], 5, 'over')).toEqual({ games: 0, hits: 0, pct: null, avg: null })
  })
})

describe('statValue', () => {
  it('reads nba stats and combos pra', () => {
    const row = { pts: 30, reb: 8, ast: 9, fg3m: 4 }
    expect(statValue(row, 'pts')).toBe(30)
    expect(statValue(row, 'pra')).toBe(47)
    expect(statValue(row, 'pr')).toBe(38)
    expect(statValue(row, 'pa')).toBe(39)
    expect(statValue(row, 'ra')).toBe(17)
  })

  it('maps nfl prop keys to columns', () => {
    const row = { receiving_yards: 64, receptions: 5, passing_yards: null }
    expect(statValue(row, 'recyds')).toBe(64)
    expect(statValue(row, 'rec')).toBe(5)
    expect(statValue(row, 'payds')).toBeNull()
  })
})

describe('restDays / windowed / positionGroup', () => {
  it('restDays b2b = 0', () => {
    expect(restDays('2026-11-29', '2026-11-30')).toBe(0)
    expect(restDays('2026-11-27', '2026-11-30')).toBe(2)
  })

  it('windowed takes the most recent n', () => {
    expect(windowed([{ i: 1 }, { i: 2 }, { i: 3 }], 2)).toEqual([{ i: 1 }, { i: 2 }])
  })

  it('maps positions to G/F/C', () => {
    expect(positionGroup('PG')).toBe('G')
    expect(positionGroup('C')).toBe('C')
    expect(positionGroup('SF')).toBe('F')
    expect(positionGroup(null)).toBe('G')
  })
})

describe('marketLine', () => {
  it('turns a Kalshi "25+" rung into over 24.5; ESPN lines pass through', async () => {
    const { marketLine } = await import('../src/sportquery/playbooks/stats')
    expect(marketLine(25, 'kalshi')).toBe(24.5)
    expect(marketLine(24.5, 'espn')).toBe(24.5)
  })
})
