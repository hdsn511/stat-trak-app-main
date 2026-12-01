/** Shared types for the SportQuery pipeline (resolve → plan → fetch → answer). */

export type League = 'nba' | 'mlb' | 'nfl' | 'nhl'

export interface EntityRef {
  id: number
  name: string
  league: League
  team: string | null
  position?: string | null
}

export interface TeamRef {
  id: number
  abbr: string
  name: string
  league: League
}

export interface GameRef {
  id: number
  date: string
  homeTeamId: number
  awayTeamId: number
  time: string | null
}

export interface ResolvedContext {
  league: League | null
  players: EntityRef[]
  teams: TeamRef[]
  opponent: TeamRef | null
  game: GameRef | null
  nextGame: GameRef | null
  date: string | null
  dateWord: string | null
  stat: string | null
  line: number | null
  overUnder: 'over' | 'under' | null
  ambiguity: { prompt: string; candidates: string[] } | null
}

export type Intent =
  | 'prop_research'
  | 'player_stats'
  | 'game_lookup'
  | 'team_lookup'
  | 'streaks'
  | 'leaders'
  | 'compare'
  | 'trend'
  | 'freeform'
  | 'chat'

export type PlaybookName = 'nba_prop' | 'nfl_prop' | 'streaks' | 'game_preview'

export interface Plan {
  intent: Intent
  playbook: PlaybookName | null
  stat: string | null
  line: number | null
  window: number | null
  needsSql: boolean
  reply?: string
}

export interface FactorBundle {
  kind: PlaybookName
  title: string
  asOf: Record<string, string>
  stale: string[]
  data: Record<string, unknown>
}

export interface StageTiming {
  stage: string
  ms: number
}

export interface Trace {
  context: ResolvedContext
  plan: Plan | null
  sqlAttempts: { sql: string; error?: string; rows: number }[]
  playbook?: string
  verifier?: { ok: boolean; ungrounded: string[]; regenerated: boolean; fallback: boolean }
  /** Persisted so a reopened session can redraw its factor cards. */
  factors?: FactorBundle[]
  intent?: Intent
  llmCalls: number
  promptTokens: number
  completionTokens: number
  timings: StageTiming[]
}

export type TurnEvent =
  | { type: 'status'; stage: 'resolve' | 'plan' | 'fetch' | 'answer'; label: string }
  | { type: 'context'; context: ResolvedContext }
  | { type: 'answer'; text: string }
  | {
      type: 'results'
      rows: Record<string, unknown>[]
      shape: string
      factors: FactorBundle[]
      disambiguation: { prompt: string; candidates: string[] } | null
      followUps: string[]
      notice: string | null
    }
  | { type: 'done'; messageId: string | null }
  | { type: 'error'; error: string }

export interface LlmUsage {
  calls: number
  promptTokens: number
  completionTokens: number
}

export function emptyContext(): ResolvedContext {
  return {
    league: null,
    players: [],
    teams: [],
    opponent: null,
    game: null,
    nextGame: null,
    date: null,
    dateWord: null,
    stat: null,
    line: null,
    overUnder: null,
    ambiguity: null,
  }
}
