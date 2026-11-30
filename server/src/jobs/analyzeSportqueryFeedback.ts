import { SPORTQUERY_MODEL } from '../config/cerebras'
import { supabaseAdmin } from '../config/supabaseAdmin'
import { chatJson } from '../sportquery/llm'

/**
 * Diagnoses every thumbs-down that has no analysis yet: which pipeline stage
 * failed, why, and what kind of fix would prevent it. Writes one row per
 * message to sportquery_feedback_analysis; changes nothing else. A human reads
 * the digest (npm run sq:feedback-report) and decides what to fix.
 *
 *   npm run sq:feedback-analyze [-- 50]
 */

export const FAILURE_STAGES = ['resolve', 'plan', 'fetch-empty', 'fetch-wrong', 'answer', 'data-gap', 'unsupported', 'user-intent-unclear'] as const
export const FIX_CLASSES = ['new_playbook', 'new_example', 'view_or_column_gap', 'resolver_alias', 'prompt_rule', 'data_pipeline', 'none'] as const

const SYSTEM = `You review failed answers from SportQuery, a sports-stats assistant with this pipeline:
resolve (code matches players/teams/dates/stat/line) → plan (choose a playbook or freeform SQL) → fetch (playbook queries or model-written SQL over curated views) → answer (model writes prose from fetched data; numbers are verified).
Given the user's question, the answer they rejected, their reason/comment, and the turn's TRACE, decide:
- failure_stage: the earliest stage that went wrong. "data-gap" = the data needed isn't stored; "unsupported" = outside the product; "user-intent-unclear" = the question itself was ambiguous.
- root_cause: one or two plain sentences a developer can act on, citing trace evidence.
- fix_class: the kind of change that would prevent it.`

const SCHEMA = {
  name: 'analysis',
  schema: {
    type: 'object',
    properties: {
      failure_stage: { type: 'string', enum: [...FAILURE_STAGES] },
      root_cause: { type: 'string' },
      fix_class: { type: 'string', enum: [...FIX_CLASSES] },
    },
    required: ['failure_stage', 'root_cause', 'fix_class'],
    additionalProperties: false,
  },
}

export interface PendingFeedback {
  message_id: string
  reason: string | null
  comment: string | null
  question: string | null
  answer: string
  trace: unknown
}

export interface AnalyzeDeps {
  chat: typeof chatJson
  pending(limit: number): Promise<PendingFeedback[]>
  save(row: { message_id: string; failure_stage: string; root_cause: string; fix_class: string; model: string }): Promise<void>
}

export async function analyzeFeedback(limit: number, deps: AnalyzeDeps): Promise<number> {
  const items = await deps.pending(limit)
  let done = 0
  for (const f of items) {
    const usage = { calls: 0, promptTokens: 0, completionTokens: 0 }
    const out = await deps.chat<{ failure_stage: string; root_cause: string; fix_class: string }>({
      system: SYSTEM,
      messages: [
        {
          role: 'user',
          content: [
            `QUESTION: ${f.question ?? '(unknown)'}`,
            `ANSWER: ${f.answer}`,
            `USER REASON: ${f.reason ?? '-'}  COMMENT: ${f.comment ?? '-'}`,
            `TRACE: ${JSON.stringify(f.trace ?? null).slice(0, 6000)}`,
          ].join('\n\n'),
        },
      ],
      schema: SCHEMA,
      effort: 'medium',
      usage,
      maxTokens: 1500,
    })
    await deps.save({ message_id: f.message_id, ...out, model: SPORTQUERY_MODEL })
    done++
  }
  return done
}

async function pendingFromDb(limit: number): Promise<PendingFeedback[]> {
  const { data: votes, error } = await supabaseAdmin
    .from('sportquery_feedback')
    .select('message_id, reason, comment, sportquery_feedback_analysis(message_id)')
    .eq('rating', 'down')
    .order('created_at')
    .limit(limit * 3)
  if (error) throw error
  const todo = (votes ?? []).filter((v: any) => !v.sportquery_feedback_analysis || (Array.isArray(v.sportquery_feedback_analysis) && v.sportquery_feedback_analysis.length === 0)).slice(0, limit)

  const out: PendingFeedback[] = []
  for (const v of todo as any[]) {
    const { data: m } = await supabaseAdmin
      .from('sportquery_messages')
      .select('session_id, content, trace, created_at')
      .eq('id', v.message_id)
      .maybeSingle()
    if (!m) continue
    const { data: q } = await supabaseAdmin
      .from('sportquery_messages')
      .select('content')
      .eq('session_id', (m as any).session_id)
      .eq('role', 'user')
      .lt('created_at', (m as any).created_at)
      .order('created_at', { ascending: false })
      .limit(1)
    out.push({ message_id: v.message_id, reason: v.reason, comment: v.comment, question: (q as any)?.[0]?.content ?? null, answer: (m as any).content, trace: (m as any).trace })
  }
  return out
}

if (require.main === module) {
  const limit = Number(process.argv[2] ?? 50)
  analyzeFeedback(limit, {
    chat: chatJson,
    pending: pendingFromDb,
    save: async (row) => {
      const { error } = await supabaseAdmin.from('sportquery_feedback_analysis').upsert(row, { onConflict: 'message_id' })
      if (error) throw error
    },
  })
    .then((n) => console.log(JSON.stringify({ msg: 'sq_feedback_analyzed', count: n })))
    .catch((err) => {
      console.error(err)
      process.exit(1)
    })
}
