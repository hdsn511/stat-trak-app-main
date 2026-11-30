import { runReadOnlyParams } from '../../services/sportqueryDB'
import { newsForTeams, statusForTeams, type PlayerStatusRow } from '../availability'
import { layered } from '../cache'
import type { EntityIndex } from '../resolve/entities'
import { findGame, findNextGame } from '../resolve'
import type { GameRef, League, TeamRef } from '../types'
import { marketLine, nflColumn, round1, type GameRow } from './stats'

/**
 * Data access for the playbooks, behind an interface so the playbooks are
 * pure functions of their inputs in tests. Every query here is our own,
 * parameterized SQL over the sq_* views — never model-written.
 */

export interface PropLine {
  line: number
  source: 'kalshi' | 'espn'
  observedAt: string
}

export interface OppDefense {
  positionGroup: string
  allowedPerGame: number | null
  rank: number | null
  of: number
  asOf: string | null
}

export interface PlaybookDeps {
  todayEt: string
  playerLog(league: League, playerId: number): Promise<GameRow[]>
  propLine(league: League, playerId: number, stat: string, date: string): Promise<PropLine | null>
  nbaOppDefense(teamId: number, group: 'G' | 'F' | 'C', stat: string): Promise<OppDefense | null>
  nflOppAllowed(teamId: number, position: string, stat: string, season: number): Promise<OppDefense | null>
  teamStatus(teamIds: number[]): Promise<PlayerStatusRow[]>
  gameOdds(gameId: number): Promise<{ spreadHome: number | null; total: number | null; observedAt: string } | null>
  news(league: League, abbrs: string[]): Promise<{ headline: string; published: string }[]>
  findGame(teamId: number, date: string): Promise<GameRef | null>
  findNextGame(teamId: number, from: string): Promise<GameRef | null>
  teamById(id: number): TeamRef | undefined
  teamByAbbr(league: League, abbr: string): TeamRef | undefined
}

const LEAGUE_ID: Record<League, number> = { nba: 1, mlb: 2, nfl: 3, nhl: 4 }
const LOG_VIEW: Record<League, string> = {
  nba: 'sq_nba_game_log',
  mlb: 'sq_mlb_game_log',
  nfl: 'sq_nfl_game_log',
  nhl: 'sq_nhl_game_log',
}

const NBA_DEF_COLS: Record<string, [string, string]> = {
  pts: ['pts_allowed_pg', 'pts_rank'],
  reb: ['reb_allowed_pg', 'reb_rank'],
  ast: ['ast_allowed_pg', 'ast_rank'],
  fg3m: ['fg3m_allowed_pg', 'fg3m_rank'],
}

const NFL_POSITIONS = new Set(['QB', 'RB', 'WR', 'TE'])

const n = (v: unknown) => (v === null || v === undefined ? null : Number(v))
const isoOf = (v: unknown) => (v instanceof Date ? v.toISOString() : v == null ? null : String(v))

async function playerLog(league: League, playerId: number): Promise<GameRow[]> {
  return layered(`log:${league}:${playerId}`, 600, async () => {
    const rows = await runReadOnlyParams(
      `SELECT * FROM ${LOG_VIEW[league]}
       WHERE player_id = $1 AND game_type IS DISTINCT FROM 'preseason'
         AND season >= (SELECT MAX(season) FROM games WHERE league_id = $2 AND home_score IS NOT NULL) - 2
       ORDER BY game_date DESC, game_id DESC
       LIMIT 300`,
      [playerId, LEAGUE_ID[league]]
    )
    return rows.map((r) => ({ ...r, game_date: isoOf(r.game_date)!.slice(0, 10), season: Number(r.season) })) as GameRow[]
  })
}

async function propLine(league: League, playerId: number, stat: string, date: string): Promise<PropLine | null> {
  return layered(`line:${league}:${playerId}:${stat}:${date}`, 300, async () => {
    // ESPN's main line is the market's number; a Kalshi ladder has many rungs,
    // so take the rung priced closest to a coin flip.
    const rows = await runReadOnlyParams(
      `SELECT line, source, observed_at FROM sq_prop_lines
       WHERE league_id = $1 AND player_id = $2 AND stat = $3 AND game_date = $4
       ORDER BY (source = 'espn') DESC, ABS(COALESCE(price, 0.5) - 0.5), observed_at DESC
       LIMIT 1`,
      [LEAGUE_ID[league], playerId, stat, date]
    )
    const r = rows[0]
    return r
      ? { line: marketLine(Number(r.line), r.source as PropLine['source']), source: r.source as PropLine['source'], observedAt: isoOf(r.observed_at)! }
      : null
  })
}

async function nbaOppDefense(teamId: number, group: 'G' | 'F' | 'C', stat: string): Promise<OppDefense | null> {
  const cols = NBA_DEF_COLS[stat]
  if (!cols) return null
  const rows = await layered('nba-oppdef', 1800, () => runReadOnlyParams('SELECT * FROM sq_nba_opp_defense', []))
  const r = rows.find((x) => Number(x.team_id) === teamId && x.position_group === group)
  if (!r) return null
  const allowed = n(r[cols[0]])
  return { positionGroup: group, allowedPerGame: allowed === null ? null : round1(allowed), rank: n(r[cols[1]]), of: 30, asOf: isoOf(r.snapshot_date)?.slice(0, 10) ?? null }
}

async function nflOppAllowed(teamId: number, position: string, stat: string, season: number): Promise<OppDefense | null> {
  const col = nflColumn(stat)
  if (!col || !NFL_POSITIONS.has(position)) return null
  // Computed from box scores rather than team_defense_rolling, which stopped
  // updating mid-October. `col` comes from a fixed whitelist.
  const rows = await layered(`nfl-allowed:${position}:${col}:${season}`, 1800, () =>
    runReadOnlyParams(
      `WITH per AS (
         SELECT opponent_team_id AS def, game_id, SUM(COALESCE(${col}, 0)) AS v, MAX(game_date) AS d
         FROM sq_nfl_game_log
         WHERE season = $1 AND is_regular_season AND position = $2 AND opponent_team_id IS NOT NULL
         GROUP BY 1, 2
       ), agg AS (SELECT def, AVG(v) AS a, MAX(d) AS d FROM per GROUP BY 1)
       SELECT def, ROUND(a::numeric, 1) AS a, d, RANK() OVER (ORDER BY a ASC) AS r, COUNT(*) OVER () AS total FROM agg`,
      [season, position]
    )
  )
  const r = rows.find((x) => Number(x.def) === teamId)
  if (!r) return null
  return { positionGroup: position, allowedPerGame: n(r.a), rank: n(r.r), of: Number(r.total), asOf: isoOf(r.d)?.slice(0, 10) ?? null }
}

async function gameOdds(gameId: number) {
  return layered(`odds:${gameId}`, 300, async () => {
    const rows = await runReadOnlyParams(
      'SELECT spread_home, total, fetched_at FROM game_odds WHERE game_id = $1 ORDER BY fetched_at DESC LIMIT 1',
      [gameId]
    )
    const r = rows[0]
    return r ? { spreadHome: n(r.spread_home), total: n(r.total), observedAt: isoOf(r.fetched_at)! } : null
  })
}

export function realPlaybookDeps(index: EntityIndex, todayEt: string): PlaybookDeps {
  return {
    todayEt,
    playerLog,
    propLine,
    nbaOppDefense,
    nflOppAllowed,
    teamStatus: statusForTeams,
    gameOdds,
    news: async (league, abbrs) =>
      (await newsForTeams(league, abbrs)).map((i) => ({ headline: i.headline, published: i.published })),
    findGame,
    findNextGame,
    teamById: (id) => index.teamById.get(id),
    teamByAbbr: (league, abbr) => index.teamByAbbr.get(`${league}:${abbr}`),
  }
}
