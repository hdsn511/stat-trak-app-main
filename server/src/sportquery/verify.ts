/**
 * Grounding check for SportQuery answers.
 *
 * The model writes prose; this proves every number in that prose came from
 * data the pipeline actually fetched (rows, factor bundles, the resolved
 * context, or the user's own question). It is deliberately literal: a number
 * is grounded when the same value, at the precision it is displayed with,
 * exists in a source. Derived values the answer needs (percentages, averages)
 * must therefore be computed in code and handed to the model, never left to it.
 */

export interface ExtractedNumber {
  raw: string
  value: number
  decimals: number
  isPercent: boolean
}

// Spans that look numeric but are not claims: ISO dates, season ranges
// ("2026-27"), clock times ("7:30").
const NON_CLAIM = /\b\d{4}-\d{2}-\d{2}\b|\b\d{4}[-–]\d{2,4}\b|\b\d{1,2}:\d{2}\b/g

// A number not glued to a following letter (so "3PM", "1st", "2nd" are names,
// not claims) — a leading letter is fine, which keeps windows like "L10".
const NUMBER = /(?<![\d.:])(\d+(?:\.\d+)?)(%?)(?![\d:A-Za-z])/g

const IGNORED = new Set(['0', '1'])

export function extractNumbers(text: string): ExtractedNumber[] {
  const cleaned = text.replace(NON_CLAIM, ' ')
  const out: ExtractedNumber[] = []
  for (const m of cleaned.matchAll(NUMBER)) {
    const digits = m[1]!
    const dot = digits.indexOf('.')
    out.push({
      raw: digits + m[2],
      value: Number(digits),
      decimals: dot === -1 ? 0 : digits.length - dot - 1,
      isPercent: m[2] === '%',
    })
  }
  return out
}

const key = (v: number, decimals: number) => Math.abs(v).toFixed(decimals)

function addNumber(set: Set<string>, v: number): void {
  if (!Number.isFinite(v)) return
  for (let d = 0; d <= 2; d++) set.add(key(v, d))
  // Rates stored as 0..1 are displayed as percentages.
  if (Math.abs(v) <= 1) {
    set.add(key(v * 100, 0))
    set.add(key(v * 100, 1))
  }
}

function addString(set: Set<string>, s: string): void {
  for (const m of s.matchAll(/\d+(?:\.\d+)?/g)) {
    addNumber(set, Number(m[0]))
  }
}

/** Every number a grounded answer may state, at each precision it may show. */
export function allowedNumbers(sources: unknown[]): Set<string> {
  const set = new Set<string>()
  const seen = new Set<unknown>()
  const walk = (v: unknown): void => {
    if (v == null) return
    if (typeof v === 'number') return addNumber(set, v)
    if (typeof v === 'string') return addString(set, v)
    if (typeof v !== 'object' || seen.has(v)) return
    seen.add(v)
    if (Array.isArray(v)) v.forEach(walk)
    else Object.values(v as Record<string, unknown>).forEach(walk)
  }
  sources.forEach(walk)
  return set
}

export function checkGrounded(
  text: string,
  sources: unknown[]
): { ok: boolean; ungrounded: string[] } {
  const allowed = allowedNumbers(sources)
  const ungrounded = extractNumbers(text)
    .filter((n) => {
      const k = key(n.value, n.decimals)
      return !IGNORED.has(k) && !allowed.has(k)
    })
    .map((n) => n.raw)
  return { ok: ungrounded.length === 0, ungrounded: [...new Set(ungrounded)] }
}

const PLACEHOLDERS = [
  /\{[^{}\n]*\}/, // {avg_pts} and {{opp_rank}}
  /\bX\.Y\b/,
  /\b[XYZN]\b(?=\s+(?:games?|targets?|points?|assists?|rebounds?|yards?|times|per|%|pts|reb|ast))/,
]

export function hasPlaceholder(text: string): boolean {
  return PLACEHOLDERS.some((re) => re.test(text))
}
