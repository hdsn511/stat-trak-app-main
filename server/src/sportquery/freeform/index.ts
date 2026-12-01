import type { chatJson } from '../llm'
import type { LlmUsage, Plan, ResolvedContext, Trace } from '../types'
import { selectChunks } from './catalog'
import type { Example } from './examples'

/**
 * Freeform questions: the model writes one SELECT over the curated views,
 * seeing only the relevant schema chunks, a few similar approved examples, and
 * the ids code already resolved. One repair attempt with the real error (or
 * "0 rows"), then stop. Max 2 SQL attempts per turn.
 */

const RULES = `You write ONE read-only PostgreSQL SELECT (CTEs allowed) for SportQuery.
Rules:
- Prefer the sq_* views; they are already league-scoped and normalized.
- If CONTEXT gives player ids or team ids, filter by those ids (player_id = …), never by name text. Names carry accents.
- Shared tables (games, teams, players, game_odds, pick_results, sq_team_results, sq_prop_lines) need a league_id filter.
- "This season" = the latest season with played games for that league: (SELECT MAX(season) FROM sq_team_results WHERE league_id = N AND result IS NOT NULL).
- "Last night" = the latest game_date before today that has rows; do not assume yesterday has games.
- Exclude preseason (use is_regular_season, or game_type <> 'preseason' for playoffs too).
- Always ORDER BY and LIMIT (≤ 50). Select player_id and player_name for player rows, team for team rows.
- Select the values the answer needs, already aggregated and rounded (ROUND(x::numeric, 1)); include game counts for averages.
- If the data cannot answer the question, return sql: null and say why in reason.
Return JSON: {"sql": string|null, "reason": string}.`

const SCHEMA = {
  name: 'sql',
  schema: {
    type: 'object',
    properties: {
      sql: { anyOf: [{ type: 'string' }, { type: 'null' }] },
      reason: { type: 'string' },
    },
    required: ['sql', 'reason'],
    additionalProperties: false,
  },
}

export interface FreeformResult {
  rows: Record<string, unknown>[]
  sql: string | null
  /** Internal failure (validator/SQL error). Logged, never shown verbatim. */
  error: string | null
  /** The model's own explanation of why the data can't answer this; user-facing. */
  declined?: string
}

export interface FreeformDeps {
  chat: typeof chatJson
  usage: LlmUsage
  validate: (sql: string) => Promise<{ ok: true; rewritten: string } | { ok: false; reason: string }>
  run: (sql: string) => Promise<Record<string, unknown>[]>
  examples: (text: string, league: ResolvedContext['league']) => Promise<Example[]>
  trace: Trace
}

function contextBlock(ctx: ResolvedContext): string {
  // No league named or implied: NBA, the same default selectChunks shows the schema for.
  // A null league_id made the model decline outright ("who made the most 3pters").
  const league = ctx.league ?? 'nba'
  return JSON.stringify({
    league,
    league_id: { nba: 1, mlb: 2, nfl: 3, nhl: 4 }[league],
    players: ctx.players.map((p) => ({ player_id: p.id, name: p.name, team: p.team })),
    teams: ctx.teams.map((t) => ({ team_id: t.id, abbr: t.abbr })),
    opponent: ctx.opponent ? { team_id: ctx.opponent.id, abbr: ctx.opponent.abbr } : null,
    game: ctx.game ? { game_id: ctx.game.id, date: ctx.game.date } : null,
    date: ctx.date,
    stat: ctx.stat,
    line: ctx.line,
  })
}

export async function runFreeform(
  text: string,
  ctx: ResolvedContext,
  plan: Plan,
  deps: FreeformDeps
): Promise<FreeformResult> {
  const examples = await deps.examples(text, ctx.league)
  const exampleText = examples.length
    ? `\n\nSIMILAR APPROVED EXAMPLES:\n${examples.map((e) => `Q: ${e.question}\nSQL: ${e.sql}`).join('\n\n')}`
    : ''
  // Static rules + schema first (cacheable prefix); per-question data last.
  const system = `${RULES}\n\nSCHEMA:\n${selectChunks(ctx, plan, text)}${exampleText}`
  const question = `CONTEXT: ${contextBlock(ctx)}\nINTENT: ${plan.intent}\n\nQUESTION: ${text}`

  const messages: { role: 'user' | 'assistant'; content: string }[] = [{ role: 'user', content: question }]
  let lastError: string | null = null

  for (let attempt = 0; attempt < 2; attempt++) {
    const out = await deps.chat<{ sql: string | null; reason: string }>({
      system,
      messages,
      schema: SCHEMA,
      effort: 'medium',
      usage: deps.usage,
      maxTokens: 2500,
    })
    if (!out.sql) return { rows: [], sql: null, error: null, declined: out.reason || 'The data cannot answer this question.' }

    let problem: string
    const v = await deps.validate(out.sql)
    if (v.ok === false) {
      problem = `The validator rejected it: ${v.reason}`
      lastError = v.reason
      deps.trace.sqlAttempts.push({ sql: out.sql, error: v.reason, rows: 0 })
    } else {
      try {
        const rows = await deps.run(v.rewritten)
        deps.trace.sqlAttempts.push({ sql: out.sql, rows: rows.length })
        if (rows.length > 0 || attempt === 1) return { rows, sql: out.sql, error: null }
        problem = 'It ran but returned 0 rows. Check the filters, dates and ids against CONTEXT; widen if the question allows.'
      } catch (err) {
        const message = (err as Error).message
        lastError = message
        problem = `It failed: ${message}`
        deps.trace.sqlAttempts.push({ sql: out.sql, error: message, rows: 0 })
      }
    }
    messages.push({ role: 'assistant', content: JSON.stringify(out) }, { role: 'user', content: `${problem}\nWrite a corrected query.` })
  }
  return { rows: [], sql: null, error: lastError }
}
