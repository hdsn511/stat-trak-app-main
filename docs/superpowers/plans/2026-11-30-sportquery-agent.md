# SportQuery Agent Pipeline Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace SportQuery's single blind LLM call with a resolve → plan → fetch → answer → persist pipeline on Cerebras `gpt-oss-120b`, with grounded answers, structured follow-up context, NBA/NFL prop playbooks, injuries/news, layered caching, cold-start work, a thumbs feedback loop, and a cleaner answer UI.

**Architecture:** New module `server/src/sportquery/` holds each stage as a small file with injected dependencies (data loaders, llm) so every stage is unit-testable without network. The controller becomes a thin SSE adapter over `runTurn()`. Curated `sq_*` Postgres views replace raw-table SQL for freeform questions. The client renders stage status, the resolved context, a factor card for playbooks, and a feedback control.

**Tech Stack:** TypeScript, Express 5, vitest, `openai` SDK against Cerebras, Supabase (supabase-js + `pg` read-only pool), Upstash Redis, React 18 + Tailwind (Ember tokens).

**Spec:** `docs/superpowers/specs/2026-11-30-sportquery-agent-design.md`

## Global Constraints

- Model: Cerebras `gpt-oss-120b` only (`SPORTQUERY_MODEL` env, existing `config/cerebras.ts` client). No other provider.
- `reasoning_effort`: `low` for plan and answer calls, `medium` for SQL generation/repair.
- Hard caps per turn: 5 LLM calls, 2 SQL attempts, 25 s total budget (stage that would exceed it is skipped and the answer says so).
- Every number in a user-facing answer must appear in the fetched rows/factor bundle/question/context (enforced by `verify.ts`); otherwise regenerate once, then templated fallback.
- Cache rows and factor bundles, never narratives. Every Upstash key has a TTL.
- Static prompt content first, dynamic (date, context, history) last. Never set `prompt_cache_key`.
- Assistant never says a player "will" hit; it presents evidence with sample sizes.
- Props/picks are allowed for NBA, MLB, NFL. NHL props: say unsupported.
- New per-user tables (`sportquery_feedback`, `sportquery_feedback_analysis`, `sportquery_examples`) get `REVOKE ALL ... FROM sportquery_reader` (default privileges grant it SELECT otherwise).
- No v1/v2 flag. Old pipeline is used once for the baseline (Task 2), deleted in Task 11.
- Ember UI rules: tokens/fonts from `client/tailwind.config.js`; glyphs typographic only (`//`, `>_`, `→`, `↑`, `↓`), no icon libraries, no emoji.
- Nothing is merged to `main` or deployed. Additive DB migrations are applied to the Supabase project (user approved "get it done").
- All work in worktree `C:\Users\trein\vscode\stat-trak-sportquery`, branch `feat/sportquery-agent`. Commit trailer: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Follow-up after a failed turn** ("who is it", "per game?") must reuse the last *successfully resolved* context, not the failed turn's empty one. Test: `state.test.ts › carries context across a zero-row turn` (Task 6).
2. **"Tonight" with no game** for the resolved team: answer names the next scheduled game date instead of returning nothing. Test: `resolve.test.ts › tonight with no game yields nextGame` (Task 6) and `nbaProp.test.ts › no game today uses next game` (Task 8).
3. **Ambiguous surname across sports** ("Williams", "Allen") with no sport hint → disambiguation with candidates labeled `Name (TEAM, LEAGUE)`, no LLM SQL call. Test: `resolve.test.ts › ambiguous surname across leagues asks` (Task 6).
4. **Numbers the user typed and derived numbers** (line `50.5`, `7 of 10` → `70%`, dates `Nov 15`, window `L10`) pass the verifier; an invented `28.4` fails. Tests in `verify.test.ts` (Task 2).
5. **Stale data** (prop lines last fetched 2026-11-01, NFL defense tables last 2026-10-18): factor bundles carry `asOf` per source and the answer flags any source older than 2 days. Test: `nbaProp.test.ts › flags stale sources` (Task 8). The NFL playbook computes opponent defense from `nfl_player_stats` directly instead of the stale `team_defense_rolling`.

---

## File Structure

```
server/src/sportquery/
  types.ts            ResolvedContext, Plan, FactorBundle, Trace, TurnEvent, Deps
  cache.ts            layered(): L1 Map + L2 Upstash
  llm.ts              chatJson(): Cerebras call w/ strict schema, effort, accounting
  verify.ts           extractNumbers(), allowedNumbers(), checkGrounded()
  resolve/entities.ts entity index (players, teams, aliases) + matchEntities()
  resolve/dates.ts    parseDateWords()
  resolve/index.ts    resolve(): ResolvedContext (incl. slate lookup)
  state.ts            mergeContext()
  plan.ts             planTurn()
  playbooks/stats.ts  hitRate(), splitAvg(), restDays() (pure)
  playbooks/nbaProp.ts, playbooks/nflProp.ts, playbooks/streaks.ts, playbooks/data.ts
  availability.ts     statusForTeams()
  freeform/catalog.ts schema chunks for sq_* views
  freeform/examples.ts retrieveExamples() over sportquery_examples
  freeform/index.ts   runFreeform()
  answer.ts           writeAnswer() + templated fallback
  pipeline.ts         runTurn()
server/src/controllers/sportquery.ts   (rewritten postMessage, + postFeedback)
server/src/jobs/syncPlayerStatus.ts     ESPN injuries → player_status
server/src/jobs/analyzeSportqueryFeedback.ts
server/scripts/sq-eval.ts, sq-feedback-report.ts, sq-promote-examples.ts
server/eval/cases.json, server/eval/results/*.json
server/migrations/2026-11-30-sportquery-agent.sql
client/src/ember/sportquery/{StatusLine,ContextStrip,FactorCard,FeedbackControl}.tsx
infra/warmer/{worker.ts,wrangler.toml}
```

---

### Task 0: Worktree setup

- [ ] Copy `server/.env` and `client/.env*` (if present) from `C:\Users\trein\vscode\stat-trak-app-main` into the worktree (gitignored; never commit).
- [ ] `npm install` in `server/` and `client/` of the worktree.
- [ ] Run `npm test` in `server/` and `client/`. Expected: all green (baseline; record counts in the task log). If anything is red before changes, note it and do not "fix" unrelated failures.

### Task 1: Layered cache, prewarm, boot timing

**Files:** Create `server/src/sportquery/cache.ts`; Modify `server/src/lambda.ts`, `server/src/services/sqlValidator.ts` (export `warmParser()`), `server/src/services/sportqueryDB.ts` (export `warmPool()`); Test `server/tests/sqCache.test.ts`.

**Interfaces — Produces:**
- `layered<T>(key: string, ttlSec: number, compute: () => Promise<T>, opts?: { l1TtlSec?: number }): Promise<T>` — L1 Map (default l1 TTL = min(ttlSec, 300)), then `getCached`/`setCached` from `config/redis.ts`, then compute. Keys are prefixed `sq:v1:`.
- `clearL1(): void` (tests).
- `warmParser(): Promise<void>`, `warmPool(): Promise<void>` (runs `SELECT 1` read-only; swallows errors with a warn).

- [ ] Write tests: `returns L1 hit without calling redis or compute`; `falls back to redis then fills L1`; `computes once and writes both layers with the ttl`; `redis failure degrades to compute` (mock `config/redis`).
- [ ] Run `npx vitest run tests/sqCache.test.ts` → FAIL.
- [ ] Implement `cache.ts`, `warmParser`, `warmPool`.
- [ ] In `lambda.ts`: record `const bootStart = Date.now()` at module top; in the `listen` callback log `{level:'info', msg:'boot', bootMs}` and fire-and-forget `warmParser()`, `warmPool()`, and (after Task 6) `loadEntityIndex()`. Add a one-shot middleware logging `{msg:'first_request', sinceBootMs, path}` for the first request per container.
- [ ] Tests pass; `npm test` green; commit `perf(sportquery): layered cache, prewarm parser/pool, boot timing logs`.

### Task 2: Grounding verifier + eval harness + v1 baseline

**Files:** Create `server/src/sportquery/verify.ts`, `server/scripts/sq-eval.ts`, `server/eval/cases.json`, `server/eval/results/v1-baseline.json` (generated); Test `server/tests/sqVerify.test.ts`. Add npm scripts `sq:eval` (`tsx scripts/sq-eval.ts`).

**Interfaces — Produces:**
- `extractNumbers(text: string): { raw: string; value: number; decimals: number; isPercent: boolean }[]` — ignores digits inside words/ids (`L10`→ treat `10` as a window number, still extracted), years 2000-2099 when followed by `-`/season context are kept as values.
- `allowedNumbers(sources: unknown[]): Set<string>` — walks rows/objects/strings recursively; for each numeric value v adds canonical strings for rounding at 0,1,2 decimals, v*100 at 0,1 decimals when 0≤v≤1 (percent), integer parts of date strings (day, month number, year), and numbers in strings.
- `checkGrounded(text: string, sources: unknown[]): { ok: boolean; ungrounded: string[] }` — a number is grounded if its canonical form (at its own displayed decimals) is in the set. Ignore `0`, `1` and ordinal words ("1st").
- Placeholder detector `hasPlaceholder(text): boolean` — matches `\{[^}]+\}`, `\bX\.Y\b`, `\b[XYZ]\b` used as numbers.

Eval harness (`sq-eval.ts --label <name> [--limit N] [--cases-only]`):
- Loads every user message from `sportquery_messages` ordered by session then `created_at` (service-role client), replays sessions in order through an adapter (`v1` adapter = current `callLLM`+`validateSql`+`runReadOnly`; `v2` adapter = `runTurn` with in-memory persistence, added in Task 11), plus `eval/cases.json`.
- Per turn records: `noSql|noData` (no rows and no factor bundle), `zeroRows`, `placeholder`, `ungroundedCount` (via `checkGrounded` against rows), `llmCalls`, `promptTokens`, `completionTokens`, `ms`, `error`.
- Writes `eval/results/<label>.json` with per-turn records and a summary; prints summary and, if `eval/results/v1-baseline.json` exists, a diff table.
- `cases.json`: at least 12 hand-written multi-turn cases with `expect` fields (`intent`, `playerName`, `opponentAbbr`, `mustMention`[]), including: Luka 50.5 points vs HOU tonight → follow-up "what about rebounds"; Jeremiah Fears assists vs LAC; "Cedric or Cam for 6 reb vs the Cavs"; Kyle Pitts 4 receptions; Malik Nabers vs Isiah Likely props; "who has the longest active points streak in the NBA"; "best matchup for a 3PM prop tonight"; "who scored the most points last night"; "Lakers guards threes tonight"; "how good was Felix Hernandez"; ambiguous "Williams rebounds"; "worst defense playing tonight" (sport-blind, NBA has games).

- [ ] Write verifier tests: `typed line 50.5 is grounded when in question source`; `70% grounded from 0.7`; `7 of 10 grounded from hits/games`; `Nov 15 grounded from date '2026-11-15'`; `invented 28.4 is ungrounded`; `hasPlaceholder catches {avg_pts_last_10}, X.Y, {{opp_rank}}`.
- [ ] Run → FAIL; implement `verify.ts`; run → PASS.
- [ ] Write `sq-eval.ts` + `cases.json`; run `npm run sq:eval -- --label v1-baseline`. Expected: completes; summary printed; file written. (Takes minutes; uses Cerebras.)
- [ ] Commit `test(sportquery): grounding verifier, replay eval harness, v1 baseline`.

### Task 3: Migration — views, tables, trace column

**Files:** Create `server/migrations/2026-11-30-sportquery-agent.sql`; apply with Supabase `apply_migration` (name `sportquery_agent`); Modify `server/src/services/sqlValidator.ts` `ALLOWED_TABLES`.

Objects (columns are the contract; implementer writes SQL):
- `sq_nba_game_log`: league_id(=1), player_id, player_name, position, team_id, team, opponent_team_id, opponent, is_home, game_id, game_date, season, game_type, is_regular_season, minutes, pts, reb, ast, fg3m, fouls. Source: `nba_player_stats` ⋈ `games` ⋈ `game_matchups`(team side) ⋈ `players` ⋈ `teams` (both sides). `minutes_played > 0` only.
- `sq_nfl_game_log`: league_id(=3), player_id, player_name, position, team_id, team, opponent_team_id, opponent, is_home, game_id, game_date, season, is_regular_season (`game_type IN ('regular','other')`), and all `nfl_player_stats` stat columns unchanged.
- `sq_nhl_game_log`: same envelope (league_id 4, regular = `IN ('regular','other')`), `nhl_player_stats` columns, plus `toi_minutes = toi_seconds/60.0`.
- `sq_mlb_game_log`: same envelope (league_id 2), `mlb_player_stats` columns.
- `sq_team_results`: league_id, season, game_id, game_date, team_id, team, opponent_team_id, opponent, is_home, team_score, opp_score, result ('W'/'L'/'T'/NULL if unplayed), is_regular_season.
- `sq_prop_lines`: league_id, game_date, game_id (nullable), player_id, player_name, stat, line, source ('kalshi'|'espn'), price (kalshi_price or NULL), over_odds (NULL for kalshi), observed_at (`created_at`/`fetched_at`). Union of `daily_lines` (prop_type='player', not first half) and `espn_prop_lines` (is_main).
- `sq_nba_opp_defense`: latest `snapshot_date` rows of `opponent_position_defense` with team abbr.
- Table `player_status(player_id bigint, league_id int, team_id bigint, status text, detail text, source text, observed_at timestamptz, primary key(player_id, source))`; index on (team_id).
- View `sq_player_status`: player_status ⋈ players ⋈ teams, adds `age_hours`.
- Table `sportquery_feedback(message_id uuid primary key references sportquery_messages(id) on delete cascade, session_id uuid, rating text check in ('up','down'), reason text, comment text, created_at timestamptz default now(), updated_at timestamptz default now())`.
- Table `sportquery_feedback_analysis(message_id uuid primary key references sportquery_feedback(message_id) on delete cascade, failure_stage text, root_cause text, fix_class text, analyzed_at timestamptz default now(), model text)`.
- Table `sportquery_examples(id bigserial primary key, question text not null, sql text not null, league_id int, intent text, tags text[] default '{}', status text check in ('active','candidate','rejected') default 'candidate', source text, source_message_id uuid, created_at timestamptz default now())`.
- `ALTER TABLE sportquery_messages ADD COLUMN trace jsonb`.
- RLS enabled on all new tables (no policies; service role only). `REVOKE ALL` on the three sportquery_* tables from `sportquery_reader`; `GRANT SELECT` on all `sq_*` views to `sportquery_reader`.
- Seed `sportquery_examples` (status `active`, source `seed`) from the current `FEW_SHOT_EXAMPLES` (question + sql).

- [ ] Write migration; apply it.
- [ ] Verify with `execute_sql`, each must return rows quickly (<500 ms): `select * from sq_nba_game_log where player_name ilike '%doncic%' order by game_date desc limit 5`; `select * from sq_nfl_game_log where is_regular_season and season=2026 limit 3`; `select count(*) from sq_prop_lines where game_date >= current_date - 7`; `select result, count(*) from sq_team_results where league_id=1 and season=2026 group by 1`; `select count(*) from sportquery_examples`; as role check: `select has_table_privilege('sportquery_reader','sportquery_feedback','select')` → false.
- [ ] Add every `sq_*` view to `ALLOWED_TABLES`; keep base tables. Add test case to `tests/sqlValidator.test.ts`: `allows sq_nba_game_log`, `rejects sportquery_feedback`.
- [ ] Commit `feat(db): sq_* semantic views, player_status, feedback/examples tables, message trace`.

### Task 4: Injuries + news ingestion

**Files:** Create `server/src/jobs/syncPlayerStatus.ts`, `server/src/sportquery/availability.ts`; Test `server/tests/sqAvailability.test.ts` with fixture `server/tests/fixtures/espn-injuries-nba.json`. Add npm script `sync:status`. Modify `.github/workflows/daily-data-sync.yml` (or a new `player-status.yml`) to run it every 2 h for NBA and NFL.

**Interfaces — Produces:**
- `parseEspnInjuries(payload: unknown, league: 'nba'|'nfl'): { espnAthleteId: string; espnTeamId: string; status: string; detail: string; date: string }[]` (pure).
- `syncPlayerStatus(league: 'nba'|'nfl'): Promise<{ upserted: number; unmatched: number }>` — fetch `https://site.api.espn.com/apis/site/v2/sports/{basketball/nba|football/nfl}/injuries` (confirm the shape against a live response first and save it as the fixture), map athletes via `players.ext_id`/ESPN id and teams via `teams.espn_id`, upsert `player_status` with `source='espn_injuries'`, delete that league's rows from this source not in the payload. Logs unmatched count; never throws past the job boundary without a non-zero exit.
- `statusForTeams(teamIds: number[]): Promise<PlayerStatusRow[]>` via `layered('status:'+ids, 300, ...)`, rows: `{player_id, name, team, status, detail, observed_at}`.
- `newsForTeams(league, teamAbbrs: string[]): Promise<NewsItem[]>` — reuse `newsController`'s loader (export its `load` as `loadLeagueNews(slug, leagueId)`), filter by team, wrapped in `layered('news:'+slug, 600, ...)`.

- [ ] Fetch a live payload, save fixture, write parser tests (`maps status and detail`, `skips entries without athlete id`).
- [ ] Run → FAIL; implement; run → PASS.
- [ ] Run `npm run sync:status -- nba` and `-- nfl` once against the real DB; expect `upserted > 0`.
- [ ] Commit `feat(data): ESPN injury status ingestion and team availability/news readers`.

### Task 5: Types + LLM wrapper

**Files:** Create `server/src/sportquery/types.ts`, `server/src/sportquery/llm.ts`; Test `server/tests/sqLlm.test.ts`.

**Interfaces — Produces (types.ts):**
```ts
export type League = 'nba'|'mlb'|'nfl'|'nhl'
export interface EntityRef { id: number; name: string; league: League; team: string|null; position?: string|null }
export interface TeamRef { id: number; abbr: string; name: string; league: League }
export interface GameRef { id: number; date: string; homeTeamId: number; awayTeamId: number; time: string|null }
export interface ResolvedContext {
  league: League|null; players: EntityRef[]; teams: TeamRef[]; opponent: TeamRef|null
  game: GameRef|null; nextGame: GameRef|null; date: string|null; dateWord: string|null
  stat: string|null; line: number|null; overUnder: 'over'|'under'|null
  ambiguity: { prompt: string; candidates: string[] } | null
}
export type Intent = 'prop_research'|'player_stats'|'game_lookup'|'team_lookup'|'streaks'|'leaders'|'compare'|'trend'|'freeform'|'chat'
export interface Plan { intent: Intent; playbook: 'nba_prop'|'nfl_prop'|'streaks'|null; stat: string|null; line: number|null; window: number|null; needsSql: boolean; reply?: string }
export interface FactorBundle { kind: 'nba_prop'|'nfl_prop'|'streaks'; title: string; asOf: Record<string,string>; stale: string[]; data: Record<string, unknown> }
export interface StageTiming { stage: string; ms: number }
export interface Trace { context: ResolvedContext; plan: Plan|null; sqlAttempts: { sql: string; error?: string; rows: number }[]; playbook?: string; verifier?: { ok: boolean; ungrounded: string[]; regenerated: boolean; fallback: boolean }; llmCalls: number; promptTokens: number; completionTokens: number; timings: StageTiming[] }
export type TurnEvent =
  | { type: 'status'; stage: 'resolve'|'plan'|'fetch'|'answer'; label: string }
  | { type: 'context'; context: ResolvedContext }
  | { type: 'answer'; text: string }
  | { type: 'results'; rows: Record<string,unknown>[]; shape: string; factors: FactorBundle|null; disambiguation: {prompt:string;candidates:string[]}|null; followUps: string[]; notice: string|null }
  | { type: 'done'; messageId: string|null }
  | { type: 'error'; error: string }
export interface LlmUsage { calls: number; promptTokens: number; completionTokens: number }
```
- `llm.ts`: `chatJson<T>(opts: { system: string; messages: {role:'user'|'assistant'|'system'; content:string}[]; schema: { name: string; schema: object }; effort: 'low'|'medium'; maxTokens?: number; usage: LlmUsage }): Promise<T>` — calls `llm.chat.completions.create` with `reasoning_effort` and `response_format: { type: 'json_schema', json_schema: { name, strict: true, schema } }`; on a 400 indicating unsupported `json_schema`, falls back to `{ type: 'json_object' }` once and validates required keys manually. Increments `usage` from `completion.usage`. Throws `LlmBudgetError` if `usage.calls >= 5` before calling. `chatText(...)` same without schema (answer drafts are JSON too, so it may stay unused; omit if unused).
- Before implementing, confirm Cerebras `json_schema` support with Context7 (`/websites/inference-docs_cerebras_ai`, "structured outputs json_schema strict").

- [ ] Tests (mock `config/cerebras` `llm`): `sends reasoning_effort and json_schema`; `accumulates usage`; `throws LlmBudgetError on sixth call`; `falls back to json_object once on unsupported schema error`.
- [ ] FAIL → implement → PASS; commit `feat(sportquery): pipeline types and budgeted structured LLM wrapper`.

### Task 6: Resolver + context state

**Files:** Create `server/src/sportquery/resolve/{entities,dates,index}.ts`, `server/src/sportquery/state.ts`; Tests `server/tests/sqResolve.test.ts`, `server/tests/sqState.test.ts`. Reuse folding/levenshtein from `services/sportqueryHints.ts` by exporting `fold` and `sim` from it.

**Interfaces — Produces:**
- `loadEntityIndex(): Promise<EntityIndex>` via `layered('entities', 3600, …)` — all active players (id, name, team, league, position) + inactive with stats in last 3 seasons, and all teams (id, abbr, name, city, league). Index built once per container.
- `matchEntities(text: string, idx: EntityIndex): { players: (EntityRef & {score:number})[]; teams: TeamRef[] }` — players: token logic from `resolvePlayerHints` (score ≥ 0.72, multi-token bonus); teams: match abbr (exact, case-insensitive, length ≥ 2 and not a stopword like "out"), nickname ("rockets", "sixers"→76ers, "niners"→49ers, "cavs", "mavs", "wolves", "blazers", "knicks"), or city when unique within the inferred league. Alias table is a const in `entities.ts`.
- `parseDateWords(text: string, todayEt: string): { date: string|null; word: string|null }` — tonight/today, yesterday/last night, tomorrow, weekday names (next occurrence), explicit `Nov 15`/`11/15`.
- `inferLeague(players, teams, text): League|null` — from matched entities, else stat words (`ERA|strikeouts|homers`→mlb, `yards|touchdowns|receptions|sacks`→nfl, `goals|saves|shots on goal`→nhl, `rebounds|assists|threes|3pm|points`→nba unless entities say otherwise).
- `parseStatLine(text, league): { stat: string|null; line: number|null; overUnder }` — stat keys normalized to `daily_lines` vocab: nba `pts|reb|ast|fg3m|pra|pr|pa|ra`, nfl `payds|patd|ruyds|recyds|rec`; line = decimal number adjacent to stat/“line”/“over”/“under”; "50/50" or bare integer before stat word is a line too.
- `resolve(text: string, prev: ResolvedContext|null, deps: { index: EntityIndex; todayEt: string; findGame: (teamId:number, date:string)=>Promise<GameRef|null>; findNextGame: (teamId:number, from:string)=>Promise<GameRef|null> }): Promise<ResolvedContext>` — player's team used for game lookup; opponent = other side of the game; when the text names a team that is not the player's team, that team is the opponent; ambiguity when top two player candidates are in different leagues/teams with equal token match and no league hint → `ambiguity` set with candidates `Name (TEAM, LEAGUE)`.
- `mergeContext(prev: ResolvedContext|null, cur: ResolvedContext, text: string): ResolvedContext` — fields absent in `cur` inherit from `prev` (players, league, opponent, game, stat, line) unless the text contains a reset cue (`new question`, `different`, another league named, or a new player named, in which case game/opponent/line reset). A pronoun-only follow-up ("he", "his", "him", "who is it", "per game?") inherits everything.
- `lastGoodContext(messages: {trace: Trace|null}[]): ResolvedContext|null` — latest trace whose context has ≥1 player or team.

- [ ] Tests (fixture index of ~15 players incl. Luka Dončić DAL nba, Alperen Şengün HOU nba, Kyle Pitts ATL nfl, Malik Nabers NYG nfl, two "Williams" in nba & nfl; teams DAL/HOU/LAC/CLE/LAL/ATL/NYG): `resolves luka with accent-less typo`; `rockets nickname resolves opponent`; `tonight finds game via findGame`; `tonight with no game yields nextGame`; `ambiguous surname across leagues asks`; `parses 50.5 points line`; `parses '4 catches' as rec line 4 for nfl`; `yards implies nfl`; state: `pronoun follow-up inherits player and game`; `new player resets line and game`; `carries context across a zero-row turn` (uses `lastGoodContext`).
- [ ] FAIL → implement → PASS. Wire `loadEntityIndex()` prewarm in `lambda.ts`. Commit `feat(sportquery): deterministic entity/date/stat resolver and follow-up state`.

### Task 7: Planner

**Files:** Create `server/src/sportquery/plan.ts`; Test `server/tests/sqPlan.test.ts`.

**Interfaces:** Consumes `chatJson` (Task 5), `ResolvedContext`. Produces `planTurn(text: string, ctx: ResolvedContext, history: string[], deps: { chat: typeof chatJson; usage: LlmUsage }): Promise<Plan>`.
- Deterministic routing first (no LLM call): `ctx.ambiguity` → `{intent:'chat', reply: prompt}`; greeting/thanks only → `{intent:'chat'}` with a fixed short reply; `league ∈ {nba,nfl}` and one player and `stat` and (line or prop words: over/under/line/prop/hit/favor) → `prop_research` with `playbook` `nba_prop`/`nfl_prop`; `streak` word with league nba|nfl → `streaks`.
- Otherwise one `chatJson` call (`effort:'low'`, schema = Plan) with a ≤40-line system prompt listing intents with one-line definitions and the rule "pick `freeform` whenever data must be queried and no playbook fits". `history` = last 6 turns as `Q: …` / `A: <first line>` strings, placed after the static system text.
- Plan with `playbook` whose league doesn't match is coerced to `freeform`.

- [ ] Tests: `routes luka points line to nba_prop without llm`; `routes pitts receptions to nfl_prop`; `ambiguity short-circuits`; `uses llm for 'who scored most last night' and returns freeform`; `coerces mismatched playbook`.
- [ ] FAIL → implement → PASS; commit `feat(sportquery): planner with deterministic routing`.

### Task 8: Playbooks (NBA prop, NFL prop, streaks)

**Files:** Create `server/src/sportquery/playbooks/{stats,data,nbaProp,nflProp,streaks}.ts`; Tests `server/tests/sqPlaybookStats.test.ts`, `server/tests/sqNbaProp.test.ts`, `server/tests/sqNflProp.test.ts`.

**Interfaces:**
- `stats.ts` (pure): `hitRate(values: number[], line: number, side: 'over'|'under'): { games: number; hits: number; pct: number|null; avg: number|null }`; `windowed(rows: GameRow[], n: number): GameRow[]` (most recent n, rows sorted desc); `restDays(lastGameDate: string, gameDate: string): number`; `statValue(row, stat): number|null` (sums combos `pra`=pts+reb+ast, `pr`, `pa`, `ra`; NFL keys map `payds→passing_yards, patd→passing_tds, ruyds→rushing_yards, recyds→receiving_yards, rec→receptions`).
- `data.ts`: loaders taking `runReadOnly`-style `query(sql, params)` over `sq_*` views (parameterized; add `runReadOnlyParams(sql, params)` to `sportqueryDB.ts`): `playerLog(league, playerId, seasons=3)`, `propLine(league, playerId, stat, date)` (latest observation from `sq_prop_lines`), `nbaOppDefense(teamId, positionGroup)`, `nflOppAllowed(league season, opponentTeamId, positionGroup)` (computed: per-game sum of stat for players of that position vs that opponent this season, plus rank among teams), `teamGameOdds(gameId)` (`game_odds` latest), `teammatesOut(teamId)` / `opponentsOut(teamId)` via `statusForTeams`.
- `nbaProp.ts`: `nbaPropResearch(ctx: ResolvedContext, plan: Plan, d: DataDeps): Promise<FactorBundle>` — `data` keys exactly: `player`, `opponent`, `game` (date, home/away, from `ctx.game ?? ctx.nextGame`, plus `isNextGame` flag), `line` ({value, source: 'user'|'kalshi'|'espn'|null, observedAt}), `hitRates` ([L5, L10, L20, season] each `{label, games, hits, pct, avg}`; season = current season regular games), `vsOpponent` (last 3 seasons, ≤10 games), `homeAway` (this season, the side tonight), `rest` ({days, backToBack, avgOnSameRest, gamesOnSameRest}), `minutes` ({l5Avg, seasonAvg}), `oppDefense` ({positionGroup, allowedPerGame, rank, of: 30, snapshotDate}), `availability` ({player: status|null, teammatesOut: [{name, status, detail, observedAt, withoutAvg, withoutGames}], opponentsOut: [...]}) where `withoutAvg` is the player's stat avg this season in games the teammate missed (teammate must average ≥ 20 min), `odds` ({spread, total, observedAt}|null), `news` (≤3 headlines for the two teams, with dates).
  `asOf` per source; `stale` lists sources older than 2 days relative to today ET. Position group from `players.position` (`/C/`→C, `/F/`→F, else G).
- `nflProp.ts`: `nflPropResearch(...)` — same top-level keys minus `minutes`/`rest.backToBack`, plus `usage` ({l3Targets, seasonTargets, l3Carries, seasonCarries, l3Attempts, seasonAttempts} per relevant position). Hit-rate windows L3, L5, season. `oppDefense` from `nflOppAllowed` with `of: 32`.
- `streaks.ts`: `streakBundle(ctx, d): Promise<FactorBundle>` — wraps `buildStreakWatch(LEAGUES[league])`, filtered to the context's players/teams when present; `data.rows` = WatchRow subset (name, team, opponent, stat, rung, depth, l10_avg, last10).
- If no player game rows: bundle `data.empty = true` with reason.
- Caching: `nbaPropResearch`/`nflPropResearch` results wrapped in `layered('pb:'+kind+':'+playerId+':'+gameId+':'+stat+':'+line+':'+todayEt, 600, …)`; `streakBundle` in `layered('streaks:'+league+':'+todayEt, 600, …)`. Task 6's `findGame`/`findNextGame` real implementations wrap `layered('slate:'+teamId+':'+date, 300, …)`.

- [ ] Tests: stats math (`hitRate over/under`, `combos pra`, `restDays b2b = 0`); `nbaProp` with injected fake loaders: `builds all keys`, `user line overrides market line`, `no game today uses next game`, `flags stale sources`, `withoutAvg only for teammates >= 20 min`; `nflProp`: `maps recyds and computes L3 targets`.
- [ ] FAIL → implement → PASS. Smoke run against real DB: a tsx one-liner script `scripts/sq-playbook-smoke.ts` printing the NBA bundle for Luka Dončić and the NFL bundle for Kyle Pitts receptions; eyeball that values are plausible.
- [ ] Commit `feat(sportquery): NBA/NFL prop research and streak playbooks`.

### Task 9: Freeform SQL over views

**Files:** Create `server/src/sportquery/freeform/{catalog,examples,index}.ts`; Test `server/tests/sqFreeform.test.ts`.

**Interfaces:**
- `catalog.ts`: `SCHEMA_CHUNKS: { id: string; leagues: League[]|'all'; tags: string[]; text: string }[]` — one chunk per `sq_*` view (column list + 2-4 gotcha lines), plus chunks for base tables still useful (`nba_trends`/`*_trends` stat codes, `team_standings` limits, `pick_results`). `selectChunks(ctx, plan, text, max=5): string` — league match first, then tag overlap with tokens.
- `examples.ts`: `retrieveExamples(text: string, league: League|null, k=4): Promise<{question:string; sql:string}[]>` — loads `status='active'` rows via `layered('examples', 600, …)`, scores by token overlap (folded, stopwords removed) + league match bonus.
- `index.ts`: `runFreeform(text, ctx, plan, deps: { chat; usage; validate: typeof validateSql; run: typeof runReadOnly; trace: Trace }): Promise<{ rows: Record<string,unknown>[]; sql: string|null; error: string|null }>` — call 1 (`effort:'medium'`, schema `{sql: string|null, reason: string}`): static rules (≤25 lines: single SELECT, prefer `sq_*` views, always filter league in shared tables, ORDER BY + LIMIT ≤ 50, select `player_id`/`player_name` when about players, filter by the resolved ids given in CONTEXT), then chunks, then examples, then CONTEXT JSON (ids, dates), then question. Validate → run. On validator rejection, SQL error, or 0 rows: one repair call with the exact error or "returned 0 rows; check filters/dates against CONTEXT" → validate → run. Record attempts in `trace.sqlAttempts`.

- [ ] Tests (mocks): `selects league chunks first`; `retrieves example by overlap`; `repairs after sql error with the error text`; `repairs once on zero rows then stops`; `never more than 2 attempts`.
- [ ] FAIL → implement → PASS; commit `feat(sportquery): freeform SQL over curated views with retrieval and one repair`.

### Task 10: Answer writer

**Files:** Create `server/src/sportquery/answer.ts`; Test `server/tests/sqAnswer.test.ts`.

**Interfaces:** `writeAnswer(input: { text: string; ctx: ResolvedContext; plan: Plan; rows: Record<string,unknown>[]; factors: FactorBundle|null; notice: string|null }, deps: { chat; usage; trace: Trace }): Promise<{ text: string; followUps: string[] }>`.
- Prompt (`effort:'low'`, schema `{answer: string, follow_ups: string[]}`): static style rules (first line = direct answer with **bold** key names/numbers; then ≤4 `- ` bullets of the strongest factors with sample sizes; one line on what argues against; mention any `stale` source and its date; never predict, never use a number not in DATA; no SQL talk; no headings), then DATA = compact JSON of `factors.data` or first 25 rows (keys trimmed), then CONTEXT, then question.
- Verify with `checkGrounded(answer, [rows, factors, ctx, input.text])` and `!hasPlaceholder`. On failure: one regenerate call naming the ungrounded numbers ("remove or replace with values from DATA: …"). Still failing → `templateAnswer(input)`: deterministic markdown (factor bundle → hit-rate line + bullets; rows → "Found N rows" + first row summary), `trace.verifier.fallback = true`.
- No rows and no factors → no LLM call; deterministic "I couldn't find data for …" naming the resolved entities, the filters, and (if `ctx.nextGame`) the next game date.
- `follow_ups` filtered to ≤3, and dropped if they mention NHL props, salaries, play-by-play, live/in-game.

- [ ] Tests: `grounded draft passes through`; `ungrounded draft regenerates once`; `second failure falls back to template`; `placeholder triggers regenerate`; `empty data skips llm and names next game`.
- [ ] FAIL → implement → PASS; commit `feat(sportquery): grounded answer writer with verifier and template fallback`.

### Task 11: Pipeline, controller, persistence, delete v1

**Files:** Create `server/src/sportquery/pipeline.ts`; Modify `server/src/controllers/sportquery.ts`, `server/src/services/sportquerySession.ts` (`appendMessage` extras gain `trace`; `getMessages` selects `trace`; `MessageRow.trace`), `server/scripts/sq-eval.ts` (v2 adapter); Delete `server/src/services/sportqueryLLM.ts`, `server/src/prompts/sportquery-system.ts`, `server/src/prompts/sportquery-examples.ts` (after seeding in Task 3), `server/tests/sportqueryLLM.test.ts`, and `maybeWidenToNearestSlate`/`findNearestSlate` in the controller; Update `server/scripts/sportquery-smoke.mjs` to the new event names. Tests `server/tests/sqPipeline.test.ts`.

**Interfaces:** `runTurn(input: { text: string; history: { role:'user'|'assistant'; content:string; trace: Trace|null }[] }, deps: PipelineDeps, emit: (e: TurnEvent) => void): Promise<{ answer: string; rows; shape; factors; trace: Trace }>` where `PipelineDeps` bundles everything above (injectable; `defaultDeps()` builds the real ones).
Order: emit `status resolve` → resolve (+merge with `lastGoodContext`) → emit `context` → `status plan` → plan → (`chat` intent: answer = `plan.reply` or a 1-call chat answer) → `status fetch` with label naming the work (e.g. `Pulling Luka Dončić vs HOU matchup`) → playbook or freeform → `status answer` → writeAnswer → emit `answer` then `results` (shape: `prop_research` for nba/nfl prop bundles, `streaks` for streak bundle, else `detectShape(rows)`; rows through `attachPlayerContext` + `enrich`). Wall-clock guard: if > 20 s elapsed before answer, skip regenerate. Log one JSON line per turn: `{msg:'sq_turn', intent, llmCalls, promptTokens, completionTokens, timings, verifier}`.
Controller `postMessage`: same auth/session flow; persist user msg; call `runTurn`; SSE-write each event; persist assistant msg with `sqlExecuted` (last successful attempt), `resultRows`, `resultShape`, `trace`; emit `done` with the new message id. Errors → `error` event with a generic message (existing `safeErrors` conventions) and the trace still persisted when possible.

- [ ] Tests (all deps faked): `emits status→context→answer→results in order`; `chat intent makes no fetch`; `playbook path sets shape prop_research`; `follow-up uses lastGoodContext`; `budget error yields template answer not crash`.
- [ ] FAIL → implement → PASS. Delete v1 files; `npm test` and `npx tsc --noEmit` green.
- [ ] Run `npm run sq:eval -- --label v2-1`. Compare to baseline. Gates: `placeholder = 0`, `ungroundedCount = 0` on ≥ 98% of turns, `noData+zeroRows` rate lower than baseline, p95 `ms` ≤ 12 s. Iterate on prompts/resolver/views until met (each iteration committed with its eval label). Record final summary in the commit message.
- [ ] Commit `feat(sportquery): v2 pipeline end to end; remove single-call v1`.

### Task 12: Feedback API, analysis, reports

**Files:** Modify `server/src/routes/sportquery.ts` (+ `POST /feedback`, `sportquerySessionLimiter`), `server/src/controllers/sportquery.ts` (`postFeedback`); Create `server/src/jobs/analyzeSportqueryFeedback.ts`, `server/scripts/sq-feedback-report.ts`, `server/scripts/sq-promote-examples.ts`, `.github/workflows/sportquery-feedback.yml` (daily 12:00 UTC, runs analysis only); Tests `server/tests/sqFeedback.test.ts`. npm scripts `sq:feedback-analyze`, `sq:feedback-report`, `sq:promote-examples`.

**Interfaces:**
- `POST /api/sportquery/feedback` body `{ messageId: string; rating: 'up'|'down'; reason?: 'wrong_entity'|'wrong_number'|'missing_info'|'misunderstood'|'too_slow'|'other'; comment?: string (≤ 500 chars) }` → 404 unless the message is an assistant message in a session owned by the client id; upsert on `message_id`; `{success:true}`.
- On `up` with `sql_executed` and `result_count > 0`: insert `sportquery_examples` row status `candidate`, `source='thumbs_up'`, `source_message_id`, question = preceding user message (skip if an identical question exists). On `down`: set any example with that `source_message_id` to `rejected`.
- `analyzeFeedback(limit=50)`: for each `down` without analysis: one `chatJson` (`effort:'medium'`, schema `{failure_stage, root_cause, fix_class}` with the enums from the spec) over question, answer, comment/reason, trace (truncated to 6 KB); insert analysis.
- `sq-feedback-report`: prints counts by `failure_stage` and `fix_class`, then each analysis (question, answer first line, root cause) newest first; `--since YYYY-MM-DD`.
- `sq-promote-examples`: lists candidates; `--approve <id,...>` / `--reject <id,...>` updates status; then `layered` key `examples` naturally expires (600 s).

- [ ] Tests: `rejects feedback for a message in another client's session`; `upserts rating change`; `thumbs up creates candidate`; `thumbs down rejects linked example`; `analysis writes enum-valid row` (llm mocked).
- [ ] FAIL → implement → PASS; commit `feat(sportquery): thumbs feedback, failure analysis job, review scripts`.

### Task 13: Client UI

**Files:** Modify `client/src/services/sportqueryApi.ts`, `client/src/ember/sportquery/useSportQuery.ts`, `ChatPane.tsx`, `ResultCards.tsx`, `capabilities.ts`, `suggestions.ts`, `InfoPopover.tsx` (copy); Create `StatusLine.tsx`, `ContextStrip.tsx`, `FactorCard.tsx`, `FeedbackControl.tsx`; Tests `client/src/ember/sportquery/{FactorCard,FeedbackControl,sportqueryApi}.test.tsx`.

**Interfaces / decisions:**
- `StreamEvent` adds `{type:'status'; stage; label}`, `{type:'context'; context}`, `{type:'answer'; text}` (replaces `narrative`), `results` gains `factors` and `notice` (replaces `wideningNote`; drop `queryError` and show the `notice` instead), `done` gains `messageId`. `ResultShape` adds `'prop_research' | 'streaks'`. `sendFeedback(messageId, rating, reason?, comment?)`.
- `AssistantTurn` adds `status: string|null`, `context: ResolvedContext|null`, `factors: FactorBundle|null`, `messageId: string|null`, `feedback: 'up'|'down'|null`. Restored turns read `trace.context` and the factor bundle is not persisted → for restored prop turns render rows only (accepted).
- Layout of an assistant turn (top→bottom): `>_ SPORTQUERY` label + intent meta (e.g. `PROP RESEARCH`) → `ContextStrip` (chips: player · TEAM vs OPP · date · stat line; `font-martian text-[11px]`, muted border) → while pending `StatusLine` (`→ Pulling Luka Dončić vs HOU matchup` with the existing typing dots) → answer `RichText` → `FactorCard` (prop bundles) or `ResultCards` → notice → follow-up chips → `FeedbackControl`.
- `FactorCard`: header line `LUKA DONČIĆ · PTS 50.5 · vs HOU · TONIGHT`; hit-rate row of 4 compact cells (`L5 3/5 · 60%`, …) each with a thin bar (ember fill = pct); a 2-column grid of factors (vs opponent, home/away, rest, minutes or usage, opp defense rank `#27 of 30 vs G`, odds); availability list with status and `as of` time; stale sources in amber (`#FFB020`) with their date. Ember tokens only; responsive to one column under 480 px.
- `FeedbackControl`: `↑ helpful` / `↓ not right` text buttons (`font-martian text-[11px]`); after `↓`, inline reason chips (Wrong player/team · Wrong number · Missing info · Misunderstood · Too slow · Other) and an optional one-line comment with `send →`; shows `thanks — logged` after send; disabled until `messageId` known.
- Copy: remove "Betting lines and picks are not offered" from NBA/MLB/NFL in `capabilities.ts`; NHL keeps it. Remove props/lines/odds/spread/bet terms from `UNSUPPORTED_TERMS` in `suggestions.ts` except NHL-specific handling. Empty-state copy: "Ask about any player, team, game or prop in the NBA, MLB, NFL and NHL — SportQuery resolves who and what you mean, pulls the data, and shows the numbers behind every answer."

- [ ] Tests: `parses status/context/answer/results/done events`; `FactorCard renders hit-rate cells and stale badge`; `FeedbackControl posts down with reason`.
- [ ] FAIL → implement → PASS; `npm run lint` and `npm run build` in `client/` green.
- [ ] Run the app (`npm run dev:both` from the worktree root with env) and check in the browser: Luka question shows context strip, status line, factor card, feedback; follow-up "what about rebounds" keeps Luka/HOU. Screenshot for the final report.
- [ ] Commit `feat(sportquery-ui): status line, context strip, factor card, feedback control, copy`.

### Task 14: Warm ping worker (not deployed)

**Files:** Create `infra/warmer/worker.ts`, `infra/warmer/wrangler.toml`, `infra/warmer/README.md`.
- Worker `scheduled` handler: `fetch(env.API_ORIGIN + '/health')` with a 5 s timeout; cron `*/5 * * * *`. README: deploy command, the free-plan limits to verify, that it only warms one container, and that GitHub Actions is the wrong tool (a 5-min cron would exceed private-repo free minutes).
- [ ] Commit `chore(infra): optional Cloudflare cron warmer for the API Lambda`.

### Task 15: Final verification and docs

- [ ] `server`: `npm test`, `npx tsc --noEmit`; `client`: `npm test`, `npm run lint`, `npm run build`. All green.
- [ ] Final eval run `--label v2-final`; paste summary vs baseline into `server/eval/README.md` with how to run it.
- [ ] Update `CLAUDE.md` SportQuery notes (pipeline, views, feedback scripts) and the memory file `project_sportquery.md`.
- [ ] Whole-branch review (fresh reviewer on the most capable model) via superpowers:requesting-code-review; fix findings.
- [ ] Commit; do not merge or deploy; report to the user with the eval table.
