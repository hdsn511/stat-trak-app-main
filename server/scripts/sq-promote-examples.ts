/**
 * Review thumbs-up candidates for SportQuery's example memory.
 *
 *   npm run sq:promote-examples                 # list candidates
 *   npm run sq:promote-examples -- --approve 12,15
 *   npm run sq:promote-examples -- --reject 13
 *
 * Approved examples become `active` and are retrieved for similar questions
 * within 10 minutes (the cache TTL). Nothing is promoted automatically.
 */
import { supabaseAdmin } from '../src/config/supabaseAdmin'

const ids = (flag: string): number[] => {
  const i = process.argv.indexOf(`--${flag}`)
  return i === -1 ? [] : (process.argv[i + 1] ?? '').split(',').map(Number).filter(Number.isFinite)
}

async function setStatus(list: number[], status: 'active' | 'rejected') {
  if (!list.length) return
  const { error } = await supabaseAdmin.from('sportquery_examples').update({ status }).in('id', list).eq('status', 'candidate')
  if (error) throw error
  console.log(`${status}: ${list.join(', ')}`)
}

async function main() {
  await setStatus(ids('approve'), 'active')
  await setStatus(ids('reject'), 'rejected')

  const { data, error } = await supabaseAdmin
    .from('sportquery_examples')
    .select('id, question, sql, league_id, intent, created_at')
    .eq('status', 'candidate')
    .order('created_at', { ascending: false })
    .limit(50)
  if (error) throw error
  if (!data?.length) return console.log('No candidates waiting.')
  for (const e of data) {
    console.log(`\n#${e.id}  [league ${e.league_id ?? '-'} · ${e.intent ?? '-'}]  ${e.question}\n${e.sql}`)
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
