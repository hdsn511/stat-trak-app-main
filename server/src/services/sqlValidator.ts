type ParseFn = (sql: string) => Promise<any>

let parserPromise: Promise<ParseFn> | null = null

/**
 * Load libpg-query on first use rather than at import time.
 *
 * It is a WASM module, and initializing WASM costs real milliseconds on a
 * Lambda cold start. Only SportQuery parses SQL, so importing it eagerly would
 * put that cost on the cold start of every NBA/MLB read endpoint too. The
 * promise is cached, so the module initializes at most once per container.
 */
function loadParser(): Promise<ParseFn> {
  parserPromise ??= import('libpg-query').then((m) => m.parse as ParseFn)
  return parserPromise
}

/**
 * Instantiate the WASM parser ahead of the first question. Called right after
 * the server starts listening, so a cold container pays for it while idle
 * rather than inside the user's first SportQuery request. Parsing a trivial
 * statement forces the module's lazy WASM init, not just the JS import.
 */
export async function warmParser(): Promise<void> {
  try {
    const parse = await loadParser()
    await parse('SELECT 1')
  } catch (err) {
    console.warn('[sqlValidator] parser prewarm failed', err)
  }
}

export type ValidationResult =
  | { ok: true; rewritten: string }
  | { ok: false; reason: string }

const ALLOWED_TABLES = new Set([
  'players',
  'teams',
  'games',
  'leagues',
  'rosters',
  'team_standings',
  'nba_player_stats',
  'nba_trends',
  'player_game_conditions',
  'team_game_stats',
  'player_availability',
  'opponent_position_defense',
  'daily_conditions',
  'nba_tonight_props',
  'daily_lines',
  'pick_results',
  'game_matchups',
  'mlb_player_stats',
  'mlb_trends',
  'mlb_player_game_conditions',
  'mlb_daily_conditions',
  'mlb_park_factors',
  'mlb_pitcher_quality',
  'nfl_player_stats',
  'nfl_trends',
  'nhl_player_stats',
  'nhl_trends',
  'game_odds',
  'espn_prop_lines',
  'team_position_allowed',
  'team_defense_rolling',
  // Curated semantic views (migrations/2026-11-30-sportquery-agent.sql).
  'sq_nba_game_log',
  'sq_nfl_game_log',
  'sq_nhl_game_log',
  'sq_mlb_game_log',
  'sq_team_results',
  'sq_prop_lines',
  'sq_nba_opp_defense',
  'sq_player_status',
])

/**
 * Substrings of function names that are never allowed. The table allowlist only
 * sees relations the parser finds in FROM clauses, so anything that runs SQL
 * held in a string (query_to_xml, ts_stat, ts_rewrite), reads a table named by
 * a string (table_to_xml and the *_to_xml family), or exposes server state
 * (current_setting, set_config, version, inet_server_*) would walk straight
 * past it.
 */
const DENIED_FUNCTION_PARTS = [
  'dblink',
  'lo_',
  '_to_xml',
  'xmlschema',
  'ts_stat',
  'ts_rewrite',
  'current_setting',
  'set_config',
  'version',
  'inet_',
  'txid_',
  'has_',
]

function collectRangeVars(node: any, bucket: string[]): void {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    node.forEach((n) => collectRangeVars(n, bucket))
    return
  }
  if (node.RangeVar?.relname) {
    bucket.push(String(node.RangeVar.relname).toLowerCase())
  }
  for (const key of Object.keys(node)) {
    collectRangeVars(node[key], bucket)
  }
}

function collectFuncCalls(node: any, bucket: string[]): void {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    node.forEach((n) => collectFuncCalls(n, bucket))
    return
  }
  if (node.FuncCall?.funcname) {
    const names = node.FuncCall.funcname
      .map((n: any) => (n.String?.sval ?? n.String?.str ?? '').toLowerCase())
      .filter(Boolean)
    if (names.length) bucket.push(names.join('.'))
  }
  for (const key of Object.keys(node)) {
    collectFuncCalls(node[key], bucket)
  }
}

function collectSchemaRefs(node: any, bucket: string[]): void {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    node.forEach((n) => collectSchemaRefs(n, bucket))
    return
  }
  if (node.RangeVar?.schemaname) {
    bucket.push(String(node.RangeVar.schemaname).toLowerCase())
  }
  for (const key of Object.keys(node)) {
    collectSchemaRefs(node[key], bucket)
  }
}

function collectCteNames(node: any, bucket: Set<string>): void {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    node.forEach((n) => collectCteNames(n, bucket))
    return
  }
  if (node.CommonTableExpr?.ctename) {
    bucket.add(String(node.CommonTableExpr.ctename).toLowerCase())
  }
  for (const key of Object.keys(node)) {
    collectCteNames(node[key], bucket)
  }
}

export async function validateSql(sql: string): Promise<ValidationResult> {
  if (!sql || typeof sql !== 'string') {
    return { ok: false, reason: 'empty query' }
  }

  let parsed: any
  try {
    const parseQuery = await loadParser()
    parsed = await parseQuery(sql)
  } catch (err: any) {
    return { ok: false, reason: `parse error: ${err.message}` }
  }

  const stmts = parsed?.stmts ?? []
  if (stmts.length !== 1) {
    return { ok: false, reason: 'must be a single SELECT statement' }
  }

  const stmt = stmts[0].stmt
  if (!stmt || !('SelectStmt' in stmt)) {
    return { ok: false, reason: 'only SELECT statements are allowed' }
  }

  // Schema-qualified access (e.g. information_schema.tables, pg_catalog.*)
  // is always disallowed.
  const schemas: string[] = []
  collectSchemaRefs(stmt, schemas)
  for (const s of schemas) {
    if (s && s !== 'public') {
      return { ok: false, reason: `schema '${s}' is not allowed` }
    }
  }

  // CTE-defined relation names are treated as allowed (they reference a
  // sub-SELECT, not a real table — the sub-SELECT itself is still walked
  // and validated against the allowlist).
  const cteNames = new Set<string>()
  collectCteNames(stmt, cteNames)

  const tables: string[] = []
  collectRangeVars(stmt, tables)
  for (const t of tables) {
    if (cteNames.has(t)) continue
    if (!ALLOWED_TABLES.has(t)) {
      return { ok: false, reason: `table '${t}' is not allowlisted` }
    }
  }

  const funcs: string[] = []
  collectFuncCalls(stmt, funcs)
  for (const f of funcs) {
    if (f.startsWith('pg_') || f.includes('.pg_')) {
      return { ok: false, reason: `function '${f}' is not allowed` }
    }
    if (DENIED_FUNCTION_PARTS.some((bad) => f.includes(bad))) {
      return { ok: false, reason: `function '${f}' is not allowed` }
    }
  }

  // LIMIT cap: wrap with a hard cap of 500. If inner query already has a
  // trailing LIMIT N, replace it with min(N, 500); otherwise wrap.
  const MAX_LIMIT = 500
  const trimmed = sql.trim().replace(/;+\s*$/, '')
  const limitMatch = /\bLIMIT\s+(\d+)\s*$/i.exec(trimmed)
  let rewritten: string
  if (limitMatch) {
    const existing = parseInt(limitMatch[1]!, 10)
    const capped = Math.min(existing, MAX_LIMIT)
    rewritten = trimmed.replace(/\bLIMIT\s+\d+\s*$/i, `LIMIT ${capped}`)
  } else {
    rewritten = `SELECT * FROM (${trimmed}) AS _sq LIMIT ${MAX_LIMIT}`
  }

  return { ok: true, rewritten }
}
