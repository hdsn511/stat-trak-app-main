import type { ResolvedContext } from '@/services/sportqueryApi'
import { contextParts } from './contextParts'

/**
 * What SportQuery understood, shown before the answer arrives — so a wrong
 * player or date is visible immediately, not discovered in the numbers.
 */
export default function ContextStrip({ context }: { context: ResolvedContext | null }) {
  const parts = contextParts(context)
  if (!parts.length) return null
  return (
    <div className="font-martian text-[11px] text-[#8A827E] tracking-[0.3px]" aria-label="Understood as">
      {parts.map((p, i) => (
        <span key={i}>
          {i > 0 && <span className="text-[#4A4340] mx-[6px]">//</span>}
          <span className={i === 0 ? 'text-[#C9C2BE]' : undefined}>{p}</span>
        </span>
      ))}
    </div>
  )
}
