/**
 * Pure math for the prop playbooks. Every number an answer may quote about a
 * prop is produced here (and rounded here), so the grounding check compares
 * the model's prose against exactly what the user will see in the card.
 */

export type GameRow = Record<string, unknown> & {
  game_id: number | string
  game_date: string
  season: number
  is_home: boolean | null
  opponent_team_id: number | string | null
  opponent: string | null
}

export const round1 = (n: number) => Math.round(n * 10) / 10
export const round3 = (n: number) => Math.round(n * 1000) / 1000

const NFL_COLUMNS: Record<string, string> = {
  payds: 'passing_yards',
  patd: 'passing_tds',
  ruyds: 'rushing_yards',
  recyds: 'receiving_yards',
  rec: 'receptions',
}

const COMBOS: Record<string, string[]> = {
  pra: ['pts', 'reb', 'ast'],
  pr: ['pts', 'reb'],
  pa: ['pts', 'ast'],
  ra: ['reb', 'ast'],
}

export function nflColumn(stat: string): string | null {
  return NFL_COLUMNS[stat] ?? null
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/** A row's value for a prop stat key (nba keys, nba combos, nfl prop keys). */
export function statValue(row: Record<string, unknown>, stat: string): number | null {
  const combo = COMBOS[stat]
  if (combo) {
    const parts = combo.map((k) => num(row[k]))
    return parts.some((p) => p === null) ? null : parts.reduce((a, b) => a! + b!, 0)
  }
  return num(row[NFL_COLUMNS[stat] ?? stat])
}

export interface HitRate {
  games: number
  hits: number | null
  pct: number | null
  avg: number | null
}

/** Over: strictly above the line; under: strictly below. A push is neither. */
export function hitRate(values: number[], line: number | null, side: 'over' | 'under'): HitRate {
  const games = values.length
  const avg = games ? round1(values.reduce((a, b) => a + b, 0) / games) : null
  if (line === null) return { games, hits: null, pct: null, avg }
  const hits = values.filter((v) => (side === 'over' ? v > line : v < line)).length
  return { games, hits, pct: games ? round3(hits / games) : null, avg }
}

/** Rows are newest-first; the most recent n. */
export function windowed<T>(rows: T[], n: number): T[] {
  return rows.slice(0, n)
}

/** Full days off between two games (back-to-back = 0). */
export function restDays(lastGameDate: string, gameDate: string): number {
  const ms = Date.parse(`${gameDate}T12:00:00Z`) - Date.parse(`${lastGameDate}T12:00:00Z`)
  return Math.max(0, Math.round(ms / 86_400_000) - 1)
}

/** NBA position → the G/F/C groups opponent_position_defense uses. */
export function positionGroup(position: string | null | undefined): 'G' | 'F' | 'C' {
  const p = (position ?? '').toUpperCase()
  if (p.includes('C')) return 'C'
  if (p.includes('F')) return 'F'
  return 'G'
}

/** Values of a stat across rows, skipping rows where it is missing. */
export function values(rows: Record<string, unknown>[], stat: string): number[] {
  return rows.map((r) => statValue(r, stat)).filter((v): v is number => v !== null)
}

export function avgOf(rows: Record<string, unknown>[], col: string): number | null {
  const vs = rows.map((r) => num(r[col])).filter((v): v is number => v !== null)
  return vs.length ? round1(vs.reduce((a, b) => a + b, 0) / vs.length) : null
}

/** The last n games as {date, opponent, value}, oldest first — what the card's strip draws. */
export function recentGames(rows: GameRow[], stat: string, n = 10) {
  return windowed(rows, n)
    .map((r) => ({ date: r.game_date, opp: r.opponent, home: r.is_home, value: statValue(r, stat) }))
    .filter((r) => r.value !== null)
    .reverse()
}

/**
 * A market line as an over/under threshold. Kalshi lists rungs as "25+"
 * (25 or more), which is over 24.5; ESPN already quotes half-point lines.
 */
export function marketLine(line: number, source: 'kalshi' | 'espn'): number {
  return source === 'kalshi' && Number.isInteger(line) ? line - 0.5 : line
}
