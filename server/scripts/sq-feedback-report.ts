/**
 * Digest of SportQuery thumbs-downs and their diagnoses.
 *
 *   npm run sq:feedback-report [-- --since 2026-11-01]
 *
 * Counts by failure stage and fix class first (where to spend effort), then
 * each diagnosed answer, newest first. Run `npm run sq:feedback-analyze` first
 * to diagnose new votes.
 */
import { supabaseAdmin } from '../src/config/supabaseAdmin'

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  return i === -1 ? undefined : process.argv[i + 1]
}

async function main() {
  const since = arg('since') ?? '1970-01-01'
  const { data: votes, error } = await supabaseAdmin
    .from('sportquery_feedback')
    .select('message_id, rating, reason, comment, created_at')
    .gte('created_at', since)
    .order('created_at', { ascending: false })
    .limit(1000)
  if (error) throw error
  const up = (votes ?? []).filter((v) => v.rating === 'up').length
  const down = (votes ?? []).filter((v) => v.rating === 'down')
  console.log(`Since ${since}: ${up} up, ${down.length} down`)

  const ids = down.map((v) => v.message_id)
  if (!ids.length) return
  const [{ data: analyses }, { data: messages }] = await Promise.all([
    supabaseAdmin.from('sportquery_feedback_analysis').select('*').in('message_id', ids),
    supabaseAdmin.from('sportquery_messages').select('id, content').in('id', ids),
  ])
  const byId = new Map((analyses ?? []).map((a) => [a.message_id, a]))
  const answer = new Map((messages ?? []).map((m) => [m.id, m.content as string]))

  const count = (key: 'failure_stage' | 'fix_class') => {
    const m = new Map<string, number>()
    for (const a of analyses ?? []) m.set(a[key], (m.get(a[key]) ?? 0) + 1)
    return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(' · ')
  }
  console.log(`\nBy stage:     ${count('failure_stage') || '-'}`)
  console.log(`By fix class: ${count('fix_class') || '-'}`)
  console.log(`Not yet analyzed: ${ids.filter((id) => !byId.has(id)).length}\n`)

  for (const v of down) {
    const a = byId.get(v.message_id)
    console.log(`── ${v.created_at.slice(0, 16)}  ${a ? `[${a.failure_stage} → ${a.fix_class}]` : '[not analyzed]'}  reason=${v.reason ?? '-'}`)
    console.log(`   answer: ${(answer.get(v.message_id) ?? '').split('\n')[0]!.slice(0, 140)}`)
    if (v.comment) console.log(`   user:   ${v.comment}`)
    if (a) console.log(`   cause:  ${a.root_cause}`)
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
