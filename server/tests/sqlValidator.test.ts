import { describe, it, expect } from 'vitest'
import { validateSql } from '../src/services/sqlValidator'

describe('sqlValidator — parse & statement type', () => {
  it('accepts a simple SELECT', async () => {
    const result = await validateSql('SELECT 1')
    expect(result.ok).toBe(true)
  })

  it('accepts a SELECT with CTE', async () => {
    const result = await validateSql(
      'WITH t AS (SELECT 1 AS x) SELECT x FROM t'
    )
    expect(result.ok).toBe(true)
  })

  it('rejects unparsable SQL', async () => {
    const result = await validateSql('SELEKT 1')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toMatch(/parse/i)
  })

  it('rejects INSERT', async () => {
    const result = await validateSql("INSERT INTO players (id) VALUES (1)")
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toMatch(/SELECT/i)
  })

  it('rejects UPDATE', async () => {
    const result = await validateSql(
      "UPDATE players SET name = 'x' WHERE id = 1"
    )
    expect(result.ok).toBe(false)
  })

  it('rejects DELETE', async () => {
    const result = await validateSql('DELETE FROM players WHERE id = 1')
    expect(result.ok).toBe(false)
  })

  it('rejects DROP', async () => {
    const result = await validateSql('DROP TABLE players')
    expect(result.ok).toBe(false)
  })

  it('rejects two statements', async () => {
    const result = await validateSql('SELECT 1; SELECT 2')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toMatch(/single|one/i)
  })
})

describe('sqlValidator — table whitelist', () => {
  it('accepts queries against allowlisted tables', async () => {
    const result = await validateSql(
      'SELECT id FROM players WHERE name ILIKE $1'
    )
    expect(result.ok).toBe(true)
  })

  it('accepts joins across allowlisted tables', async () => {
    const result = await validateSql(`
      SELECT s.points FROM nba_player_stats s
      JOIN players p ON s.player_id = p.id
      JOIN game_matchups gm ON s.game_id = gm.game_id
    `)
    expect(result.ok).toBe(true)
  })

  it('rejects queries hitting pg_class', async () => {
    const result = await validateSql('SELECT * FROM pg_class')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toMatch(/table|allow/i)
  })

  it('rejects queries hitting information_schema', async () => {
    const result = await validateSql(
      'SELECT * FROM information_schema.tables'
    )
    expect(result.ok).toBe(false)
  })

  it('rejects unknown tables', async () => {
    const result = await validateSql('SELECT * FROM secret_table')
    expect(result.ok).toBe(false)
  })

  it('rejects pg_sleep function', async () => {
    const result = await validateSql('SELECT pg_sleep(5)')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toMatch(/function|pg_/i)
  })

  // These run SQL or read a table named inside a string, which the table
  // allowlist cannot see — the route by which chat history was reachable.
  it.each([
    "SELECT query_to_xml('select * from sportquery_messages', true, false, '') FROM leagues",
    "SELECT table_to_xml('sportquery_sessions', true, false, '') FROM leagues",
    "SELECT query_to_xml_and_xmlschema('select 1', true, false, '') FROM leagues",
    "SELECT * FROM ts_stat('select to_tsvector(content) from sportquery_messages')",
    "SELECT current_setting('server_version') FROM leagues",
    "SELECT set_config('statement_timeout', '0', true) FROM leagues",
    'SELECT version() FROM leagues',
  ])('rejects string-executing / server-state function: %s', async (sql) => {
    const result = await validateSql(sql)
    expect(result.ok).toBe(false)
  })

  it('still accepts ordinary aggregate and window functions', async () => {
    const result = await validateSql(
      'SELECT player_id, round(avg(pts)::numeric, 1), rank() OVER (ORDER BY sum(pts) DESC), ' +
        "coalesce(max(reb), 0), date_trunc('month', max(game_date)) " +
        'FROM nba_player_stats GROUP BY player_id'
    )
    expect(result.ok).toBe(true)
  })
})

describe('sqlValidator — LIMIT injection', () => {
  it('injects LIMIT 500 when none present', async () => {
    const result = await validateSql('SELECT id FROM players')
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.rewritten).toMatch(/LIMIT\s+500/i)
  })

  it('caps existing LIMIT > 500 to 500', async () => {
    const result = await validateSql('SELECT id FROM players LIMIT 5000')
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.rewritten).toMatch(/LIMIT\s+500/i)
      expect(result.rewritten).not.toMatch(/LIMIT\s+5000/i)
    }
  })

  it('preserves existing LIMIT < 500', async () => {
    const result = await validateSql('SELECT id FROM players LIMIT 10')
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.rewritten).toMatch(/LIMIT\s+10/i)
  })
})

describe('validateSql sq_* views', () => {
  it('allows sq_nba_game_log', async () => {
    const r = await validateSql('SELECT pts FROM sq_nba_game_log WHERE player_id = 1 LIMIT 5')
    expect(r.ok).toBe(true)
  })

  it('allows every sq_* view', async () => {
    for (const v of ['sq_nfl_game_log', 'sq_nhl_game_log', 'sq_mlb_game_log', 'sq_team_results',
      'sq_prop_lines', 'sq_nba_opp_defense', 'sq_player_status']) {
      expect((await validateSql(`SELECT * FROM ${v} LIMIT 1`)).ok).toBe(true)
    }
  })

  it('rejects sportquery_feedback', async () => {
    const r = await validateSql('SELECT * FROM sportquery_feedback')
    expect(r.ok).toBe(false)
  })
})
