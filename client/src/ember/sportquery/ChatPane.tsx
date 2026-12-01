import RichText from './RichText'
import { useEffect, useRef } from 'react'
import AskBar from '@/ember/components/AskBar'
import QueryChips from '@/ember/components/QueryChips'
import InfoPopover from './InfoPopover'
import ResultCards from './ResultCards'
import FactorCard from './FactorCard'
import FeedbackControl from './FeedbackControl'
import ContextStrip from './ContextStrip'
import StatusLine from './StatusLine'
import { applyCandidate } from './disambiguation'
import { dailyChips } from './suggestions'
import type { Selection } from './selection'
import type { AssistantTurn, Turn } from './useSportQuery'

interface ChatPaneProps {
  turns: Turn[]
  busy: boolean
  selection: Selection | null
  onAsk: (q: string) => void
  onSelect: (sel: Selection) => void
}

function AiLabel({ meta }: { meta?: string }) {
  return (
    <div className="flex items-center gap-2">
      <span className="font-martian font-bold text-[12px] text-[#FF6B3D]">&gt;_</span>
      <span className="font-chakra italic font-bold text-[13px] tracking-[1.5px] text-[#A8A09C]">
        SPORTQUERY
      </span>
      {meta && (
        <span className="font-martian text-[11px] text-[#8A827E] tracking-[0.5px]">{meta}</span>
      )}
    </div>
  )
}

function Notice({ tone, children }: { tone: 'warn' | 'error'; children: string }) {
  const color = tone === 'error' ? '#FF6B5C' : '#FFB020'
  return (
    <div
      className="font-martian text-[12px] tracking-[0.5px] border rounded-md px-[12px] py-[8px]"
      style={{ color, borderColor: `${color}55`, background: `${color}12` }}
    >
      {children}
    </div>
  )
}

const SHAPE_LABEL: Partial<Record<string, string>> = {
  prop_research: 'PROP RESEARCH',
  streaks: 'STREAKS',
  player_trends: 'TRENDS',
  player_games: 'GAME LOG',
  picks: 'PICKS',
  lines: 'LINES',
}

function AssistantBlock({
  turn,
  selection,
  onSelect,
  onAsk,
}: {
  turn: AssistantTurn
  selection: Selection | null
  onSelect: (s: Selection) => void
  onAsk: (q: string) => void
}) {
  const label = SHAPE_LABEL[turn.shape]
  const meta =
    turn.rows.length > 0
      ? `${label ?? 'RESULTS'} · ${turn.rows.length} ROW${turn.rows.length === 1 ? '' : 'S'}`
      : label

  return (
    <div className="flex flex-col gap-3 animate-rise">
      <AiLabel meta={turn.pending ? undefined : meta} />

      <ContextStrip context={turn.context} />

      {turn.pending && turn.status && !turn.text && <StatusLine label={turn.status} />}

      {turn.text && (
        <div className="font-schibsted text-[15px] leading-[1.6] text-[#D8D2CE] max-w-[620px] [text-wrap:pretty]">
          <RichText text={turn.text} />
        </div>
      )}

      {turn.factors.map((b, i) => (
        <FactorCard
          key={i}
          bundle={b}
          onOpenPlayer={(p) =>
            onSelect({
              kind: 'player',
              playerId: p.id,
              league: p.league,
              name: p.name,
              query: turn.query,
              turnId: turn.id,
              filters: { ...(p.stat ? { stat: p.stat } : {}), ...(p.line !== undefined ? { line: p.line, lineTouched: true } : {}) },
            })
          }
        />
      ))}

      {turn.notice && <Notice tone="warn">{turn.notice}</Notice>}
      {turn.queryError && <Notice tone="error">{turn.queryError}</Notice>}

      {turn.disambiguation && (
        <div className="flex flex-col gap-2">
          <QueryChips
            chips={turn.disambiguation.candidates}
            onSelect={(c) => onAsk(applyCandidate(turn.query, c))}
            variant="dark"
          />
        </div>
      )}

      <ResultCards
        rows={turn.rows}
        shape={turn.shape}
        query={turn.query}
        turnId={turn.id}
        selection={selection}
        onSelect={onSelect}
      />

      {!turn.pending && turn.followUps.length > 0 && (
        <div className="pt-1">
          <QueryChips chips={turn.followUps.slice(0, 3)} onSelect={onAsk} variant="dark" />
        </div>
      )}

      {!turn.pending && turn.text && <FeedbackControl messageId={turn.messageId} />}
    </div>
  )
}

export default function ChatPane({ turns, busy, selection, onAsk, onSelect }: ChatPaneProps) {
  const chatRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = chatRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [turns, busy])

  const innerMax = selection ? '100%' : '720px'

  return (
    <div
      className="flex flex-col min-h-0 min-w-0 shrink-0 max-w-full border-r border-[#221E1B]"
      style={{
        width: selection ? 'min(480px, 42%)' : '100%',
        transition: 'width 0.35s cubic-bezier(0.2, 0.7, 0.3, 1)',
      }}
    >
      <div ref={chatRef} className="flex-1 overflow-y-auto px-[28px] pt-[26px] pb-3">
        <div className="mx-auto flex flex-col gap-6" style={{ maxWidth: innerMax }}>
          <div className="pt-1 pb-[2px]">
            <div className="font-chakra italic font-bold text-[26px] tracking-[-0.5px] text-[#EFEBE9]">
              SPORT<span className="text-[#FF6B3D]">QUERY</span>
            </div>
            <div className="font-martian text-[12px] text-[#A8A09C] tracking-[0.5px] mt-[5px]">
              NATURAL-LANGUAGE STATS · NBA · MLB · NFL · NHL
            </div>
            <div className="mt-[12px]">
              <InfoPopover onAsk={onAsk} />
            </div>
          </div>

          {turns.length === 0 && (
            <div className="font-schibsted text-[13px] text-[#C9C2BE] leading-[1.6] max-w-[560px]">
              Ask about any player, team, game or prop in the NBA, MLB, NFL and NHL. SportQuery works
              out who and what you mean, pulls the data, and shows the numbers behind every answer.
              See <span className="text-[#EFEBE9]">What can I ask?</span> for everything it covers.
            </div>
          )}

          {turns.map((turn) =>
            turn.role === 'user' ? (
              <div key={turn.id} className="flex flex-col animate-rise">
                <div className="self-end max-w-[78%] bg-[#EFE9E0] text-[#14100F] rounded-[10px_10px_2px_10px] px-4 py-[10px] font-schibsted font-medium text-[14px] leading-[1.5]">
                  {turn.text}
                </div>
              </div>
            ) : (
              <AssistantBlock
                key={turn.id}
                turn={turn}
                selection={selection}
                onSelect={onSelect}
                onAsk={onAsk}
              />
            )
          )}

          <div className="h-[6px] shrink-0" />
        </div>
      </div>

      <div className="border-t border-[#221E1B] px-[28px] pt-[14px] pb-[18px] shrink-0">
        <div className="mx-auto" style={{ maxWidth: innerMax }}>
          {turns.length === 0 && (
            <div className="mb-3">
              <QueryChips chips={dailyChips()} onSelect={onAsk} variant="dark" />
            </div>
          )}
          <AskBar
            placeholder={
              busy ? 'thinking…' : 'ask across the league — players, teams, matchups…'
            }
            onSubmit={onAsk}
          />
        </div>
      </div>
    </div>
  )
}
