/**
 * Prints real factor bundles for a couple of prop questions, for eyeballing.
 *   node --env-file=.env --require tsx/cjs scripts/sq-playbook-smoke.ts
 */
import { loadEntityIndex } from '../src/sportquery/resolve/entities'
import { resolve, findGame, findNextGame, todayEt } from '../src/sportquery/resolve'
import { realPlaybookDeps } from '../src/sportquery/playbooks/data'
import { nbaPropResearch } from '../src/sportquery/playbooks/nbaProp'
import { nflPropResearch } from '../src/sportquery/playbooks/nflProp'
import { streakBundle } from '../src/sportquery/playbooks/streaks'

async function main() {
  const index = await loadEntityIndex()
  const today = todayEt()
  const d = realPlaybookDeps(index, today)
  for (const q of ['luka doncic over 30.5 points tonight vs the rockets', 'kyle pitts over 4 catches']) {
    const ctx = await resolve(q, null, { index, todayEt: today, findGame, findNextGame })
    const plan = { intent: 'prop_research' as const, playbook: null, stat: ctx.stat, line: ctx.line, window: null, needsSql: false }
    const t = Date.now()
    const b = ctx.league === 'nfl' ? await nflPropResearch(ctx.players[0]!, ctx, plan, d) : await nbaPropResearch(ctx.players[0]!, ctx, plan, d)
    console.log(`\n== ${q} (${Date.now() - t} ms)\n${JSON.stringify(b, null, 1).slice(0, 3500)}`)
  }
  const s = await streakBundle({ ...(await resolve('nba points streaks', null, { index, todayEt: today, findGame, findNextGame })) })
  console.log(`\n== streaks: ${(s.data.rows as unknown[]).length} rows, first: ${JSON.stringify((s.data.rows as unknown[])[0])}`)
  process.exit(0)
}
main().catch((e) => { console.error(e); process.exit(1) })
