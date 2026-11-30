import type { Request, Response } from 'express'
import {
  appendMessage,
  createSession,
  deleteSession,
  getMessages,
  listSessions,
  ownsSession,
  setSessionTitle,
} from '../services/sportquerySession'
import {
  FEEDBACK_REASONS,
  getAssistantMessage,
  precedingQuestion,
  recordFeedback,
} from '../services/sportqueryFeedback'
import { defaultDeps, runTurn } from '../sportquery/pipeline'
import type { TurnEvent } from '../sportquery/types'

const CLIENT_ID_HEADER = 'x-sportquery-client-id'

/** No login exists, so a per-browser id (generated and stored client-side) is
 * the only thing scoping "whose session is this" — see sportquerySession.ts's
 * ownsSession for why every route below checks it. */
function clientIdFrom(req: Request): string {
  const raw = req.get(CLIENT_ID_HEADER)
  return typeof raw === 'string' && raw.trim() ? raw.trim().slice(0, 128) : 'anonymous'
}

export async function postSession(req: Request, res: Response) {
  try {
    const s = await createSession(clientIdFrom(req))
    res.json({ success: true, data: { sessionId: s.id } })
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message })
  }
}

export async function getSessions(req: Request, res: Response) {
  try {
    const rows = await listSessions(clientIdFrom(req))
    res.json({ success: true, data: rows })
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message })
  }
}

export async function getSessionMessages(req: Request, res: Response) {
  try {
    if (!(await ownsSession(req.params.id!, clientIdFrom(req)))) {
      res.status(404).json({ success: false, error: 'session not found' })
      return
    }
    const rows = await getMessages(req.params.id!)
    res.json({ success: true, data: rows })
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message })
  }
}

export async function deleteSessionHandler(req: Request, res: Response) {
  try {
    await deleteSession(req.params.id!, clientIdFrom(req))
    res.json({ success: true })
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message })
  }
}

export async function postMessage(req: Request, res: Response) {
  const { sessionId, message } = req.body ?? {}
  if (!sessionId || !message) {
    res.status(400).json({ success: false, error: 'sessionId and message required' })
    return
  }

  if (!(await ownsSession(sessionId, clientIdFrom(req)))) {
    res.status(404).json({ success: false, error: 'session not found' })
    return
  }

  res.setHeader('Content-Type', 'text/event-stream')
  res.setHeader('Cache-Control', 'no-cache, no-transform')
  res.setHeader('Connection', 'keep-alive')
  res.flushHeaders?.()

  const send = (event: string, data: unknown) => {
    res.write(`event: ${event}
`)
    res.write(`data: ${JSON.stringify(data)}

`)
  }
  // Pipeline events go out as-is, one SSE frame per event.
  const emit = (e: TurnEvent) => {
    const { type, ...data } = e
    send(type, data)
  }

  try {
    await appendMessage(sessionId, 'user', message)
    const history = await getMessages(sessionId)
    const prior = history.slice(0, -1).map((m) => ({ role: m.role, content: m.content, trace: m.trace ?? null }))

    const out = await runTurn({ text: message, history: prior }, defaultDeps(), emit)

    const saved = await appendMessage(sessionId, 'assistant', out.answer, {
      sqlExecuted: out.sql,
      resultCount: out.rows.length,
      resultRows: out.rows.length > 0 ? out.rows : null,
      resultShape: out.rows.length > 0 || out.factors.length > 0 ? out.shape : null,
      trace: out.trace,
    })

    if (history.length === 1) await setSessionTitle(sessionId, message)

    send('done', { messageId: saved.id })
  } catch (err: any) {
    // Internal errors can carry connection strings or SQL; log them, never send them.
    console.error('[sportquery] turn failed', err)
    send('error', { error: 'Something went wrong answering that. Try again in a moment.' })
  } finally {
    res.end()
  }
}

const RATINGS = new Set(['up', 'down'])

/**
 * POST /feedback — thumbs up/down on an assistant answer. The message must be
 * an assistant message in a session this client owns; anything else is a 404,
 * so message ids can't be probed across visitors.
 */
export async function postFeedback(req: Request, res: Response) {
  const { messageId, rating, reason, comment } = req.body ?? {}
  if (typeof messageId !== 'string' || !RATINGS.has(rating)) {
    res.status(400).json({ success: false, error: 'messageId and rating (up|down) required' })
    return
  }
  if (reason !== undefined && reason !== null && !(FEEDBACK_REASONS as readonly string[]).includes(reason)) {
    res.status(400).json({ success: false, error: 'unknown reason' })
    return
  }

  try {
    const msg = await getAssistantMessage(messageId)
    if (!msg || !(await ownsSession(msg.session_id, clientIdFrom(req)))) {
      res.status(404).json({ success: false, error: 'message not found' })
      return
    }
    const question = rating === 'up' ? await precedingQuestion(msg) : null
    await recordFeedback(
      {
        messageId,
        rating,
        reason: reason ?? undefined,
        comment: typeof comment === 'string' && comment.trim() ? comment.trim().slice(0, 500) : undefined,
      },
      msg,
      question
    )
    res.json({ success: true })
  } catch (err) {
    console.error('[sportquery] feedback failed', err)
    res.status(500).json({ success: false, error: 'Could not save feedback' })
  }
}
