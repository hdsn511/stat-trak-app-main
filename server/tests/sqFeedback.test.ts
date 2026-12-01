import { describe, it, expect, vi, beforeEach } from 'vitest'

// ── supabaseAdmin fake: records every chained call per table ────────────────
type Call = { table: string; op: string; args: unknown[] }
const calls: Call[] = []
let selectResult: { data: unknown; error: null } = { data: [], error: null }
function builder(table: string) {
  const b: any = {}
  for (const op of ['select', 'insert', 'upsert', 'update', 'delete', 'eq', 'is', 'in', 'lt', 'order', 'limit', 'maybeSingle', 'single', 'not']) {
    b[op] = (...args: unknown[]) => {
      calls.push({ table, op, args })
      return b
    }
  }
  b.then = (resolve: (v: unknown) => void) => resolve(selectResult)
  return b
}
vi.mock('../src/config/supabaseAdmin', () => ({ supabaseAdmin: { from: (t: string) => builder(t) } }))

const ownsSession = vi.fn()
vi.mock('../src/services/sportquerySession', () => ({
  ownsSession: (...a: unknown[]) => ownsSession(...a),
  appendMessage: vi.fn(), getMessages: vi.fn(), setSessionTitle: vi.fn(), createSession: vi.fn(), deleteSession: vi.fn(), listSessions: vi.fn(),
}))
vi.mock('../src/sportquery/pipeline', () => ({ runTurn: vi.fn(), defaultDeps: () => ({}) }))

import { candidateExample, recordFeedback } from '../src/services/sportqueryFeedback'
import { postFeedback } from '../src/controllers/sportquery'
import { analyzeFeedback } from '../src/jobs/analyzeSportqueryFeedback'

const msg = {
  id: 'm1', session_id: 's1', role: 'assistant', sql_executed: 'SELECT 1', result_count: 3,
  trace: { context: { league: 'nba' }, intent: 'leaders' }, created_at: '2026-11-30T10:00:00Z',
}

function res() {
  return { status: vi.fn().mockReturnThis(), json: vi.fn() }
}
const req = (body: unknown) => ({ body, sqUser: { id: 'client-1' } }) as any

beforeEach(() => {
  calls.length = 0
  selectResult = { data: [], error: null }
  ownsSession.mockReset()
})

describe('candidateExample', () => {
  it('thumbs up with sql and rows becomes a candidate', () => {
    expect(candidateExample(msg, 'who scored most last night')).toEqual({
      question: 'who scored most last night', sql: 'SELECT 1', league_id: 1, intent: 'leaders',
      status: 'candidate', source: 'thumbs_up', source_message_id: 'm1',
    })
  })

  it('no sql, no rows or no question → nothing', () => {
    expect(candidateExample({ ...msg, sql_executed: null }, 'q')).toBeNull()
    expect(candidateExample({ ...msg, result_count: 0 }, 'q')).toBeNull()
    expect(candidateExample(msg, null)).toBeNull()
  })
})

describe('recordFeedback', () => {
  it('upserts the rating on message_id', async () => {
    await recordFeedback({ messageId: 'm1', rating: 'down', reason: 'wrong_number', comment: 'off by 3' }, msg, null)
    const up = calls.find((c) => c.table === 'sportquery_feedback' && c.op === 'upsert')!
    expect(up.args[0]).toMatchObject({ message_id: 'm1', session_id: 's1', rating: 'down', reason: 'wrong_number', comment: 'off by 3' })
    expect(up.args[1]).toEqual({ onConflict: 'message_id' })
  })

  it('thumbs down rejects linked example', async () => {
    await recordFeedback({ messageId: 'm1', rating: 'down' }, msg, null)
    const upd = calls.find((c) => c.table === 'sportquery_examples' && c.op === 'update')!
    expect(upd.args[0]).toEqual({ status: 'rejected' })
    expect(calls).toContainEqual({ table: 'sportquery_examples', op: 'eq', args: ['source_message_id', 'm1'] })
  })

  it('thumbs up creates candidate when the question is new', async () => {
    selectResult = { data: [], error: null } // no existing example with this question
    await recordFeedback({ messageId: 'm1', rating: 'up' }, msg, 'who scored most last night')
    const ins = calls.find((c) => c.table === 'sportquery_examples' && c.op === 'insert')
    expect(ins?.args[0]).toMatchObject({ status: 'candidate', source_message_id: 'm1' })
  })
})

describe('postFeedback', () => {
  it('400s on an invalid rating', async () => {
    const r = res()
    await postFeedback(req({ messageId: 'm1', rating: 'meh' }), r as any)
    expect(r.status).toHaveBeenCalledWith(400)
  })

  it("rejects feedback for a message in another client's session", async () => {
    selectResult = { data: msg, error: null }
    ownsSession.mockResolvedValue(false)
    const r = res()
    await postFeedback(req({ messageId: 'm1', rating: 'up' }), r as any)
    expect(r.status).toHaveBeenCalledWith(404)
    expect(calls.some((c) => c.table === 'sportquery_feedback')).toBe(false)
  })

  it('accepts a valid down vote', async () => {
    selectResult = { data: msg, error: null }
    ownsSession.mockResolvedValue(true)
    const r = res()
    await postFeedback(req({ messageId: 'm1', rating: 'down', reason: 'misunderstood', comment: 'x'.repeat(600) }), r as any)
    expect(r.json).toHaveBeenCalledWith({ success: true })
    const up = calls.find((c) => c.table === 'sportquery_feedback' && c.op === 'upsert')!
    expect((up.args[0] as { comment: string }).comment).toHaveLength(500)
  })
})

describe('analyzeFeedback', () => {
  it('analysis writes enum-valid row', async () => {
    const chat = vi.fn().mockResolvedValue({ failure_stage: 'resolve', root_cause: 'Matched the wrong Williams.', fix_class: 'resolver_alias' })
    const insert = vi.fn()
    const n = await analyzeFeedback(10, {
      chat,
      pending: async () => [{ message_id: 'm1', reason: 'wrong_entity', comment: null, question: 'williams reb', answer: 'Kenrich...', trace: { context: {} } }],
      save: insert,
    })
    expect(n).toBe(1)
    expect(insert).toHaveBeenCalledWith({
      message_id: 'm1', failure_stage: 'resolve', root_cause: 'Matched the wrong Williams.', fix_class: 'resolver_alias', model: expect.any(String),
    })
    expect(chat.mock.calls[0]![0].schema.schema.properties.failure_stage.enum).toContain('data-gap')
  })
})
