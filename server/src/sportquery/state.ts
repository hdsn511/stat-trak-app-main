import type { ResolvedContext, Trace } from './types'

/**
 * Follow-up state. A turn's freshly resolved context is merged onto the last
 * good one, so "what about his rebounds" keeps Luka and tonight's game, while
 * naming someone new (or another sport) starts over.
 */

const RESET_CUE = /\b(new question|different question|unrelated|start over|forget that)\b/i
const LEAGUE_WORD = /\b(nba|mlb|nfl|nhl)\b/i
const PRONOUN = /\b(he|his|him|she|her|they|them|their|it|that|those|same)\b/i
const FOLLOW_UP_START = /^\s*(what about|how about|and|also|instead|per game|now|only|just|who is it|what is it|is that)\b/i
const LEADERS = /\b(who (has|had|leads|led|scored|is leading)|the most|the least|top \d*|leaders?|league.?wide|across the league)\b/i

/**
 * Does this question lean on the previous one? Pronouns, "what about…", or a
 * very short fragment do; a self-contained "who scored the most last night"
 * does not, even right after a question about one player.
 */
export function isFollowUp(text: string): boolean {
  const words = text.trim().split(/\s+/).filter(Boolean)
  if (LEADERS.test(text) && !PRONOUN.test(text)) return false
  return words.length <= 4 || PRONOUN.test(text) || FOLLOW_UP_START.test(text)
}

export function mergeContext(prev: ResolvedContext | null, cur: ResolvedContext, text: string): ResolvedContext {
  if (!prev) return cur
  if (RESET_CUE.test(text)) return cur
  const namedLeague = text.match(LEAGUE_WORD)?.[1]?.toLowerCase()
  if (namedLeague && namedLeague !== prev.league) return cur
  if (cur.league && prev.league && cur.league !== prev.league && (cur.players.length || cur.teams.length)) return cur

  const samePlayers = (a: ResolvedContext['players'], b: ResolvedContext['players']) =>
    a.length === b.length && a.every((p, i) => p.id === b[i]!.id)
  const newSubject = cur.players.length > 0 && !samePlayers(cur.players, prev.players)

  if (newSubject) {
    // New person: keep what the question is about (stat, day), drop what was
    // specific to the previous person (their game, opponent, line).
    return {
      ...cur,
      league: cur.league ?? prev.league,
      stat: cur.stat ?? prev.stat,
      date: cur.date ?? prev.date,
      dateWord: cur.dateWord ?? prev.dateWord,
    }
  }

  // A question with no subject of its own only borrows the last one when it is a follow-up.
  if (!cur.players.length && !cur.teams.length && !isFollowUp(text)) {
    return { ...cur, league: cur.league ?? prev.league }
  }

  const statChanged = cur.stat !== null && cur.stat !== prev.stat
  return {
    league: cur.league ?? prev.league,
    players: cur.players.length ? cur.players : prev.players,
    teams: cur.teams.length ? cur.teams : prev.teams,
    opponent: cur.opponent ?? prev.opponent,
    game: cur.game ?? prev.game,
    nextGame: cur.nextGame ?? prev.nextGame,
    date: cur.date ?? prev.date,
    dateWord: cur.dateWord ?? prev.dateWord,
    stat: cur.stat ?? prev.stat,
    // A line belongs to its stat: "what about rebounds" must not keep 50.5.
    line: cur.line ?? (statChanged ? null : prev.line),
    overUnder: cur.overUnder ?? (statChanged ? null : prev.overUnder),
    ambiguity: cur.ambiguity,
  }
}

/** Most recent turn that resolved a player or team — skips failed/empty turns. */
export function lastGoodContext(messages: { trace: Trace | null }[]): ResolvedContext | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const ctx = messages[i]!.trace?.context
    if (ctx && (ctx.players.length > 0 || ctx.teams.length > 0)) return ctx
  }
  return null
}
