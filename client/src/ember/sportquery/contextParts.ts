import type { ResolvedContext } from '@/services/sportqueryApi'

const STAT: Record<string, string> = {
  pts: 'points', reb: 'rebounds', ast: 'assists', fg3m: 'threes', pra: 'PRA', pr: 'pts + reb', pa: 'pts + ast', ra: 'reb + ast',
  payds: 'passing yards', patd: 'passing TDs', ruyds: 'rushing yards', recyds: 'receiving yards', rec: 'receptions',
}

/** The pieces of a resolved context worth showing, in reading order. */
export function contextParts(ctx: ResolvedContext | null): string[] {
  if (!ctx || ctx.ambiguity) return []
  const parts: string[] = []
  if (ctx.players.length) parts.push(ctx.players.map((p) => p.name).join(' & '))
  else if (ctx.teams.length) parts.push(ctx.teams.map((t) => t.abbr).join(' & '))
  if (ctx.opponent && ctx.players.length) parts.push(`vs ${ctx.opponent.abbr}`)
  if (ctx.dateWord) parts.push(ctx.dateWord)
  else if (ctx.nextGame && ctx.players.length) parts.push(`next game ${ctx.nextGame.date.slice(5).replace('-', '/')}`)
  if (ctx.stat) parts.push(`${STAT[ctx.stat] ?? ctx.stat}${ctx.line !== null ? ` ${ctx.overUnder ?? 'over'} ${ctx.line}` : ''}`)
  if (!parts.length && ctx.league) parts.push(ctx.league.toUpperCase())
  return parts
}
