import { defaultDeps, runTurn, type TurnInput } from '../src/sportquery/pipeline'
import type { Adapter, AdapterResult } from './sq-eval'

/** Eval adapter over the real pipeline, with an in-memory conversation. */
export const v2Adapter: Adapter = {
  name: 'v2',
  newConversation() {
    const history: TurnInput['history'] = []
    const deps = defaultDeps()
    return {
      async turn(text: string): Promise<AdapterResult> {
        const out = await runTurn({ text, history: [...history] }, deps, () => undefined)
        history.push({ role: 'user', content: text, trace: null }, { role: 'assistant', content: out.answer, trace: out.trace })
        return {
          answer: out.answer,
          rows: out.rows,
          factors: out.factors.length ? out.factors : null,
          sqlRan: out.trace.sqlAttempts.some((a) => !a.error),
          intent: out.trace.intent ?? null,
          playerNames: out.trace.context.players.map((p) => p.name),
          opponentAbbr: out.trace.context.opponent?.abbr ?? null,
          llmCalls: out.trace.llmCalls,
          promptTokens: out.trace.promptTokens,
          completionTokens: out.trace.completionTokens,
        }
      },
    }
  },
}
