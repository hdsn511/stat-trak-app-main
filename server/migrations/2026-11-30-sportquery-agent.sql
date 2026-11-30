-- SportQuery agent pipeline (spec: docs/superpowers/specs/2026-11-30-sportquery-agent-design.md)
--
-- 1. sq_* views: a small semantic layer so generated SQL names business
--    concepts (a player's game log, a team's results, a prop line) instead of
--    joining 30 raw tables. Every view carries league_id and normalizes the
--    ESPN game_type quirk (NFL/NHL regular season is stored as 'other').
--    security_invoker so each caller's own grants/RLS apply, not the owner's.
-- 2. player_status: injury/availability status ingested from ESPN.
-- 3. Feedback + example memory tables, and a per-turn trace on messages.
--
-- ALTER DEFAULT PRIVILEGES grants sportquery_reader SELECT on every new public
-- table; the per-user tables below revoke it (see 2026-10-28 migration).

-- ── Game logs ───────────────────────────────────────────────────────────────

CREATE OR REPLACE VIEW public.sq_nba_game_log WITH (security_invoker = true) AS
SELECT 1::bigint AS league_id, s.player_id, p.name AS player_name, p.position,
       s.team_id, t.abbreviation AS team, m.opponent_team_id, o.abbreviation AS opponent,
       m.is_home, s.game_id, g.game_date, g.season, g.game_type,
       (g.game_type = 'regular') AS is_regular_season,
       s.minutes_played AS minutes, s.points AS pts, s.rebounds AS reb, s.assists AS ast,
       s.three_points_made AS fg3m, s.three_points_attempted AS fg3a,
       s.field_goals_made AS fgm, s.field_goals_attempted AS fga, s.fouls
FROM nba_player_stats s
JOIN games g ON g.id = s.game_id
JOIN players p ON p.id = s.player_id
LEFT JOIN game_matchups m ON m.game_id = s.game_id AND m.team_id = s.team_id
LEFT JOIN teams t ON t.id = s.team_id
LEFT JOIN teams o ON o.id = m.opponent_team_id
WHERE s.minutes_played > 0;

CREATE OR REPLACE VIEW public.sq_nfl_game_log WITH (security_invoker = true) AS
SELECT 3::bigint AS league_id, s.player_id, p.name AS player_name, p.position,
       s.team_id, t.abbreviation AS team, m.opponent_team_id, o.abbreviation AS opponent,
       m.is_home, s.game_id, g.game_date, g.season, g.game_type,
       (g.game_type IN ('regular', 'other')) AS is_regular_season,
       s.completions, s.attempts, s.passing_yards, s.passing_tds, s.interceptions, s.sacks_taken,
       s.qbr, s.passer_rating, s.carries, s.rushing_yards, s.rushing_tds, s.long_rush,
       s.receptions, s.targets, s.receiving_yards, s.receiving_tds, s.long_reception,
       s.fumbles, s.fumbles_lost, s.tackles_total, s.tackles_solo, s.sacks, s.tfl,
       s.passes_defended, s.def_tds, s.fg_made, s.fg_att, s.xp_made, s.xp_att
FROM nfl_player_stats s
JOIN games g ON g.id = s.game_id
JOIN players p ON p.id = s.player_id
LEFT JOIN game_matchups m ON m.game_id = s.game_id AND m.team_id = s.team_id
LEFT JOIN teams t ON t.id = s.team_id
LEFT JOIN teams o ON o.id = m.opponent_team_id;

CREATE OR REPLACE VIEW public.sq_nhl_game_log WITH (security_invoker = true) AS
SELECT 4::bigint AS league_id, s.player_id, p.name AS player_name, p.position,
       s.team_id, t.abbreviation AS team, m.opponent_team_id, o.abbreviation AS opponent,
       m.is_home, s.game_id, g.game_date, g.season, g.game_type,
       (g.game_type IN ('regular', 'other')) AS is_regular_season,
       s.position_type, s.goals, s.assists, s.points, s.shots_on_goal, s.shots_missed, s.blocks,
       s.hits, s.takeaways, s.giveaways, s.plus_minus, s.pim, s.faceoff_wins, s.faceoff_losses,
       round(s.toi_seconds / 60.0, 1) AS toi_minutes, s.pp_toi_seconds, s.sh_toi_seconds,
       s.goals_against, s.shots_against, s.saves, s.save_pct
FROM nhl_player_stats s
JOIN games g ON g.id = s.game_id
JOIN players p ON p.id = s.player_id
LEFT JOIN game_matchups m ON m.game_id = s.game_id AND m.team_id = s.team_id
LEFT JOIN teams t ON t.id = s.team_id
LEFT JOIN teams o ON o.id = m.opponent_team_id;

CREATE OR REPLACE VIEW public.sq_mlb_game_log WITH (security_invoker = true) AS
SELECT 2::bigint AS league_id, s.player_id, p.name AS player_name, p.position,
       s.team_id, t.abbreviation AS team, m.opponent_team_id, o.abbreviation AS opponent,
       m.is_home, s.game_id, g.game_date, g.season, g.game_type,
       (g.game_type = 'regular') AS is_regular_season,
       s.at_bats, s.hits, s.doubles, s.triples, s.home_runs, s.rbi, s.runs, s.walks, s.strikeouts,
       s.stolen_bases, s.total_bases, s.hit_by_pitch, s.plate_appearances, s.outs_pitched,
       s.earned_runs, s.strikeouts_pitched, s.walks_allowed, s.hits_allowed, s.home_runs_allowed,
       s.batters_faced
FROM mlb_player_stats s
JOIN games g ON g.id = s.game_id
JOIN players p ON p.id = s.player_id
LEFT JOIN game_matchups m ON m.game_id = s.game_id AND m.team_id = s.team_id
LEFT JOIN teams t ON t.id = s.team_id
LEFT JOIN teams o ON o.id = m.opponent_team_id;

-- ── Team results ────────────────────────────────────────────────────────────

CREATE OR REPLACE VIEW public.sq_team_results WITH (security_invoker = true) AS
SELECT g.league_id, g.season, g.id AS game_id, g.game_date, g.game_time,
       x.team_id, t.abbreviation AS team, x.opponent_team_id, o.abbreviation AS opponent,
       x.is_home, x.team_score, x.opp_score,
       CASE WHEN x.team_score IS NULL OR x.opp_score IS NULL THEN NULL
            WHEN x.team_score > x.opp_score THEN 'W'
            WHEN x.team_score < x.opp_score THEN 'L' ELSE 'T' END AS result,
       CASE WHEN g.league_id IN (3, 4) THEN g.game_type IN ('regular', 'other')
            ELSE g.game_type = 'regular' END AS is_regular_season
FROM games g
CROSS JOIN LATERAL (VALUES
  (g.home_team_id, g.away_team_id, true, g.home_score, g.away_score),
  (g.away_team_id, g.home_team_id, false, g.away_score, g.home_score)
) AS x(team_id, opponent_team_id, is_home, team_score, opp_score)
LEFT JOIN teams t ON t.id = x.team_id
LEFT JOIN teams o ON o.id = x.opponent_team_id;

-- ── Prop lines (Kalshi + ESPN) ──────────────────────────────────────────────

CREATE POLICY sportquery_reader_select ON public.espn_prop_lines
  FOR SELECT TO sportquery_reader USING (true);

CREATE OR REPLACE VIEW public.sq_prop_lines WITH (security_invoker = true) AS
SELECT d.league_id, d.game_date, NULL::bigint AS game_id, d.entity_id AS player_id,
       p.name AS player_name, d.stat, d.line::numeric AS line, 'kalshi'::text AS source,
       d.kalshi_price AS price, NULL::integer AS over_odds, d.created_at AS observed_at
FROM daily_lines d
JOIN players p ON p.id = d.entity_id
WHERE d.prop_type = 'player' AND NOT COALESCE(d.is_first_half, false)
UNION ALL
SELECT e.league_id, g.game_date, e.game_id, e.player_id, p.name, e.stat, e.line,
       'espn', NULL, e.over_odds, e.fetched_at
FROM espn_prop_lines e
JOIN games g ON g.id = e.game_id
JOIN players p ON p.id = e.player_id
WHERE COALESCE(e.is_main, true);

-- ── NBA opponent defense (latest snapshot) ──────────────────────────────────

CREATE OR REPLACE VIEW public.sq_nba_opp_defense WITH (security_invoker = true) AS
SELECT d.team_id, t.abbreviation AS team, d.position_group, d.snapshot_date,
       d.pts_allowed_pg, d.league_rank AS pts_rank, d.reb_allowed_pg, d.reb_rank,
       d.ast_allowed_pg, d.ast_rank, d.fg3m_allowed_pg, d.fg3m_rank
FROM opponent_position_defense d
JOIN teams t ON t.id = d.team_id
WHERE d.snapshot_date = (SELECT MAX(snapshot_date) FROM opponent_position_defense);

-- ── Player status (injuries) ────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.player_status (
  player_id   bigint NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
  league_id   int NOT NULL,
  team_id     bigint REFERENCES public.teams(id),
  status      text NOT NULL,
  detail      text,
  source      text NOT NULL,
  observed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (player_id, source)
);
CREATE INDEX IF NOT EXISTS player_status_team_idx ON public.player_status (team_id);
ALTER TABLE public.player_status ENABLE ROW LEVEL SECURITY;
CREATE POLICY sportquery_reader_select ON public.player_status
  FOR SELECT TO sportquery_reader USING (true);

CREATE OR REPLACE VIEW public.sq_player_status WITH (security_invoker = true) AS
SELECT s.player_id, p.name AS player_name, p.position, s.league_id, s.team_id,
       t.abbreviation AS team, s.status, s.detail, s.source, s.observed_at,
       round(extract(epoch FROM now() - s.observed_at) / 3600.0, 1) AS age_hours
FROM player_status s
JOIN players p ON p.id = s.player_id
LEFT JOIN teams t ON t.id = s.team_id;

GRANT SELECT ON public.sq_nba_game_log, public.sq_nfl_game_log, public.sq_nhl_game_log,
  public.sq_mlb_game_log, public.sq_team_results, public.sq_prop_lines,
  public.sq_nba_opp_defense, public.sq_player_status TO sportquery_reader;

-- ── Feedback, analysis, example memory (service role only) ──────────────────

ALTER TABLE public.sportquery_messages ADD COLUMN IF NOT EXISTS trace jsonb;

CREATE TABLE IF NOT EXISTS public.sportquery_feedback (
  message_id uuid PRIMARY KEY REFERENCES public.sportquery_messages(id) ON DELETE CASCADE,
  session_id uuid NOT NULL,
  rating     text NOT NULL CHECK (rating IN ('up', 'down')),
  reason     text,
  comment    text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.sportquery_feedback_analysis (
  message_id    uuid PRIMARY KEY REFERENCES public.sportquery_feedback(message_id) ON DELETE CASCADE,
  failure_stage text NOT NULL,
  root_cause    text NOT NULL,
  fix_class     text NOT NULL,
  model         text,
  analyzed_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.sportquery_examples (
  id                bigserial PRIMARY KEY,
  question          text NOT NULL,
  sql               text NOT NULL,
  league_id         int,
  intent            text,
  tags              text[] NOT NULL DEFAULT '{}',
  status            text NOT NULL DEFAULT 'candidate' CHECK (status IN ('active', 'candidate', 'rejected')),
  source            text,
  source_message_id uuid,
  created_at        timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.sportquery_feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sportquery_feedback_analysis ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sportquery_examples ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sportquery_feedback, public.sportquery_feedback_analysis,
  public.sportquery_examples FROM sportquery_reader, anon, authenticated;
REVOKE ALL ON SEQUENCE public.sportquery_examples_id_seq FROM sportquery_reader, anon, authenticated;

-- ── Seed example memory from the original few-shot examples ─────────────────

INSERT INTO public.sportquery_examples (question, sql, status, source) VALUES
($q$Which NBA teams had the best record last season?$q$, $s$WITH last AS (
  SELECT MAX(season) AS season FROM games
  WHERE league_id = 1 AND home_score IS NOT NULL AND game_type = 'regular'
), results AS (
  SELECT g.home_team_id AS team_id, (g.home_score > g.away_score)::int AS w,
         (g.home_score < g.away_score)::int AS l
  FROM games g, last WHERE g.league_id = 1 AND g.season = last.season
    AND g.game_type = 'regular' AND g.home_score IS NOT NULL
  UNION ALL
  SELECT g.away_team_id, (g.away_score > g.home_score)::int, (g.away_score < g.home_score)::int
  FROM games g, last WHERE g.league_id = 1 AND g.season = last.season
    AND g.game_type = 'regular' AND g.home_score IS NOT NULL
)
SELECT t.id AS team_id, t.name AS team_name, SUM(r.w) AS wins, SUM(r.l) AS losses,
       ROUND(SUM(r.w)::numeric / NULLIF(SUM(r.w) + SUM(r.l), 0), 3) AS win_pct
FROM results r JOIN teams t ON t.id = r.team_id
GROUP BY t.id, t.name
ORDER BY win_pct DESC
LIMIT 10$s$, 'active', 'seed'),
($q$Show me the top trending scorers over the last 10 games.$q$, $s$SELECT p.id, p.name, p.team, p.position, t.trend_val AS z_score, t.rolling_avg
FROM nba_trends t
JOIN players p ON t.player_id = p.id
WHERE t.stat = 0 AND t.window_size = 10
ORDER BY t.trend_val DESC
LIMIT 20$s$, 'active', 'seed'),
($q$LeBron's last 10 games without Austin Reaves.$q$, $s$SELECT s.game_date, g.ext_id, s.points, s.rebounds, s.assists,
       s.three_points_made, s.minutes_played
FROM nba_player_stats s
JOIN players p ON s.player_id = p.id
JOIN games g ON s.game_id = g.id
WHERE p.name ILIKE '%lebron%james%'
  AND NOT EXISTS (
    SELECT 1 FROM nba_player_stats s2
    JOIN players p2 ON s2.player_id = p2.id
    WHERE s2.game_id = s.game_id
      AND p2.name ILIKE '%austin%reaves%'
      AND s2.minutes_played > 0
  )
ORDER BY s.game_date DESC
LIMIT 10$s$, 'active', 'seed'),
($q$Show today's picks with the biggest edges.$q$, $s$SELECT p.id AS player_id, p.name, p.team, p.position,
       pr.stat, pr.recommended_line, pr.confidence_score,
       pr.implied_prob, pr.edge, pr.pick_type, pr.hit_rate
FROM pick_results pr
JOIN players p ON pr.entity_id = p.id
WHERE pr.league_id = 1
  AND pr.game_date = CURRENT_DATE
  AND pr.prop_type = 'player'
ORDER BY pr.edge DESC
LIMIT 20$s$, 'active', 'seed'),
($q$Which players put up the most rebounds against Boston?$q$, $s$SELECT p.id AS player_id, p.name, p.team,
       AVG(s.rebounds) AS avg_rebounds, COUNT(*) AS games
FROM nba_player_stats s
JOIN players p ON s.player_id = p.id
JOIN game_matchups gm ON gm.game_id = s.game_id AND gm.team_id = s.team_id
JOIN teams opp ON opp.id = gm.opponent_team_id
WHERE opp.league_id = 1
  AND (opp.abbreviation = 'BOS' OR opp.name ILIKE '%celtics%')
GROUP BY p.id, p.name, p.team
HAVING COUNT(*) >= 2
ORDER BY avg_rebounds DESC
LIMIT 20$s$, 'active', 'seed'),
($q$How many times have the Brewers gone on more than a 2-game losing streak this season?$q$, $s$WITH team_games AS (
  SELECT g.game_date,
         CASE WHEN (g.home_team_id = tm.id AND g.home_score < g.away_score)
                OR (g.away_team_id = tm.id AND g.away_score < g.home_score)
              THEN 1 ELSE 0 END AS is_loss
  FROM games g
  JOIN teams tm ON tm.id IN (g.home_team_id, g.away_team_id)
  WHERE g.league_id = 2 AND tm.abbreviation = 'MIL'
    AND g.home_score IS NOT NULL AND g.away_score IS NOT NULL
    AND g.season = (SELECT MAX(season) FROM games WHERE league_id = 2)
), grouped AS (
  SELECT is_loss,
         ROW_NUMBER() OVER (ORDER BY game_date) - ROW_NUMBER() OVER (PARTITION BY is_loss ORDER BY game_date) AS grp
  FROM team_games
)
SELECT COUNT(*) AS losing_streaks_over_2
FROM (SELECT 1 FROM grouped WHERE is_loss = 1 GROUP BY grp HAVING COUNT(*) > 2) s$s$, 'active', 'seed'),
($q$Players with 2+ days rest tonight.$q$, $s$SELECT DISTINCT p.id, p.name, p.team, p.position, pgc.days_rest
FROM player_game_conditions pgc
JOIN players p ON pgc.player_id = p.id
WHERE pgc.game_date = CURRENT_DATE
  AND pgc.days_rest >= 2
ORDER BY pgc.days_rest DESC, p.name
LIMIT 40$s$, 'active', 'seed'),
($q$Now just show me the ones with a Kalshi line available.$q$, $s$SELECT DISTINCT p.id, p.name, p.team, p.position, pgc.days_rest,
       dl.stat, dl.line, dl.kalshi_price
FROM player_game_conditions pgc
JOIN players p ON pgc.player_id = p.id
JOIN daily_lines dl ON dl.entity_id = p.id
  AND dl.league_id = 1
  AND dl.prop_type = 'player'
  AND dl.game_date = CURRENT_DATE
WHERE pgc.game_date = CURRENT_DATE
  AND pgc.days_rest >= 2
  AND dl.kalshi_price IS NOT NULL
ORDER BY pgc.days_rest DESC, p.name
LIMIT 40$s$, 'active', 'seed'),
($q$Find guards in today's slate against a bottom-10 defense who are trending up on points over the last 10 games.$q$, $s$SELECT DISTINCT p.id, p.name, p.team, p.position,
       t.trend_val AS z_score, t.rolling_avg, opd.league_rank AS opp_def_rank
FROM players p
JOIN nba_trends t ON t.player_id = p.id
JOIN player_game_conditions pgc ON pgc.player_id = p.id
JOIN opponent_position_defense opd ON opd.team_id = pgc.opponent_team_id
  AND opd.position_group = 'G'
WHERE (p.position ILIKE '%G%' OR p.position IN ('PG','SG','G'))
  AND t.stat = 0 AND t.window_size = 10
  AND t.trend_val > 0.5
  AND pgc.game_date = CURRENT_DATE
  AND opd.league_rank >= 21
ORDER BY t.trend_val DESC
LIMIT 20$s$, 'active', 'seed'),
($q$What's Ohtani's home run trend over the last 10 games?$q$, $s$SELECT p.id AS player_id, p.name, p.team, t.trend_val AS z_score, t.rolling_avg, t.season_avg
FROM mlb_trends t
JOIN players p ON t.player_id = p.id
WHERE p.name ILIKE '%ohtani%'
  AND t.stat = 4 AND t.window_size = 10$s$, 'active', 'seed'),
($q$Which wide receivers are trending up on receiving yards over the last 5 games?$q$, $s$SELECT p.id AS player_id, p.name, p.team, t.trend_val AS z_score, t.rolling_avg
FROM nfl_trends t
JOIN players p ON t.player_id = p.id
WHERE p.league_id = 3 AND p.position = 'WR'
  AND t.stat = 4 AND t.window_size = 5
ORDER BY t.trend_val DESC
LIMIT 20$s$, 'active', 'seed');
