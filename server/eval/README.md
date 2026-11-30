# SportQuery replay eval

Replays every logged SportQuery question (session by session, so follow-ups keep
their context) plus the hand-written multi-turn cases in `cases.json`, and scores
each turn. Nothing is written to the chat tables.

```bash
cd server
# needs CEREBRAS_API_KEY in server/.env (plus the Supabase vars already there)
npm run sq:eval -- --label v1-baseline --adapter v1   # once, before the v1 code is deleted
npm run sq:eval -- --label v2-1                        # the new pipeline
npm run sq:eval -- --label v2-cases --cases-only       # just cases.json (fast)
npm run sq:eval -- --label v2-quick --limit 60         # first 60 turns
```

Results land in `eval/results/<label>.json`. When `v1-baseline.json` exists,
every later run prints its numbers next to the baseline.

## What is scored

| Metric | Meaning |
|---|---|
| noData | no rows and no factor card came back |
| zeroRows | SQL ran and returned nothing |
| placeholder | answer contains template leaks (`{avg_pts}`, `X.Y`) |
| ungroundedTurns | answer states a number not present in the fetched data |
| expectFailures | a `cases.json` expectation failed (intent, player, opponent, must-mention) |
| avgLlmCalls / tokens | cost per turn |
| p50ms / p95ms | latency per turn |

## Gates before shipping v2 (from the plan)

- placeholder = 0
- ungroundedTurns = 0 on at least 98% of turns
- noData + zeroRows lower than the v1 baseline
- p95 ≤ 12 s

## Status

Not run yet. The worktree's `server/.env` has no `CEREBRAS_API_KEY` (it lives
only in the Lambda environment), so the baseline and v2 runs are waiting on it.
