import { describe, it, expect, vi, beforeEach } from 'vitest'

const appendMessage = vi.fn()
const getMessages = vi.fn()
const ownsSession = vi.fn()
const setSessionTitle = vi.fn()
vi.mock('../src/services/sportquerySession', () => ({
  appendMessage: (...a: unknown[]) => appendMessage(...a),
  getMessages: (...a: unknown[]) => getMessages(...a),
  ownsSession: (...a: unknown[]) => ownsSession(...a),
  setSessionTitle: (...a: unknown[]) => setSessionTitle(...a),
  createSession: vi.fn(),
  deleteSession: vi.fn(),
  listSessions: vi.fn(),
}))

const runTurn = vi.fn()
vi.mock('../src/sportquery/pipeline', () => ({
  runTurn: (...a: unknown[]) => runTurn(...a),
  defaultDeps: () => ({}),
}))
vi.mock('../src/config/supabaseAdmin', () => ({ supabaseAdmin: {} }))

import { postMessage } from '../src/controllers/sportquery'

function fakeRes() {
  const frames: string[] = []
  return {
    frames,
    status: vi.fn().mockReturnThis(),
    json: vi.fn(),
    setHeader: vi.fn(),
    flushHeaders: vi.fn(),
    write: (s: string) => frames.push(s),
    end: vi.fn(),
  }
}
const req = (body: unknown) => ({ body, sqUser: { id: 'client-1' } }) as any

const events = (frames: string[]) => frames.filter((f) => f.startsWith('event:')).map((f) => f.slice(7).trim())

beforeEach(() => {
  vi.clearAllMocks()
  ownsSession.mockResolvedValue(true)
  appendMessage.mockImplementation(async (_s, role) => ({ id: role === 'user' ? 'u1' : 'a1' }))
  getMessages.mockResolvedValue([{ role: 'user', content: 'q', trace: null }])
})

describe('postMessage', () => {
  it('streams pipeline events, persists the trace, and ends with the message id', async () => {
    const trace = { context: {}, plan: null, sqlAttempts: [{ sql: 'SELECT 1', rows: 2 }], llmCalls: 2, promptTokens: 0, completionTokens: 0, timings: [] }
    runTurn.mockImplementation(async (_input, _deps, emit) => {
      emit({ type: 'status', stage: 'resolve', label: 'Reading' })
      emit({ type: 'answer', text: 'hi' })
      emit({ type: 'results', rows: [{ a: 1 }], shape: 'generic', factors: [], disambiguation: null, followUps: [], notice: null })
      return { answer: 'hi', rows: [{ a: 1 }], shape: 'generic', factors: [], followUps: [], sql: 'SELECT 1', trace }
    })
    const res = fakeRes()
    await postMessage(req({ sessionId: 's1', message: 'q' }), res as any)
    expect(events(res.frames)).toEqual(['status', 'answer', 'results', 'done'])
    expect(res.frames.at(-1)).toContain('"messageId":"a1"')
    expect(appendMessage).toHaveBeenLastCalledWith('s1', 'assistant', 'hi', {
      sqlExecuted: 'SELECT 1',
      resultCount: 1,
      resultRows: [{ a: 1 }],
      resultShape: 'generic',
      trace,
    })
    expect(setSessionTitle).toHaveBeenCalledWith('s1', 'q')
  })

  it('passes prior messages with their traces as history', async () => {
    getMessages.mockResolvedValue([
      { role: 'user', content: 'first', trace: null },
      { role: 'assistant', content: 'ans', trace: { context: 'ctx' } },
      { role: 'user', content: 'q', trace: null },
    ])
    runTurn.mockResolvedValue({ answer: 'x', rows: [], shape: 'generic', factors: [], followUps: [], sql: null, trace: {} })
    await postMessage(req({ sessionId: 's1', message: 'q' }), fakeRes() as any)
    expect(runTurn.mock.calls[0]![0]).toEqual({
      text: 'q',
      history: [
        { role: 'user', content: 'first', trace: null },
        { role: 'assistant', content: 'ans', trace: { context: 'ctx' } },
      ],
    })
  })

  it('reports a generic error event when the pipeline throws', async () => {
    runTurn.mockRejectedValue(new Error('pg password leaked in message'))
    const res = fakeRes()
    await postMessage(req({ sessionId: 's1', message: 'q' }), res as any)
    expect(events(res.frames)).toEqual(['error'])
    expect(res.frames.join('')).not.toContain('password')
    expect(res.end).toHaveBeenCalled()
  })

  it('404s for a session the client does not own', async () => {
    ownsSession.mockResolvedValue(false)
    const res = fakeRes()
    await postMessage(req({ sessionId: 's1', message: 'q' }), res as any)
    expect(res.status).toHaveBeenCalledWith(404)
    expect(runTurn).not.toHaveBeenCalled()
  })
})
