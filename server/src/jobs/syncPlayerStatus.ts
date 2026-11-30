import { supabaseAdmin } from '../config/supabaseAdmin'

/**
 * Injury/availability status from ESPN's public injuries feed → player_status.
 *
 *   npm run sync:status -- nba|nfl
 *
 * The feed is a full snapshot of every listed player, so each run replaces this
 * source's rows for the league: players who dropped off the list are cleared.
 * SportQuery reads the table through sq_player_status and always shows the
 * observed time, so a stale run degrades to an old-but-labelled status rather
 * than a silent wrong one.
 */

export type StatusLeague = 'nba' | 'nfl'

// Where each league keeps ESPN's ids: NBA moved off nba_api ids, so ESPN's
// live in espn_id; NFL was ingested from ESPN from the start, so ext_id *is*
// the ESPN id (espn_id is unpopulated there).
const FEED: Record<StatusLeague, { path: string; leagueId: number; idColumn: 'espn_id' | 'ext_id' }> = {
  nba: { path: 'basketball/nba', leagueId: 1, idColumn: 'espn_id' },
  nfl: { path: 'football/nfl', leagueId: 3, idColumn: 'ext_id' },
}

const SOURCE = 'espn_injuries'

export interface ParsedInjury {
  espnAthleteId: string
  espnTeamId: string
  status: string
  detail: string
  date: string
}

const ATHLETE_ID = /\/id\/(\d+)/

/** Pure: the feed payload → one row per listed (non-Active) player. */
export function parseEspnInjuries(payload: unknown, _league: StatusLeague): ParsedInjury[] {
  const teams = (payload as { injuries?: unknown } | null)?.injuries
  if (!Array.isArray(teams)) return []
  const out: ParsedInjury[] = []
  for (const team of teams) {
    const espnTeamId = String(team?.id ?? '')
    for (const inj of Array.isArray(team?.injuries) ? team.injuries : []) {
      const status = String(inj?.status ?? '')
      if (!status || status === 'Active') continue
      const links: { href?: string }[] = Array.isArray(inj?.athlete?.links) ? inj.athlete.links : []
      const espnAthleteId =
        (inj?.athlete?.id ? String(inj.athlete.id) : null) ??
        links.map((l) => ATHLETE_ID.exec(l.href ?? '')?.[1]).find(Boolean) ??
        null
      if (!espnAthleteId) continue
      out.push({
        espnAthleteId,
        espnTeamId,
        status,
        detail: String(inj?.shortComment ?? inj?.longComment ?? ''),
        date: String(inj?.date ?? ''),
      })
    }
  }
  return out
}

async function idMap(
  table: 'players' | 'teams',
  leagueId: number,
  idColumn: 'espn_id' | 'ext_id',
  espnIds: string[]
): Promise<Map<string, number>> {
  const map = new Map<string, number>()
  const unique = [...new Set(espnIds)]
  for (let i = 0; i < unique.length; i += 300) {
    const { data, error } = await supabaseAdmin
      .from(table)
      .select(`id, ${idColumn}`)
      .eq('league_id', leagueId)
      .in(idColumn, unique.slice(i, i + 300))
    if (error) throw error
    for (const r of (data ?? []) as unknown as Record<string, unknown>[]) map.set(String(r[idColumn]), Number(r.id))
  }
  return map
}

export async function syncPlayerStatus(league: StatusLeague): Promise<{ upserted: number; unmatched: number }> {
  const { path, leagueId, idColumn } = FEED[league]
  const res = await fetch(`https://site.api.espn.com/apis/site/v2/sports/${path}/injuries`)
  if (!res.ok) throw new Error(`ESPN injuries ${league} ${res.status}`)
  const parsed = parseEspnInjuries(await res.json(), league)

  const players = await idMap('players', leagueId, idColumn, parsed.map((p) => p.espnAthleteId))
  const teams = await idMap('teams', leagueId, idColumn, parsed.map((p) => p.espnTeamId))
  const observedAt = new Date().toISOString()

  const rows = parsed
    .filter((p) => players.has(p.espnAthleteId))
    .map((p) => ({
      player_id: players.get(p.espnAthleteId)!,
      league_id: leagueId,
      team_id: teams.get(p.espnTeamId) ?? null,
      status: p.status,
      detail: p.detail,
      source: SOURCE,
      // ESPN's own update time when it parses; otherwise when we saw it.
      observed_at: Number.isNaN(Date.parse(p.date)) ? observedAt : new Date(p.date).toISOString(),
    }))

  // Several entries can name one player; keep the most recent.
  const latest = new Map<number, (typeof rows)[number]>()
  for (const r of rows) {
    const prev = latest.get(r.player_id)
    if (!prev || prev.observed_at < r.observed_at) latest.set(r.player_id, r)
  }
  const final = [...latest.values()]

  if (final.length > 0) {
    const { error } = await supabaseAdmin.from('player_status').upsert(final, { onConflict: 'player_id,source' })
    if (error) throw error
  }

  // Snapshot semantics: anyone no longer listed is no longer injured.
  let clear = supabaseAdmin.from('player_status').delete().eq('league_id', leagueId).eq('source', SOURCE)
  if (final.length > 0) clear = clear.not('player_id', 'in', `(${final.map((r) => r.player_id).join(',')})`)
  const { error: delErr } = await clear
  if (delErr) throw delErr

  return { upserted: final.length, unmatched: parsed.length - rows.length }
}

if (require.main === module) {
  const league = process.argv[2] as StatusLeague
  if (!FEED[league]) {
    console.error('usage: sync:status -- nba|nfl')
    process.exit(2)
  }
  syncPlayerStatus(league)
    .then((r) => console.log(JSON.stringify({ msg: 'sync_player_status', league, ...r })))
    .catch((err) => {
      console.error(err)
      process.exit(1)
    })
}
