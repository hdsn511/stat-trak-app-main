import { describe, it, expect, vi, afterEach } from 'vitest'
import { sendFeedback, streamMessage, type StreamEvent } from './sportqueryApi'

// The real module builds a Supabase client from env vars the tests don't have.
vi.mock('@/lib/supabase', () => ({ getAccessToken: async () => 'test-token' }))

function sse(frames: [string, unknown][]): Response {
  const body = frames.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join('')
  return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
}

afterEach(() => vi.unstubAllGlobals())

describe('streamMessage', () => {
  it('parses status/context/answer/results/done events', async () => {
    const context = { league: 'nba', players: [{ id: 1, name: 'Luka Dončić', league: 'nba', team: 'LAL' }] }
    const bundle = { kind: 'nba_prop', title: 'Luka', asOf: {}, stale: [], data: {} }
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        sse([
          ['status', { stage: 'fetch', label: 'Pulling Luka Dončić points vs HOU' }],
          ['context', { context }],
          ['answer', { text: 'Over in **7 of 10**.' }],
          ['results', { rows: [], shape: 'prop_research', factors: [bundle], disambiguation: null, followUps: ['Rebounds?'], notice: null }],
          ['done', { messageId: 'm1' }],
        ])
      )
    )
    const events: StreamEvent[] = []
    await streamMessage('s1', 'q', (e) => events.push(e))
    expect(events).toEqual([
      { type: 'status', stage: 'fetch', label: 'Pulling Luka Dončić points vs HOU' },
      { type: 'context', context },
      { type: 'answer', text: 'Over in **7 of 10**.' },
      { type: 'results', rows: [], shape: 'prop_research', factors: [bundle], disambiguation: null, followUps: ['Rebounds?'], notice: null },
      { type: 'done', messageId: 'm1' },
    ])
  })
})

describe('sendFeedback', () => {
  it('posts the vote with reason and comment', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    await sendFeedback('m1', 'down', 'wrong_number', 'off by 3')
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toMatch(/\/sportquery\/feedback$/)
    expect(JSON.parse(init.body as string)).toEqual({ messageId: 'm1', rating: 'down', reason: 'wrong_number', comment: 'off by 3' })
  })
})
