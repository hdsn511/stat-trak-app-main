import { describe, it, expect } from 'vitest'
import { checkGrounded, extractNumbers, hasPlaceholder } from '../src/sportquery/verify'

describe('extractNumbers', () => {
  it('reads decimals, percents and window numbers', () => {
    const got = extractNumbers('Hit **7 of 10** (70%) at 28.4 avg in his L10').map((n) => n.raw)
    expect(got).toEqual(['7', '10', '70%', '28.4', '10'])
  })
})

describe('checkGrounded', () => {
  it('typed line 50.5 is grounded when in question source', () => {
    expect(checkGrounded('He cleared **50.5** twice.', ['luka over 50.5 points?']).ok).toBe(true)
  })

  it('70% grounded from 0.7', () => {
    expect(checkGrounded('He hits it **70%** of the time.', [{ pct: 0.7 }]).ok).toBe(true)
  })

  it('7 of 10 grounded from hits/games', () => {
    expect(checkGrounded('Over in **7 of 10**.', [{ hits: 7, games: 10 }]).ok).toBe(true)
  })

  it('Nov 15 grounded from date', () => {
    expect(checkGrounded('He scored 41 on Nov 15.', [{ game_date: '2026-11-15', pts: 41 }]).ok).toBe(true)
  })

  it('rounded display of a longer value is grounded', () => {
    expect(checkGrounded('Averaging **31.3** points.', [{ avg: 31.2667 }]).ok).toBe(true)
  })

  it('invented 28.4 is ungrounded', () => {
    const r = checkGrounded('He averages **28.4** points.', [{ avg: 31.2 }])
    expect(r.ok).toBe(false)
    expect(r.ungrounded).toEqual(['28.4'])
  })

  it('ignores 0, 1 and ordinals', () => {
    expect(checkGrounded('Ranked 1st, 0 misses, 1 game, 3rd best.', [{}]).ok).toBe(true)
  })

  it('walks nested factor bundles', () => {
    const bundle = { data: { hitRates: [{ label: 'L5', games: 5, hits: 4, pct: 0.8 }] } }
    expect(checkGrounded('Over in 4 of his last 5 (80%).', [bundle]).ok).toBe(true)
  })
})

describe('hasPlaceholder', () => {
  it('catches template leaks', () => {
    expect(hasPlaceholder('Avg: {avg_pts_last_10}')).toBe(true)
    expect(hasPlaceholder('averages X.Y targets')).toBe(true)
    expect(hasPlaceholder('rank {{opp_rank}}')).toBe(true)
    expect(hasPlaceholder('across Z games')).toBe(true)
    expect(hasPlaceholder('He averages **31.2** points.')).toBe(false)
  })
})
