import { getAccessToken } from '@/lib/supabase'

// See services/api.ts for why this is relative by default.
const BASE = `${import.meta.env.VITE_API_BASE_URL ?? '/api'}/sportquery`

async function clientHeaders(extra?: HeadersInit): Promise<HeadersInit> {
  return { Authorization: `Bearer ${await getAccessToken()}`, ...extra }
}

export type SessionSummary = {
  id: string
  title: string | null
  created_at: string
  updated_at: string
}

/** Shape the server detected for a result set; drives which card renders. */
export type ResultShape = 'player_trends' | 'player_games' | 'picks' | 'lines' | 'generic' | 'prop_research' | 'streaks' | 'game_preview'

export type League = 'nba' | 'mlb' | 'nfl' | 'nhl'

/** What the server understood the question to be about (mirrors server ResolvedContext). */
export interface ResolvedContext {
  league: League | null
  players: { id: number; name: string; league: League; team: string | null; position?: string | null }[]
  teams: { id: number; abbr: string; name: string; league: League }[]
  opponent: { id: number; abbr: string; name: string; league: League } | null
  game: { id: number; date: string; homeTeamId: number; awayTeamId: number; time: string | null } | null
  nextGame: { id: number; date: string; homeTeamId: number; awayTeamId: number; time: string | null } | null
  date: string | null
  dateWord: string | null
  stat: string | null
  line: number | null
  overUnder: 'over' | 'under' | null
  ambiguity: { prompt: string; candidates: string[] } | null
}

/** Everything a playbook computed for one player (or the streak list). */
export interface FactorBundle {
  kind: 'nba_prop' | 'nfl_prop' | 'streaks' | 'game_preview'
  title: string
  asOf: Record<string, string>
  stale: string[]
  data: Record<string, unknown>
}

export interface MessageTrace {
  context?: ResolvedContext
  factors?: FactorBundle[]
  intent?: string
}

/** One result row. Columns vary by shape, so this stays open. */
export type ResultRow = Record<string, unknown>

export type MessageRow = {
  id: string
  session_id: string
  role: 'user' | 'assistant'
  content: string
  sql_executed: string | null
  result_count: number | null
  result_rows: ResultRow[] | null
  result_shape: ResultShape | null
  trace: MessageTrace | null
  created_at: string
}

async function json<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => null)
  if (!res.ok || !body?.success) {
    throw new Error(body?.error || `Request failed (${res.status})`)
  }
  return body.data as T
}

export async function createSession(): Promise<string> {
  const res = await fetch(`${BASE}/session`, { method: 'POST', headers: await clientHeaders() })
  const data = await json<{ sessionId: string }>(res)
  return data.sessionId
}

export async function listSessions(): Promise<SessionSummary[]> {
  return json(await fetch(`${BASE}/sessions`, { headers: await clientHeaders() }))
}

export async function loadMessages(sessionId: string): Promise<MessageRow[]> {
  return json(await fetch(`${BASE}/session/${sessionId}/messages`, { headers: await clientHeaders() }))
}

export async function deleteSession(sessionId: string): Promise<void> {
  const res = await fetch(`${BASE}/session/${sessionId}`, {
    method: 'DELETE',
    headers: await clientHeaders(),
  })
  await json<unknown>(res)
}

export type Disambiguation = { candidates: string[]; prompt: string }

export type StreamEvent =
  | { type: 'status'; stage: 'resolve' | 'plan' | 'fetch' | 'answer'; label: string }
  | { type: 'context'; context: ResolvedContext }
  | { type: 'answer'; text: string }
  | {
      type: 'results'
      rows: ResultRow[]
      shape: ResultShape
      factors: FactorBundle[]
      /** Something the user should know (stale data, a gap, why nothing came back). */
      notice: string | null
      disambiguation: Disambiguation | null
      followUps: string[]
    }
  | { type: 'done'; messageId: string | null }
  | { type: 'error'; error: string; code?: string }

export type FeedbackReason = 'wrong_entity' | 'wrong_number' | 'missing_info' | 'misunderstood' | 'too_slow' | 'other'

export async function sendFeedback(
  messageId: string,
  rating: 'up' | 'down',
  reason?: FeedbackReason,
  comment?: string
): Promise<void> {
  const res = await fetch(`${BASE}/feedback`, {
    method: 'POST',
    headers: await clientHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ messageId, rating, ...(reason ? { reason } : {}), ...(comment ? { comment } : {}) }),
  })
  await json<unknown>(res)
}

/**
 * POST a message and dispatch the server-sent events it streams back.
 *
 * The endpoint answers with SSE on success but plain JSON on rejection (a rate
 * limit, a validation error), so the content type is checked before the body
 * is treated as a stream.
 */
export async function streamMessage(
  sessionId: string,
  message: string,
  onEvent: (e: StreamEvent) => void,
  signal?: AbortSignal
): Promise<void> {
  const res = await fetch(`${BASE}/message`, {
    method: 'POST',
    headers: await clientHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ sessionId, message }),
    signal,
  })

  const contentType = res.headers.get('content-type') ?? ''
  if (!contentType.includes('text/event-stream')) {
    const body = await res.json().catch(() => null)
    const error =
      body?.error ??
      (res.status === 429 ? 'Rate limited — slow down for a moment.' : `Request failed (${res.status})`)
    onEvent({ type: 'error', error, code: body?.code })
    return
  }

  if (!res.body) {
    onEvent({ type: 'error', error: 'No response body' })
    return
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  const dispatch = (chunk: string) => {
    const eventLine = chunk.match(/^event:\s*(.+)$/m)
    // A data payload can wrap across lines; join every data: line in the frame.
    const dataLines = [...chunk.matchAll(/^data:\s?(.*)$/gm)].map((m) => m[1])
    if (!eventLine || dataLines.length === 0) return

    let data: Record<string, unknown>
    try {
      data = JSON.parse(dataLines.join('\n'))
    } catch {
      return
    }

    switch (eventLine[1]!.trim()) {
      case 'status':
        onEvent({ type: 'status', stage: data.stage as 'resolve', label: String(data.label ?? '') })
        break
      case 'context':
        onEvent({ type: 'context', context: data.context as ResolvedContext })
        break
      case 'answer':
        onEvent({ type: 'answer', text: String(data.text ?? '') })
        break
      case 'results':
        onEvent({
          type: 'results',
          rows: (data.rows as ResultRow[]) ?? [],
          shape: (data.shape as ResultShape) ?? 'generic',
          factors: (data.factors as FactorBundle[]) ?? [],
          disambiguation: (data.disambiguation as Disambiguation) ?? null,
          followUps: (data.followUps as string[]) ?? [],
          notice: (data.notice as string) ?? null,
        })
        break
      case 'done':
        onEvent({ type: 'done', messageId: (data.messageId as string) ?? null })
        break
      case 'error':
        onEvent({ type: 'error', error: String(data.error ?? 'unknown') })
        break
    }
  }

  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const frames = buffer.split('\n\n')
    buffer = frames.pop() ?? ''
    frames.forEach(dispatch)
  }
  if (buffer.trim()) dispatch(buffer)
}
