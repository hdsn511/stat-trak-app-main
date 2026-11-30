import { useState } from 'react'
import { sendFeedback, type FeedbackReason } from '@/services/sportqueryApi'

/**
 * Was this answer right? A thumbs-up is one click. "Not right" asks what was
 * wrong (optional) — that note goes with the answer's trace to the review job,
 * so it is worth more than the vote itself.
 */

const REASONS: { id: FeedbackReason; label: string }[] = [
  { id: 'wrong_entity', label: 'Wrong player or team' },
  { id: 'wrong_number', label: 'Wrong number' },
  { id: 'missing_info', label: 'Missing something' },
  { id: 'misunderstood', label: 'Misread my question' },
  { id: 'too_slow', label: 'Too slow' },
  { id: 'other', label: 'Something else' },
]

type State = 'idle' | 'asking' | 'sending' | 'sent' | 'failed'

const quiet =
  'font-martian text-[11px] tracking-[0.3px] text-[#8A827E] hover:text-[#EFEBE9] disabled:opacity-40 disabled:hover:text-[#8A827E] cursor-pointer disabled:cursor-default transition-colors focus-visible:outline focus-visible:outline-1 focus-visible:outline-[#FF6B3D] rounded-sm'

export default function FeedbackControl({
  messageId,
  initial = null,
  send = sendFeedback,
}: {
  messageId: string | null
  initial?: 'up' | 'down' | null
  send?: typeof sendFeedback
}) {
  const [rating, setRating] = useState<'up' | 'down' | null>(initial)
  const [state, setState] = useState<State>(initial ? 'sent' : 'idle')
  const [reason, setReason] = useState<FeedbackReason | undefined>()
  const [comment, setComment] = useState('')

  const submit = async (r: 'up' | 'down', why?: FeedbackReason, note?: string) => {
    if (!messageId) return
    setRating(r)
    setState('sending')
    try {
      await send(messageId, r, why, note)
      setState('sent')
    } catch {
      setState('failed')
    }
  }

  if (state === 'sent') {
    return (
      <div className="font-martian text-[11px] text-[#8A827E]">
        {rating === 'up' ? 'Thanks. Marked helpful.' : 'Thanks. This answer goes to review.'}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-4">
        <button type="button" className={quiet} disabled={!messageId || state === 'sending'} onClick={() => void submit('up')}>
          Helpful
        </button>
        <button
          type="button"
          className={`${quiet} ${state === 'asking' ? 'text-[#EFEBE9]' : ''}`}
          disabled={!messageId || state === 'sending'}
          aria-expanded={state === 'asking'}
          onClick={() => setState(state === 'asking' ? 'idle' : 'asking')}
        >
          Not right
        </button>
        {state === 'failed' && <span className="font-martian text-[11px] text-[#FF6B5C]">Couldn't save that. Try again.</span>}
      </div>

      {state === 'asking' && (
        <form
          className="flex flex-col gap-2 max-w-[520px] animate-fade-up"
          onSubmit={(e) => {
            e.preventDefault()
            void submit('down', reason, comment.trim() || undefined)
          }}
        >
          <div className="flex flex-wrap gap-[6px]" role="group" aria-label="What was wrong">
            {REASONS.map((r) => (
              <button
                key={r.id}
                type="button"
                aria-pressed={reason === r.id}
                onClick={() => setReason(reason === r.id ? undefined : r.id)}
                className={`font-schibsted text-[12px] rounded-full border px-[10px] py-[3px] cursor-pointer transition-colors focus-visible:outline focus-visible:outline-1 focus-visible:outline-[#FF6B3D] ${
                  reason === r.id
                    ? 'border-[#FF6B3D] text-[#FF6B3D] bg-[rgba(255,107,61,0.08)]'
                    : 'border-[#3A3330] text-[#C9C2BE] hover:border-[#5A524E]'
                }`}
              >
                {r.label}
              </button>
            ))}
          </div>
          <div className="flex gap-2">
            <input
              aria-label="What was wrong (optional)"
              value={comment}
              maxLength={500}
              onChange={(e) => setComment(e.target.value)}
              placeholder="What should it have said? (optional)"
              className="flex-1 min-w-0 bg-[#141110] border border-[#2C2624] rounded-md px-[10px] py-[6px] font-schibsted text-[13px] text-[#EFEBE9] placeholder:text-[#6E6662] focus:outline-none focus:border-[#FF6B3D]"
            />
            <button
              type="submit"
              className="font-martian text-[11px] text-[#14100F] bg-[#EFE9E0] hover:bg-white rounded-md px-3 cursor-pointer disabled:opacity-50 focus-visible:outline focus-visible:outline-1 focus-visible:outline-[#FF6B3D]"
            >
              Send
            </button>
          </div>
        </form>
      )}
    </div>
  )
}
