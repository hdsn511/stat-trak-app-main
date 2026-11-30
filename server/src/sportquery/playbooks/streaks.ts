import { LEAGUES } from '../../config/leagues'
import { buildStreakWatch } from '../../services/nbaWatch'
import type { FactorBundle, ResolvedContext } from '../types'

/**
 * Active streaks on the next slate, reusing the Streak Watch the league pages
 * already show (same rungs, same depth rule), so SportQuery and the site agree.
 */
export async function streakBundle(ctx: ResolvedContext): Promise<FactorBundle> {
  const league = ctx.league === 'nfl' ? 'nfl' : 'nba'
  const watch = await buildStreakWatch(LEAGUES[league])
  const playerIds = new Set(ctx.players.map((p) => p.id))
  const teamAbbrs = new Set(ctx.teams.map((t) => t.abbr))

  const rows = watch.rows
    .filter((r) => (playerIds.size ? playerIds.has(r.player_id) : true))
    .filter((r) => (teamAbbrs.size && !playerIds.size ? teamAbbrs.has(r.team) : true))
    .filter((r) => (ctx.stat ? r.stat === ctx.stat : true))
    .sort((a, b) => b.depth - a.depth)
    .slice(0, 15)
    .map((r) => ({
      player_id: r.player_id,
      name: r.name,
      team: r.team,
      opponent: r.opponent,
      stat: r.stat,
      rung: r.rung,
      depth: r.depth,
      l10_avg: r.l10_avg,
      last10: r.last10,
      price: r.price,
    }))

  return {
    kind: 'streaks',
    title: `${league.toUpperCase()} active streaks`,
    asOf: watch.date ? { slate: watch.date } : {},
    stale: [],
    data: { league, slate: watch.date, rows, ...(rows.length ? {} : { empty: true, reason: 'No active streaks match on the next slate.' }) },
  }
}
