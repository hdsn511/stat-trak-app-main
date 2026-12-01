import { supabaseAdmin } from '../../config/supabaseAdmin'
import { LEAGUES } from '../../config/leagues'
import { buildGameInsights, type TapeRow } from '../../services/gameInsights'
import { runReadOnlyParams } from '../../services/sportqueryDB'
import type { FactorBundle, ResolvedContext } from '../types'
import { round1 } from './stats'

/**
 * "Could the Bucks win tonight?" — one team's next game, both sides: records,
 * recent form, head-to-head, the market, and the game page's own tale of the
 * tape and injury list (buildGameInsights), so SportQuery and the game view agree.
 */

interface Result { game_date: string; team_id: number; opponent: string; is_home: boolean; team_score: number; opp_score: number; result: string }

function form(rows: Result[]) {
  const w = rows.filter((r) => r.result === 'W').length
  const pf = rows.reduce((s, r) => s + Number(r.team_score), 0)
  const pa = rows.reduce((s, r) => s + Number(r.opp_score), 0)
  return { games: rows.length, wins: w, losses: rows.length - w, ptsFor: rows.length ? round1(pf / rows.length) : null, ptsAgainst: rows.length ? round1(pa / rows.length) : null }
}

/** The tape rows that separate the teams most: biggest rank gap first. */
function topTape(rows: TapeRow[], n: number) {
  return rows
    .filter((r) => r.away && r.home)
    .sort((a, b) => Math.abs(b.away!.rank - b.home!.rank) - Math.abs(a.away!.rank - a.home!.rank))
    .slice(0, n)
    .map((r) => ({ stat: r.label, better: r.better, away: { value: round1(r.away!.value), rank: r.away!.rank }, home: { value: round1(r.home!.value), rank: r.home!.rank } }))
}

export async function gamePreviewBundle(ctx: ResolvedContext): Promise<FactorBundle> {
  const ref = ctx.game ?? ctx.nextGame
  const slug = ctx.league ?? ctx.teams[0]?.league ?? 'nba'
  if (!ref) return { kind: 'game_preview', title: 'No game found', asOf: {}, stale: [], data: { empty: true, reason: 'No upcoming game found for that team.' } }

  const { data: g, error } = await supabaseAdmin
    .from('games')
    .select('id, league_id, season, game_date, game_time, home_score, ext_id, espn_id, home_team:teams!games_home_team_id_fkey(id, abbreviation, name), away_team:teams!games_away_team_id_fkey(id, abbreviation, name)')
    .eq('id', ref.id)
    .single()
  if (error || !g) throw new Error(`game ${ref.id}: ${error?.message ?? 'not found'}`)
  const game = g as any
  const lg = LEAGUES[slug]
  const ids = [game.away_team.id, game.home_team.id]

  const [insights, results, odds] = await Promise.all([
    buildGameInsights(lg, {
      id: game.id,
      game_date: game.game_date,
      game_time: game.game_time ?? null,
      ext_id: game.ext_id ?? null,
      espn_id: game.espn_id ?? null,
      home_team: game.home_team,
      away_team: game.away_team,
      is_completed: game.home_score != null,
    }),
    runReadOnlyParams(
      `SELECT game_date, team_id, opponent, is_home, team_score, opp_score, result FROM sq_team_results
        WHERE league_id = $1 AND season = $2 AND team_id = ANY($3::int[]) AND result IS NOT NULL AND game_date < $4
        ORDER BY game_date DESC`,
      [lg.leagueId, game.season, ids, game.game_date]
    ) as unknown as Promise<Result[]>,
    runReadOnlyParams('SELECT spread_home, total, home_ml, away_ml, fetched_at FROM game_odds WHERE game_id = $1 ORDER BY fetched_at DESC LIMIT 1', [game.id]),
  ])

  const side = (team: any, ins: typeof insights.away, isHome: boolean) => {
    const own = results.filter((r) => Number(r.team_id) === team.id)
    return {
      team: team.abbreviation,
      name: team.name,
      record: ins.record,
      last10: form(own.slice(0, 10)),
      [isHome ? 'atHome' : 'onRoad']: form(own.filter((r) => r.is_home === isHome)),
      injuries: ins.injuries.slice(0, 6).map((i) => ({ name: i.name, status: i.status_label })),
    }
  }
  const h2h = results.filter((r) => Number(r.team_id) === game.home_team.id && r.opponent === game.away_team.abbreviation)
  const o = (odds[0] as any) ?? null

  return {
    kind: 'game_preview',
    title: `${game.away_team.abbreviation} @ ${game.home_team.abbreviation}`,
    asOf: o?.fetched_at ? { odds: String(o.fetched_at) } : {},
    stale: [],
    data: {
      league: slug,
      game: { id: game.id, date: game.game_date, time: game.game_time ?? null, isNextGame: !ctx.game },
      away: side(game.away_team, insights.away, false),
      home: side(game.home_team, insights.home, true),
      headToHead: { games: h2h.length, homeWins: h2h.filter((r) => r.result === 'W').length, awayWins: h2h.filter((r) => r.result !== 'W').length },
      odds: o ? { spreadHome: o.spread_home, total: o.total, homeMl: o.home_ml, awayMl: o.away_ml } : null,
      offense: topTape(insights.offense, 3),
      defense: topTape(insights.defense, 3),
      teamCount: insights.team_count,
    },
  }
}
