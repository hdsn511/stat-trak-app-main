import type { chatJson } from './llm'
import type { FactorBundle, LlmUsage, Plan, ResolvedContext, Trace } from './types'
import { checkGrounded, hasPlaceholder } from './verify'

/**
 * Writes the user-facing answer from data that has already been fetched. The
 * model sees the rows / factor bundles and nothing else (no schema), and every
 * number it writes is checked against them. One rewrite naming the offending
 * numbers; after that a deterministic template that cannot be wrong.
 */

const SYSTEM = `You are SportQuery, a sharp sports-stats analyst. Answer the user's question using ONLY the numbers in DATA.
Format (light markdown):
- answer: the direct answer in one sentence; bold the key names and numbers (**Luka Dončić**, **7 of 10**).
- bullets: the evidence, 2-4 items (none for a single plain fact), each one short line with its numbers and sample size ("4 of his last 5", "in 6 games vs HOU"). No leading dash.
- If anything argues the other way, one bullet for it.
- If DATA lists stale sources, end with a bullet naming them and the date from asOf.
Rules:
- Never state a number that is not in DATA, CONTEXT or the question. Do not compute new averages or percentages; pct is a fraction (0.7 = 70%).
- Never predict or say a player "will" hit or a team "will" win; describe the evidence.
- For a prop, the lean follows the hit rates: call the over likely only if the last-10 and season rates are both above 50% (the under: both below); if they disagree, say it is mixed. Use the given hit counts; never count games from the recent list yourself.
- For a game (a factor with home/away): first line says which side the evidence leans to, then 3-4 bullets with numbers: season records and last-10 form, the home team's home and the road team's road record, the biggest offense/defense rank gaps (rank N of teamCount), key players OUT, and the spread/moneyline when odds are given. Say "favored" only about the market, and only when odds are given.
- Defense ranks: 1 = allows the fewest (toughest); the highest number = allows the most (best matchup for the offense).
- For lists of rows, summarize what they show; state a count only as given in rowCount.
- Refer to players by full or last name, never first name alone.
- No SQL, table or column names, ids or rowCount wording, no headings, under 130 words.
follow_ups: 2-3 short next questions about the same players/teams (stats, splits, matchups, props).`

const SCHEMA = {
  name: 'answer',
  schema: {
    type: 'object',
    properties: {
      answer: { type: 'string' },
      bullets: { type: 'array', items: { type: 'string' } },
      follow_ups: { type: 'array', items: { type: 'string' } },
    },
    required: ['answer', 'bullets', 'follow_ups'],
    additionalProperties: false,
  },
}

const UNANSWERABLE_FOLLOW_UP = /salar|contract|play.?by.?play|\blive\b|in-game|nhl.*props?|props?.*nhl|weather|predict/i

export interface AnswerInput {
  text: string
  ctx: ResolvedContext
  plan: Plan
  rows: Record<string, unknown>[]
  factors: FactorBundle[]
  notice: string | null
}

export interface AnswerDeps {
  chat: typeof chatJson
  usage: LlmUsage
  trace: Trace
}

// ── Deterministic rendering ─────────────────────────────────────────────────

type Rate = { label: string; games: number; hits: number | null; avg: number | null }
const pctText = (hits: number, games: number) => `${hits} of ${games}`

function propTemplate(b: FactorBundle): string {
  const d = b.data as any
  if (d.empty) return d.reason
  const name = d.player?.name ?? 'This player'
  const label = d.stat?.label ?? ''
  const side = d.stat?.side ?? 'over'
  const line: number | null = d.line?.value ?? null
  const rates: Rate[] = d.hitRates ?? []
  const lines: string[] = []

  if (line !== null) {
    const recent = rates.find((r) => r.label === 'L10') ?? rates[1] ?? rates[0]
    const season = rates.find((r) => r.label === 'Season')
    const head = [recent && recent.hits !== null ? `**${pctText(recent.hits, recent.games)}** (${recent.label})` : null, season && season.hits !== null ? `**${pctText(season.hits, season.games)}** this season` : null]
      .filter(Boolean)
      .join(' and ')
    lines.push(`**${name}** ${label} ${side} ${line}: cleared it in ${head || 'no recorded games'}.`)
  } else {
    lines.push(`**${name}** ${label}: no line found for this game.`)
  }
  // The factor card renders every number; the fallback text is only the verdict
  // plus the two matchup facts most worth reading first.
  if (line === null) {
    const l10 = rates.find((r) => r.label === 'L10')
    if (l10?.avg != null) lines.push(`- avg ${l10.avg} over his last ${l10.games} games`)
  }
  if (d.vsOpponent?.games) lines.push(`- vs ${d.vsOpponent.opponent}: ${d.vsOpponent.hits !== null ? `${pctText(d.vsOpponent.hits, d.vsOpponent.games)}, ` : ''}avg ${d.vsOpponent.avg}`)
  if (d.oppDefense?.rank) lines.push(`- ${d.opponent?.abbr ?? 'Opponent'} ranks ${d.oppDefense.rank} of ${d.oppDefense.of} against ${d.oppDefense.positionGroup} (${d.oppDefense.allowedPerGame} allowed per game)`)
  if (b.stale.length) lines.push(`- Out of date: ${b.stale.map((k) => `${k} (${(b.asOf[k] ?? '').slice(0, 10)})`).join(', ')}`)
  return lines.slice(0, 4).join('\n')
}

function gameTemplate(b: FactorBundle): string {
  const d = b.data as any
  if (d.empty) return d.reason
  const rec = (r: any) => (r ? `${r.w}-${r.l}${r.t ? `-${r.t}` : ''}` : '—')
  const lines = [`**${b.title}** (${d.game.date}): ${d.away.team} ${rec(d.away.record)}, ${d.home.team} ${rec(d.home.record)}.`]
  for (const s of [d.away, d.home]) lines.push(`- ${s.team} last ${s.last10.games}: ${s.last10.wins}-${s.last10.losses}`)
  if (d.odds?.spreadHome != null) lines.push(`- Spread: ${d.home.team} ${d.odds.spreadHome > 0 ? '+' : ''}${d.odds.spreadHome}`)
  return lines.join('\n')
}

function streakTemplate(b: FactorBundle): string {
  const d = b.data as any
  if (d.empty) return d.reason
  const rows = (d.rows ?? []).slice(0, 6)
  return [`**${b.title}**${d.slate ? ` (slate ${d.slate})` : ''}:`, ...rows.map((r: any) => `- **${r.name}** (${r.team}): ${r.depth} straight games with ${r.stat} ≥ ${r.rung}, L10 avg ${r.l10_avg}`)].join('\n')
}

function rowLabel(r: Record<string, unknown>): string {
  return String(r.player_name ?? r.name ?? r.team ?? r.team_name ?? r.opponent ?? 'Row')
}

function rowsTemplate(rows: Record<string, unknown>[]): string {
  const lines = [`Found **${rows.length}** result${rows.length === 1 ? '' : 's'}.`]
  for (const r of rows.slice(0, 5)) {
    const nums = Object.entries(r)
      .filter(([k, v]) => typeof v === 'number' || (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) && !/id$/.test(k)))
      .filter(([k]) => !/(^|_)id$/.test(k))
      .slice(0, 3)
      // Raw SQL floats (z-scores) arrive with 16 decimals; no one reads those.
      .map(([k, v]) => `${k.replace(/_/g, ' ')} ${Math.round(Number(v) * 100) / 100}`)
    lines.push(`- **${rowLabel(r)}**${nums.length ? `: ${nums.join(', ')}` : ''}`)
  }
  return lines.join('\n')
}

export function templateAnswer(input: AnswerInput): string {
  const parts = input.factors.map((b) => (b.kind === 'streaks' ? streakTemplate(b) : b.kind === 'game_preview' ? gameTemplate(b) : propTemplate(b)))
  if (input.rows.length) parts.push(rowsTemplate(input.rows))
  if (input.notice) parts.push(input.notice)
  return parts.join('\n\n')
}

function noDataAnswer(input: AnswerInput): string {
  const { ctx } = input
  const who = [...ctx.players.map((p) => p.name), ...ctx.teams.map((t) => t.abbr)]
  const what = [ctx.stat, ctx.date].filter(Boolean)
  const lines = [`I couldn't find data for ${who.length ? who.join(', ') : 'that'}${what.length ? ` (${what.join(', ')})` : ''}.`]
  if (input.notice) lines.push(input.notice)
  if (ctx.nextGame) lines.push(`Next game: ${ctx.nextGame.date}.`)
  lines.push('StatTrak covers the last three seasons of NBA, MLB, NFL and NHL box scores, plus NBA/MLB/NFL prop lines.')
  return lines.join(' ')
}

// ── Model-written answer ────────────────────────────────────────────────────

function dataBlock(input: AnswerInput): string {
  const factors = input.factors.map((b) => ({ title: b.title, asOf: b.asOf, stale: b.stale, ...b.data }))
  return JSON.stringify({
    ...(factors.length ? { factors } : {}),
    ...(input.rows.length ? { rowCount: input.rows.length, rows: input.rows.slice(0, 25) } : {}),
    ...(input.notice ? { notice: input.notice } : {}),
  })
}

function contextBlock(ctx: ResolvedContext): string {
  return JSON.stringify({
    league: ctx.league,
    players: ctx.players.map((p) => `${p.name} (${p.team})`),
    opponent: ctx.opponent?.abbr ?? null,
    date: ctx.date,
    dateWord: ctx.dateWord,
    stat: ctx.stat,
    line: ctx.line,
  })
}

export async function writeAnswer(input: AnswerInput, deps: AnswerDeps): Promise<{ text: string; followUps: string[] }> {
  if (input.rows.length === 0 && input.factors.length === 0) {
    deps.trace.verifier = { ok: true, ungrounded: [], regenerated: false, fallback: true }
    return { text: noDataAnswer(input), followUps: [] }
  }

  const sources = [input.rows, input.factors, input.ctx, input.text, { rowCount: input.rows.length }]
  const messages: { role: 'user' | 'assistant'; content: string }[] = [
    { role: 'user', content: `DATA: ${dataBlock(input)}\n\nCONTEXT: ${contextBlock(input.ctx)}\n\nQUESTION: ${input.text}` },
  ]

  let regenerated = false
  let lastUngrounded: string[] = []
  for (let attempt = 0; attempt < 2; attempt++) {
    const raw = await deps.chat<{ answer: string; bullets?: string[]; follow_ups: string[] }>({
      system: SYSTEM,
      messages,
      schema: SCHEMA,
      effort: 'low',
      usage: deps.usage,
      maxTokens: 1200,
    })
    // Bullets are a schema field: asked for in prose, the model returned one line.
    const out = { ...raw, answer: [raw.answer.trim(), ...(raw.bullets ?? []).slice(0, 5).map((b) => `- ${b.replace(/^[-•]\s*/, '')}`)].join('\n') }
    const g = checkGrounded(out.answer, sources)
    const placeholder = hasPlaceholder(out.answer)
    if (g.ok && !placeholder) {
      deps.trace.verifier = { ok: true, ungrounded: [], regenerated, fallback: false }
      const followUps = (out.follow_ups ?? []).filter((q) => !UNANSWERABLE_FOLLOW_UP.test(q)).slice(0, 3)
      return { text: out.answer.trim(), followUps }
    }
    lastUngrounded = g.ungrounded
    regenerated = true
    const problem = placeholder
      ? 'Your answer contains template placeholders. Use the actual values from DATA.'
      : `These numbers are not in DATA: ${g.ungrounded.join(', ')}. Remove them or replace them with values that appear in DATA.`
    messages.push({ role: 'assistant', content: JSON.stringify(out) }, { role: 'user', content: `${problem} Rewrite the answer.` })
  }

  deps.trace.verifier = { ok: false, ungrounded: lastUngrounded, regenerated: true, fallback: true }
  return { text: templateAnswer(input), followUps: [] }
}
