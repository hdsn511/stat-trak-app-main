import { supabaseAdmin } from '../../config/supabaseAdmin'
import { layered } from '../cache'
import { mergeContext } from '../state'
import type { GameRef, League, ResolvedContext, TeamRef } from '../types'
import { matchEntities, type EntityIndex } from './entities'
import { GAME_WORDS, inferLeague, leagueHint, parseDateWords, parseStatLine } from './text'

export interface ResolveDeps {
  index: EntityIndex
  todayEt: string
  findGame: (teamId: number, date: string) => Promise<GameRef | null>
  findNextGame: (teamId: number, from: string) => Promise<GameRef | null>
}

const label = (p: { name: string; team: string | null; league: League }) =>
  `${p.name} (${p.team ?? '?'}, ${p.league.toUpperCase()})`

/**
 * Turn a question (plus the last good context) into who/what/when, with no
 * LLM involved: players, teams, league, date, stat, line, tonight's game and
 * opponent. Ambiguity is returned, not guessed.
 */
export async function resolve(text: string, prev: ResolvedContext | null, deps: ResolveDeps): Promise<ResolvedContext> {
  const { index: idx, todayEt } = deps
  const m = matchEntities(text, idx, leagueHint(text))
  const dates = parseDateWords(text, todayEt)
  const league = inferLeague(m.players, m.teams, text)
  // "Houston" in an NBA question is the Rockets, not the Texans.
  const teams = league && m.teams.some((t) => t.league === league) ? m.teams.filter((t) => t.league === league) : m.teams
  const sl = parseStatLine(text, league)

  const ambiguity =
    m.ambiguous.length > 0 && m.players.length === 0
      ? {
          prompt: `Which ${m.ambiguous[0]![0]!.name.split(' ').slice(-1)[0]} do you mean?`,
          candidates: m.ambiguous[0]!.map(label),
        }
      : null

  const cur: ResolvedContext = {
    league,
    players: m.players.map(({ score: _s, ...p }) => p),
    teams,
    opponent: null,
    game: null,
    nextGame: null,
    date: dates.date,
    dateWord: dates.word,
    stat: sl.stat,
    line: sl.line,
    overUnder: sl.overUnder,
    ambiguity,
  }
  if (ambiguity) return cur

  const ctx = mergeContext(prev, cur, text)

  // The subject's team: the player's, else the first named team.
  const player = ctx.players[0]
  const subjectTeam: TeamRef | undefined = player
    ? idx.teamByAbbr.get(`${player.league}:${player.team ?? ''}`)
    : ctx.teams[0]

  // A named team that isn't the player's own is the opponent.
  const named = ctx.teams.find((t) => t.id !== subjectTeam?.id)
  if (named && player) ctx.opponent = named

  const wantsGame = ctx.dateWord !== null || ctx.stat !== null || ctx.line !== null || (!player && GAME_WORDS.test(text))
  if (subjectTeam && wantsGame && !ctx.game) {
    const date = ctx.date ?? todayEt
    ctx.game = await deps.findGame(subjectTeam.id, date)
    if (!ctx.game) ctx.nextGame = await deps.findNextGame(subjectTeam.id, date)
    const g = ctx.game ?? ctx.nextGame
    if (g && !ctx.opponent) {
      const oppId = g.homeTeamId === subjectTeam.id ? g.awayTeamId : g.homeTeamId
      ctx.opponent = idx.teamById.get(oppId) ?? null
    }
  }
  return ctx
}

// ── Real game lookups (cached) ──────────────────────────────────────────────

const toGame = (g: any): GameRef => ({
  id: Number(g.id),
  date: g.game_date,
  homeTeamId: Number(g.home_team_id),
  awayTeamId: Number(g.away_team_id),
  time: g.game_time ?? null,
})

export async function findGame(teamId: number, date: string): Promise<GameRef | null> {
  return layered(`slate:${teamId}:${date}`, 300, async () => {
    const { data, error } = await supabaseAdmin
      .from('games')
      .select('id, game_date, home_team_id, away_team_id, game_time')
      .eq('game_date', date)
      .or(`home_team_id.eq.${teamId},away_team_id.eq.${teamId}`)
      .order('id')
      .limit(1)
    if (error) throw error
    return data?.[0] ? toGame(data[0]) : null
  })
}

export async function findNextGame(teamId: number, from: string): Promise<GameRef | null> {
  return layered(`next:${teamId}:${from}`, 300, async () => {
    const { data, error } = await supabaseAdmin
      .from('games')
      .select('id, game_date, home_team_id, away_team_id, game_time')
      .gte('game_date', from)
      .is('home_score', null)
      .or(`home_team_id.eq.${teamId},away_team_id.eq.${teamId}`)
      .order('game_date')
      .order('id')
      .limit(1)
    if (error) throw error
    return data?.[0] ? toGame(data[0]) : null
  })
}

export function todayEt(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date())
}
