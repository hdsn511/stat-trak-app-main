import type { EntityRef, FactorBundle, Plan, ResolvedContext } from '../types'
import type { PlaybookDeps } from './data'
import { gameFor, latest, lineFor, staleSources, statusEntry } from './shared'
import { avgOf, recentGames, hitRate, round1, values, windowed, type GameRow } from './stats'

/**
 * NFL prop research (prototype): hit rates against the line over L3/L5/season,
 * opponent yards/receptions allowed to the player's position (computed from
 * box scores), usage trend, availability. Mirrors nbaProp's bundle shape.
 */

const STAT_LABEL: Record<string, string> = {
  payds: 'PASS YDS', patd: 'PASS TD', ruyds: 'RUSH YDS', recyds: 'REC YDS', rec: 'REC',
}
const SKILL = new Set(['QB', 'RB', 'WR', 'TE'])
const OUT = new Set(['Out', 'Doubtful', 'Injured Reserve', 'Suspension', 'Questionable'])

/** Games the player actually took part in (a zero-touch game is a DNP for props). */
const played = (r: GameRow) => Number(r.attempts ?? 0) + Number(r.carries ?? 0) + Number(r.targets ?? 0) > 0

export async function nflPropResearch(player: EntityRef, ctx: ResolvedContext, plan: Plan, d: PlaybookDeps): Promise<FactorBundle> {
  const stat = plan.stat ?? ctx.stat ?? 'recyds'
  const side = ctx.overUnder ?? 'over'
  const label = STAT_LABEL[stat] ?? stat.toUpperCase()

  const [allRows, g] = await Promise.all([d.playerLog('nfl', player.id), gameFor(player, ctx, d)])
  const rows = allRows.filter((r) => r.is_regular_season !== false && played(r))
  const base = {
    player: { id: player.id, name: player.name, team: player.team, position: player.position ?? null },
    stat: { key: stat, label, side },
  }
  if (rows.length === 0) {
    return {
      kind: 'nfl_prop',
      title: `${player.name} · ${label}`,
      asOf: {},
      stale: [],
      data: { ...base, empty: true, reason: `No games with a target, carry or pass attempt found for ${player.name}.` },
    }
  }

  const line = await lineFor(player, stat, plan, ctx, g.game, d)
  const season = rows[0]!.season
  const seasonRows = rows.filter((r) => r.season === season)
  const rate = (rs: GameRow[]) => hitRate(values(rs, stat), line.value, side)

  const hitRates = [
    { label: 'L3', ...rate(windowed(rows, 3)) },
    { label: 'L5', ...rate(windowed(rows, 5)) },
    { label: 'Season', ...rate(seasonRows) },
  ]
  const vsOpponent = g.opponent
    ? { opponent: g.opponent.abbr, ...rate(rows.filter((r) => Number(r.opponent_team_id) === g.opponent!.id).slice(0, 6)) }
    : null
  const homeAway =
    g.isHome === null ? null : { side: g.isHome ? 'home' : 'away', ...rate(seasonRows.filter((r) => r.is_home === g.isHome)) }

  const l3 = windowed(rows, 3)
  const usage = {
    l3Targets: avgOf(l3, 'targets'),
    seasonTargets: avgOf(seasonRows, 'targets'),
    l3Carries: avgOf(l3, 'carries'),
    seasonCarries: avgOf(seasonRows, 'carries'),
    l3Attempts: avgOf(l3, 'attempts'),
    seasonAttempts: avgOf(seasonRows, 'attempts'),
  }

  const position = (player.position ?? '').toUpperCase()
  const [oppDefense, statuses, odds, news] = await Promise.all([
    g.opponent && SKILL.has(position) ? d.nflOppAllowed(g.opponent.id, position, stat, season) : Promise.resolve(null),
    d.teamStatus([g.team?.id, g.opponent?.id].filter((x): x is number => typeof x === 'number')),
    g.game ? d.gameOdds(g.game.id) : Promise.resolve(null),
    d.news('nfl', [g.team?.abbr, g.opponent?.abbr].filter((x): x is string => !!x)),
  ])

  const skillOut = (teamId: number | undefined) =>
    statuses
      .filter((s) => s.team_id === teamId && s.player_id !== player.id && OUT.has(s.status) && SKILL.has((s.position ?? '').toUpperCase()))
      .slice(0, 6)
      .map(statusEntry)
  const self = statuses.find((s) => s.player_id === player.id)
  const spread = odds && odds.spreadHome !== null && g.isHome !== null ? round1(g.isHome ? odds.spreadHome : -odds.spreadHome) : null

  const asOf: Record<string, string | null> = {
    stats: rows[0]!.game_date,
    line: line.observedAt,
    oppDefense: oppDefense?.asOf ?? null,
    odds: odds?.observedAt ?? null,
    status: latest(statuses.map((s) => s.observed_at)),
  }
  // Weekly sport: a defense table a week old is current; only lines/odds/status go stale.
  const stale = staleSources(asOf, d.todayEt, ['line', 'odds', 'status'])

  const venue = g.isHome === null ? '' : g.isHome ? ' vs ' : ' @ '
  return {
    kind: 'nfl_prop',
    title: `${player.name} · ${label}${line.value !== null ? ` ${line.value}` : ''}${g.opponent ? `${venue}${g.opponent.abbr}` : ''}`,
    asOf: Object.fromEntries(Object.entries(asOf).filter(([, v]) => v !== null)) as Record<string, string>,
    stale,
    data: {
      ...base,
      opponent: g.opponent,
      game: g.game ? { id: g.game.id, date: g.game.date, time: g.game.time, isHome: g.isHome, isNextGame: g.isNextGame } : null,
      line,
      recent: recentGames(rows, stat),
      hitRates,
      vsOpponent,
      homeAway,
      usage,
      oppDefense,
      availability: { player: self ? statusEntry(self) : null, teammatesOut: skillOut(g.team?.id), opponentsOut: skillOut(g.opponent?.id) },
      odds: odds ? { spread, total: odds.total, observedAt: odds.observedAt } : null,
      news,
    },
  }
}
