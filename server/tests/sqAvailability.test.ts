import { describe, it, expect } from 'vitest'
import fixture from './fixtures/espn-injuries-nba.json'
import { parseEspnInjuries } from '../src/jobs/syncPlayerStatus'

describe('parseEspnInjuries', () => {
  it('maps status and detail', () => {
    const rows = parseEspnInjuries(fixture, 'nba')
    expect(rows.length).toBeGreaterThan(0)
    const landale = rows.find((r) => r.espnAthleteId === '3146557')
    expect(landale).toMatchObject({
      espnTeamId: '1',
      status: 'Out',
      detail: "Landale (toe) has been ruled out for Sunday's game against the Knicks.",
      date: '2026-11-29T02:13Z',
    })
  })

  it('skips entries without athlete id', () => {
    const payload = {
      injuries: [{ id: '9', injuries: [{ status: 'Out', shortComment: 'x', date: '2026-01-01', athlete: { links: [] } }] }],
    }
    expect(parseEspnInjuries(payload, 'nba')).toEqual([])
  })

  it('skips players listed as Active', () => {
    const payload = {
      injuries: [{ id: '9', injuries: [{ status: 'Active', shortComment: 'cleared', date: '2026-01-01',
        athlete: { links: [{ href: 'https://www.espn.com/nfl/player/_/id/123/x' }] } }] }],
    }
    expect(parseEspnInjuries(payload, 'nfl')).toEqual([])
  })

  it('returns [] for a malformed payload', () => {
    expect(parseEspnInjuries(null, 'nba')).toEqual([])
    expect(parseEspnInjuries({ injuries: 'nope' }, 'nba')).toEqual([])
  })
})

describe('filterNews', () => {
  it('keeps only items about the given teams, newest first, max 3', async () => {
    const { filterNews } = await import('../src/sportquery/availability')
    const item = (id: string, teams: string[], published: string) =>
      ({ id, kind: 'injury', headline: id, description: null, published, url: null, teams, athlete: null }) as const
    const items = [
      item('a', ['LAL'], '2026-11-28T00:00Z'),
      item('b', ['BOS'], '2026-11-29T00:00Z'),
      item('c', ['HOU', 'LAL'], '2026-11-30T00:00Z'),
      item('d', ['HOU'], '2026-11-27T00:00Z'),
      item('e', ['HOU'], '2026-11-26T00:00Z'),
    ]
    expect(filterNews([...items], ['LAL', 'HOU']).map((i) => i.id)).toEqual(['c', 'a', 'd'])
  })
})
