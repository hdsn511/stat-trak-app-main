import { supabaseAdmin } from '../../config/supabaseAdmin'
import { fold } from '../../services/sportqueryHints'
import { layered } from '../cache'
import type { League } from '../types'

/**
 * Example memory: approved question → SQL pairs, retrieved by word overlap.
 * New pairs arrive as thumbs-up candidates and only become `active` after a
 * human approves them (scripts/sq-promote-examples.ts).
 */

export interface Example {
  question: string
  sql: string
  league_id: number | null
}

const LEAGUE_ID: Record<League, number> = { nba: 1, mlb: 2, nfl: 3, nhl: 4 }

const STOP = new Set('the and for who what which how many most show me over last this that with from are was his her their give list'.split(' '))
const words = (s: string) => new Set(fold(s).split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOP.has(w)))

// Same stem: "rebounds"/"rebound", "trending"/"trend", "scorers"/"scoring".
const related = (a: string, b: string) => a === b || (a.length >= 5 && b.length >= 5 && a.slice(0, 5) === b.slice(0, 5))

export function rankExamples(text: string, league: League | null, examples: Example[], k = 4): Example[] {
  const q = [...words(text)]
  const leagueId = league ? LEAGUE_ID[league] : null
  return examples
    .map((e) => {
      const ew = [...words(e.question)]
      const overlap = q.filter((w) => ew.some((x) => related(w, x))).length
      const leagueBonus = leagueId !== null && e.league_id === leagueId ? 0.5 : 0
      return { e, score: overlap + (overlap > 0 ? leagueBonus : 0) }
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, k)
    .map((x) => x.e)
}

export async function retrieveExamples(text: string, league: League | null, k = 4): Promise<Example[]> {
  const all = await layered('examples', 600, async () => {
    const { data, error } = await supabaseAdmin
      .from('sportquery_examples')
      .select('question, sql, league_id')
      .eq('status', 'active')
      .order('id')
      .limit(500)
    if (error) throw error
    return (data ?? []) as Example[]
  }).catch(() => [] as Example[])
  return rankExamples(text, league, all, k)
}
