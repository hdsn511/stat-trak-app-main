import type { EntityRef, FactorBundle, Plan, ResolvedContext } from '../types'
import type { PlaybookDeps } from './data'
import { gameFor, latest, lineFor, staleSources, statusEntry } from './shared'
import { avgOf, recentGames, hitRate, positionGroup, restDays, round1, values, windowed, type GameRow } from './stats'

/**
 * NBA prop research: everything that bears on "does X clear N tonight",
 * computed in code with sample sizes. The model only narrates this bundle.
 */

const STAT_LABEL: Record<string, string> = {
  pts: 'PTS', reb: 'REB', ast: 'AST', fg3m: '3PM', pra: 'PRA', pr: 'P+R', pa: 'P+A', ra: 'R+A',
}

const MAX_TEAMMATES = 4
const OUT = new Set(['Out', 'Doubtful', 'Injured Reserve', 'Suspension'])

/** Rest before each game, by walking the newest-first log. */
function withRest(rows: GameRow[]): (GameRow & { rest: number | null })[] {
  return rows.map((r, i) => ({ ...r, rest: rows[i + 1] ? restDays(rows[i + 1]!.game_date, r.game_date) : null }))
}

const restBucket = (d: number) => (d >= 2 ? 2 : d)

export async function nbaPropResearch(player: EntityRef, ctx: ResolvedContext, plan: Plan, d: PlaybookDeps): Promise<FactorBundle> {
  const stat = plan.stat ?? ctx.stat ?? 'pts'
  const side = ctx.overUnder ?? 'over'
  const label = STAT_LABEL[stat] ?? stat.toUpperCase()

  const [rows, g] = await Promise.all([d.playerLog('nba', player.id), gameFor(player, ctx, d)])
  const base = {
    player: { id: player.id, name: player.name, team: player.team, position: player.position ?? null },
    stat: { key: stat, label, side },
  }
  if (rows.length === 0) {
    return {
      kind: 'nba_prop',
      title: `${player.name} · ${label}`,
      asOf: {},
      stale: [],
      data: { ...base, empty: true, reason: `No games found for ${player.name} in the last three seasons.` },
    }
  }

  const line = await lineFor(player, stat, plan, ctx, g.game, d)
  const season = rows[0]!.season
  const seasonRows = rows.filter((r) => r.season === season)
  const rate = (rs: GameRow[]) => hitRate(values(rs, stat), line.value, side)

  const hitRates = [
    { label: 'L5', ...rate(windowed(rows, 5)) },
    { label: 'L10', ...rate(windowed(rows, 10)) },
    { label: 'L20', ...rate(windowed(rows, 20)) },
    { label: 'Season', ...rate(seasonRows) },
  ]

  const vsOpponent = g.opponent
    ? { opponent: g.opponent.abbr, ...rate(rows.filter((r) => Number(r.opponent_team_id) === g.opponent!.id).slice(0, 10)) }
    : null

  const homeAway =
    g.isHome === null ? null : { side: g.isHome ? 'home' : 'away', ...rate(seasonRows.filter((r) => r.is_home === g.isHome)) }

  let rest = null
  if (g.game) {
    const days = restDays(rows[0]!.game_date, g.game.date)
    const same = withRest(seasonRows).filter((r) => r.rest !== null && restBucket(r.rest) === restBucket(days))
    const sameRate = rate(same)
    rest = { days, backToBack: days === 0, gamesOnSameRest: sameRate.games, avgOnSameRest: sameRate.avg, hitsOnSameRest: sameRate.hits }
  }

  const minutes = { l5Avg: avgOf(windowed(rows, 5), 'minutes'), seasonAvg: avgOf(seasonRows, 'minutes') }

  const [oppDefense, statuses, odds, news] = await Promise.all([
    g.opponent ? d.nbaOppDefense(g.opponent.id, positionGroup(player.position), stat) : Promise.resolve(null),
    d.teamStatus([g.team?.id, g.opponent?.id].filter((x): x is number => typeof x === 'number')),
    g.game ? d.gameOdds(g.game.id) : Promise.resolve(null),
    d.news('nba', [g.team?.abbr, g.opponent?.abbr].filter((x): x is string => !!x)),
  ])

  // Teammates out: only rotation players (≥ 20 min this season) matter, and
  // for them, how this player did in the games they missed this season.
  const teammateRows = statuses.filter((s) => s.team_id === g.team?.id && s.player_id !== player.id && OUT.has(s.status))
  const teammatesOut = (
    await Promise.all(
      teammateRows.map(async (s) => {
        const tmSeason = (await d.playerLog('nba', s.player_id)).filter((r) => r.season === season)
        const tmMinutes = avgOf(tmSeason, 'minutes')
        if (tmMinutes === null || tmMinutes < 20) return null
        const played = new Set(tmSeason.map((r) => String(r.game_id)))
        const without = rate(seasonRows.filter((r) => !played.has(String(r.game_id))))
        return { ...statusEntry(s), seasonMinutes: tmMinutes, withoutGames: without.games, withoutAvg: without.avg, withoutHits: without.hits }
      })
    )
  )
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((a, b) => b.seasonMinutes - a.seasonMinutes)
    .slice(0, MAX_TEAMMATES)

  const opponentsOut = statuses
    .filter((s) => s.team_id === g.opponent?.id && s.status !== 'Active')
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
  const stale = staleSources(asOf, d.todayEt, ['line', 'oppDefense', 'odds', 'status'])

  const venue = g.isHome === null ? '' : g.isHome ? ' vs ' : ' @ '
  return {
    kind: 'nba_prop',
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
      rest,
      minutes,
      oppDefense,
      availability: { player: self ? statusEntry(self) : null, teammatesOut, opponentsOut },
      odds: odds ? { spread, total: odds.total, observedAt: odds.observedAt } : null,
      news,
    },
  }
}
