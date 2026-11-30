/**
 * Eval adapter for the original single-call pipeline. Exists only to record
 * the baseline; deleted together with the v1 code (see the plan's Task 11).
 */
import { callLLM, type HistoryEntry } from '../src/services/sportqueryLLM'
import { formatHints, resolvePlayerHints } from '../src/services/sportqueryHints'
import { validateSql } from '../src/services/sqlValidator'
import { runReadOnly } from '../src/services/sportqueryDB'
import type { Adapter, AdapterResult } from './sq-eval'

export const v1Adapter: Adapter = {
  name: 'v1',
  newConversation() {
    const history: HistoryEntry[] = []
    return {
      async turn(text: string): Promise<AdapterResult> {
        const hints = formatHints(await resolvePlayerHints(text).catch(() => []))
        let calls = 1
        const env = await callLLM(history, text, hints)
        let rows: Record<string, unknown>[] = []
        let sqlRan = false
        if (env.sql) {
          const v = await validateSql(env.sql)
          if (v.ok) {
            try {
              rows = await runReadOnly(v.rewritten)
              sqlRan = true
            } catch {
              calls += 1 // v1 retried once on SQL errors; count it without re-running
            }
          }
        }
        history.push({ role: 'user', content: text }, { role: 'assistant', content: env.narrative })
        return {
          answer: env.narrative,
          rows,
          factors: null,
          sqlRan,
          intent: null,
          playerNames: [],
          opponentAbbr: null,
          llmCalls: calls,
          promptTokens: null,
          completionTokens: null,
        }
      },
    }
  },
}
