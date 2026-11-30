import type { League, Plan, ResolvedContext } from '../types'

/**
 * Schema documentation for freeform SQL, one chunk per curated view (plus the
 * few base tables still worth querying directly). Only the chunks relevant to
 * a question are sent, instead of the whole schema on every call.
 */

export interface SchemaChunk {
  id: string
  leagues: League[] | 'all'
  tags: string[]
  text: string
}

const LOG_ENVELOPE =
  'league_id, player_id, player_name, position, team_id, team (abbr), opponent_team_id, opponent (abbr), is_home, game_id, game_date, season (START year: 2026 = 2026-27), game_type, is_regular_season'

export const SCHEMA_CHUNKS: SchemaChunk[] = [
  {
    id: 'sq_nba_game_log',
    leagues: ['nba'],
    tags: ['game', 'games', 'log', 'points', 'rebounds', 'assists', 'threes', 'minutes', 'average', 'scored', 'most', 'night', 'season', 'career', 'shooting'],
    text: `sq_nba_game_log — one row per NBA player per game played (minutes > 0).
  ${LOG_ENVELOPE},
  minutes, pts, reb, ast, fg3m, fg3a, fgm, fga, fouls
  - No steals/blocks/turnovers/free throws. FG% = SUM(fgm)/SUM(fga); 3P% = SUM(fg3m)/SUM(fg3a).
  - Exclude preseason with is_regular_season (or game_type IN ('regular','playoff')).`,
  },
  {
    id: 'sq_nfl_game_log',
    leagues: ['nfl'],
    tags: ['game', 'games', 'log', 'yards', 'touchdowns', 'receptions', 'targets', 'carries', 'passing', 'rushing', 'receiving', 'sacks', 'tackles', 'interceptions', 'season', 'week'],
    text: `sq_nfl_game_log — one row per NFL player per game.
  ${LOG_ENVELOPE},
  completions, attempts, passing_yards, passing_tds, interceptions, sacks_taken, qbr, passer_rating,
  carries, rushing_yards, rushing_tds, long_rush, receptions, targets, receiving_yards, receiving_tds,
  long_reception, fumbles, fumbles_lost, tackles_total, tackles_solo, sacks, tfl, passes_defended,
  def_tds, fg_made, fg_att, xp_made, xp_att
  - A player has non-null values only for what he did. "Played" = attempts+carries+targets+tackles_total > 0.
  - position: QB, RB, WR, TE, K, defensive positions.`,
  },
  {
    id: 'sq_nhl_game_log',
    leagues: ['nhl'],
    tags: ['game', 'games', 'log', 'goals', 'assists', 'points', 'shots', 'saves', 'goalie', 'hits', 'blocks', 'toi', 'season'],
    text: `sq_nhl_game_log — one row per NHL player per game.
  ${LOG_ENVELOPE},
  position_type ('skater' | 'goalie'), goals, assists, points, shots_on_goal, shots_missed, blocks, hits,
  takeaways, giveaways, plus_minus, pim, faceoff_wins, faceoff_losses, toi_minutes,
  goals_against, shots_against, saves, save_pct
  - Filter goalies with position_type = 'goalie'. Early season: use small minimum-game thresholds.`,
  },
  {
    id: 'sq_mlb_game_log',
    leagues: ['mlb'],
    tags: ['game', 'games', 'log', 'hits', 'home', 'runs', 'rbi', 'strikeouts', 'era', 'pitcher', 'batting', 'average', 'innings', 'season', 'career'],
    text: `sq_mlb_game_log — one row per MLB player per game (batting AND pitching columns).
  ${LOG_ENVELOPE},
  at_bats, hits, doubles, triples, home_runs, rbi, runs, walks, strikeouts, stolen_bases, total_bases,
  hit_by_pitch, plate_appearances, outs_pitched, earned_runs, strikeouts_pitched, walks_allowed,
  hits_allowed, home_runs_allowed, batters_faced
  - AVG = SUM(hits)/SUM(at_bats); ERA = 27.0*SUM(earned_runs)/SUM(outs_pitched); IP = outs_pitched/3.
  - Data covers recent seasons only; retired players before that are not present.`,
  },
  {
    id: 'sq_team_results',
    leagues: 'all',
    tags: ['team', 'teams', 'record', 'standings', 'wins', 'losses', 'won', 'lost', 'beat', 'score', 'result', 'results', 'streak', 'schedule', 'tonight', 'playing', 'slate', 'home', 'away'],
    text: `sq_team_results — one row per team per game (both sides).
  league_id, season, game_id, game_date, game_time, team_id, team, opponent_team_id, opponent, is_home,
  team_score, opp_score, result ('W'|'L'|'T', NULL if not played yet), is_regular_season
  - Records: COUNT(*) FILTER (WHERE result='W'). Tonight's slate: game_date = <date> (result NULL).`,
  },
  {
    id: 'sq_prop_lines',
    leagues: ['nba', 'mlb', 'nfl'],
    tags: ['line', 'lines', 'prop', 'props', 'odds', 'kalshi', 'market', 'over', 'under', 'price', 'book'],
    text: `sq_prop_lines — player prop lines (NBA, MLB, NFL; none for NHL).
  league_id, game_date, game_id, player_id, player_name, stat, line, source ('kalshi'|'espn'), price (Kalshi 0..1), over_odds (ESPN American), observed_at
  - stat: NBA pts|reb|ast|fg3m|blk|stl; NFL payds|patd|ruyds|recyds|rec; MLB hits|hr|rbi|ks.
  - Kalshi has a ladder of lines per player/stat; ESPN has one main line. Lines may be days old: show observed_at.`,
  },
  {
    id: 'sq_nba_opp_defense',
    leagues: ['nba'],
    tags: ['defense', 'defensive', 'allowed', 'allow', 'matchup', 'worst', 'best', 'guards', 'forwards', 'centers', 'against'],
    text: `sq_nba_opp_defense — latest NBA defense-vs-position snapshot.
  team_id, team, position_group ('G'|'F'|'C'), snapshot_date, pts_allowed_pg, pts_rank, reb_allowed_pg, reb_rank, ast_allowed_pg, ast_rank, fg3m_allowed_pg, fg3m_rank
  - rank 1 = allows the fewest (best defense), 30 = allows the most (worst).`,
  },
  {
    id: 'sq_player_status',
    leagues: ['nba', 'nfl'],
    tags: ['injury', 'injured', 'injuries', 'out', 'questionable', 'doubtful', 'status', 'available', 'playing', 'sidelined'],
    text: `sq_player_status — current injury report (ESPN), NBA and NFL.
  player_id, player_name, position, league_id, team_id, team, status ('Out'|'Questionable'|'Doubtful'|'Day-To-Day'|'Injured Reserve'|...), detail, observed_at, age_hours`,
  },
  {
    id: 'trends',
    leagues: 'all',
    tags: ['trend', 'trending', 'hot', 'cold', 'surging', 'slumping', 'z-score', 'heating'],
    text: `{nba,mlb,nfl,nhl}_trends(player_id, stat SMALLINT, window_size, trend_val (z-score, higher = hotter), rolling_avg, season_avg, season_std, computed_at)
  - stat codes: nba 0=pts 1=reb 2=ast 3=3PM 4=fouls 5=min; mlb 0=hits 1=tb 2=rbi 3=runs 4=hr;
    nfl 0=pass yds 1=pass td 2=rush yds 3=rush td 4=rec yds 5=rec 6=rec td 7=tackles; nhl 0=g 1=a 2=pts 3=sog 4=blk 5=hits.
  - window_size ∈ {3,5,10}. Join players p ON p.id = player_id for names.`,
  },
  {
    id: 'pick_results',
    leagues: ['nba', 'mlb', 'nfl'],
    tags: ['pick', 'picks', 'edge', 'confidence', 'card', 'recommended', 'record', 'hit', 'hits'],
    text: `pick_results — StatTrak's own picks (NBA, MLB, NFL).
  league_id, game_date, prop_type ('player'|'game'|...), entity_id (players.id when prop_type='player'), stat, pick_type, recommended_line, hit_rate, sample_size, confidence_score, implied_prob, edge, did_hit, actual_result, on_card`,
  },
  {
    id: 'game_odds',
    leagues: 'all',
    tags: ['spread', 'total', 'moneyline', 'favorite', 'favored', 'underdog', 'vegas', 'odds', 'over/under'],
    text: `game_odds(game_id, league_id, provider, spread_home, total, home_ml, away_ml, fetched_at) — sportsbook game lines; spread_home < 0 = home favored. Join games/sq_team_results on game_id.`,
  },
]

const tokens = (s: string) => new Set(s.toLowerCase().split(/[^a-z0-9/]+/).filter((w) => w.length >= 3))

export function selectChunks(ctx: ResolvedContext, plan: Plan, text: string, max = 5): string {
  const league: League = ctx.league ?? 'nba'
  const fits = (c: SchemaChunk) => c.leagues === 'all' || c.leagues.includes(league)
  const words = tokens(`${text} ${plan.intent}`)

  const logId = `sq_${league}_game_log`
  const scored = SCHEMA_CHUNKS.filter((c) => fits(c) && c.id !== logId)
    .map((c) => ({ c, score: c.tags.filter((t) => words.has(t)).length }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.c)

  const picked = [SCHEMA_CHUNKS.find((c) => c.id === logId)!, ...scored].slice(0, max)
  return picked.map((c) => c.text).join('\n\n')
}
