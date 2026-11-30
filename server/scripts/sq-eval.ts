/**
 * Replay eval for SportQuery.
 *
 *   npm run sq:eval -- --label v2-1 [--limit 50] [--cases-only] [--adapter v1|v2]
 *
 * Replays every logged user question (session by session, in order, so
 * follow-ups keep their context) plus eval/cases.json through a pipeline
 * adapter, scores each turn, writes eval/results/<label>.json and prints a
 * summary (and a diff against eval/results/v1-baseline.json when present).
 * Nothing is persisted to the chat tables.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { supabaseAdmin } from '../src/config/supabaseAdmin'
import { checkGrounded, hasPlaceholder } from '../src/sportquery/verify'

type Expect = { intent?: string; playerName?: string; opponentAbbr?: string; mustMention?: string[] }
type Turn = { q: string; expect?: Expect }
type Conversation = { id: string; source: 'log' | 'case'; turns: Turn[] }

export interface AdapterResult {
  answer: string
  rows: Record<string, unknown>[]
  factors: unknown | null
  sqlRan: boolean
  intent: string | null
  playerNames: string[]
  opponentAbbr: string | null
  llmCalls: number | null
  promptTokens: number | null
  completionTokens: number | null
}

export interface Adapter {
  name: string
  newConversation(): { turn(text: string): Promise<AdapterResult> }
}

interface TurnRecord {
  conv: string
  source: string
  q: string
  noData: boolean
  zeroRows: boolean
  placeholder: boolean
  ungrounded: string[]
  expectFailures: string[]
  llmCalls: number | null
  promptTokens: number | null
  completionTokens: number | null
  ms: number
  error: string | null
  answer: string
}

const EVAL_DIR = resolve(__dirname, '../eval')

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  return i === -1 ? undefined : process.argv[i + 1]
}

async function loggedConversations(): Promise<Conversation[]> {
  const rows: { session_id: string; content: string }[] = []
  for (let from = 0; ; from += 1000) {
    // .range() needs a total order or pages silently drop rows.
    const { data, error } = await supabaseAdmin
      .from('sportquery_messages')
      .select('session_id, content, created_at, id')
      .eq('role', 'user')
      .order('session_id')
      .order('created_at')
      .order('id')
      .range(from, from + 999)
    if (error) throw error
    rows.push(...(data ?? []))
    if (!data || data.length < 1000) break
  }
  const bySession = new Map<string, Turn[]>()
  for (const r of rows) {
    const list = bySession.get(r.session_id) ?? []
    list.push({ q: r.content })
    bySession.set(r.session_id, list)
  }
  return [...bySession.entries()].map(([id, turns]) => ({ id, source: 'log', turns }))
}

function caseConversations(): Conversation[] {
  const raw = JSON.parse(readFileSync(resolve(EVAL_DIR, 'cases.json'), 'utf8')) as { id: string; turns: Turn[] }[]
  return raw.map((c) => ({ id: c.id, source: 'case', turns: c.turns }))
}

function checkExpect(e: Expect | undefined, r: AdapterResult): string[] {
  if (!e) return []
  const fails: string[] = []
  if (e.intent && r.intent !== null && r.intent !== e.intent) fails.push(`intent ${r.intent} != ${e.intent}`)
  if (e.playerName && !r.playerNames.some((n) => n.toLowerCase().includes(e.playerName!.toLowerCase())))
    if (!r.answer.toLowerCase().includes(e.playerName.toLowerCase())) fails.push(`player ${e.playerName} missing`)
  if (e.opponentAbbr && r.opponentAbbr !== null && r.opponentAbbr !== e.opponentAbbr)
    fails.push(`opponent ${r.opponentAbbr} != ${e.opponentAbbr}`)
  for (const m of e.mustMention ?? []) if (!r.answer.toLowerCase().includes(m.toLowerCase())) fails.push(`missing "${m}"`)
  return fails
}

function pct(n: number, d: number) {
  return d === 0 ? '—' : `${((100 * n) / d).toFixed(1)}%`
}

function summarize(records: TurnRecord[]) {
  const n = records.length
  const ms = records.map((r) => r.ms).sort((a, b) => a - b)
  const sum = (f: (r: TurnRecord) => number | null) => records.reduce((s, r) => s + (f(r) ?? 0), 0)
  return {
    turns: n,
    noData: records.filter((r) => r.noData).length,
    zeroRows: records.filter((r) => r.zeroRows).length,
    placeholder: records.filter((r) => r.placeholder).length,
    ungroundedTurns: records.filter((r) => r.ungrounded.length > 0).length,
    expectFailures: records.filter((r) => r.expectFailures.length > 0).length,
    errors: records.filter((r) => r.error).length,
    avgLlmCalls: +(sum((r) => r.llmCalls) / Math.max(n, 1)).toFixed(2),
    avgPromptTokens: Math.round(sum((r) => r.promptTokens) / Math.max(n, 1)),
    avgCompletionTokens: Math.round(sum((r) => r.completionTokens) / Math.max(n, 1)),
    p50ms: ms[Math.floor(n * 0.5)] ?? 0,
    p95ms: ms[Math.floor(n * 0.95)] ?? 0,
  }
}

function printSummary(label: string, s: ReturnType<typeof summarize>, base?: ReturnType<typeof summarize>) {
  console.log(`\n== ${label} (${s.turns} turns)`)
  const row = (k: keyof typeof s, asPct = true) => {
    const v = s[k] as number
    const b = base ? (base[k] as number) : undefined
    const fmt = (x: number) => (asPct ? `${x} (${pct(x, s.turns)})` : String(x))
    console.log(`  ${String(k).padEnd(20)} ${fmt(v).padEnd(18)}${b !== undefined ? ` baseline ${asPct ? `${b} (${pct(b, base!.turns)})` : b}` : ''}`)
  }
  ;(['noData', 'zeroRows', 'placeholder', 'ungroundedTurns', 'expectFailures', 'errors'] as const).forEach((k) => row(k))
  ;(['avgLlmCalls', 'avgPromptTokens', 'avgCompletionTokens', 'p50ms', 'p95ms'] as const).forEach((k) => row(k, false))
}

async function loadAdapter(name: string): Promise<Adapter> {
  // require, not import(): under tsx's CJS hook a dynamic import() goes to
  // Node's ESM loader, which won't resolve an extensionless .ts path.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  if (name === 'v1') return require('./sq-eval-v1').v1Adapter
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('./sq-eval-v2').v2Adapter
}

async function main() {
  const label = arg('label') ?? `run-${Date.now()}`
  const limit = Number(arg('limit') ?? Infinity)
  const adapter = await loadAdapter(arg('adapter') ?? (label.startsWith('v1') ? 'v1' : 'v2'))
  const convs = [...caseConversations(), ...(process.argv.includes('--cases-only') ? [] : await loggedConversations())]

  const records: TurnRecord[] = []
  let count = 0
  outer: for (const conv of convs) {
    const session = adapter.newConversation()
    for (const t of conv.turns) {
      if (count++ >= limit) break outer
      const start = Date.now()
      try {
        const r = await session.turn(t.q)
        const sources = [r.rows, r.factors, t.q]
        records.push({
          conv: conv.id,
          source: conv.source,
          q: t.q,
          noData: r.rows.length === 0 && !r.factors,
          zeroRows: r.sqlRan && r.rows.length === 0,
          placeholder: hasPlaceholder(r.answer),
          ungrounded: checkGrounded(r.answer, sources).ungrounded,
          expectFailures: checkExpect(t.expect, r),
          llmCalls: r.llmCalls,
          promptTokens: r.promptTokens,
          completionTokens: r.completionTokens,
          ms: Date.now() - start,
          error: null,
          answer: r.answer,
        })
      } catch (err) {
        records.push({
          conv: conv.id, source: conv.source, q: t.q, noData: true, zeroRows: false, placeholder: false,
          ungrounded: [], expectFailures: [], llmCalls: null, promptTokens: null, completionTokens: null,
          ms: Date.now() - start, error: (err as Error).message, answer: '',
        })
      }
      process.stdout.write('.')
    }
  }

  const summary = summarize(records)
  mkdirSync(resolve(EVAL_DIR, 'results'), { recursive: true })
  writeFileSync(resolve(EVAL_DIR, 'results', `${label}.json`), JSON.stringify({ label, adapter: adapter.name, summary, records }, null, 2))
  const basePath = resolve(EVAL_DIR, 'results', 'v1-baseline.json')
  const base = existsSync(basePath) && label !== 'v1-baseline' ? JSON.parse(readFileSync(basePath, 'utf8')).summary : undefined
  printSummary(label, summary, base)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
