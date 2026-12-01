import { attachPlayerContext } from '../services/sportqueryContext'
import { detectShape, enrich } from '../services/sportqueryEnrich'
import { runReadOnly } from '../services/sportqueryDB'
import { validateSql } from '../services/sqlValidator'
import { writeAnswer, templateAnswer, type AnswerDeps, type AnswerInput } from './answer'
import { layered } from './cache'
import { runFreeform, type FreeformResult } from './freeform'
import { retrieveExamples } from './freeform/examples'
import { chatJson } from './llm'
import { planTurn, type PlanDeps } from './plan'
import { realPlaybookDeps } from './playbooks/data'
import { nbaPropResearch } from './playbooks/nbaProp'
import { nflPropResearch } from './playbooks/nflProp'
import { streakBundle } from './playbooks/streaks'
import { gamePreviewBundle } from './playbooks/gamePreview'
import { findGame, findNextGame, resolve, todayEt } from './resolve'
import { loadEntityIndex } from './resolve/entities'
import { lastGoodContext } from './state'
import type { EntityRef, FactorBundle, LlmUsage, Plan, PlaybookName, ResolvedContext, Trace, TurnEvent } from './types'

/**
 * One SportQuery turn: resolve → plan → fetch → answer, emitting progress as
 * it goes. Every stage is injected so the orchestration is tested on its own,
 * and every failure below "resolve" degrades to a notice or a templated
 * answer rather than an error page.
 */

export interface PipelineDeps {
  resolveCtx(text: string, prev: ResolvedContext | null): Promise<ResolvedContext>
  plan(text: string, ctx: ResolvedContext, history: string[], deps: PlanDeps, prevPlan: Plan | null): Promise<Plan>
  playbook(kind: PlaybookName, player: EntityRef | null, ctx: ResolvedContext, plan: Plan): Promise<FactorBundle>
  freeform(
    text: string,
    ctx: ResolvedContext,
    plan: Plan,
    deps: { chat: typeof chatJson; usage: LlmUsage; trace: Trace }
  ): Promise<FreeformResult>
  answer(input: AnswerInput, deps: AnswerDeps): Promise<{ text: string; followUps: string[] }>
  decorateRows(rows: Record<string, unknown>[]): Promise<{ rows: Record<string, unknown>[]; shape: string }>
  chat: typeof chatJson
}

export interface TurnInput {
  text: string
  history: { role: 'user' | 'assistant'; content: string; trace: Trace | null }[]
}

export interface TurnOutput {
  answer: string
  rows: Record<string, unknown>[]
  shape: string
  factors: FactorBundle[]
  followUps: string[]
  sql: string | null
  trace: Trace
}

const ANSWER_DEADLINE_MS = 20_000

const CHAT_FALLBACK =
  'I can look up box scores, splits, streaks, trends, standings, injuries and prop lines across the NBA, MLB, NFL and NHL. Try "Luka over 30.5 points tonight?" or "longest active rebounding streaks".'

const STAT_WORD: Record<string, string> = {
  pts: 'points', reb: 'rebounds', ast: 'assists', fg3m: 'threes', pra: 'PRA', pr: 'points + rebounds', pa: 'points + assists',
  ra: 'rebounds + assists', payds: 'passing yards', patd: 'passing TDs', ruyds: 'rushing yards', recyds: 'receiving yards', rec: 'receptions',
}

function fetchLabel(ctx: ResolvedContext, plan: Plan): string {
  if (plan.playbook === 'game_preview') return `Pulling the ${ctx.teams.map((t) => t.abbr).join(' & ')} game preview`
  if (plan.playbook === 'streaks') return `Scanning active ${ctx.league?.toUpperCase() ?? ''} streaks`.replace(/\s+/g, ' ')
  const names = ctx.players.map((p) => p.name).join(' & ')
  const stat = plan.stat ?? ctx.stat
  if (plan.playbook) {
    return `Pulling ${names}${stat ? ` ${STAT_WORD[stat] ?? stat}` : ''}${ctx.opponent ? ` vs ${ctx.opponent.abbr}` : ''}`
  }
  const subject = names || ctx.teams.map((t) => t.abbr).join(' & ') || ctx.league?.toUpperCase() || 'the'
  return `Querying ${subject} data`
}

function historyLines(history: TurnInput['history']): string[] {
  return history.slice(-6).map((m) => `${m.role === 'user' ? 'Q' : 'A'}: ${m.content.split('\n')[0]!.slice(0, 200)}`)
}

export async function runTurn(input: TurnInput, deps: PipelineDeps, emit: (e: TurnEvent) => void): Promise<TurnOutput> {
  const t0 = Date.now()
  const usage: LlmUsage = { calls: 0, promptTokens: 0, completionTokens: 0 }
  const timings: Trace['timings'] = []
  const timed = async <T>(stage: string, fn: () => Promise<T>): Promise<T> => {
    const s = Date.now()
    try {
      return await fn()
    } finally {
      timings.push({ stage, ms: Date.now() - s })
    }
  }

  emit({ type: 'status', stage: 'resolve', label: 'Reading your question' })
  const assistantTurns = input.history.filter((m) => m.role === 'assistant')
  const prev = lastGoodContext(assistantTurns)
  const prevPlan = [...assistantTurns].reverse().find((m) => m.trace?.plan)?.trace?.plan ?? null
  const ctx = await timed('resolve', () => deps.resolveCtx(input.text, prev))
  const trace: Trace = { context: ctx, plan: null, sqlAttempts: [], llmCalls: 0, promptTokens: 0, completionTokens: 0, timings }
  emit({ type: 'context', context: ctx })

  emit({ type: 'status', stage: 'plan', label: 'Working out what you need' })
  let plan: Plan
  try {
    plan = await timed('plan', () => deps.plan(input.text, ctx, historyLines(input.history), { chat: deps.chat, usage }, prevPlan))
  } catch {
    plan = { intent: 'freeform', playbook: null, stat: ctx.stat, line: ctx.line, window: null, needsSql: true }
  }
  trace.plan = plan
  trace.intent = plan.intent

  const finish = (out: Omit<TurnOutput, 'trace'>, disambiguation: ResolvedContext['ambiguity'], notice: string | null): TurnOutput => {
    trace.llmCalls = usage.calls
    trace.promptTokens = usage.promptTokens
    trace.completionTokens = usage.completionTokens
    if (out.factors.length) trace.factors = out.factors
    emit({ type: 'answer', text: out.answer })
    emit({ type: 'results', rows: out.rows, shape: out.shape, factors: out.factors, disambiguation, followUps: out.followUps, notice })
    console.log(
      JSON.stringify({
        level: 'info', msg: 'sq_turn', intent: plan.intent, playbook: plan.playbook, llmCalls: usage.calls,
        promptTokens: usage.promptTokens, completionTokens: usage.completionTokens, totalMs: Date.now() - t0,
        timings, verifier: trace.verifier ?? null,
      })
    )
    return { ...out, trace }
  }

  if (plan.intent === 'chat') {
    return finish(
      { answer: plan.reply ?? CHAT_FALLBACK, rows: [], shape: 'generic', factors: [], followUps: [], sql: null },
      ctx.ambiguity,
      null
    )
  }

  emit({ type: 'status', stage: 'fetch', label: fetchLabel(ctx, plan) })
  let factors: FactorBundle[] = []
  let rows: Record<string, unknown>[] = []
  let sql: string | null = null
  let notice: string | null = null

  if (plan.playbook) {
    trace.playbook = plan.playbook
    try {
      factors = await timed('playbook', () =>
        plan.playbook === 'streaks' || plan.playbook === 'game_preview'
          ? Promise.all([deps.playbook(plan.playbook, null, ctx, plan)])
          : Promise.all(ctx.players.slice(0, 3).map((p) => deps.playbook(plan.playbook!, p, ctx, plan)))
      )
    } catch (err) {
      console.error('[sportquery] playbook failed', (err as Error).message)
      notice = "Couldn't load the matchup data right now. Try again in a moment."
    }
  } else {
    const ff: FreeformResult = await timed('freeform', () => deps.freeform(input.text, ctx, plan, { chat: deps.chat, usage, trace })).catch(
      (err: Error) => {
        console.error('[sportquery] freeform failed', err.message)
        return { rows: [], sql: null, error: err.message }
      }
    )
    rows = ff.rows
    sql = ff.sql
    // A decline is the model explaining a real data gap; an error is ours and stays in the logs.
    if (!rows.length) notice = ff.declined ?? (ff.error ? "I couldn't build a query that answers that. Try naming the player or team, or rephrasing." : null)
  }

  emit({ type: 'status', stage: 'answer', label: 'Writing the answer' })
  const answerInput: AnswerInput = { text: input.text, ctx, plan, rows, factors, notice }
  let answer: { text: string; followUps: string[] }
  if (Date.now() - t0 > ANSWER_DEADLINE_MS) {
    answer = { text: templateAnswer(answerInput), followUps: [] }
  } else {
    answer = await timed('answer', () => deps.answer(answerInput, { chat: deps.chat, usage, trace })).catch(() => ({
      text: templateAnswer(answerInput) || 'Something went wrong writing that answer — the data is below.',
      followUps: [],
    }))
  }

  const decorated = await deps.decorateRows(rows).catch(() => ({ rows, shape: 'generic' }))
  const shape = factors.length ? (factors[0]!.kind === 'nba_prop' || factors[0]!.kind === 'nfl_prop' ? 'prop_research' : factors[0]!.kind) : decorated.shape
  return finish({ answer: answer.text, rows: decorated.rows, shape, factors, followUps: answer.followUps, sql }, null, notice)
}

// ── Real wiring ─────────────────────────────────────────────────────────────

export function defaultDeps(): PipelineDeps {
  return {
    async resolveCtx(text, prev) {
      const index = await loadEntityIndex()
      return resolve(text, prev, { index, todayEt: todayEt(), findGame, findNextGame })
    },
    plan: planTurn,
    async playbook(kind, player, ctx, plan) {
      const today = todayEt()
      if (kind === 'game_preview') {
        const g = ctx.game ?? ctx.nextGame
        return layered(`pb:game:${g?.id ?? 'none'}:${today}`, 600, () => gamePreviewBundle(ctx))
      }
      if (kind === 'streaks') return layered(`pb:streaks:${ctx.league}:${ctx.stat}:${today}`, 600, () => streakBundle(ctx))
      const d = realPlaybookDeps(await loadEntityIndex(), today)
      const key = `pb:${kind}:${player!.id}:${ctx.game?.id ?? ctx.nextGame?.id ?? 'none'}:${plan.stat ?? ctx.stat}:${plan.line ?? ctx.line}:${ctx.overUnder}:${today}`
      return layered(key, 600, () => (kind === 'nfl_prop' ? nflPropResearch(player!, ctx, plan, d) : nbaPropResearch(player!, ctx, plan, d)))
    },
    freeform: (text, ctx, plan, d) =>
      runFreeform(text, ctx, plan, { ...d, validate: validateSql, run: runReadOnly, examples: retrieveExamples }),
    answer: writeAnswer,
    async decorateRows(rows) {
      const withCtx = await attachPlayerContext(rows)
      const shape = detectShape(withCtx)
      return { rows: enrich(shape, withCtx), shape }
    },
    chat: chatJson,
  }
}
