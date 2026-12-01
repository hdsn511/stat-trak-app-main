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

2026-11-30 (`results/v1-baseline.json` on 389 turns; `results/v2-4.json` on 409, after game previews and bulleted answers). All gates pass:

| | v1 | v2-4 |
|---|---|---|
| noData + zeroRows | 207 | 163 |
| placeholder | 22 | 0 |
| ungroundedTurns | 113 (29%) | 6 (1.5%) |
| p95 | 1.8 s | 3.0 s |

About half of v2's noData turns are chat or out-of-scope questions ("hello",
"ping test", opinions) answered with the help text. The v1 code is deleted, so
`--adapter v1` no longer exists; the baseline file is kept for comparison.
