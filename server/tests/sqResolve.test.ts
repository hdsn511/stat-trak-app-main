import { describe, it, expect, vi } from 'vitest'
import { buildIndex, matchEntities } from '../src/sportquery/resolve/entities'
import { parseDateWords, parseStatLine, inferLeague } from '../src/sportquery/resolve/text'
import { resolve } from '../src/sportquery/resolve'
import type { GameRef } from '../src/sportquery/types'

const P = (id: number, name: string, team: string, league: string, weight = 100, position: string | null = null) =>
  ({ id, name, team, league, position, weight })
const T = (id: number, abbr: string, name: string, city: string, league: string) => ({ id, abbr, name, city, league })

export const idx = buildIndex(
  [
    P(1, 'Luka Dončić', 'LAL', 'nba', 900, 'G'),
    P(2, 'Luka Garza', 'MIN', 'nba', 120, 'C'),
    P(3, 'Alperen Şengün', 'HOU', 'nba', 800, 'C'),
    P(4, 'Kyle Pitts', 'ATL', 'nfl', 300, 'TE'),
    P(5, 'Malik Nabers', 'NYG', 'nfl', 400, 'WR'),
    P(6, 'Isaiah Likely', 'BAL', 'nfl', 200, 'TE'),
    P(7, 'Cedric Coward', 'MEM', 'nba', 500, 'G'),
    P(8, 'Cam Spencer', 'MEM', 'nba', 300, 'G'),
    P(9, 'Jeremiah Fears', 'NOP', 'nba', 600, 'G'),
    P(10, 'Jalen Williams', 'OKC', 'nba', 700, 'G'),
    P(11, 'Garrett Williams', 'ARI', 'nfl', 650, 'CB'),
    P(12, 'Félix Hernández', 'SEA', 'mlb', 50, 'P'),
    P(13, 'Tryston Colon', 'NYM', 'mlb', 10, 'P'),
    P(14, 'Bub Means', 'NO', 'nfl', 10, 'WR'),
    P(15, 'Zach Aston-Reese', 'TOR', 'nhl', 10, 'C'),
    P(16, 'Nikola Jokić', 'DEN', 'nba', 900, 'C'),
    P(17, 'Ryan Wingo', 'NYG', 'nfl', 10, 'WR'),
  ],
  [
    T(101, 'LAL', 'Los Angeles Lakers', 'Los Angeles', 'nba'),
    T(102, 'HOU', 'Houston Rockets', 'Houston', 'nba'),
    T(103, 'LAC', 'LA Clippers', 'LA', 'nba'),
    T(104, 'CLE', 'Cleveland Cavaliers', 'Cleveland', 'nba'),
    T(105, 'MEM', 'Memphis Grizzlies', 'Memphis', 'nba'),
    T(106, 'MIN', 'Minnesota Timberwolves', 'Minnesota', 'nba'),
    T(107, 'OKC', 'Oklahoma City Thunder', 'Oklahoma City', 'nba'),
    T(108, 'NOP', 'New Orleans Pelicans', 'New Orleans', 'nba'),
    T(201, 'ATL', 'Atlanta Falcons', 'Atlanta', 'nfl'),
    T(202, 'NYG', 'New York Giants', 'New York', 'nfl'),
    T(203, 'BAL', 'Baltimore Ravens', 'Baltimore', 'nfl'),
    T(204, 'HOU', 'Houston Texans', 'Houston', 'nfl'),
    T(205, 'ARI', 'Arizona Cardinals', 'Arizona', 'nfl'),
    T(301, 'SEA', 'Seattle Mariners', 'Seattle', 'mlb'),
  ]
)

const TODAY = '2026-11-30'
const game: GameRef = { id: 9001, date: TODAY, homeTeamId: 102, awayTeamId: 101, time: '2026-12-01T01:00:00Z' }
const deps = (over: Partial<Parameters<typeof resolve>[2]> = {}) => ({
  index: idx,
  todayEt: TODAY,
  findGame: vi.fn(async (teamId: number, date: string) => (teamId === 101 && date === TODAY ? game : null)),
  findNextGame: vi.fn(async () => ({ id: 9100, date: '2026-12-02', homeTeamId: 105, awayTeamId: 104, time: null })),
  ...over,
})

describe('matchEntities', () => {
  it('resolves luka with accent-less typo', () => {
    const m = matchEntities('luka doncik points', idx)
    expect(m.players[0]!.id).toBe(1)
  })

  it('finds two players in one question', () => {
    const m = matchEntities('safer play for 6 rebounds, cedric coward or cam spencer', idx)
    expect(m.players.map((p) => p.id).sort()).toEqual([7, 8])
  })

  it('maps nicknames to teams', () => {
    expect(matchEntities('vs the cavs', idx).teams.map((t) => t.abbr)).toEqual(['CLE'])
    expect(matchEntities('against the clippers', idx).teams.map((t) => t.abbr)).toEqual(['LAC'])
  })

  it('does not treat common words as team abbreviations', () => {
    expect(matchEntities('what was his min total', idx).teams).toEqual([])
  })

  it('follow-up chatter and stat abbreviations are not names', () => {
    for (const q of ['try again', 'i mean this season', 'how about ast allowed', 'well do the math', 'could they win tonight'])
      expect(matchEntities(q, idx).players, q).toEqual([])
  })

  it('a short prefix that is most of the name still matches ("jok")', () => {
    expect(matchEntities('jok rebounds', idx).players.map((p) => p.id)).toEqual([16])
  })

  it('ordinary phrases are not names ("look like" is not Likely)', () => {
    const m = matchEntities('kyle pitts over 4 catches, what does it look like', idx)
    expect(m.players.map((p) => p.id)).toEqual([4])
  })

  it('an unmatched first name rejects a surname-only match', () => {
    const m = matchEntities('how good was garrett hernandez', idx)
    expect(m.players).toEqual([])
    expect(m.ambiguous).toEqual([])
  })

  it('an unmatched surname rejects a first-name-only match', () => {
    const m = matchEntities('how good was luka pitts', idx)
    expect(m.players).toEqual([])
    expect(m.ambiguous).toEqual([])
  })

  it('a non-name neighbour does not reject a match', () => {
    expect(matchEntities('spencer triple double watch', idx).players.map((p) => p.id)).toEqual([8])
  })

  it('zero weights never break a tie', () => {
    const flat = buildIndex(
      [P(1, 'Jalen Williams', 'OKC', 'nba', 0), P(2, 'Mark Williams', 'PHX', 'nba', 0)],
      []
    )
    const m = matchEntities('williams rebounds', flat, 'nba')
    expect(m.players).toEqual([])
    expect(m.ambiguous[0]!.map((p) => p.id).sort()).toEqual([1, 2])
  })
})

describe('parseDateWords', () => {
  it('maps tonight/yesterday/tomorrow and weekdays', () => {
    expect(parseDateWords('luka tonight', TODAY)).toEqual({ date: TODAY, word: 'tonight' })
    expect(parseDateWords('who scored most last night', TODAY)).toEqual({ date: '2026-11-29', word: 'last night' })
    expect(parseDateWords('tomorrow', TODAY).date).toBe('2026-12-01')
    expect(parseDateWords('on wednesday', TODAY).date).toBe('2026-12-02') // 2026-11-30 is a Monday
    expect(parseDateWords('his game on Nov 15', TODAY).date).toBe('2026-11-15')
    expect(parseDateWords('no date here', TODAY)).toEqual({ date: null, word: null })
  })
})

describe('parseStatLine', () => {
  it("reads a whole-number line as N or more: '6 reb' / '6+ reb' -> over 5.5", () => {
    expect(parseStatLine('jokic 6 reb tonight', 'nba').line).toBe(5.5)
    expect(parseStatLine('jokic 6+ rebounds', 'nba').line).toBe(5.5)
    expect(parseStatLine('jokic over 6 rebounds', 'nba').line).toBe(5.5)
  })

  it('parses 50.5 points line', () => {
    expect(parseStatLine('luka over 50.5 points tonight', 'nba')).toEqual({ stat: 'pts', line: 50.5, overUnder: 'over' })
  })

  it("parses '4 catches' as rec 4+ (over 3.5) for nfl", () => {
    expect(parseStatLine('kyle pitts over 4 catches', 'nfl')).toEqual({ stat: 'rec', line: 3.5, overUnder: 'over' })
  })

  it('reads combos and ignores window numbers', () => {
    expect(parseStatLine('pts+reb+ast last 10 games', 'nba')).toEqual({ stat: 'pra', line: null, overUnder: null })
    expect(parseStatLine('his receiving yards line of 64.5', 'nfl')).toEqual({ stat: 'recyds', line: 64.5, overUnder: null })
  })
})

describe('inferLeague', () => {
  it('yards implies nfl', () => {
    expect(inferLeague([], [], 'who has the most rushing yards')).toBe('nfl')
    expect(inferLeague([], [], 'who made the most 3pters last season')).toBe('nba')
    expect(inferLeague([], [], 'show me the best hitters this week')).toBe('mlb')
  })
})

describe('resolve', () => {
  it('rockets nickname resolves opponent and tonight finds game via findGame', async () => {
    const d = deps()
    const ctx = await resolve('any factors favor luka doncic over 50.5 points tonight vs the rockets', null, d)
    expect(ctx.players.map((p) => p.id)).toEqual([1])
    expect(ctx.league).toBe('nba')
    expect(ctx.game?.id).toBe(9001)
    expect(ctx.opponent?.abbr).toBe('HOU')
    expect(ctx.opponent?.league).toBe('nba')
    expect(ctx.stat).toBe('pts')
    expect(ctx.line).toBe(50.5)
    expect(d.findGame).toHaveBeenCalledWith(101, TODAY)
  })

  it('tonight with no game yields nextGame', async () => {
    const ctx = await resolve('cedric coward rebounds tonight', null, deps())
    expect(ctx.game).toBeNull()
    expect(ctx.nextGame?.date).toBe('2026-12-02')
    expect(ctx.opponent?.abbr).toBe('CLE')
  })

  it('ambiguous surname across leagues asks', async () => {
    const ctx = await resolve('how has williams been playing', null, deps())
    expect(ctx.ambiguity).not.toBeNull()
    expect(ctx.ambiguity!.candidates).toEqual(
      expect.arrayContaining(['Jalen Williams (OKC, NBA)', 'Garrett Williams (ARI, NFL)'])
    )
  })

  it('a stat word settles a cross-league surname', async () => {
    const ctx = await resolve('williams rebounds last 5 games', null, deps())
    expect(ctx.ambiguity).toBeNull()
    expect(ctx.players[0]!.id).toBe(10)
  })

  it('a much bigger role breaks a same-league first-name tie', async () => {
    const ctx = await resolve('luka points', null, deps())
    expect(ctx.ambiguity).toBeNull()
    expect(ctx.players[0]!.id).toBe(1)
  })
})
