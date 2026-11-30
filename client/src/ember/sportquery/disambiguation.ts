/**
 * A disambiguation chip ("Kenrich Williams (OKC, NBA)") re-asks the original
 * question with the chosen player's full name in place of the ambiguous one,
 * so the answer is to the question the user actually asked.
 */
export function applyCandidate(query: string, candidate: string): string {
  const name = candidate.replace(/\s*\([^)]*\)\s*$/, '').trim()
  const words = name.split(/\s+/)
  for (const w of [...words].reverse()) {
    if (w.length < 3) continue
    const re = new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i')
    if (re.test(query)) return query.replace(re, name)
  }
  return `${name} ${query}`
}
