import type { FactorBundle } from '@/services/sportqueryApi'
import type { LeagueSlug } from '@/config/leagues'
import { Link } from 'react-router-dom'
import { gamePath } from '@/lib/paths'
import { ClearStrip } from '@/ember/components/PropVisuals'

/**
 * The evidence behind a prop answer, drawn from the same numbers the answer
 * quotes. One loud element — the last ten games against the line — and the
 * rest as quiet rows: matchup, rest, role, availability, freshness.
 */

type Rate = { label: string; games: number; hits: number | null; pct: number | null; avg: number | null }
type Status = { name: string; status: string; detail?: string | null; observedAt?: string; withoutGames?: number; withoutAvg?: number | null; position?: string | null }
type Recent = { date: string; opp: string | null; home: boolean | null; value: number }

/** Opens the player view on this stat at this over/under threshold. */
export type OpenPlayer = (p: { id: number; name: string; league: LeagueSlug; stat?: string; line?: number }) => void

// SportQuery stat keys → player-view stat keys (config/playerStats.ts).
const VIEW_STAT: Record<string, string> = {
  pts: 'points', reb: 'rebounds', ast: 'assists', fg3m: 'threes', pra: 'pra', pr: 'pr', pa: 'pa', ra: 'ra',
  payds: 'passingYards', patd: 'passingTds', ruyds: 'rushingYards', recyds: 'receivingYards', rec: 'receptions',
}

function PlayerName({ id, name, className, onOpen }: { id?: number; name: string; className: string; onOpen?: () => void }) {
  if (!onOpen || !id) return <span className={className}>{name}</span>
  return (
    <button type="button" onClick={onOpen} className={`${className} text-left cursor-pointer hover:text-[#FF6B3D] hover:underline underline-offset-2`}>
      {name} <span className="font-martian not-italic text-[11px] text-[#A8A09C]">→</span>
    </button>
  )
}

/* eslint-disable @typescript-eslint/no-explicit-any */

const STALE_LABEL: Record<string, string> = {
  line: 'Line',
  odds: 'Odds',
  oppDefense: 'Defense ranks',
  status: 'Injury report',
}

const fmtDay = (iso: string, opts: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }) =>
  new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-US', { ...opts, timeZone: 'UTC' })

const pctText = (p: number | null) => (p === null ? '' : `${Math.round(p * 100)}%`)

function statusTone(status: string): string {
  return /out|injured reserve|suspen/i.test(status) ? '#FF6B5C' : '#FFB020'
}

/** Last N games as bars against the line, side-aware (over: above it counts). */
function LineStrip({ games, line, side }: { games: Recent[]; line: number; side: 'over' | 'under' }) {
  const max = Math.max(line * 1.5, ...games.map((g) => g.value), 1)
  const hit = (v: number) => (side === 'over' ? v > line : v < line)
  const hits = games.filter((g) => hit(g.value)).length
  const verb = side === 'over' ? 'Cleared' : 'Stayed under'
  return (
    <div>
      <div
        role="img"
        aria-label={`${verb} ${line} in ${hits} of the last ${games.length} games`}
        className="relative h-[72px] flex items-end gap-[4px]"
      >
        {games.map((g, i) => (
          <div
            key={i}
            title={`${fmtDay(g.date)} ${g.home === false ? '@' : 'vs'} ${g.opp ?? ''}: ${g.value}`}
            className="flex-1 rounded-t-[3px]"
            // Same over/under colors as the player view's game-log bars.
            style={{ height: `${Math.max(5, (g.value / max) * 100)}%`, background: hit(g.value) ? '#3FBF7F' : 'rgba(255,107,92,0.45)' }}
          />
        ))}
        <div
          className="absolute left-0 right-0 border-t border-dashed border-[#EFEBE9]/70 pointer-events-none"
          style={{ bottom: `${(line / max) * 100}%` }}
        />
      </div>
      <div className="flex justify-between mt-[6px] font-martian text-[10px] text-[#8A827E] tabular-nums">
        <span>{games[0] ? fmtDay(games[0].date) : ''}</span>
        <span>
          {hits} of last {games.length} {side} {line}
        </span>
        <span>{games.length ? fmtDay(games[games.length - 1]!.date) : ''}</span>
      </div>
    </div>
  )
}

function RateCell({ r }: { r: Rate }) {
  const strong = r.pct !== null && r.pct >= 0.6
  return (
    <div className="min-w-0">
      <div className="font-martian text-[10px] text-[#A8A09C]">{r.label === 'Season' ? 'Season' : `Last ${r.label.slice(1)}`}</div>
      <div className={`font-chakra italic font-bold text-[22px] leading-tight tabular-nums ${strong ? 'text-[#FF6B3D]' : 'text-[#EFEBE9]'}`}>
        {r.hits !== null ? `${r.hits}/${r.games}` : r.avg ?? '—'}
      </div>
      <div className="font-martian text-[11px] text-[#A8A09C] tabular-nums">
        {r.hits !== null ? <>{pctText(r.pct)} <span className="text-[#8A827E]">avg {r.avg ?? '—'}</span></> : `avg over ${r.games}`}
      </div>
    </div>
  )
}

function Row({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="font-schibsted text-[12px] text-[#A8A09C] py-[5px]">{term}</dt>
      <dd className="font-martian text-[12px] text-[#D8D2CE] py-[5px] tabular-nums">{children}</dd>
    </>
  )
}

const ofGames = (r: { hits: number | null; games: number; avg: number | null }) =>
  r.hits !== null ? (
    <>
      <span>{`${r.hits} of ${r.games}`}</span>
      {r.avg !== null && <span className="text-[#8A827E]">, avg {r.avg}</span>}
    </>
  ) : (
    <span>{`avg ${r.avg ?? '—'} in ${r.games} games`}</span>
  )

function PropCard({ bundle, onOpenPlayer }: { bundle: FactorBundle; onOpenPlayer?: OpenPlayer }) {
  const d = bundle.data as any
  const name: string = d.player?.name ?? bundle.title
  const league: LeagueSlug = bundle.kind === 'nfl_prop' ? 'nfl' : 'nba'
  const open = onOpenPlayer && d.player?.id
    ? () => onOpenPlayer({ id: d.player.id, name, league, stat: VIEW_STAT[d.stat?.key], line: d.line?.value ?? undefined })
    : undefined
  if (d.empty) {
    return (
      <div className="bg-[#1B1715] border border-[#2C2624] rounded-lg px-4 py-3">
        <PlayerName id={d.player?.id} name={name} onOpen={open} className="font-chakra italic font-bold text-[17px] text-[#EFEBE9]" />
        <p className="font-schibsted text-[13px] text-[#C9C2BE] mt-1">{d.reason}</p>
      </div>
    )
  }

  const line: number | null = d.line?.value ?? null
  const side: 'over' | 'under' = d.stat?.side ?? 'over'
  const rates: Rate[] = d.hitRates ?? []
  const recent: Recent[] = d.recent ?? []
  const g = d.game
  const where = g ? `${d.player?.team ?? ''} ${g.isHome ? 'vs' : '@'} ${d.opponent?.abbr ?? ''}` : null
  const when = g ? (g.isNextGame ? `Next game ${fmtDay(g.date, { weekday: 'short', month: 'short', day: 'numeric' })}` : 'Tonight') : null
  const av = d.availability ?? {}
  const teammates: Status[] = av.teammatesOut ?? []
  const opponents: Status[] = av.opponentsOut ?? []

  return (
    <section aria-label={`${name} prop research`} className="bg-[#1B1715] border border-[#2C2624] rounded-lg px-4 pt-[14px] pb-3 max-w-[620px]">
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <PlayerName id={d.player?.id} name={name} onOpen={open} className="block font-chakra italic font-bold text-[18px] leading-tight text-[#EFEBE9] truncate" />
          {(where || when) && (
            <div className="font-martian text-[11px] text-[#A8A09C] mt-[3px]">
              {[where, when].filter(Boolean).join(' // ')}
            </div>
          )}
        </div>
        <div className="shrink-0 rounded-md border border-[rgba(255,107,61,0.45)] bg-[rgba(255,107,61,0.07)] px-[10px] py-[5px] text-right">
          <div className="font-chakra italic font-bold text-[17px] leading-none text-[#FF6B3D] whitespace-nowrap">
            {line ?? '—'} <span className="text-[12px]">{d.stat?.label}</span>
          </div>
          <div className="font-martian text-[10px] text-[#A8A09C] mt-[3px]">
            {line === null ? 'no line found' : `${side}${d.line?.source && d.line.source !== 'user' ? `, ${d.line.source === 'kalshi' ? 'Kalshi' : 'ESPN'}` : ''}`}
          </div>
        </div>
      </header>

      {line !== null && recent.length > 0 && (
        <div className="mt-4">
          <LineStrip games={recent} line={line} side={side} />
        </div>
      )}

      {rates.length > 0 && (
        <div className="grid grid-cols-2 min-[480px]:grid-cols-4 gap-x-4 gap-y-3 mt-4">
          {rates.map((r) => (
            <RateCell key={r.label} r={r} />
          ))}
        </div>
      )}

      <dl className="grid grid-cols-[minmax(0,9.5rem)_1fr] gap-x-4 mt-4 pt-3 border-t border-[#27221F]">
        {d.vsOpponent && <Row term={`vs ${d.vsOpponent.opponent}`}>{d.vsOpponent.games ? ofGames(d.vsOpponent) : 'no games in 3 seasons'}</Row>}
        {d.homeAway && <Row term={d.homeAway.side === 'home' ? 'At home this season' : 'On the road this season'}>{ofGames(d.homeAway)}</Row>}
        {d.rest && (
          <Row term="Rest">
            {d.rest.backToBack ? 'Back-to-back' : `${d.rest.days} days`}
            {d.rest.gamesOnSameRest ? (
              <span className="text-[#8A827E]">
                {d.rest.hitsOnSameRest !== null && d.rest.hitsOnSameRest !== undefined
                  ? `, ${d.rest.hitsOnSameRest} of ${d.rest.gamesOnSameRest} on that rest`
                  : `, avg ${d.rest.avgOnSameRest} on that rest`}
              </span>
            ) : null}
          </Row>
        )}
        {d.minutes?.seasonAvg != null && (
          <Row term="Minutes">
            {d.minutes.l5Avg} last 5<span className="text-[#8A827E]">, {d.minutes.seasonAvg} season</span>
          </Row>
        )}
        {d.usage && (d.usage.seasonTargets ?? d.usage.seasonCarries ?? d.usage.seasonAttempts) != null && (
          <Row term="Usage, last 3 / season">
            {[
              d.usage.seasonTargets != null && `${d.usage.l3Targets} / ${d.usage.seasonTargets} targets`,
              d.usage.seasonCarries != null && `${d.usage.l3Carries} / ${d.usage.seasonCarries} carries`,
              d.usage.seasonAttempts != null && `${d.usage.l3Attempts} / ${d.usage.seasonAttempts} attempts`,
            ]
              .filter(Boolean)
              .join(', ')}
          </Row>
        )}
        {d.oppDefense?.rank != null && (
          <Row term={`${d.opponent?.abbr ?? 'Opponent'} vs ${d.oppDefense.positionGroup}`}>
            #{d.oppDefense.rank} of {d.oppDefense.of}
            <span className="text-[#8A827E]">, {d.oppDefense.allowedPerGame} allowed per game</span>
          </Row>
        )}
        {d.odds && (d.odds.spread != null || d.odds.total != null) && (
          <Row term="Spread / total">
            {d.odds.spread != null ? (d.odds.spread > 0 ? `+${d.odds.spread}` : d.odds.spread) : '—'} / {d.odds.total ?? '—'}
          </Row>
        )}
      </dl>

      {(teammates.length > 0 || opponents.length > 0 || av.player) && (
        <div className="mt-3 pt-3 border-t border-[#27221F]">
          <div className="font-schibsted text-[12px] text-[#A8A09C] mb-[6px]">Availability</div>
          <ul className="flex flex-col gap-[5px]">
            {[...(av.player ? [{ ...av.player, self: true }] : []), ...teammates, ...opponents.map((o) => ({ ...o, opp: true }))].map((s: any, i: number) => (
              <li key={i} className="flex flex-wrap items-baseline gap-x-2 font-schibsted text-[13px]">
                <span className="text-[#EFEBE9]">{s.name}</span>
                {s.opp && <span className="font-martian text-[10px] text-[#8A827E]">{d.opponent?.abbr}</span>}
                <span className="font-martian text-[11px]" style={{ color: statusTone(s.status) }}>
                  {s.status}
                </span>
                {s.withoutGames ? (
                  <span className="font-martian text-[11px] text-[#A8A09C]">
                    {d.player?.name?.split(' ').slice(-1)[0]}: avg {s.withoutAvg} in {s.withoutGames} games without him
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      )}

      {bundle.stale.length > 0 && (
        <p className="mt-3 font-martian text-[11px] text-[#FFB020]">
          {bundle.stale
            .map((k) => `${STALE_LABEL[k] ?? k} last updated ${bundle.asOf[k] ? fmtDay(bundle.asOf[k]!) : 'a while ago'}.`)
            .join(' ')}{' '}
          It may have moved.
        </p>
      )}
    </section>
  )
}

const STAT_LABEL: Record<string, string> = {
  pts: 'PTS', reb: 'REB', ast: 'AST', fg3m: '3PM', payds: 'PASS YDS', patd: 'PASS TD', ruyds: 'RUSH YDS', recyds: 'REC YDS', rec: 'REC',
}

function StreakList({ bundle, onOpenPlayer }: { bundle: FactorBundle; onOpenPlayer?: OpenPlayer }) {
  const d = bundle.data as any
  const league: LeagueSlug = d.league === 'nfl' ? 'nfl' : 'nba'
  const rows: any[] = d.rows ?? []
  return (
    <section aria-label={bundle.title} className="bg-[#1B1715] border border-[#2C2624] rounded-lg px-4 py-3 max-w-[620px]">
      <div className="font-chakra italic font-bold text-[17px] text-[#EFEBE9]">
        Active streaks{d.slate ? <span className="font-martian not-italic font-normal text-[11px] text-[#A8A09C] ml-2">slate {fmtDay(d.slate)}</span> : null}
      </div>
      {d.empty ? (
        <p className="font-schibsted text-[13px] text-[#C9C2BE] mt-1">{d.reason}</p>
      ) : (
        <ul className="mt-2 divide-y divide-[#27221F]">
          {rows.map((r) => (
            <li key={`${r.player_id}-${r.stat}`} className="flex items-center justify-between gap-3 py-[9px]">
              <div className="min-w-0">
                <PlayerName
                  id={r.player_id}
                  name={r.name}
                  // A streak rung "N+" is over N-0.5 in the player view.
                  onOpen={onOpenPlayer && (() => onOpenPlayer({ id: r.player_id, name: r.name, league, stat: VIEW_STAT[r.stat], line: r.rung - 0.5 }))}
                  className="block font-schibsted text-[14px] text-[#EFEBE9] truncate"
                />
                <div className="font-martian text-[11px] text-[#A8A09C]">
                  {r.team}
                  {r.opponent ? ` vs ${r.opponent}` : ''} // {r.depth} straight with {r.rung}+ {STAT_LABEL[r.stat] ?? r.stat}
                </div>
              </div>
              {Array.isArray(r.last10) && r.last10.length > 0 && (
                <div className="shrink-0 hidden min-[420px]:block">
                  <ClearStrip values={r.last10} rung={r.rung} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

const rec = (r: { w: number; l: number; t?: number } | null) => (r ? `${r.w}-${r.l}${r.t ? `-${r.t}` : ''}` : '—')
const wl = (f: { wins: number; losses: number; games: number } | undefined) => (f?.games ? `${f.wins}-${f.losses}` : '—')
const signed = (n: number | null | undefined) => (n == null ? '—' : n > 0 ? `+${n}` : `${n}`)

/** Both sides of a team's game: records, form, venue split, market, tale of the tape, who's out. */
function GameCard({ bundle }: { bundle: FactorBundle }) {
  const d = bundle.data as any
  if (d.empty) {
    return <p className="font-schibsted text-[13px] text-[#C9C2BE]">{d.reason}</p>
  }
  const { away, home, odds } = d
  const when = d.game.isNextGame ? fmtDay(d.game.date, { weekday: 'short', month: 'short', day: 'numeric' }) : 'Tonight'
  const tape: any[] = [...(d.offense ?? []), ...(d.defense ?? [])]
  // Lower rank is the better side of every tape row (rank 1 = most for offense, fewest allowed for defense).
  const edge = (a: number, h: number, side: 'a' | 'h') => ((side === 'a' ? a < h : h < a) ? 'text-[#3FBF7F]' : 'text-[#D8D2CE]')
  const rows: [string, string, string][] = [
    ['Record', rec(away.record), rec(home.record)],
    ['Last 10', wl(away.last10), wl(home.last10)],
    ['Road / home', wl(away.onRoad), wl(home.atHome)],
    ...(d.headToHead?.games ? [['Head-to-head', String(d.headToHead.awayWins), String(d.headToHead.homeWins)] as [string, string, string]] : []),
    ...(odds ? [['Moneyline', signed(odds.awayMl), signed(odds.homeMl)] as [string, string, string]] : []),
    ...(odds?.spreadHome != null ? [['Spread', signed(-odds.spreadHome), signed(odds.spreadHome)] as [string, string, string]] : []),
  ]
  const out = (s: any) => (s.injuries ?? []).filter((i: any) => /out/i.test(i.status)).map((i: any) => i.name)
  return (
    <section aria-label={`${bundle.title} preview`} className="bg-[#1B1715] border border-[#2C2624] rounded-lg px-4 pt-[14px] pb-3 max-w-[620px]">
      <header className="flex items-start justify-between gap-3">
        <div>
          <div className="font-chakra italic font-bold text-[18px] leading-tight text-[#EFEBE9]">{away.team} @ {home.team}</div>
          <div className="font-martian text-[11px] text-[#A8A09C] mt-[3px]">{when}{odds?.total != null ? ` // total ${odds.total}` : ''}</div>
        </div>
        <Link
          to={gamePath(d.league, d.game.id)}
          className="shrink-0 font-martian text-[11px] text-[#C9C2BE] hover:text-[#EFEBE9] border border-[#2C2624] hover:border-[#665F5D] rounded-md px-[10px] py-[5px]"
        >
          GAME VIEW →
        </Link>
      </header>
      <table className="w-full mt-3 font-martian text-[12px] tabular-nums">
        <thead>
          <tr className="text-[#A8A09C] text-[10px]">
            <th className="text-left font-normal py-1" />
            <th className="text-right font-normal py-1 w-[30%]">{away.team}</th>
            <th className="text-right font-normal py-1 w-[30%]">{home.team}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, a, h]) => (
            <tr key={label} className="border-t border-[#27221F]">
              <td className="font-schibsted text-[#A8A09C] py-[5px]">{label}</td>
              <td className="text-right text-[#D8D2CE]">{a}</td>
              <td className="text-right text-[#D8D2CE]">{h}</td>
            </tr>
          ))}
          {tape.map((t) => (
            <tr key={t.stat} className="border-t border-[#27221F]">
              <td className="font-schibsted text-[#A8A09C] py-[5px]">{t.stat}</td>
              <td className={`text-right ${edge(t.away.rank, t.home.rank, 'a')}`}>{t.away.value} <span className="text-[#8A827E]">#{t.away.rank}</span></td>
              <td className={`text-right ${edge(t.away.rank, t.home.rank, 'h')}`}>{t.home.value} <span className="text-[#8A827E]">#{t.home.rank}</span></td>
            </tr>
          ))}
        </tbody>
      </table>
      {(out(away).length > 0 || out(home).length > 0) && (
        <p className="mt-3 pt-3 border-t border-[#27221F] font-schibsted text-[12px] text-[#A8A09C]">
          <span className="text-[#FF6B5C] font-martian text-[11px]">OUT</span>{' '}
          {[...out(away).map((n: string) => `${n} (${away.team})`), ...out(home).map((n: string) => `${n} (${home.team})`)].join(', ')}
        </p>
      )}
    </section>
  )
}

export default function FactorCard({ bundle, onOpenPlayer }: { bundle: FactorBundle; onOpenPlayer?: OpenPlayer }) {
  if (bundle.kind === 'game_preview') return <GameCard bundle={bundle} />
  return bundle.kind === 'streaks' ? <StreakList bundle={bundle} onOpenPlayer={onOpenPlayer} /> : <PropCard bundle={bundle} onOpenPlayer={onOpenPlayer} />
}
