import type { PlayerStatusRow } from '../availability'
import type { EntityRef, GameRef, Plan, ResolvedContext, TeamRef } from '../types'
import type { PlaybookDeps } from './data'

/** Pieces both prop playbooks share: which game, which line, freshness, availability. */

export interface GameContext {
  team: TeamRef | undefined
  game: GameRef | null
  opponent: TeamRef | null
  isHome: boolean | null
  isNextGame: boolean
}

/** This player's game: the resolved one if it is his team's, else look it up. */
export async function gameFor(player: EntityRef, ctx: ResolvedContext, d: PlaybookDeps): Promise<GameContext> {
  const team = d.teamByAbbr(player.league, player.team ?? '')
  const requested = ctx.date ?? d.todayEt
  const involves = (g: GameRef | null) => !!g && !!team && (g.homeTeamId === team.id || g.awayTeamId === team.id)

  let game: GameRef | null = null
  if (involves(ctx.game)) game = ctx.game
  else if (involves(ctx.nextGame)) game = ctx.nextGame
  else if (team) game = (await d.findGame(team.id, requested)) ?? (await d.findNextGame(team.id, requested))

  const opponentId = game && team ? (game.homeTeamId === team.id ? game.awayTeamId : game.homeTeamId) : null
  return {
    team,
    game,
    opponent: (opponentId !== null ? d.teamById(opponentId) : undefined) ?? ctx.opponent ?? null,
    isHome: game && team ? game.homeTeamId === team.id : null,
    isNextGame: !!game && game.date !== requested,
  }
}

export async function lineFor(
  player: EntityRef,
  stat: string,
  plan: Plan,
  ctx: ResolvedContext,
  game: GameRef | null,
  d: PlaybookDeps
): Promise<{ value: number | null; source: 'user' | 'kalshi' | 'espn' | null; observedAt: string | null }> {
  // The line the user named wins, but only for the first player of a
  // comparison is it certainly theirs — "6 rebounds, Coward or Spencer"
  // applies to both, so it is shared.
  const userLine = plan.line ?? ctx.line
  if (userLine !== null) return { value: userLine, source: 'user', observedAt: null }
  if (!game) return { value: null, source: null, observedAt: null }
  const market = await d.propLine(player.league, player.id, stat, game.date)
  return market ? { value: market.line, source: market.source, observedAt: market.observedAt } : { value: null, source: null, observedAt: null }
}

const STALE_MS = 2 * 86_400_000

/** Sources older than two days, relative to the start of today (ET date). */
export function staleSources(asOf: Record<string, string | null>, todayEt: string, keys: string[]): string[] {
  const cutoff = Date.parse(`${todayEt}T00:00:00Z`) - STALE_MS
  return keys.filter((k) => {
    const v = asOf[k]
    return v != null && Date.parse(v) < cutoff
  })
}

export const statusEntry = (s: PlayerStatusRow) => ({
  name: s.name,
  position: s.position,
  status: s.status,
  detail: s.detail,
  observedAt: s.observed_at,
})

export function latest(dates: (string | null | undefined)[]): string | null {
  const vs = dates.filter((d): d is string => !!d).sort()
  return vs.length ? vs[vs.length - 1]! : null
}
