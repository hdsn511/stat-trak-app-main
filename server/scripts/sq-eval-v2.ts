import type { Adapter } from './sq-eval'

// Replaced in Task 11 with an adapter over runTurn().
export const v2Adapter: Adapter = {
  name: 'v2',
  newConversation() {
    throw new Error('v2 adapter not implemented yet')
  },
}
