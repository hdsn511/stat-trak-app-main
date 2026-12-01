import type { EntityRef, League, TeamRef } from '../types'

/**
 * Pure text parsing for the resolver: date words, stat + line, league hints.
 * Everything here is deterministic so the model never has to guess "tonight",
 * "which sport" or "what line" — the three things it got wrong most often.
 */

const DAY = 86_400_000
const toDate = (iso: string) => new Date(`${iso}T12:00:00Z`)
const iso = (d: Date) => d.toISOString().slice(0, 10)
const shift = (isoDate: string, days: number) => iso(new Date(toDate(isoDate).getTime() + days * DAY))

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/** Pick the year that puts month/day closest to today (Nov 15 asked in March = last November). */
function nearestYear(todayEt: string, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  const year = Number(todayEt.slice(0, 4))
  const candidate = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  const diffDays = (toDate(candidate).getTime() - toDate(todayEt).getTime()) / DAY
  if (Number.isNaN(diffDays)) return null
  return diffDays > 60 ? `${year - 1}${candidate.slice(4)}` : candidate
}

export function parseDateWords(text: string, todayEt: string): { date: string | null; word: string | null } {
  const t = text.toLowerCase()
  if (/\blast night\b/.test(t)) return { date: shift(todayEt, -1), word: 'last night' }
  if (/\byesterday\b/.test(t)) return { date: shift(todayEt, -1), word: 'yesterday' }
  if (/\btonight\b|\btonite\b|\btn\b/.test(t)) return { date: todayEt, word: 'tonight' }
  if (/\btoday\b/.test(t)) return { date: todayEt, word: 'today' }
  if (/\btomorrow\b/.test(t)) return { date: shift(todayEt, 1), word: 'tomorrow' }

  const named = t.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/)
  if (named) {
    const date = nearestYear(todayEt, MONTHS.indexOf(named[1]!) + 1, Number(named[2]))
    if (date) return { date, word: named[0] }
  }
  const numeric = t.match(/\b(\d{1,2})\/(\d{1,2})\b/)
  if (numeric) {
    const date = nearestYear(todayEt, Number(numeric[1]), Number(numeric[2]))
    if (date) return { date, word: numeric[0] }
  }

  const wd = WEEKDAYS.findIndex((d) => new RegExp(`\\b${d}\\b`).test(t))
  if (wd !== -1) {
    const todayIdx = toDate(todayEt).getUTCDay()
    return { date: shift(todayEt, (wd - todayIdx + 7) % 7), word: WEEKDAYS[wd]! }
  }
  return { date: null, word: null }
}

type StatPattern = [stat: string, re: RegExp]

// Combos first: "points and rebounds" must not stop at "points".
const NBA_STATS: StatPattern[] = [
  ['pra', /\b(pra|pts\s*\+\s*reb\s*\+\s*ast|points,?\s*rebounds,?\s*(?:and|&|\+)\s*assists)\b/],
  ['pr', /\b(pts\s*\+\s*reb|points\s*(?:and|&|\+)\s*rebounds)\b/],
  ['pa', /\b(pts\s*\+\s*ast|points\s*(?:and|&|\+)\s*assists)\b/],
  ['ra', /\b(reb\s*\+\s*ast|rebounds\s*(?:and|&|\+)\s*assists)\b/],
  ['fg3m', /\b(3pm|3pt|3pts|threes|3s|three[- ]?pointers?|3[- ]pointers?|triples)\b/],
  ['pts', /\b(points?|pts|scoring)\b/],
  ['reb', /\b(rebounds?|reb|rebs|boards)\b/],
  ['ast', /\b(assists?|ast|asts|dimes)\b/],
]

const NFL_STATS: StatPattern[] = [
  ['payds', /\b(passing|pass)\s*(yards|yds)\b/],
  ['patd', /\b((passing|pass)\s*(tds?|touchdowns?)|td passes)\b/],
  ['ruyds', /\b(rushing|rush)\s*(yards|yds)\b/],
  ['recyds', /\b(receiving|rec)\s*(yards|yds)\b/],
  ['rec', /\b(receptions?|catches|recs?)\b/],
]

const NUM = String.raw`(\d+(?:\.\d+)?)`

function findStat(t: string, patterns: StatPattern[]): { stat: string; index: number; end: number } | null {
  for (const [stat, re] of patterns) {
    const m = re.exec(t)
    if (m) return { stat, index: m.index, end: m.index + m[0].length }
  }
  return null
}

export function parseStatLine(
  text: string,
  league: League | null
): { stat: string | null; line: number | null; overUnder: 'over' | 'under' | null } {
  const t = text.toLowerCase()
  const sets = league === 'nba' ? [NBA_STATS] : league === 'nfl' ? [NFL_STATS] : league ? [] : [NFL_STATS, NBA_STATS]
  let found: ReturnType<typeof findStat> = null
  for (const s of sets) if ((found = findStat(t, s))) break

  const ou = t.match(new RegExp(String.raw`\b(over|under|o|u)\s*${NUM}`))
  const overUnder = ou ? (ou[1]!.startsWith('o') ? 'over' : 'under') : /\bover\b/.test(t) ? 'over' : /\bunder\b/.test(t) ? 'under' : null
  if (!found) return { stat: null, line: null, overUnder }

  let line: number | null = ou ? Number(ou[2]) : null
  if (line === null) {
    // "4 catches", "6 rebounds", "50.5 pts" — the number right before the stat.
    const before = t.slice(0, found.index).match(new RegExp(String.raw`${NUM}\+?\s*(?:\w+\s+)?$`))
    // A window ("last 5 games") is not a line.
    if (before && !/\b(last|past|top|l)\s*$/.test(t.slice(0, found.index - before[0].length))) line = Number(before[1])
  }
  if (line === null) {
    // "receiving yards line of 64.5", "points prop 28.5"
    const after = t.slice(found.end).match(new RegExp(String.raw`^\s*(?:line|prop)?\s*(?:of|at|is)?\s*${NUM}`))
    if (after) line = Number(after[1])
  }
  return { stat: found.stat, line: line === null ? null : userLine(line), overUnder }
}

/**
 * A user's whole-number line means "N or more": "6 reb", "6+ reb" and
 * "over 6 reb" all mean over 5.5, never 7+. Half-point lines stay as typed.
 */
export function userLine(n: number): number {
  return Number.isInteger(n) ? n - 0.5 : n
}

/** A question about a team's game itself: who wins, the spread, the preview. */
export const GAME_WORDS = /\b(win|wins|winning|beat|beats|lose|loses|losing|cover|covers|spread|moneyline|ml|favou?red|underdogs?|upset|preview|matchup|who wins|chances?)\b/i

const LEAGUE_WORD = /\b(nba|mlb|nfl|nhl)\b/
const STAT_LEAGUE: [League, RegExp][] = [
  ['nfl', /\b(yards|yds|touchdowns?|tds?|receptions?|catches|sacks?|interceptions?|passing|rushing|receiving|quarterbacks?|qbs?|wide receivers?|tight ends?|running backs?)\b/],
  ['mlb', /\b(era|strikeouts?|homers?|home runs?|rbis?|batting|pitchers?|innings|whip|ops|stolen bases?|hitters?|at.?bats?|world series)\b/],
  ['nhl', /\b(goals?|saves?|shots on goal|sog|power play|goalies?|hat tricks?|plus.?minus)\b/],
  ['nba', /\b(rebounds?|assists?|threes|3pm|3s|pra|dimes|boards|triple.?doubles?|double.?doubles?|points?|pts|3pt|3pters?|3pa|three.?pointers?)\b/],
]

/** League named outright, or implied by a sport-specific stat word. */
export function leagueHint(text: string): League | null {
  const t = text.toLowerCase()
  const named = t.match(LEAGUE_WORD)
  if (named) return named[1] as League
  for (const [league, re] of STAT_LEAGUE) if (re.test(t)) return league
  return null
}

export function inferLeague(players: EntityRef[], teams: TeamRef[], text: string): League | null {
  const named = text.toLowerCase().match(LEAGUE_WORD)
  if (named) return named[1] as League
  const pl = [...new Set(players.map((p) => p.league))]
  if (pl.length === 1) return pl[0]!
  const tl = [...new Set(teams.map((t) => t.league))]
  if (tl.length === 1 && pl.length === 0) return tl[0]!
  return leagueHint(text)
}
