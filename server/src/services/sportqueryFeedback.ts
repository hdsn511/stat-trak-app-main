import { supabaseAdmin } from '../config/supabaseAdmin'
import type { Trace } from '../sportquery/types'

/**
 * Thumbs up/down on SportQuery answers.
 *
 * - Every vote is stored (one per message, re-votes overwrite).
 * - A thumbs-up on an answer that ran SQL and found rows proposes that
 *   question → SQL pair as a *candidate* example; a human promotes it
 *   (scripts/sq-promote-examples.ts) before retrieval ever uses it.
 * - A thumbs-down rejects any example that came from that message, and is
 *   later diagnosed by jobs/analyzeSportqueryFeedback.ts.
 */

export const FEEDBACK_REASONS = ['wrong_entity', 'wrong_number', 'missing_info', 'misunderstood', 'too_slow', 'other'] as const
export type FeedbackReason = (typeof FEEDBACK_REASONS)[number]

export interface FeedbackInput {
  messageId: string
  rating: 'up' | 'down'
  reason?: FeedbackReason
  comment?: string
}

export interface AssistantMessage {
  id: string
  session_id: string
  role: string
  sql_executed: string | null
  result_count: number | null
  trace: Partial<Trace> | null
  created_at: string
}

const LEAGUE_ID: Record<string, number> = { nba: 1, mlb: 2, nfl: 3, nhl: 4 }

export function candidateExample(msg: AssistantMessage, question: string | null) {
  if (!msg.sql_executed || !msg.result_count || !question) return null
  const league = (msg.trace?.context as { league?: string } | undefined)?.league
  return {
    question,
    sql: msg.sql_executed,
    league_id: league ? LEAGUE_ID[league] ?? null : null,
    intent: msg.trace?.intent ?? null,
    status: 'candidate' as const,
    source: 'thumbs_up',
    source_message_id: msg.id,
  }
}

export async function getAssistantMessage(id: string): Promise<AssistantMessage | null> {
  const { data, error } = await supabaseAdmin
    .from('sportquery_messages')
    .select('id, session_id, role, sql_executed, result_count, trace, created_at')
    .eq('id', id)
    .eq('role', 'assistant')
    .maybeSingle()
  if (error) throw error
  return (data as AssistantMessage | null) ?? null
}

/** The user message this answer replied to. */
export async function precedingQuestion(msg: AssistantMessage): Promise<string | null> {
  const { data, error } = await supabaseAdmin
    .from('sportquery_messages')
    .select('content')
    .eq('session_id', msg.session_id)
    .eq('role', 'user')
    .lt('created_at', msg.created_at)
    .order('created_at', { ascending: false })
    .limit(1)
  if (error) throw error
  return (data as { content: string }[] | null)?.[0]?.content ?? null
}

export async function recordFeedback(input: FeedbackInput, msg: AssistantMessage, question: string | null): Promise<void> {
  const { error } = await supabaseAdmin.from('sportquery_feedback').upsert(
    {
      message_id: input.messageId,
      session_id: msg.session_id,
      rating: input.rating,
      reason: input.reason ?? null,
      comment: input.comment ?? null,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'message_id' }
  )
  if (error) throw error

  if (input.rating === 'down') {
    const { error: e } = await supabaseAdmin.from('sportquery_examples').update({ status: 'rejected' }).eq('source_message_id', input.messageId)
    if (e) throw e
    return
  }

  const candidate = candidateExample(msg, question)
  if (!candidate) return
  const { data: existing } = await supabaseAdmin.from('sportquery_examples').select('id').eq('question', candidate.question).limit(1)
  if (Array.isArray(existing) && existing.length > 0) return
  const { error: insErr } = await supabaseAdmin.from('sportquery_examples').insert(candidate)
  if (insErr) throw insErr
}
