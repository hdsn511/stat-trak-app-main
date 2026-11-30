# SportQuery agent pipeline + feedback loop — design

Branch: `feat/sportquery-agent` (worktree `../stat-trak-sportquery`). Date: 2026-11-30.

## Intent

SportQuery should answer any stat, game, player or prop question the way
StatMuse / Outlier / props.cash do: correct entity, correct sport, readable
answer, follow-ups that remember what we were talking about. The motivating
case: "any factors that favor Luka hitting his 50.5 tonight vs the Rockets?"
must look at Luka **and** tonight's matchup (opponent defense vs his position,
rest, home/away, injuries to teammates/opponents, minutes trend, his history vs
that team, his hit rate against that exact line) and say it readably.

## What is wrong today (measured, not guessed)

From `sportquery_messages` (373 questions) and the code on `main`:

- 31% of questions ran no SQL; 8% ran SQL that returned zero rows; 61% returned rows
  (correctness of those not audited).
- One LLM call returns `{sql, narrative}` together and `controllers/sportquery.ts:204`
  streams the narrative **before the SQL runs**. The narrative is written blind.
  Logged answers contain literal `{avg_pts_last_10}`, `X.Y`, `{{opp_assist_def_rank}}`.
- Context = raw text of the last 20 messages. "who is it", "per game?", "i see
  nothing" lose the subject.
- Entity resolution covers players only. Teams, "tonight's game", "their
  opponent" are left to the model to derive inside SQL.
- The prompt forbids props/picks/odds and a regex strips such follow-ups, while
  the product now has NBA/MLB/NFL props. NFL prop questions get "no NFL lines".
- Tables that exist (`team_position_allowed`, `team_defense_rolling`,
  `espn_prop_lines`, `game_odds`, `player_garbage_stats`) are not in the
  validator allowlist or the prompt. No injury/news source exists.
- ~436 lines of schema + examples are sent on every call.

## Goals

1. Answers are grounded: every number in an answer comes from rows the pipeline
   fetched, enforced in code, never trusted to the model.
2. Entities (player, team, game, league, date) are resolved by code before any
   LLM call; the model never guesses sport or "tonight's opponent".
3. Follow-ups work from structured state (active player/game/stat/line/league),
   not only chat text.
4. Prop-research and streak questions are answered by fixed **playbooks**
   (code) that return a bundle of factors; free-form questions fall back to
   generated SQL over curated views.
5. Same model and provider: Cerebras `gpt-oss-120b`. Quality comes from
   narrower calls and code checks, not a bigger model.
6. A thumbs up/down loop that turns real failures into diagnosed, reviewable
   fixes.

## Non-goals

- Changing model/provider. Adopting Vanna (archived) or Wren AI (multi-service
  platform). We borrow ideas only: retrieval of schema/examples, a semantic
  layer, saved question→SQL memory.
- A persistent server. The pipeline fits the existing Lambda (60 s timeout,
  response streaming).
- Auto-editing prompts or auto-promoting examples from feedback without review.
- Predictions or "take X" picks.

## Anti-goals (would be a failure even if it "works")

- A number in prose that is not in the fetched data.
- Answering the wrong sport/player confidently instead of asking.
- Latency that makes the chat feel stalled (see Cost/latency).
- Feedback analysis that silently changes production behavior.

## Pipeline (per user turn)

1. **Resolve** (code). Extract and resolve: players (existing fuzzy matcher,
   extended), teams (city/nickname/abbr), league (from matched entities and
   stat words), date words (tonight/yesterday, ET), tonight's game and opponent
   for the matched team/player (`games`, `daily_lines`). Merge with carried
   state from the previous turn; explicit new entities override carried ones.
   Output: a `ResolvedContext`. Ambiguity → ask, with candidates, no LLM SQL.
2. **Plan** (LLM, small). Input: question, `ResolvedContext`, short intent list.
   Output JSON: `{intent, playbook?, stat?, line?, window?, needs_sql}`. Intents
   start with: `prop_research`, `player_stats`, `game_lookup`, `team_lookup`,
   `streaks`, `leaders`, `compare`, `trend`, `freeform`, `chat`.
3. **Fetch**.
   - Playbook: deterministic TypeScript returning a typed factor bundle with
     sample sizes. First playbook: `prop_research` (hit rate vs the exact line
     over L5/L10/season, split vs opponent, home/away, rest, minutes trend,
     opponent defense rank vs position, teammate/opponent availability,
     pace/total where available).
   - Freeform: LLM writes one SELECT over the curated `sq_*` views with only
     the retrieved relevant schema slice and k nearest saved examples; validator
     (existing allowlist, extended) then run; on SQL error or zero rows, one
     repair call that receives the real error/emptiness. Max 2 SQL attempts.
4. **Answer** (LLM). Sees the question, context and **result rows only** (never
   the schema). Must cite only values present in the rows. Code verifier
   extracts numbers from the draft and checks each against the rows/factor
   bundle (with rounding tolerance); on failure regenerate once with the
   offending numbers named; if still failing, fall back to a plain templated
   rendering of the rows. Streams after fetch, so the user sees a status line
   while fetching, then the answer.
5. **Persist** (code). Store structured state and a per-turn **trace**.

Calls per turn: typically 2 (plan + answer) for playbooks, 3-4 for freeform.
Hard cap: 5 LLM calls/turn; total turn budget 25 s.

## Curated views (semantic layer)

Plain Postgres views, versioned as migrations, so the model queries named
business concepts rather than 30 tables. Initial set:
`sq_player_game_log` (all four sports, normalized: league, player_id, game_id,
date, season, team, opponent, home/away, minutes, headline stats),
`sq_prop_lines` (lines from `daily_lines`/`espn_prop_lines`),
`sq_opponent_defense` (position-allowed + rank),
`sq_team_games`, `sq_availability`. Every view carries `league_id`, removing
the unscoped-`MAX(season)` class of bug. The validator allowlist is updated to
the views plus the base tables the playbooks use.

## Retrieval and example memory

pgvector in Supabase (confirm the extension is enabled; otherwise a trigram /
keyword fallback). Stores: schema chunks (per view/column group) and
question→SQL examples. The existing `prompts/sportquery-examples.ts` examples
are migrated into the store. New examples enter only via the review flow below.

## Feedback loop

UI: thumbs up / thumbs down on each assistant message; on thumbs down, optional
reason chips (wrong player/team, wrong number, missing info, didn't understand,
too slow, other) and a free-text box. Stored in `sportquery_feedback`
(`message_id`, `session_id`, `rating`, `reason`, `comment`, `created_at`),
one row per message, upsertable. Rate-limited with the existing client-id scheme.

Trace: each assistant turn stores `sportquery_messages.trace jsonb`:
resolved context, plan, playbook/SQL attempts with errors, row counts, verifier
outcome, per-stage latency, model-call count. Rows themselves stay where they are.

Thumbs-down analysis (offline, on demand + scheduled GitHub Action): for every
unanalyzed thumbs-down, a Cerebras call reads trace + question + answer +
comment and writes `sportquery_feedback_analysis`: `failure_stage`
(resolve | plan | fetch-empty | fetch-wrong | answer | data-gap | unsupported |
user-intent-unclear), a one-paragraph root cause, and a suggested fix class
(new playbook, new example, view/column gap, resolver alias, prompt rule).
`npm run sq:feedback-report` prints a ranked digest (grouped by failure stage
and recurring pattern) for a human to act on. Nothing edits prompts or code
automatically.

Thumbs-up with SQL and rows becomes a **candidate** example; promotion into the
retrieval store requires an explicit review step (`npm run sq:promote-examples`),
and any example whose question later gets a thumbs-down is excluded.

## Cost / latency / cold start

- Prompts shrink (retrieved slices instead of ~436 fixed lines), so token cost
  per call falls; call count rises. Expected total: flat to a modest increase.
  To be measured in the replay eval below, not assumed.
- Cold start: not a server problem; measure it first (init duration in Lambda
  logs). Cheap mitigations if material: a scheduled warm ping (GitHub Actions
  or EventBridge, ~every 5 min), keeping `libpg-query` WASM lazy-loaded (already
  is), trimming the bundle. A persistent server is explicitly deferred.

## Testing and rollout

- Replay eval: the 373 logged questions (plus hand-written Luka-style
  multi-turn cases) run against the old and new pipeline; score no-SQL rate,
  zero-row rate, placeholder/ungrounded-number rate, LLM calls and tokens per
  turn, p50/p95 latency. Ship only if grounded-number failures are ~0 and
  zero-row/no-SQL rates fall.
- Unit tests for resolver, verifier, state merge, playbook outputs, validator.
- Feature flag `SPORTQUERY_PIPELINE=v2|v1`; v1 stays callable until v2 passes the
  eval. Branch is not merged or deployed without the user's say-so.

## My calls (not yet confirmed by the user)

- Assistant presents evidence and sample sizes; it never says a player "will" hit.
- Props/picks questions are allowed for NBA, MLB and NFL (NFL via the Projects
  rows in `daily_lines`); the "never suggest props" prompt rule and the
  `UNSUPPORTED_RE` props terms are removed. Hockey props remain unsupported.
- Only NBA gets a full prop-research playbook in the first pass; MLB/NFL/NHL
  use freeform SQL over the views until their playbooks are added.
- No persistent server; cold start addressed by measurement first.
- Feedback is anonymous per client id (there is no login).

## Open items

- The production logs reference a parlay "pricing engine" and a "curated
  `opponent_position_defense`" answer path that does not exist in `main`.
  Whatever is deployed may differ from `main`; confirm before eval baselines.
- Injuries/news: first pass uses `player_availability` + ESPN injury data only
  if an ingestion job is added; otherwise the answer says availability data is
  limited. News ingestion is out of scope for pass one.
- Confirm pgvector is enabled on the Supabase project.

## Left to the builder

File layout, exact view column lists, resolver alias tables, prompt wording,
verifier tolerance, UI styling of the thumbs control (follow Ember tokens).
