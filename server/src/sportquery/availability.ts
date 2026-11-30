import { supabaseAdmin } from '../config/supabaseAdmin'
import { loadLeagueNews, type NewsItem } from '../controllers/newsController'
import { layered } from './cache'

/**
 * Injury status and team news for the teams a question is about. Both are
 * cited with their timestamps; nothing here is ever paraphrased into a claim
 * the data does not make.
 */

export interface PlayerStatusRow {
  player_id: number
  name: string
  position: string | null
  team: string | null
  team_id: number | null
  status: string
  detail: string | null
  observed_at: string
}

export async function statusForTeams(teamIds: number[]): Promise<PlayerStatusRow[]> {
  const ids = [...new Set(teamIds)].sort((a, b) => a - b)
  if (ids.length === 0) return []
  return layered(`status:${ids.join(',')}`, 300, async () => {
    const { data, error } = await supabaseAdmin
      .from('sq_player_status')
      .select('player_id, player_name, position, team, team_id, status, detail, observed_at')
      .in('team_id', ids)
      .order('observed_at', { ascending: false })
    if (error) throw error
    return (data ?? []).map((r: any) => ({
      player_id: Number(r.player_id),
      name: r.player_name,
      position: r.position ?? null,
      team: r.team ?? null,
      team_id: r.team_id == null ? null : Number(r.team_id),
      status: r.status,
      detail: r.detail ?? null,
      observed_at: r.observed_at,
    }))
  })
}

/** Pure: news items touching any of the teams, newest first. */
export function filterNews(items: readonly NewsItem[], teamAbbrs: string[], max = 3): NewsItem[] {
  const want = new Set(teamAbbrs)
  return items
    .filter((i) => i.teams.some((t) => want.has(t)))
    .sort((a, b) => b.published.localeCompare(a.published))
    .slice(0, max)
}

const LEAGUE_IDS: Record<string, number> = { nba: 1, mlb: 2, nfl: 3, nhl: 4 }

export async function newsForTeams(league: string, teamAbbrs: string[]): Promise<NewsItem[]> {
  const leagueId = LEAGUE_IDS[league]
  if (!leagueId || teamAbbrs.length === 0) return []
  try {
    const all = await layered(`news:${league}`, 600, () => loadLeagueNews(league, leagueId))
    return filterNews(all, teamAbbrs)
  } catch {
    return [] // news is context, never a reason to fail the answer
  }
}
