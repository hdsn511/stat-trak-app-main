import { supabaseAdmin } from '../../config/supabaseAdmin'
import { runReadOnly } from '../../services/sportqueryDB'
import { fold, sim } from '../../services/sportqueryHints'
import { layered } from '../cache'
import type { EntityRef, League, TeamRef } from '../types'

/**
 * Deterministic entity matching: players and teams named in a question.
 *
 * The index is every player and team in all four leagues plus a per-player
 * "weight" (this season's playing-time volume), built once per container and
 * cached. Weight only breaks ties inside one league — "luka" means the
 * starter, not the backup — and never across leagues, where we ask instead.
 */

export interface IndexedPlayer {
  ref: EntityRef
  parts: string[]
  weight: number
}

export interface IndexedTeam {
  ref: TeamRef
  phrases: string[]
}

export interface EntityIndex {
  players: IndexedPlayer[]
  teams: IndexedTeam[]
  teamById: Map<number, TeamRef>
  teamByAbbr: Map<string, TeamRef> // `${league}:${ABBR}`
  /** Every word that appears in some player's name. */
  nameParts: Set<string>
}

export interface RawPlayer {
  id: number
  name: string
  team: string | null
  league: string
  position: string | null
  weight: number
}

export interface RawTeam {
  id: number
  abbr: string
  name: string
  city: string | null
  league: string
}

// Nicknames people actually type, beyond each team's own name.
const TEAM_ALIASES: Record<string, [League, string]> = {
  cavs: ['nba', 'CLE'], mavs: ['nba', 'DAL'], sixers: ['nba', 'PHI'], wolves: ['nba', 'MIN'],
  clips: ['nba', 'LAC'], pels: ['nba', 'NOP'], grizz: ['nba', 'MEM'], dubs: ['nba', 'GSW'],
  niners: ['nfl', 'SF'], bucs: ['nfl', 'TB'], pats: ['nfl', 'NE'], jags: ['nfl', 'JAX'],
  habs: ['nhl', 'MTL'], 'o\'s': ['mlb', 'BAL'], yanks: ['mlb', 'NYY'], 'd-backs': ['mlb', 'ARI'],
}

// Lower-case abbreviations that are also ordinary words ("was", "min").
const ABBR_WORDS = new Set(['was', 'min', 'car', 'ind', 'sea', 'den', 'ten', 'pit', 'orl', 'chi', 'det', 'mia', 'cha'])

const STOP = new Set(
  (
    'the and for who what whose which when where how many much most least top best worst last first next ' +
    'night game games season seasons this that those these there their they them his her him she with without ' +
    'over under against versus from have has had was were are did does been being doing playing play plays ' +
    'played player players team teams average averages avg per total leaders leader scored score scoring show ' +
    'list give tell find get about any factors factor favor favour favors hitting hit hits line lines prop props ' +
    'odds safer safe better good bad spot exceed position matchup matchups tonight today yesterday tomorrow ' +
    'trending trend streak streaks active longest recent recently highest lowest more less than then year years ' +
    'week weeks day days career points point rebounds rebound assists assist threes three pointers yards ' +
    'receiving rushing passing receptions catches catch touchdowns goals saves shots minutes mins usage injury ' +
    'injuries injured status news out questionable doubtful probable defense defensive offense stats stat ' +
    'number numbers compare would could should make makes made what\'s whats home away road nba mlb nfl nhl ' +
    // ordinary English that prefix/fuzzy matching would otherwise turn into names ("like" → Likely)
    'like look looks looking does doing its into just also really very well still even only same other another ' +
    'such here now yet ever never always great want know think need say said see seen guard guards forward ' +
    'forwards center centers wing wings rookie rookies starter starters bench pick picks parlay why can will ' +
    'may might time times put puts take takes went goes going come comes coming chance triple double doubles ' +
    // surnames that are also words people use mid-conversation (seen in logged questions)
    'mean means meant but case price prices rush again try tried sample strong cant math one ones slate card ' +
    'cards gain gains filler regular backs you your yours our ours mine dont wont value values calculate calc ' +
    'explain table row rows splits split standings moneyline spread totals run runs cover leagues sure ' +
    'win wins won winning beat beats lose loses lost losing upset chances favored ' +
    // stat abbreviations ("ast" → Aston-Reese)
    'pts reb ast blk stl tov pra usg pct fga fgm fta ftm tpa tpm yds'
  ).split(' ')
)

const words = (s: string) => fold(s).split(/[^a-z0-9'.-]+/).filter(Boolean)

export function buildIndex(players: RawPlayer[], teams: RawTeam[]): EntityIndex {
  const teamRefs = teams.map((t) => ({ id: t.id, abbr: t.abbr, name: t.name, league: t.league as League }))
  const teamById = new Map(teamRefs.map((t) => [t.id, t]))
  const teamByAbbr = new Map(teamRefs.map((t) => [`${t.league}:${t.abbr}`, t]))

  // A city only identifies a team when it is unique within its league.
  const cityCount = new Map<string, number>()
  for (const t of teams) if (t.city) cityCount.set(`${t.league}:${fold(t.city)}`, (cityCount.get(`${t.league}:${fold(t.city)}`) ?? 0) + 1)

  const indexedTeams: IndexedTeam[] = teams.map((t, i) => {
    const nameWords = words(t.name)
    const phrases = new Set<string>()
    phrases.add(nameWords.slice(-1).join(' '))
    if (nameWords.length >= 3) phrases.add(nameWords.slice(-2).join(' ')) // "trail blazers", "red sox"
    if (t.city && cityCount.get(`${t.league}:${fold(t.city)}`) === 1) phrases.add(words(t.city).join(' '))
    for (const [alias, [lg, abbr]] of Object.entries(TEAM_ALIASES)) if (lg === t.league && abbr === t.abbr) phrases.add(alias)
    return { ref: teamRefs[i]!, phrases: [...phrases].filter((p) => p.length >= 3) }
  })

  const indexedPlayers = players.map((p) => ({
    ref: { id: p.id, name: p.name, league: p.league as League, team: p.team, position: p.position },
    parts: words(p.name).map((w) => w.replace(/[.']/g, '')).filter((w) => w.length >= 2),
      weight: p.weight,
    }))
  return {
    players: indexedPlayers,
    teams: indexedTeams,
    teamById,
    teamByAbbr,
    nameParts: new Set(indexedPlayers.flatMap((p) => p.parts)),
  }
}

export interface MatchResult {
  players: (EntityRef & { score: number })[]
  teams: TeamRef[]
  ambiguous: EntityRef[][]
}

function tokenScore(token: string, parts: string[]): number {
  let best = 0
  for (const part of parts) {
    if (part === token) return 1
    // A prefix must be most of the name: "jok" → Jokić, but "try" ≠ Tryston, "one" ≠ O'Neill.
    if (token.length >= 3 && part.startsWith(token) && token.length >= 0.6 * part.length) best = Math.max(best, 0.9)
    else if (token.length >= 5) best = Math.max(best, sim(token, part))
  }
  return best >= 0.8 ? best : 0
}

export function matchEntities(text: string, idx: EntityIndex, leagueHint: League | null = null): MatchResult {
  const folded = ` ${words(text).join(' ')} `

  // Teams first, so "rockets" is consumed as a team and never tried as a name.
  const consumed = new Set<string>()
  const teams: TeamRef[] = []
  for (const t of idx.teams) {
    const hit = t.phrases.find((p) => folded.includes(` ${p} `))
    if (hit) {
      teams.push(t.ref)
      hit.split(' ').forEach((w) => consumed.add(w))
    }
  }
  for (const raw of text.split(/[^A-Za-z]+/)) {
    if (raw.length < 2 || raw.length > 3) continue
    const isUpper = raw === raw.toUpperCase()
    if (!isUpper && (raw.length < 3 || ABBR_WORDS.has(raw.toLowerCase()))) continue
    for (const t of idx.teams) {
      if (t.ref.abbr === raw.toUpperCase() && !teams.includes(t.ref)) {
        teams.push(t.ref)
        consumed.add(raw.toLowerCase())
      }
    }
  }

  const clean = (w: string) => w.replace(/'s$/, '').replace(/[.']/g, '')
  const sequence = folded.trim().split(' ').map(clean)
  const isNameish = (w: string | undefined) =>
    !!w && w.length >= 3 && !STOP.has(w) && !consumed.has(w) && !/^\d/.test(w)
  const tokens = [...new Set(sequence)].filter(isNameish)

  type Cand = { p: IndexedPlayer; matched: string[]; score: number }
  const cands: Cand[] = []
  for (const p of idx.players) {
    const matched: string[] = []
    let score = 0
    for (const t of tokens) {
      const s = tokenScore(t, p.parts)
      // A lone fuzzy (typo) hit on a short token is noise, not a name.
      if (s > 0 && (s >= 0.9 || t.length >= 6)) {
        matched.push(t)
        score += s
      }
    }
    if (!matched.length) continue
    // "ramon hernandez" must not become Heriberto Hernández (nor "felix
    // hernandez" any Felix): a one-word match next to another player-name
    // word this player doesn't have is someone we don't know. Only real name
    // words count, so "jokic triple double" still finds Jokić.
    if (matched.length === 1) {
      const at = sequence.indexOf(matched[0]!)
      const neighbours = [sequence[at - 1], sequence[at + 1]]
      const otherName = (w: string | undefined) => isNameish(w) && idx.nameParts.has(w!) && tokenScore(w!, p.parts) === 0
      if (neighbours.some(otherName)) continue
    }
    cands.push({ p, matched, score })
  }

  // Group candidates by exactly which tokens they explain; each group is one
  // "person mentioned", resolved on its own (so two players in one question work).
  cands.sort((a, b) => b.matched.length - a.matched.length || b.score - a.score || b.p.weight - a.p.weight)
  const used = new Set<string>()
  const players: MatchResult['players'] = []
  const ambiguous: EntityRef[][] = []
  for (const c of cands) {
    if (c.matched.some((t) => used.has(t))) continue
    const key = c.matched.join('|')
    let group = cands.filter((o) => o.matched.join('|') === key && o.score >= c.score - 0.02)
    c.matched.forEach((t) => used.add(t))
    if (leagueHint && group.some((g) => g.p.ref.league === leagueHint)) group = group.filter((g) => g.p.ref.league === leagueHint)
    group.sort((a, b) => b.p.weight - a.p.weight)
    const [top, second] = group
    const sameLeague = group.every((g) => g.p.ref.league === top!.p.ref.league)
    // Weight breaks a tie only when it says something: a real role gap inside
    // one league. Zero (no games this season, or weights unavailable) never does.
    if (!second || (sameLeague && top!.p.weight > 0 && top!.p.weight >= 2 * second.p.weight)) {
      players.push({ ...top!.p.ref, score: top!.score })
    } else {
      ambiguous.push(group.slice(0, 5).map((g) => g.p.ref))
    }
  }

  return { players, teams, ambiguous }
}

// ── Loading ─────────────────────────────────────────────────────────────────

const WEIGHT_SQL: Record<League, string> = {
  nba: 'SELECT player_id, SUM(minutes)::float AS w FROM sq_nba_game_log WHERE season = (SELECT MAX(season) FROM games WHERE league_id = 1 AND home_score IS NOT NULL) GROUP BY 1',
  nfl: 'SELECT player_id, SUM(COALESCE(attempts,0) + COALESCE(carries,0) + COALESCE(targets,0) + COALESCE(tackles_total,0))::float AS w FROM sq_nfl_game_log WHERE season = (SELECT MAX(season) FROM games WHERE league_id = 3 AND home_score IS NOT NULL) GROUP BY 1',
  nhl: 'SELECT player_id, SUM(COALESCE(toi_minutes,0))::float AS w FROM sq_nhl_game_log WHERE season = (SELECT MAX(season) FROM games WHERE league_id = 4 AND home_score IS NOT NULL) GROUP BY 1',
  mlb: 'SELECT player_id, SUM(COALESCE(plate_appearances,0) + COALESCE(batters_faced,0))::float AS w FROM sq_mlb_game_log WHERE season = (SELECT MAX(season) FROM games WHERE league_id = 2 AND home_score IS NOT NULL) GROUP BY 1',
}

async function fetchAll<T>(table: string, columns: string): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; ; from += 1000) {
    // .range() needs a total order or pages silently drop rows.
    const { data, error } = await supabaseAdmin.from(table).select(columns).order('id').range(from, from + 999)
    if (error) throw error
    out.push(...((data ?? []) as T[]))
    if (!data || data.length < 1000) return out
  }
}

async function buildFromDb(): Promise<{ players: RawPlayer[]; teams: RawTeam[] }> {
  const [players, teams, ...weights] = await Promise.all([
    fetchAll<any>('players', 'id, name, team, league, position'),
    fetchAll<any>('teams', 'id, abbreviation, name, city, league_id'),
    ...(Object.keys(WEIGHT_SQL) as League[]).map((lg) => runReadOnly(WEIGHT_SQL[lg]).catch(() => [])),
  ])
  const weight = new Map<number, number>()
  for (const rows of weights) for (const r of rows as any[]) weight.set(Number(r.player_id), Number(r.w) || 0)
  const LEAGUE_BY_ID: Record<number, string> = { 1: 'nba', 2: 'mlb', 3: 'nfl', 4: 'nhl' }
  return {
    players: players
      .filter((p) => p.name && p.league)
      .map((p) => ({ id: Number(p.id), name: p.name, team: p.team, league: p.league, position: p.position, weight: weight.get(Number(p.id)) ?? 0 })),
    teams: teams
      .filter((t) => LEAGUE_BY_ID[t.league_id])
      .map((t) => ({ id: Number(t.id), abbr: t.abbreviation, name: t.name, city: t.city, league: LEAGUE_BY_ID[t.league_id]! })),
  }
}

let indexPromise: Promise<EntityIndex> | null = null
let indexBuiltAt = 0
const INDEX_TTL_MS = 3600_000

/** The entity index, built once per container per hour (raw rows cached in L2). */
export function loadEntityIndex(): Promise<EntityIndex> {
  if (!indexPromise || Date.now() - indexBuiltAt > INDEX_TTL_MS) {
    indexBuiltAt = Date.now()
    indexPromise = layered('entities', 3600, buildFromDb)
      .then((raw) => buildIndex(raw.players, raw.teams))
      .catch((err) => {
        indexPromise = null // don't cache a failure
        throw err
      })
  }
  return indexPromise
}
