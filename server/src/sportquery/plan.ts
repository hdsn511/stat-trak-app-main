import type { chatJson } from './llm'
import { GAME_WORDS, userLine } from './resolve/text'
import type { Intent, LlmUsage, Plan, PlaybookName, ResolvedContext } from './types'

/**
 * Decide what kind of work a turn needs. The common, high-stakes shapes (a
 * player prop, a streak list, an ambiguous name, a greeting) are routed in
 * code; only the long tail goes to the model, with a short intent list.
 */

const INTENTS: Intent[] = ['prop_research', 'player_stats', 'game_lookup', 'team_lookup', 'streaks', 'leaders', 'compare', 'trend', 'freeform', 'chat']
const PLAYBOOKS: PlaybookName[] = ['nba_prop', 'nfl_prop', 'streaks', 'game_preview']

const GREETING = /^\s*(hi|hello|hey|yo|sup|hiya|thanks|thank you|thx|ty|cool|ok|okay)\b[\s!.?]*$/i
const PROP_WORDS = /\b(over|under|line|lines|prop|props|hit|hitting|clear|exceed|favor|favour|safer|safe play|bet|lock)\b/i
const STREAK_WORDS = /\bstreaks?\b|\bin a row\b|\bstraight games\b/i

const GREETING_REPLY =
  'Hey. Ask me about any player, team, game or prop: "Luka over 30.5 points tonight?", "longest active points streaks", or "who scored the most last night".'

const SYSTEM = `You route sports-stats questions for SportQuery (NBA, MLB, NFL, NHL).
Pick exactly one intent:
- prop_research: whether a player clears a stat line or prop (only NBA/NFL players)
- player_stats: a player's numbers, game logs, splits, averages, career
- game_lookup: a specific game's result, box score or schedule
- team_lookup: a team's record, results, standings or team stats
- streaks: players on active streaks of clearing a stat
- leaders: rankings or "who has the most/least"
- compare: two or more players or teams side by side
- trend: who is trending up or down recently
- freeform: anything else that needs data
- chat: no data needed (meta question, clarification, thanks)
Set playbook to "nba_prop" or "nfl_prop" only for prop_research in that sport, "streaks" only for streaks, "game_preview" for a named team's upcoming game (who wins, preview, spread), else null.
Set needsSql true whenever data must be fetched and no playbook applies.
stat: the stat key if one is clear, else null. line: the numeric line if given, else null. window: N for "last N games", else null.
The CONTEXT block lists what code already resolved (players, teams, league, date). Trust it.`

const nullable = (schema: object) => ({ anyOf: [schema, { type: 'null' }] })

const PLAN_SCHEMA = {
  name: 'plan',
  schema: {
    type: 'object',
    properties: {
      intent: { type: 'string', enum: INTENTS },
      playbook: nullable({ type: 'string', enum: PLAYBOOKS }),
      stat: nullable({ type: 'string' }),
      line: nullable({ type: 'number' }),
      window: nullable({ type: 'integer' }),
      needsSql: { type: 'boolean' },
    },
    required: ['intent', 'playbook', 'stat', 'line', 'window', 'needsSql'],
    additionalProperties: false,
  },
}

export interface PlanDeps {
  chat: typeof chatJson
  usage: LlmUsage
}

function propPlaybook(ctx: ResolvedContext): PlaybookName | null {
  if (ctx.league === 'nba') return 'nba_prop'
  if (ctx.league === 'nfl') return 'nfl_prop'
  return null
}

/** Keep the model's choice only where it is consistent with what code resolved. */
function coerce(p: Plan, ctx: ResolvedContext): Plan {
  const pb = p.playbook
  const ok =
    pb === null ||
    (pb === 'streaks' && (ctx.league === 'nba' || ctx.league === 'nfl')) ||
    (pb === 'game_preview' && ctx.teams.length > 0 && ctx.players.length === 0 && !!(ctx.game ?? ctx.nextGame)) ||
    (pb !== 'streaks' && pb !== 'game_preview' && pb === propPlaybook(ctx) && ctx.players.length > 0 && (p.stat ?? ctx.stat) !== null)
  if (ok) return p
  return { ...p, intent: 'freeform', playbook: null, needsSql: true }
}

export async function planTurn(
  text: string,
  ctx: ResolvedContext,
  history: string[],
  deps: PlanDeps,
  prevPlan: Plan | null = null
): Promise<Plan> {
  const base = { stat: ctx.stat, line: ctx.line, window: null }

  if (ctx.ambiguity) return { intent: 'chat', playbook: null, ...base, needsSql: false, reply: ctx.ambiguity.prompt }
  if (GREETING.test(text)) return { intent: 'chat', playbook: null, ...base, needsSql: false, reply: GREETING_REPLY }

  const pb = propPlaybook(ctx)
  const sameLeague = ctx.players.every((p) => p.league === ctx.league)
  if (pb && ctx.stat && ctx.players.length >= 1 && ctx.players.length <= 3 && sameLeague && (ctx.line !== null || PROP_WORDS.test(text))) {
    return { intent: 'prop_research', playbook: pb, ...base, needsSql: false }
  }
  // "what about his rebounds" after a prop question is still prop research.
  if (pb && ctx.stat && prevPlan?.intent === 'prop_research' && ctx.players.length >= 1 && ctx.players.length <= 3 && sameLeague) {
    return { intent: 'prop_research', playbook: pb, ...base, needsSql: false }
  }
  // "could the bucks win tonight", "lakers vs rockets preview": a team's game, no player.
  if (ctx.teams.length > 0 && ctx.players.length === 0 && (ctx.game ?? ctx.nextGame) && GAME_WORDS.test(text)) {
    return { intent: 'game_lookup', playbook: 'game_preview', ...base, needsSql: false }
  }
  if (STREAK_WORDS.test(text) && (ctx.league === 'nba' || ctx.league === 'nfl')) {
    return { intent: 'streaks', playbook: 'streaks', ...base, needsSql: false }
  }

  const context = {
    league: ctx.league,
    players: ctx.players.map((p) => `${p.name} (${p.team}, ${p.league})`),
    teams: ctx.teams.map((t) => t.abbr),
    opponent: ctx.opponent?.abbr ?? null,
    date: ctx.date,
    stat: ctx.stat,
    line: ctx.line,
  }
  const plan = await deps.chat<Plan>({
    system: SYSTEM,
    messages: [
      {
        role: 'user',
        content: `${history.length ? `RECENT TURNS:\n${history.slice(-6).join('\n')}\n\n` : ''}CONTEXT: ${JSON.stringify(context)}\n\nQUESTION: ${text}`,
      },
    ],
    schema: PLAN_SCHEMA,
    effort: 'low',
    usage: deps.usage,
    maxTokens: 600,
  })
  return coerce({ ...plan, stat: plan.stat ?? ctx.stat, line: ctx.line ?? (plan.line === null ? null : userLine(plan.line)) }, ctx)
}
