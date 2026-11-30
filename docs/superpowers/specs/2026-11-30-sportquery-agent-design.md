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
  response streaming); cold start is handled in the section below.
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

## Caching, latency and cold start

Measured 2026-11-30 against the live site (curl, cache-busted GET of
`/api/nba/games/today`): first request 2.87 s, next two 0.69 s and 0.63 s, an
edge-cache HIT 0.19 s. So a cold container costs roughly 2.2 s extra on a plain
read, a warm Lambda round trip is itself ~0.65 s, and the edge cache is the
only layer that is actually fast. The Lambda `Init Duration` itself could not be
read (no AWS CLI here); the first implementation task adds timing to the logs.

Current state (read from code):
- Edge: Cloudflare `caches.default` on public GETs (30 s / 60 s / 900 s TTLs).
  `/sportquery` is `no-store` on purpose (per-session state, no auth).
- Per-container `Map` caches (`defenseController` 10 min, `newsController`
  5 min, `nbaWatch` matchups, `gameInsights`). Lost on every cold start and not
  shared between containers (account concurrency is ~10).
- Upstash Redis is used for rate limiting only. `config/redis.ts` has a
  `cached()` read-through helper that **nothing calls**.
- Cerebras prompt caching is automatic (prefix match, 128-token blocks, 5 min to
  1 h TTL), so a static-first prompt already benefits; today the date is
  appended inside the system message and history/hints follow the examples.
- `gpt-oss-120b` runs at its default `reasoning_effort: medium` on every call,
  and SportQuery asks for `json_object` then retries on a parse failure.

Plan:
1. **Layered cache for the pipeline**: L1 in-process Map, L2 Upstash, then
   Supabase. Cache: team/alias index and the player-name index (loaded once per
   container, replacing today's per-question wide `ilike` query), tonight's
   slate and opponent (5 min), injuries/news per team (5-10 min), playbook factor
   bundles keyed by (player, game, stat, line, data-day). Cache **rows and
   factor bundles, never narratives**; narratives depend on conversation.
   Every key has a TTL; the L2 command budget is watched (each hit is one
   Upstash command).
2. **Cut model latency and tokens**: static prefix first (system prompt,
   retrieved schema, examples) and the date/context last; set
   `reasoning_effort` to `low` for plan/answer calls and `medium` only for SQL
   generation; use strict structured output (constrained decoding) for the plan
   and for tool-style calls instead of `json_object` + retry. Do not set
   `prompt_cache_key` for the shared prefix (Cerebras advises against it).
   All of this is verified by the replay eval, not assumed.
3. **Cold start**:
   - Instrument first: log init time, first-request time and per-stage latency.
   - Prewarm at boot without blocking readiness: start the `libpg-query` WASM
     import and open the `pg` connection right after `listen`, so the first
     SportQuery question does not pay for either.
   - Keep one container warm with a scheduled ping to a cheap route (a
     Cloudflare Worker cron trigger, which should be free, or GitHub Actions).
     This helps only the first visitor after idle; concurrent users still hit
     cold containers. Provisioned concurrency is the only real fix and costs
     money continuously, so it stays a last resort.
   - Minify/trim the bundle only if init timing shows it matters.
   - No persistent server (unchanged).

## Testing and rollout

- Replay eval: the 373 logged questions (plus hand-written Luka-style
  multi-turn cases) run against the old and new pipeline; score no-SQL rate,
  zero-row rate, placeholder/ungrounded-number rate, LLM calls and tokens per
  turn, p50/p95 latency. Ship only if grounded-number failures are ~0 and
  zero-row/no-SQL rates fall.
- Unit tests for resolver, verifier, state merge, playbook outputs, validator.
- The old single-call pipeline is a **baseline only**: it is run once to record
  eval numbers, then deleted. There is no v1/v2 flag and no going back. The
  branch is not merged or deployed without the user's say-so.

## Decisions (confirmed by the user 2026-11-30)

- Assistant presents evidence and sample sizes; it never says a player "will" hit.
- Props/picks questions are allowed for NBA, MLB and NFL (NFL via the Projects
  rows in `daily_lines`); the "never suggest props" prompt rule and the
  `UNSUPPORTED_RE` props terms are removed. Hockey props remain unsupported.
- NBA gets the full prop-research playbook; **NFL gets a prototype playbook**
  (receiving/rushing/passing yardage and receptions props: hit rate vs the line,
  opponent defense vs position, snaps/targets trend, teammate availability).
  MLB and NHL use freeform SQL over the views until their playbooks exist.
- No persistent server; cold start is measured, prewarmed and, if needed, kept
  warm by a scheduled ping.
- Feedback is anonymous per client id (there is no login).

## Open items

- The production logs reference a parlay "pricing engine" and a "curated
  `opponent_position_defense`" answer path that does not exist in `main`.
  Whatever is deployed may differ from `main`; confirm before eval baselines.
- Injuries and news are **in scope** (user decision): we gather what is
  relevant and the pipeline uses it when it makes sense. Source: ESPN's public
  news and injuries endpoints; `newsController.ts` already fetches ESPN news and
  classifies injury/trade headlines, and is the starting point. New table
  (`player_status`: player, team, status, detail, source, observed_at, expires)
  filled by a scheduled job plus on-demand refresh with a short TTL, exposed as
  `sq_availability`. Answers cite the status with its timestamp and say when the
  data is stale; they never assert injury facts that are not in the table.
- Confirm pgvector is enabled on the Supabase project.
- Verify Cloudflare cron-trigger free-plan limits and Upstash command budget
  before relying on them.

## Left to the builder

File layout, exact view column lists, resolver alias tables, prompt wording,
verifier tolerance, UI styling of the thumbs control (follow Ember tokens).
